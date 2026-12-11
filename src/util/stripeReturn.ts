import type { Request, Response } from "express";
import { z } from "zod";

export function restoreStripeSession(req: Request, res: Response) {
	const params = new URLSearchParams(req.originalUrl.split("?")[1] ?? "");
	if (
		!z.uuid().safeParse(req.query.checkout).success ||
		params.has("stripe_return")
	) {
		return res.redirect("/login");
	}
	params.set("stripe_return", "1");
	res.set("Cache-Control", "no-store");
	return res.render("stripe-return.njk", {
		returnUrl: `${req.baseUrl}${req.path}?${params.toString()}`,
	});
}
