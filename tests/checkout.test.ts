import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { generateToken } from "../src/util/csrf";

const checkoutID = "9ac7a0a9-9b2b-4dd1-88d5-5c0dbff06a34";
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

describe("Stripe checkout", () => {
	const csrfToken = generateToken("test");

	function setup(state = "open") {
		vi.stubEnv("STRIPE_CHECKOUT_ENABLED", "true");
		vi.stubEnv("STRIPE_FRONTEND_ORIGIN", "http://localhost:3001");
		vi.stubEnv("API_ADDRESS", "http://backend.test");
		const backendFetch = vi.fn(async (url: string, init?: RequestInit) => {
			if (url.endsWith("/me")) return Response.json(customer);
			if (url.endsWith("/stripe/checkout") && init?.method === "POST") {
				return Response.json(
					{ url: "https://checkout.stripe.com/test" },
					{ status: 201 },
				);
			}
			if (url.endsWith("/cancel")) return new Response(null, { status: 204 });
			return Response.json({ state, orderID: 1 });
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

	it("cancels only after a same-origin confirmation", async () => {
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
			await cancellation.type("form").send({ _csrf: csrfToken, checkoutID }).expect(403);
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
});
