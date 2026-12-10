import { type Request, type Response, Router } from "express";
import { z } from "zod";
import { protectCSRF } from "../util/csrf";

const router = Router();
const checkoutID = z.uuid();

function isStripeEnabled(): boolean {
	return process.env.STRIPE_CHECKOUT_ENABLED === "true";
}

function isSameOrigin(req: Request): boolean {
	const origin = process.env.STRIPE_FRONTEND_ORIGIN;
	if (!origin) return false;
	const requestOrigin = req.get("Origin");
	if (!requestOrigin) return false;
	try {
		return new URL(requestOrigin).host === new URL(origin).host;
	} catch {
		return false;
	}
}

router.post("/", protectCSRF(async (req: Request, res: Response) => {
	if (!req.cookies.JWT_TOKEN) {
		return res.redirect("/login");
	}

	const stripeEnabled = isStripeEnabled();
	if (stripeEnabled && !isSameOrigin(req)) {
		return res.status(403).send("Invalid checkout origin");
	}

	const response = await fetch(
		`${process.env.API_ADDRESS}${stripeEnabled ? "/stripe/checkout" : "/orders"}`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${req.cookies.JWT_TOKEN}`,
			},
			body: JSON.stringify({
				type: "delivery",
			}),
		},
	);

	if (!response.ok) {
		if (response.status === 409) {
			return res.redirect(
				"/basket?error=" +
				encodeURIComponent(
					"Unfortunately, the items in your basket are no longer available in the requested quantity.",
				),
			);
		}
		const error = await response.json();
		return res.status(response.status).json(error);
	}

	if (stripeEnabled) {
		const result = z.object({ url: z.url() }).parse(await response.json());
		const url = new URL(result.url);
		if (url.protocol !== "https:" || url.hostname !== "checkout.stripe.com") {
			throw new Error("Invalid Stripe checkout URL");
		}
		return res.redirect(url.toString());
	}
	return res.redirect("/confirmation");
}));

router.get("/cancel", async (req: Request, res: Response) => {
	if (!isStripeEnabled()) return res.sendStatus(404);
	if (!req.cookies.JWT_TOKEN) return res.redirect("/login");
	const id = checkoutID.safeParse(req.query.checkout);
	if (!id.success) return res.status(400).send("Invalid checkout ID");
	const response = await fetch(
		`${process.env.API_ADDRESS}/stripe/checkout/${id.data}`,
		{
			headers: { Authorization: `Bearer ${req.cookies.JWT_TOKEN}` },
		},
	);
	if (!response.ok)
		return res.status(response.status).send("Unable to load checkout");
	const result = z.object({ state: z.string() }).parse(await response.json());
	if (result.state === "paid")
		return res.redirect(`/confirmation?checkout=${id.data}`);
	return res.render("checkout-cancel.njk", {
		checkoutID: id.data,
		state: result.state,
	});
});

router.post("/cancel", protectCSRF(async (req: Request, res: Response) => {
	if (!isStripeEnabled()) return res.sendStatus(404);
	if (!req.cookies.JWT_TOKEN) return res.redirect("/login");
	if (!isSameOrigin(req))
		return res.status(403).send("Invalid checkout origin");
	const id = checkoutID.safeParse(req.body.checkoutID);
	if (!id.success) return res.status(400).send("Invalid checkout ID");
	const response = await fetch(
		`${process.env.API_ADDRESS}/stripe/checkout/${id.data}/cancel`,
		{
			method: "POST",
			headers: { Authorization: `Bearer ${req.cookies.JWT_TOKEN}` },
		},
	);
	if (!response.ok) {
		return res
			.status(response.status)
			.send("Unable to cancel checkout; please check your order status.");
	}
	return res.redirect(
		"/basket?error=" +
		encodeURIComponent(
			"Checkout cancelled. Your items have been returned to your basket.",
		),
	);
}));

export default router;
