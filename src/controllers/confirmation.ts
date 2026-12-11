import type { Request, Response } from "express";
import { z } from "zod";
import { restoreStripeSession } from "../util/stripeReturn";

export const confirmationController = async (req: Request, res: Response) => {
	if (
		process.env.STRIPE_CHECKOUT_ENABLED !== "true" &&
		req.query.checkout === undefined
	) {
		return res.render("confirmation.njk");
	}
	if (!req.cookies.JWT_TOKEN) {
		return process.env.STRIPE_CHECKOUT_ENABLED === "true"
			? restoreStripeSession(req, res)
			: res.redirect("/login");
	}
	const id = z.uuid().safeParse(req.query.checkout);
	if (!id.success) return res.status(400).send("Invalid checkout ID");
	const response = await fetch(
		`${process.env.API_ADDRESS}/stripe/checkout/${id.data}`,
		{
			headers: { Authorization: `Bearer ${req.cookies.JWT_TOKEN}` },
		},
	);
	if (!response.ok)
		return res.status(response.status).send("Unable to load checkout status");
	const checkout = z
		.object({
			state: z.string(),
			orderID: z.number(),
			unavailableItems: z.boolean().optional(),
		})
		.parse(await response.json());
	return res.render("confirmation.njk", { checkout });
};
