import { Router } from "express";
import z from "zod";
import Basket from "../schemas/basket.schema";
import Order from "../schemas/order.schema";
import { protectCSRF } from "../util/csrf";

const router = Router();

router.get("/", async (req, res) => {
	if (!res.locals.me) {
		return res.redirect("/login");
	}

	const basket = Basket.parse(
		await fetch(`${process.env.API_ADDRESS}/basket`, {
			headers: { Authorization: `Bearer ${req.cookies.JWT_TOKEN}` },
		}).then((res) => res.json()),
	);
	let pendingOrders: z.infer<typeof Order>[] = [];
	if (process.env.STRIPE_CHECKOUT_ENABLED === "true") {
		const response = await fetch(`${process.env.API_ADDRESS}/orders`, {
			headers: { Authorization: `Bearer ${req.cookies.JWT_TOKEN}` },
		});
		if (!response.ok) {
			return res
				.status(response.status)
				.send("Unable to load unfinished checkouts");
		}
		pendingOrders = z
			.array(Order)
			.parse(await response.json())
			.filter(
				(order) =>
					order.stripeCheckout &&
					["creating", "open", "processing"].includes(
						order.stripeCheckout.state,
					),
			);
	}

	res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
	res.setHeader("Pragma", "no-cache");
	res.setHeader("Expires", "0");

	res.render("basket.njk", {
		items: basket.sort((a, b) => a.product.name.localeCompare(b.product.name)),
		total: basket.reduce(
			(sum, item) => sum + item.product.price * item.quantity,
			0,
		),
		error: req.query.error,
		notice: req.query.notice,
		pendingOrders,
	});
});

router.post(
	"/",
	protectCSRF(async (req, res) => {
		if (!res.locals.me) {
			return res.redirect("/login");
		}

		const { productID, quantityMode, quantity } = z
			.object({
				productID: z.string().transform(Number),
				quantityMode: z.enum(["relative", "absolute"]),
				quantity: z.string().transform(Number),
			})
			.parse(req.body);

		let newQuantity: number;
		if (quantityMode === "relative") {
			const r = await fetch(`${process.env.API_ADDRESS}/basket`, {
				headers: { Authorization: `Bearer ${req.cookies.JWT_TOKEN}` },
			}).then((res) => res.json());
			const basket = Basket.parse(r);
			const oldQuantity =
				basket.find((item) => item.productID === productID)?.quantity || 0;
			newQuantity = oldQuantity + quantity;
		} else {
			newQuantity = quantity;
		}

		const apiRes = await fetch(
			`${process.env.API_ADDRESS}/basket/${productID}`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${req.cookies.JWT_TOKEN}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					quantity: newQuantity,
				}),
			},
		);

		if (!apiRes.ok) {
			return res.status(apiRes.status).send(await apiRes.text());
		}
		res.redirect("/basket");
	}),
);

export default router;
