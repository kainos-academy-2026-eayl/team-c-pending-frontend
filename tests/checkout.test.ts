import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { generateToken } from "../src/util/csrf";

const checkoutID = "9ac7a0a9-9b2b-4dd1-88d5-5c0dbff06a34";
const cancelToken = "a".repeat(64);
const customer = {
	customerId: 1,
	firstName: "Test",
	lastName: "Customer",
	email: "customer@example.test",
	role: "customer",
	basketCount: 0,
};

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe("Stripe webhook relay", () => {
	function setup() {
		vi.stubEnv("STRIPE_CHECKOUT_ENABLED", "true");
		vi.stubEnv("API_ADDRESS", "https://backend.test");
		const backendFetch = vi.fn().mockResolvedValue(new Response("OK"));
		vi.stubGlobal("fetch", backendFetch);
		vi.spyOn(console, "error").mockImplementation(() => {});
		return backendFetch;
	}

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("forwards the exact signed bytes without authentication or browser origin", async () => {
		const fetch = setup();
		const payload = '{ "id": "evt_test",\n "data": {"object": {}} }\n';
		await request(createApp())
			.post("/stripe/webhook")
			.set("Content-Type", "application/json")
			.set("Stripe-Signature", "t=123,v1=signature")
			.set("Cookie", "JWT_TOKEN=must-not-be-forwarded")
			.send(payload)
			.expect(200);
		expect(fetch).toHaveBeenCalledOnce();
		const [url, options] = fetch.mock.calls[0];
		expect(url.toString()).toBe("https://backend.test/stripe/webhook");
		expect(Buffer.from(options.body).toString()).toBe(payload);
		expect(options.headers).toEqual({
			"Content-Type": "application/json",
			"Stripe-Signature": "t=123,v1=signature",
		});
		expect(options.redirect).toBe("error");
		expect(options.signal).toBeInstanceOf(AbortSignal);
	});

	it.each([400, 500, 503])(
		"preserves backend status %s so Stripe can retry failures",
		async (status) => {
			const fetch = setup();
			fetch.mockResolvedValue(new Response("Backend detail", { status }));
			const response = await request(createApp())
				.post("/stripe/webhook")
				.set("Stripe-Signature", "test")
				.send({})
				.expect(status);
			expect(response.text).not.toContain("Backend detail");
		},
	);

	it("returns 503 instead of acknowledging a network failure", async () => {
		const fetch = setup();
		fetch.mockRejectedValue(new Error("connection failed"));
		await request(createApp())
			.post("/stripe/webhook")
			.set("Stripe-Signature", "test")
			.send({})
			.expect(503);
		expect(console.error).toHaveBeenCalledWith(
			"Stripe webhook backend is unavailable",
		);
	});

	it("rejects unsigned, non-JSON and oversized requests without forwarding them", async () => {
		const fetch = setup();
		const app = createApp();
		await request(app).post("/stripe/webhook").send({}).expect(400);
		await request(app)
			.post("/stripe/webhook")
			.set("Stripe-Signature", "test")
			.type("form")
			.send({ event: "test" })
			.expect(415);
		await request(app)
			.post("/stripe/webhook")
			.set("Stripe-Signature", "test")
			.send({ data: "x".repeat(103_000) })
			.expect(413);
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each([
		undefined,
		"not-a-url",
		"https://user:password@backend.test",
		"https://backend.test/path",
	])("fails closed for invalid backend configuration: %s", async (backend) => {
		const fetch = setup();
		vi.stubEnv("API_ADDRESS", backend);
		await request(createApp())
			.post("/stripe/webhook")
			.set("Stripe-Signature", "test")
			.send({})
			.expect(503);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("keeps the relay disabled with the checkout feature", async () => {
		const fetch = setup();
		vi.stubEnv("STRIPE_CHECKOUT_ENABLED", "false");
		await request(createApp()).post("/stripe/webhook").send({}).expect(404);
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("Sandbox checkout notice", () => {
	it.each(["true", "false"])(
		"is not shown on shop pages even when sandbox checkout is enabled (%s)",
		async (enabled) => {
			vi.stubEnv("STRIPE_CHECKOUT_ENABLED", enabled);
			for (const path of ["/login", "/register"]) {
				const response = await request(createApp()).get(path).expect(200);
				expect(response.text).not.toContain("Demo checkout");
				expect(response.text).not.toContain("Never enter real card details");
			}
		},
	);
});

describe("Stripe checkout", () => {
	const csrfToken = generateToken("test");

	function setup(state = "open", unavailableItems = false) {
		vi.stubEnv("STRIPE_CHECKOUT_ENABLED", "true");
		vi.stubEnv("STRIPE_FRONTEND_ORIGIN", "http://localhost:3001");
		vi.stubEnv("API_ADDRESS", "http://backend.test");
		const backendFetch = vi.fn(async (url: string, init?: RequestInit) => {
			if (url.endsWith("/me")) return Response.json(customer);
			if (url.endsWith("/stripe/checkout") && init?.method === "POST") {
				return Response.json(
					{ url: "https://checkout.stripe.com/test", checkoutID },
					{ status: 201 },
				);
			}
			if (url.endsWith("/cancel")) return new Response(null, { status: 204 });
			if (url.endsWith("/resume"))
				return Response.json({ url: "https://checkout.stripe.com/test" });
			return Response.json({
				state,
				orderID: 1,
				cancelToken,
				unavailableItems,
			});
		});
		vi.stubGlobal("fetch", backendFetch);
		return backendFetch;
	}

	it("redirects to Stripe and rejects cross-origin checkout requests", async () => {
		const fetch = setup();
		const app = createApp();
		await request(app)
			.post("/checkout")
			.set("Cookie", "JWT_TOKEN=test")
			.set("Origin", "http://attacker.test")
			.type("form")
			.send({ _csrf: csrfToken })
			.expect(403);
		const response = await request(app)
			.post("/checkout")
			.set("Cookie", "JWT_TOKEN=test")
			.set("Origin", "http://localhost:3001")
			.type("form")
			.send({ _csrf: csrfToken })
			.expect(302);
		expect(response.headers.location).toBe("https://checkout.stripe.com/test");
		expect(fetch).toHaveBeenCalledWith(
			"http://backend.test/stripe/checkout",
			expect.objectContaining({ method: "POST" }),
		);
	});

	it.each(["/checkout/cancel", "/confirmation"])(
		"returns from Stripe through a same-site navigation for %s",
		async (path) => {
			const fetch = setup();
			const app = createApp();
			const response = await request(app)
				.get(`${path}?checkout=${checkoutID}`)
				.expect(200);
			expect(response.headers["cache-control"]).toBe("no-store");
			expect(response.text).toContain(
				`href="${path}?checkout=${checkoutID}&amp;stripe_return=1"`,
			);
			expect(response.text).toMatch(
				/<script nonce="[^"]+" src="\/stripe-return\.js" defer><\/script>/,
			);
			expect(fetch).not.toHaveBeenCalled();
			await request(app)
				.get(`${path}?checkout=${checkoutID}&stripe_return=1`)
				.expect(302)
				.expect("Location", "/login");
		},
	);

	it("shows the availability notice when cancellation returns to the basket", async () => {
		setup("cancelled", true);
		const response = await request(createApp())
			.post("/checkout/cancel")
			.set("Cookie", "JWT_TOKEN=test")
			.set("Origin", "http://localhost:3001")
			.set("Accept", "application/json")
			.type("form")
			.send({ _csrf: csrfToken, checkoutID })
			.expect(200);
		expect(decodeURIComponent(response.body.url)).toContain(
			"An item is no longer available.",
		);
	});

	it("does not render a return bridge for an invalid checkout", async () => {
		setup();
		await request(createApp())
			.get("/checkout/cancel?checkout=invalid")
			.expect(302)
			.expect("Location", "/login");
	});

	it.each([
		["processing", "Your payment is being confirmed"],
		["cancelled", "Your checkout was cancelled"],
		["paid", "Your order is confirmed"],
	])("shows truthful confirmation for %s", async (state, message) => {
		setup(state);
		const response = await request(createApp())
			.get(`/confirmation?checkout=${checkoutID}`)
			.set("Cookie", "JWT_TOKEN=test")
			.expect(200);
		expect(response.text).toContain(message);
	});

	it.each(["/checkout/cancel", "/confirmation"])(
		"explains unavailable items on a cancelled checkout at %s",
		async (path) => {
			setup("cancelled", true);
			const response = await request(createApp())
				.get(`${path}?checkout=${checkoutID}`)
				.set("Cookie", "JWT_TOKEN=test")
				.expect(200);
			expect(response.text).toContain("An item is no longer available.");
			expect(response.text).toContain(
				"available items were returned to your basket.",
			);
		},
	);

	it("returns the checkout ID to the browser so navigation back can restore the right reservation", async () => {
		setup();
		const response = await request(createApp())
			.post("/checkout")
			.set("Cookie", "JWT_TOKEN=test")
			.set("Origin", "http://localhost:3001")
			.set("Accept", "application/json")
			.type("form")
			.send({ _csrf: csrfToken })
			.expect(200);
		expect(response.body).toEqual({
			url: "https://checkout.stripe.com/test",
			checkoutID,
		});
	});

	it.each(["paid", "processing"])(
		"return cancellation redirects a %s payment to its truthful status",
		async (state) => {
			const backendFetch = setup(state);
			const original = backendFetch.getMockImplementation();
			if (!original) throw new Error("Missing backend test implementation");
			backendFetch.mockImplementation(
				async (url: string, init?: RequestInit) =>
					url.endsWith("/cancel")
						? Response.json({ state }, { status: 409 })
						: original(url, init),
			);
			const response = await request(createApp())
				.post("/checkout/cancel")
				.set("Cookie", "JWT_TOKEN=test")
				.set("Origin", "http://localhost:3001")
				.set("Accept", "application/json")
				.type("form")
				.send({ _csrf: csrfToken, checkoutID })
				.expect(200);
			expect(response.body.url).toBe(`/confirmation?checkout=${checkoutID}`);
		},
	);

	it("resumes the existing session without creating or charging another order", async () => {
		const fetch = setup();
		const response = await request(createApp())
			.post("/checkout/resume")
			.set("Cookie", "JWT_TOKEN=test")
			.set("Origin", "http://localhost:3001")
			.set("Accept", "application/json")
			.type("form")
			.send({ _csrf: csrfToken, checkoutID })
			.expect(200);
		expect(response.body).toEqual({
			url: "https://checkout.stripe.com/test",
			checkoutID,
		});
		expect(
			fetch.mock.calls.some(([url]) => url.endsWith("/stripe/checkout")),
		).toBe(false);
		await request(createApp())
			.post("/checkout/resume")
			.set("Cookie", "JWT_TOKEN=test")
			.set("Origin", "http://attacker.test")
			.type("form")
			.send({ _csrf: csrfToken, checkoutID })
			.expect(403);
	});

	it.each(["/checkout", "/checkout/cancel", "/checkout/resume"])(
		"rejects %s without a CSRF token",
		async (path) => {
			const fetch = setup();
			await request(createApp())
				.post(path)
				.set("Cookie", "JWT_TOKEN=test")
				.set("Origin", "http://localhost:3001")
				.type("form")
				.send({ checkoutID })
				.expect(403);
			expect(
				fetch.mock.calls.some(([url]) => url.includes("/stripe/checkout")),
			).toBe(false);
		},
	);

	it("cancels only through a same-origin POST, not an ordinary GET", async () => {
		const fetch = setup();
		const app = createApp();
		await request(app)
			.get(`/checkout/cancel?checkout=${checkoutID}`)
			.set("Cookie", "JWT_TOKEN=test")
			.expect(200);
		expect(fetch.mock.calls.some(([url]) => url.endsWith("/cancel"))).toBe(
			false,
		);
		for (const origin of [undefined, "http://attacker.test"]) {
			const cancellation = request(app)
				.post("/checkout/cancel")
				.set("Cookie", "JWT_TOKEN=test");
			if (origin) cancellation.set("Origin", origin);
			await cancellation
				.type("form")
				.send({ _csrf: csrfToken, checkoutID })
				.expect(403);
		}
		expect(fetch.mock.calls.some(([url]) => url.endsWith("/cancel"))).toBe(
			false,
		);
		await request(app)
			.post("/checkout/cancel")
			.set("Cookie", "JWT_TOKEN=test")
			.set("Origin", "http://localhost:3001")
			.type("form")
			.send({ _csrf: csrfToken, checkoutID })
			.expect(302);
		expect(fetch.mock.calls.some(([url]) => url.endsWith("/cancel"))).toBe(
			true,
		);
	});

	describe("Unfinished checkout recovery", () => {
		function setup(state: string) {
			vi.stubEnv("STRIPE_CHECKOUT_ENABLED", "true");
			vi.stubEnv("API_ADDRESS", "http://backend.test");
			const product = {
				productID: 8,
				name: "Test product",
				description: "",
				category: "Test",
				quantity: 5,
				price: 4.5,
				image: null,
			};
			const order = {
				orderID: 1,
				customerID: 1,
				status: state === "paid" ? "paid" : "awaiting_payment",
				type: "delivery",
				date: "2026-12-10",
				stripeCheckout: { id: checkoutID, state },
				orderItems: [
					{
						productID: 8,
						quantity: 2,
						orderItemID: 1,
						itemStatus: "pending",
						product,
					},
				],
			};
			vi.stubGlobal(
				"fetch",
				vi.fn(async (url: string) => {
					if (url.endsWith("/me")) return Response.json(customer);
					if (url.endsWith("/basket")) return Response.json([]);
					return Response.json([order]);
				}),
			);
		}

		it("shows reserved items and recovery controls instead of a misleading empty basket", async () => {
			setup("open");
			const response = await request(createApp())
				.get("/basket")
				.set("Cookie", "JWT_TOKEN=test")
				.expect(200);
			expect(response.text).toContain("Unfinished checkouts");
			expect(response.text).toContain("Test product");
			expect(response.text).toContain("Resume payment");
			expect(response.text).toContain("Cancel checkout and restore basket");
			expect(response.text).not.toContain("Your basket is empty.");
			const nonce =
				response.headers["content-security-policy"].match(
					/'nonce-([^']+)'/,
				)?.[1];
			expect(nonce).toBeTruthy();
			expect(response.text).toContain(
				`<script nonce="${nonce}" src="/checkout.js" defer>`,
			);
			expect(response.text).toMatch(/<meta name="csrf-token" content="[^"]+">/);
			expect(response.text.match(/name="_csrf" value="[^"]+"/g)).toHaveLength(
				2,
			);
		});

		it.each([
			["open", "Awaiting payment", true],
			["processing", "Payment processing", false],
			["paid", "Paid", false],
			["cancelled", "Cancelled", false],
		])(
			"shows truthful %s status and appropriate order history actions",
			async (state, label, actionable) => {
				setup(state);
				const response = await request(createApp())
					.get("/account")
					.set("Cookie", "JWT_TOKEN=test")
					.expect(200);
				expect(response.text).toContain(label);
				expect(response.text.includes('action="/checkout/resume"')).toBe(
					actionable,
				);
				expect(response.text.includes('action="/checkout/cancel"')).toBe(
					actionable,
				);
			},
		);
	});

	it("automatically submits cancellation only for a verified Stripe return", async () => {
		const fetch = setup();
		const response = await request(createApp())
			.get(`/checkout/cancel?checkout=${checkoutID}&token=${cancelToken}`)
			.set("Cookie", "JWT_TOKEN=test")
			.expect(200);
		expect(response.text).toContain("Returning to your basket");
		const nonce =
			response.headers["content-security-policy"].match(/'nonce-([^']+)'/)?.[1];
		expect(nonce).toBeTruthy();
		expect(response.text).toContain(
			`<script nonce="${nonce}" src="/checkout-cancel.js" defer>`,
		);
		expect(response.text).toMatch(/name="_csrf" value="[^"]+"/);
		expect(response.text).toContain('method="post" action="/checkout/cancel"');
		expect(response.text).not.toContain('href="/basket">Return to basket');
		expect(fetch.mock.calls.some(([url]) => url.endsWith("/cancel"))).toBe(
			false,
		);
	});

	it.each([undefined, "invalid", "b".repeat(64), "a".repeat(62)])(
		"keeps manual cancellation for an absent or invalid return token (%s)",
		async (token) => {
			setup();
			const query = token === undefined ? "" : `&token=${token}`;
			const response = await request(createApp())
				.get(`/checkout/cancel?checkout=${checkoutID}${query}`)
				.set("Cookie", "JWT_TOKEN=test")
				.expect(200);
			expect(response.text).not.toContain("/checkout-cancel.js");
			expect(response.text).toContain("Cancel checkout and return to basket");
		},
	);

	it("keeps manual cancellation when an older backend omits the return token", async () => {
		const fetch = setup();
		fetch.mockImplementation(async (url: string) =>
			Response.json(
				url.endsWith("/me") ? customer : { state: "open", orderID: 1 },
			),
		);
		const response = await request(createApp())
			.get(`/checkout/cancel?checkout=${checkoutID}&token=${cancelToken}`)
			.set("Cookie", "JWT_TOKEN=test")
			.expect(200);
		expect(response.text).not.toContain("/checkout-cancel.js");
		expect(response.text).toContain("Cancel checkout and return to basket");
	});

	it.each(["paid", "processing", "cancelled"])(
		"never automatically cancels a %s checkout",
		async (state) => {
			const fetch = setup(state);
			const response = await request(createApp())
				.get(`/checkout/cancel?checkout=${checkoutID}&token=${cancelToken}`)
				.set("Cookie", "JWT_TOKEN=test")
				.expect(state === "paid" ? 302 : 200);
			expect(response.text).not.toContain("/checkout-cancel.js");
			expect(fetch.mock.calls.some(([url]) => url.endsWith("/cancel"))).toBe(
				false,
			);
			if (state === "paid") {
				expect(response.headers.location).toBe(
					`/confirmation?checkout=${checkoutID}`,
				);
			}
		},
	);
});
