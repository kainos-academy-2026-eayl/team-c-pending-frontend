import { type ErrorRequestHandler, Router, raw } from "express";

const router = Router();

router.post(
	"/",
	(_req, res, next) => {
		if (process.env.STRIPE_CHECKOUT_ENABLED !== "true") {
			return res.sendStatus(404);
		}
		next();
	},
	raw({ type: "application/json", limit: "100kb", inflate: false }),
	async (req, res) => {
		const signature = req.get("Stripe-Signature");
		if (!signature) return res.status(400).send("Missing Stripe signature");
		if (!req.is("application/json") || !Buffer.isBuffer(req.body)) {
			return res.sendStatus(415);
		}
		const backend = process.env.API_ADDRESS;
		if (!backend || !URL.canParse(backend)) {
			console.error("Stripe webhook relay backend is not configured");
			return res.sendStatus(503);
		}
		const target = new URL(backend);
		if (
			!["http:", "https:"].includes(target.protocol) ||
			target.username ||
			target.password ||
			target.pathname !== "/" ||
			target.search ||
			target.hash
		) {
			console.error("Stripe webhook relay requires a valid backend origin");
			return res.sendStatus(503);
		}
		target.pathname = "/stripe/webhook";
		try {
			const response = await fetch(target, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Stripe-Signature": signature,
				},
				body: new Uint8Array(req.body),
				redirect: "error",
				signal: AbortSignal.timeout(10_000),
			});
			await response.body?.cancel();
			if (!response.ok) {
				console.error("Stripe webhook backend rejected delivery", {
					status: response.status,
				});
			}
			return res.sendStatus(response.status);
		} catch {
			console.error("Stripe webhook backend is unavailable");
			return res.sendStatus(503);
		}
	},
);

const bodyErrorHandler: ErrorRequestHandler = (
	error: unknown,
	_req,
	res,
	next,
) => {
	if (
		error instanceof Error &&
		"status" in error &&
		(error.status === 413 || error.status === 415)
	) {
		console.error("Stripe webhook body rejected", { status: error.status });
		res.sendStatus(error.status);
		return;
	}
	next(error);
};
router.use(bodyErrorHandler);

export default router;
