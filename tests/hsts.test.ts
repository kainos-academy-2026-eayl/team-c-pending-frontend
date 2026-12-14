import request from "supertest";
import { afterEach, expect, it, vi } from "vitest";
import { createApp } from "../src/app";

// Keep each test's temporary config from affecting later tests
afterEach(() => vi.unstubAllEnvs());

// Check no policy, a five-minute trial, a one-year policy and clearing a saved policy.
// These HTTP tests check the header, not real HTTPS or browser enforcement.
it.each([undefined, "300", "31536000", "0"])(
	"applies HSTS configuration %s to health, static, redirect and missing routes",
	async (maxAge) => {
		vi.stubEnv("HSTS_MAX_AGE", maxAge);
		const app = createApp();
		// The header must survive different response types without changing their status codes.
		for (const [path, status] of [
			["/health", 200],
			["/products.js", 200],
			["/logout", 404],
			["/admin", 302],
		] as const) {
			const response = await request(app).get(path).expect(status);
			expect(response.headers["strict-transport-security"]).toBe(
				maxAge === undefined ? undefined : `max-age=${maxAge}`,
			);
		}
	},
);

// Reject empty, negative, fractional, malformed and too-large durations at startup.
it.each(["", "-1", "1.5", "300junk", "Infinity", "9007199254740992"])(
	"rejects invalid HSTS_MAX_AGE %s at startup",
	(value) => {
		vi.stubEnv("HSTS_MAX_AGE", value);
		expect(createApp).toThrow(
			"HSTS_MAX_AGE must be a non-negative safe integer in seconds",
		);
	},
);
