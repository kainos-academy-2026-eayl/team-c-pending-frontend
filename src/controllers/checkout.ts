import { timingSafeEqual } from "node:crypto";
import { type Request, type Response, Router } from "express";
import { z } from "zod";
import { protectCSRF } from "../util/csrf";
import { restoreStripeSession } from "../util/stripeReturn";

const router = Router();
const checkoutID = z.uuid();
const cancellationToken = z.string().regex(/^[a-f0-9]{64}$/);

function isStripeEnabled(): boolean {
	return process.env.STRIPE_CHECKOUT_ENABLED === "true";
}

function isSameOrigin(req: Request): boolean {
	const origin = process.env.STRIPE_FRONTEND_ORIGIN;
	return !!origin && req.get("Origin") === origin;
}

function checkoutRedirect(
	req: Request,
	res: Response,
	url: string,
	id?: string,
) {
	if (req.accepts(["html", "json"]) === "json") {
		return res.json({ url, ...(id && { checkoutID: id }) });
	}
	return res.redirect(url);
}

function stripeURL(value: string): string {
	const url = new URL(value);
	if (url.protocol !== "https:" || url.hostname !== "checkout.stripe.com") {
		throw new Error("Invalid Stripe checkout URL");
	}
	return url.toString();
}

async function cancelledCheckoutRedirect(
	req: Request,
	res: Response,
	id: string,
	defaultNotice: string,
) {
	const response = await fetch(
		`${process.env.API_ADDRESS}/stripe/checkout/${id}`,
		{ headers: { Authorization: `Bearer ${req.cookies.JWT_TOKEN}` } },
	);
	if (!response.ok) {
		return res.status(response.status).json({
			error: "Checkout was cancelled, but its status could not be loaded.",
		});
	}
	const checkout = z
		.object({ unavailableItems: z.boolean().optional() })
		.parse(await response.json());
	const notice = checkout.unavailableItems
		? "An item is no longer available. Your checkout was cancelled, and available items were returned to your basket."
		: defaultNotice;
	return checkoutRedirect(
		req,
		res,
		`/basket?notice=${encodeURIComponent(notice)}`,
	);
}

router.post(
	"/",
	protectCSRF(async (req: Request, res: Response) => {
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
				if (req.accepts(["html", "json"]) === "json") {
					return res.status(409).json({
						error:
							"The requested items are no longer available. Please review your basket.",
					});
				}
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
			const result = z
				.object({ url: z.url(), checkoutID })
				.parse(await response.json());
			return checkoutRedirect(
				req,
				res,
				stripeURL(result.url),
				result.checkoutID,
			);
		}
		return res.redirect("/confirmation");
	}),
);

router.get("/cancel", async (req: Request, res: Response) => {
	if (!isStripeEnabled()) return res.sendStatus(404);
	if (!req.cookies.JWT_TOKEN) return restoreStripeSession(req, res);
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
	const result = z
		.object({
			state: z.string(),
			cancelToken: cancellationToken.optional(),
			unavailableItems: z.boolean().optional(),
		})
		.parse(await response.json());
	if (result.state === "paid")
		return res.redirect(`/confirmation?checkout=${id.data}`);
	const token = cancellationToken.safeParse(req.query.token);
	const autoCancel =
		result.state === "open" &&
		token.success &&
		result.cancelToken !== undefined &&
		timingSafeEqual(
			Buffer.from(token.data, "hex"),
			Buffer.from(result.cancelToken, "hex"),
		);
	res.set("Cache-Control", "no-store");
	return res.render("checkout-cancel.njk", {
		checkoutID: id.data,
		state: result.state,
		autoCancel,
		unavailableItems: result.unavailableItems,
	});
});

router.post(
	"/cancel",
	protectCSRF(async (req: Request, res: Response) => {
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
			if (response.status === 409) {
				const status = await fetch(
					`${process.env.API_ADDRESS}/stripe/checkout/${id.data}`,
					{ headers: { Authorization: `Bearer ${req.cookies.JWT_TOKEN}` } },
				);
				if (!status.ok) {
					return res
						.status(status.status)
						.json({ error: "Unable to check payment status" });
				}
				const checkout = z
					.object({ state: z.string() })
					.parse(await status.json());
				if (checkout.state === "paid" || checkout.state === "processing") {
					return checkoutRedirect(
						req,
						res,
						`/confirmation?checkout=${id.data}`,
					);
				}
			}
			return res.status(response.status).json({
				error: "Unable to cancel checkout; please check your order status.",
			});
		}
		return cancelledCheckoutRedirect(
			req,
			res,
			id.data,
			"Checkout cancelled. Available items have been returned to your basket.",
		);
	}),
);

router.post(
	"/resume",
	protectCSRF(async (req: Request, res: Response) => {
		if (!isStripeEnabled()) return res.sendStatus(404);
		if (!req.cookies.JWT_TOKEN) return res.redirect("/login");
		if (!isSameOrigin(req))
			return res.status(403).send("Invalid checkout origin");
		const id = checkoutID.safeParse(req.body.checkoutID);
		if (!id.success) return res.status(400).send("Invalid checkout ID");
		const response = await fetch(
			`${process.env.API_ADDRESS}/stripe/checkout/${id.data}/resume`,
			{
				method: "POST",
				headers: { Authorization: `Bearer ${req.cookies.JWT_TOKEN}` },
			},
		);
		if (!response.ok) {
			return res.status(response.status).json({
				error: "Unable to resume checkout; please check your order status.",
			});
		}
		const result = z
			.union([z.object({ url: z.url() }), z.object({ state: z.string() })])
			.parse(await response.json());
		if ("url" in result) {
			return checkoutRedirect(req, res, stripeURL(result.url), id.data);
		}
		if (result.state === "paid" || result.state === "processing") {
			return checkoutRedirect(req, res, `/confirmation?checkout=${id.data}`);
		}
		if (result.state === "cancelled") {
			return cancelledCheckoutRedirect(
				req,
				res,
				id.data,
				"Checkout expired. Available items have been returned to your basket.",
			);
		}
		return res.status(409).json({
			error: "Checkout is not ready to resume. Please check your order status.",
		});
	}),
);

export default router;
