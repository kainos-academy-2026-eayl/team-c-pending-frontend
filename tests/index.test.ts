import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import User from "../src/schemas/user.schema";
import { generateToken } from "../src/util/csrf";

const anonymousCsrfToken = generateToken("anonymous");

describe("User role parsing", () => {
	it("normalizes admin roles regardless of capitalization", () => {
		const user = User.parse({
			firstName: "Ada",
			lastName: "Lovelace",
			customerId: 1,
			email: "ada@example.com",
			role: "Admin",
			basketCount: 0,
		});

		expect(user.role).toBe("admin");
	});
});

describe("GET /health", () => {
	it("returns an uncached liveness response without authentication", async () => {
		const response = await request(createApp()).get("/health").expect(200);

		expect(response.headers["content-type"]).toMatch(/^application\/json/);
		expect(response.headers["cache-control"]).toBe("no-store");
		expect(response.body).toEqual({ status: "up" });
	});

	it("returns 429 after 100 requests in the rate-limit window", async () => {
		const app = createApp();

		for (let i = 0; i < 500; i++) {
			await request(app).get("/health").expect(200);
		}

		await request(app).get("/health").expect(429);
	});

	it("limits forwarded clients independently behind Azure ingress", async () => {
		vi.stubEnv("TRUST_AZURE_INGRESS", "true");
		vi.stubEnv("ISTEST", "");
		try {
			const app = createApp();

			for (let i = 0; i < 500; i++) {
				await request(app).get("/health").set("X-Forwarded-For", "203.0.113.1").expect(200);
			}

			await request(app).get("/health").set("X-Forwarded-For", "203.0.113.1").expect(429);
			await request(app).get("/health").set("X-Forwarded-For", "203.0.113.2").expect(200);
			await request(app).get("/health").set("X-Forwarded-For", "198.51.100.1, 203.0.113.1").expect(429);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("does not trust forwarded addresses by default", () => {
		vi.stubEnv("TRUST_AZURE_INGRESS", "");
		try {
			expect(createApp().get("trust proxy")).toBe(false);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("does not contact the backend even when a login cookie is present", async () => {
		const backendFetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Backend unavailable"));

		try {
			const response = await request(createApp())
				.get("/health")
				.set("Cookie", "JWT_TOKEN=unavailable-backend-test")
				.expect(200);

			expect(response.body).toEqual({ status: "up" });
			expect(backendFetch).not.toHaveBeenCalled();
		} finally {
			backendFetch.mockRestore();
		}
	});
});

describe("Security headers", () => {
	it.each([
		["/login", 200],
		["/unknown", 404],
	] as const)("sets security headers on GET %s", async (path, status) => {
		const response = await request(createApp()).get(path).expect(status);

		expect(response.headers["content-type"]).toMatch(/^text\/html/);
		expect(response.headers["referrer-policy"]).toBe("same-origin");
		expect(response.headers["x-frame-options"]).toBe("DENY");
		expect(response.headers["permissions-policy"]).toBe(
			"geolocation=(), microphone=(), camera=()",
		);
	});
});

describe("Unmatched routes", () => {
	it.each(["get", "post"] as const)("returns 404 for an unknown %s route", async (method) => {
		await request(createApp())[method]("/unknown")
			.set("Host", "localhost")
			.set("Origin", "http://localhost")
			.expect(404);
	});
});

describe("CSRF protection", () => {
	it("renders a CSRF field on the login form", async () => {
		const response = await request(createApp()).get("/login").expect(200);
		expect(response.text).toMatch(/name="_csrf" value="[^"]+"/);
	});

	it("rejects state-changing requests without a valid CSRF token", async () => {
		await request(createApp())
			.post("/logout")
			.set("Host", "localhost")
			.set("Origin", "http://localhost")
			.type("form")
			.send({})
			.expect(403);
	});

	it("rejects state-changing requests from another origin", async () => {
		await request(createApp())
			.post("/logout")
			.set("Host", "localhost")
			.set("Origin", "https://attacker.example")
			.type("form")
			.send({ _csrf: anonymousCsrfToken })
			.expect(403);
	});
});

describe("Password visibility without client-side JavaScript", () => {
	it("shows and hides the login password using the rendered button actions", async () => {
		const app = createApp();
		const initial = await request(app).get("/login").expect(200);
		expect(initial.text).toContain('value="show"');

		for (const [action, inputType, nextAction, label, pressed] of [
			["show", "text", "hide", "Hide", "true"],
			["hide", "password", "show", "Show", "false"],
		]) {
			const response = await request(app)
				.post("/login")
				.set("Host", "example.test")
				.set("Origin", "http://example.test")
				.type("form")
				.send({
					_csrf: anonymousCsrfToken,
					email: "person@example.test",
					password: "secret",
					passwordVisibility: action,
				})
				.expect(200);

			expect(response.headers["cache-control"]).toContain("no-store");
			expect(response.text).toMatch(
				new RegExp(`type="${inputType}"[^>]*name="password"[^>]*value="secret"`),
			);
			expect(response.text).toMatch(
				new RegExp(`value="${nextAction}"[^>]*aria-pressed="${pressed}">${label}</button>`),
			);
			expect(response.text).toContain('value="person@example.test"');
			expect(response.text).not.toContain("<script");
		}
	});

	it("shows and hides the registration password using the rendered button actions", async () => {
		const app = createApp();
		const initial = await request(app).get("/register").expect(200);
		expect(initial.text).toContain('value="show-password"');

		for (const [action, inputType, nextAction, label] of [
			["show-password", "text", "hide-password", "Hide"],
			["hide-password", "password", "show-password", "Show"],
		]) {
			const response = await request(app)
				.post("/register")
				.set("Host", "example.test")
				.set("Origin", "http://example.test")
				.type("form")
				.send({
					_csrf: anonymousCsrfToken,
					email: "person@example.test",
					password: "secret",
					"confirm-password": "different",
					passwordVisibility: action,
				})
				.expect(200);

			expect(response.text).toMatch(
				new RegExp(`type="${inputType}"[^>]*name="password"[^>]*value="secret"`),
			);
			expect(response.text).toMatch(
				new RegExp(`value="${nextAction}"[^>]*>${label}</button>`),
			);
			expect(response.headers["cache-control"]).toContain("no-store");
			expect(response.text).not.toContain("<script");
		}
	});

	it("shows only the requested registration password field", async () => {
		const response = await request(createApp())
			.post("/register")
			.set("Host", "example.test")
			.set("Origin", "http://example.test")
			.type("form")
			.send({
				_csrf: anonymousCsrfToken,
				"first-name": "Pat",
				"last-name": "Example",
				email: "person@example.test",
				password: "secret",
				"confirm-password": "secret-confirm",
				passwordVisibility: "show-confirm-password",
			})
			.expect(200);

		expect(response.headers["cache-control"]).toContain("no-store");
		expect(response.text).toMatch(
			/type="password"[^>]*name="password"[^>]*value="secret"/,
		);
		expect(response.text).toMatch(
			/type="text"[^>]*name="confirm-password"[^>]*value="secret-confirm"/,
		);
		expect(response.text).toContain('value="hide-confirm-password"');
		expect(response.text).not.toContain("<script");
	});
});
