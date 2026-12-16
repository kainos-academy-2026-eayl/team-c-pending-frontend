import { isIP } from "node:net";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import User from "../src/schemas/user.schema";
import { generateToken } from "../src/util/csrf";
import { createGoogleOAuthState } from "../src/util/googleOAuthState";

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
				await request(app)
					.get("/health")
					.set("X-Forwarded-For", "203.0.113.1")
					.expect(200);
			}

			await request(app)
				.get("/health")
				.set("X-Forwarded-For", "203.0.113.1")
				.expect(429);
			await request(app)
				.get("/health")
				.set("X-Forwarded-For", "203.0.113.2")
				.expect(200);
			await request(app)
				.get("/health")
				.set("X-Forwarded-For", "198.51.100.1, 203.0.113.1")
				.expect(429);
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
		const backendFetch = vi
			.spyOn(globalThis, "fetch")
			.mockRejectedValue(new Error("Backend unavailable"));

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
	it.each(["get", "post"] as const)(
		"returns 404 for an unknown %s route",
		async (method) => {
			await request(createApp())
			[method]("/unknown")
				.set("Host", "localhost")
				.set("Origin", "http://localhost")
				.expect(404);
		},
	);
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

describe("Login", () => {
	beforeEach(() => {
		vi.stubEnv("API_ADDRESS", "http://api.example");
		vi.stubEnv("TRUST_AZURE_INGRESS", "");
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
	});

	it("sends the client IP and uses the returned token to establish a session", async () => {
		const backendFetch = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				Response.json({ success: true, token: "test-token" }),
			)
			.mockResolvedValueOnce(
				Response.json({
					firstName: "Ada",
					lastName: "Lovelace",
					customerId: 1,
					email: "ada@example.com",
					role: "customer",
					basketCount: 0,
				}),
			);

		const response = await request(createApp())
			.post("/login")
			.set("Host", "localhost")
			.set("Origin", "http://localhost")
			.set("X-Forwarded-For", "203.0.113.1")
			.type("form")
			.send({
				_csrf: anonymousCsrfToken,
				email: "ada@example.com",
				password: "password",
			})
			.expect(302);

		const loginCall = backendFetch.mock.calls[0];
		expect(loginCall).toBeDefined();
		if (!loginCall) {
			throw new Error("Expected login request");
		}
		const [url, options] = loginCall;
		expect(url).toBe("http://api.example/login");
		expect(options?.method).toBe("POST");
		const body = JSON.parse(String(options?.body));
		expect(body).toMatchObject({
			email: "ada@example.com",
			password: "password",
		});
		expect(isIP(body.originalIp)).not.toBe(0);
		expect(body.originalIp).not.toBe("203.0.113.1");
		expect(backendFetch).toHaveBeenNthCalledWith(2, "http://api.example/me", {
			headers: { Authorization: "Bearer test-token" },
		});
		expect(response.headers.location).toBe("/");
		expect(response.headers["set-cookie"]).toEqual(
			expect.arrayContaining([expect.stringContaining("JWT_TOKEN=test-token")]),
		);
	});

	it("uses the ingress-provided client IP rather than earlier forwarded addresses", async () => {
		vi.stubEnv("TRUST_AZURE_INGRESS", "true");
		const backendFetch = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				Response.json(
					{ error: "Incorrect username or password" },
					{ status: 401 },
				),
			);

		await request(createApp())
			.post("/login")
			.set("Host", "localhost")
			.set("Origin", "http://localhost")
			.set("X-Forwarded-For", "203.0.113.1, 198.51.100.2")
			.type("form")
			.send({
				_csrf: anonymousCsrfToken,
				email: "ada@example.com",
				password: "wrong",
			})
			.expect(302);

		const body = JSON.parse(String(backendFetch.mock.calls[0]?.[1]?.body));
		expect(body.originalIp).toBe("198.51.100.2");
	});

	it("displays the backend error for an unsuccessful login", async () => {
		const backendFetch = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				Response.json(
					{ error: "Incorrect username or password" },
					{ status: 401 },
				),
			);

		const response = await request(createApp())
			.post("/login")
			.set("Host", "localhost")
			.set("Origin", "http://localhost")
			.type("form")
			.send({
				_csrf: anonymousCsrfToken,
				email: "ada@example.com",
				password: "wrong",
			})
			.expect(302);

		expect(response.headers.location).toBe(
			"/login?error=Incorrect%20username%20or%20password",
		);
		expect(backendFetch).toHaveBeenCalledTimes(1);
	});
});

describe("Google sign-in", () => {
	beforeEach(() => {
		vi.stubEnv("API_ADDRESS", "http://api.example");
		vi.stubEnv("GOOGLE_CLIENT_ID", "google-client-id");
		vi.stubEnv(
			"GOOGLE_REDIRECT_URI",
			"http://localhost:3001/auth/google/callback",
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
	});

	it("offers Google sign-in and starts an OAuth flow with state, nonce and PKCE", async () => {
		const app = createApp();
		const login = await request(app).get("/login").expect(200);
		const register = await request(app).get("/register").expect(200);
		expect(login.text).toContain('href="/auth/google"');
		expect(register.text).toContain('href="/auth/google"');

		const response = await request(app).get("/auth/google").expect(302);
		const authorizationUrl = new URL(response.headers.location);
		expect(authorizationUrl.origin).toBe("https://accounts.google.com");
		expect(authorizationUrl.searchParams.get("client_id")).toBe(
			"google-client-id",
		);
		expect(authorizationUrl.searchParams.get("state")).toMatch(/^[\w-]{43}$/);
		expect(authorizationUrl.searchParams.get("nonce")).toMatch(/^[\w-]{43}$/);
		expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe(
			"S256",
		);
		expect(response.headers["set-cookie"]).toEqual(
			expect.arrayContaining([
				expect.stringContaining("GOOGLE_OAUTH_STATE="),
				expect.stringContaining("HttpOnly"),
				expect.stringContaining("SameSite=Lax"),
			]),
		);
	});

	it("rejects a callback whose state does not match the signed cookie", async () => {
		const backendFetch = vi.spyOn(globalThis, "fetch");
		const start = await request(createApp()).get("/auth/google").expect(302);
		const cookieHeader = start.headers["set-cookie"]?.find((value: string) =>
			value.startsWith("GOOGLE_OAUTH_STATE="),
		);
		if (!cookieHeader) {
			throw new Error("Expected Google OAuth state cookie");
		}
		const cookie = cookieHeader.split(";")[0];
		if (!cookie) {
			throw new Error("Google OAuth state cookie is empty");
		}

		const callback = await request(createApp())
			.get("/auth/google/callback?code=authorization-code&state=wrong-state")
			.set("Cookie", cookie)
			.expect(302);

		expect(callback.headers.location).toContain("/login?error=");
		expect(backendFetch).not.toHaveBeenCalled();
	});

	it("shows a clear message when the user cancels Google authorization", async () => {
		const backendFetch = vi.spyOn(globalThis, "fetch");
		const start = await request(createApp()).get("/auth/google").expect(302);
		const authorizationUrl = new URL(start.headers.location);
		const cookieHeader = start.headers["set-cookie"]?.find((value: string) =>
			value.startsWith("GOOGLE_OAUTH_STATE="),
		);
		if (!cookieHeader) {
			throw new Error("Expected Google OAuth state cookie");
		}
		const cookie = cookieHeader.split(";")[0];
		if (!cookie) {
			throw new Error("Google OAuth state cookie is empty");
		}

		const callback = await request(createApp())
			.get(
				`/auth/google/callback?error=access_denied&state=${authorizationUrl.searchParams.get("state")}`,
			)
			.set("Cookie", cookie)
			.expect(302);

		expect(callback.headers.location).toContain(
			"Google%20sign-in%20was%20cancelled",
		);
		expect(backendFetch).not.toHaveBeenCalled();
	});

	it.each([
		["customer", "/"],
		["admin", "/admin"],
	])(
		"establishes a %s session through a same-site navigation",
		async (role, destination) => {
			const backendFetch = vi
				.spyOn(globalThis, "fetch")
				.mockResolvedValueOnce(
					Response.json({ success: true, token: "website-token" }),
				)
				.mockResolvedValueOnce(
					Response.json({
						firstName: "Ada",
						lastName: "Lovelace",
						customerId: 1,
						email: "ada@example.com",
						role,
						basketCount: 0,
					}),
				);
			const start = await request(createApp()).get("/auth/google").expect(302);
			const authorizationUrl = new URL(start.headers.location);
			const cookieHeader = start.headers["set-cookie"]?.find((value: string) =>
				value.startsWith("GOOGLE_OAUTH_STATE="),
			);
			if (!cookieHeader) {
				throw new Error("Expected Google OAuth state cookie");
			}
			const cookie = cookieHeader.split(";")[0];
			if (!cookie) {
				throw new Error("Google OAuth state cookie is empty");
			}

			const callback = await request(createApp())
				.get(
					`/auth/google/callback?code=authorization-code&state=${authorizationUrl.searchParams.get("state")}`,
				)
				.set("Cookie", cookie)
				.expect(200);

			expect(callback.text).toContain(`href="${destination}"`);
			expect(callback.text).toMatch(
				/<script nonce="[^"]+" src="\/google-return\.js" defer><\/script>/,
			);
			expect(callback.headers["cache-control"]).toBe("no-store");
			expect(callback.headers["set-cookie"]).toEqual(
				expect.arrayContaining([
					expect.stringContaining("JWT_TOKEN=website-token"),
					expect.stringContaining("SameSite=Strict"),
				]),
			);
			expect(backendFetch).toHaveBeenNthCalledWith(
				1,
				"http://api.example/auth/google",
				expect.objectContaining({
					method: "POST",
					body: expect.stringContaining('"code":"authorization-code"'),
				}),
			);
			expect(backendFetch).toHaveBeenNthCalledWith(2, "http://api.example/me", {
				headers: { Authorization: "Bearer website-token" },
			});
		},
	);

	it("reauthenticates a password account before linking its Google identity", async () => {
		const user = {
			firstName: "Ada",
			lastName: "Lace",
			customerId: 7,
			email: "ada@example.com",
			role: "customer",
			basketCount: 0,
		};
		const backendFetch = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(Response.json(user))
			.mockResolvedValueOnce(
				Response.json({ success: true, token: "reauthenticated-token" }),
			)
			.mockResolvedValueOnce(Response.json({ success: true }));

		const start = await request(createApp())
			.post("/auth/google/link")
			.set("Host", "localhost")
			.set("Origin", "http://localhost")
			.set("Cookie", "JWT_TOKEN=existing-token")
			.type("form")
			.send({
				_csrf: generateToken("existing-token"),
				password: "correct-password",
			})
			.expect(302);
		const authorizationUrl = new URL(start.headers.location);
		const stateCookie = start.headers["set-cookie"]?.find((value: string) =>
			value.startsWith("GOOGLE_OAUTH_STATE="),
		);
		if (!stateCookie) {
			throw new Error("Expected Google OAuth state cookie");
		}
		const cookie = stateCookie.split(";")[0];
		if (!cookie) {
			throw new Error("Google OAuth state cookie is empty");
		}
		expect(backendFetch).toHaveBeenNthCalledWith(
			2,
			"http://api.example/login",
			expect.objectContaining({
				method: "POST",
				body: expect.stringContaining('"password":"correct-password"'),
			}),
		);

		const callback = await request(createApp())
			.get(
				`/auth/google/callback?code=link-code&state=${authorizationUrl.searchParams.get("state")}`,
			)
			.set("Cookie", cookie)
			.expect(200);

		expect(callback.text).toContain('href="/account?google=linked"');
		expect(callback.headers["cache-control"]).toBe("no-store");
		expect(callback.headers["set-cookie"]).toEqual(
			expect.arrayContaining([
				expect.stringContaining("JWT_TOKEN=reauthenticated-token"),
			]),
		);
		expect(backendFetch).toHaveBeenNthCalledWith(
			3,
			"http://api.example/auth/google/link",
			expect.objectContaining({
				headers: expect.objectContaining({
					Authorization: "Bearer reauthenticated-token",
				}),
			}),
		);
	});

	it.each([
		["error=access_denied", "Google sign-in was cancelled."],
		["", "Google sign-in could not be completed. Please try again."],
		["code=link-code", 'Google account is already linked & "unavailable".'],
	])(
		"preserves link feedback through a same-site navigation for %s",
		async (query, message) => {
			const { value, cookie } = createGoogleOAuthState("link", "reauth-token");
			const backendFetch = vi
				.spyOn(globalThis, "fetch")
				.mockResolvedValue(Response.json({ error: message }, { status: 409 }));
			const callback = await request(createApp())
				.get(`/auth/google/callback?state=${value.state}&${query}`)
				.set("Cookie", `GOOGLE_OAUTH_STATE=${cookie}`)
				.expect(200);

			expect(callback.text).toContain(
				`href="/account?error=${encodeURIComponent(message)}"`,
			);
			expect(callback.text).toMatch(
				/<script nonce="[^"]+" src="\/google-return\.js" defer><\/script>/,
			);
			expect(callback.headers["cache-control"]).toBe("no-store");
			expect(backendFetch).toHaveBeenCalledTimes(
				query.startsWith("code=") ? 1 : 0,
			);
		},
	);

	it("does not offer or start Google sign-in without frontend configuration", async () => {
		vi.stubEnv("GOOGLE_CLIENT_ID", "");
		vi.stubEnv("GOOGLE_REDIRECT_URI", "");
		const login = await request(createApp()).get("/login").expect(200);
		expect(login.text).not.toContain('href="/auth/google"');
		await request(createApp()).get("/auth/google").expect(503);
	});
});

describe("Password visibility without client-side JavaScript", () => {
	it("shows and hides the login password using the rendered button actions", async () => {
		const app = createApp();
		const initial = await request(app).get("/login").expect(200);
		expect(initial.text).toContain('value="show"');
		expect(initial.text).toMatch(
			/<form method="POST" action="\/login"[\s\S]*?<button type="submit" hidden aria-hidden="true" tabindex="-1"><\/button>/,
		);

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
				new RegExp(
					`type="${inputType}"[^>]*name="password"[^>]*value="secret"`,
				),
			);
			expect(response.text).toMatch(
				new RegExp(
					`value="${nextAction}"[^>]*aria-pressed="${pressed}">${label}</button>`,
				),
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
				new RegExp(
					`type="${inputType}"[^>]*name="password"[^>]*value="secret"`,
				),
			);
			expect(response.text).toMatch(
				new RegExp(`value="${nextAction}"[^>]*>${label}</button>`),
			);
			expect(response.headers["cache-control"]).toContain("no-store");
			expect(response.text).toContain('src="/register.js"');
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
		expect(response.text).toContain('src="/register.js"');
	});
});

describe("Registration validation", () => {
	beforeEach(() => vi.stubEnv("API_ADDRESS", "http://api.example"));
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
	});

	it("orders the password fields before their controls and defaults Enter to registration", async () => {
		const response = await request(createApp()).get("/register").expect(200);
		const html = response.text;
		expect(html.indexOf('name="password"')).toBeLessThan(
			html.indexOf('name="confirm-password"'),
		);
		expect(html.indexOf('name="confirm-password"')).toBeLessThan(
			html.indexOf('data-test-id="show-password"'),
		);
		expect(html.indexOf('data-test-id="show-password"')).toBeLessThan(
			html.indexOf('data-test-id="show-confirm-password"'),
		);
		expect(html).toMatch(
			/<form method="POST" action="\/register"[\s\S]*?<button type="submit" hidden aria-hidden="true" tabindex="-1"><\/button>/,
		);
	});

	it("keeps the byte limit even though it is not shown in the checklist", async () => {
		const app = createApp();
		const form = await request(app).get("/register").expect(200);
		expect(form.text).not.toContain("No more than 72 UTF-8 bytes");
		const password = `Example1!${"a".repeat(64)}`;
		const response = await request(app)
			.post("/register")
			.type("form")
			.send({
				_csrf: anonymousCsrfToken,
				"first-name": "Pat",
				"last-name": "Example",
				email: "person@example.test",
				password,
				"confirm-password": password,
			})
			.expect(400);
		expect(response.text).toContain("Password must be at most 72 UTF-8 bytes");
	});

	it("shows all validation errors together without creating an account", async () => {
		const backendFetch = vi.spyOn(globalThis, "fetch");
		const response = await request(createApp())
			.post("/register")
			.type("form")
			.send({
				_csrf: anonymousCsrfToken,
				"first-name": "Pat",
				"last-name": "Example",
				email: "invalid",
				password: "short",
				"confirm-password": "different",
			})
			.expect(400);

		expect(response.text).toContain("Enter a valid email address");
		expect(response.text).toContain("Password must be at least 8 characters");
		expect(response.text).toContain(
			"Password must include an uppercase letter",
		);
		expect(response.text).toContain("Passwords do not match");
		expect(response.text).not.toContain('value="short"');
		expect(backendFetch).not.toHaveBeenCalled();
	});

	it("does not proxy an email availability lookup", async () => {
		const backendFetch = vi.spyOn(globalThis, "fetch");
		await request(createApp())
			.post("/register/email")
			.type("form")
			.send({ email: "person@example.test", _csrf: anonymousCsrfToken })
			.expect(404);
		expect(backendFetch).not.toHaveBeenCalled();
	});

	it("redirects to sign-in without issuing a session for a neutral response", async () => {
		const backendFetch = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				Response.json(
					{ message: "If registration can be completed, you can sign in." },
					{ status: 202 },
				),
			);
		const response = await request(createApp())
			.post("/register")
			.type("form")
			.send({
				_csrf: anonymousCsrfToken,
				"first-name": "Pat",
				"last-name": "Example",
				email: "person@example.test",
				password: "Example1!",
				"confirm-password": "Example1!",
			})
			.expect(302);
		expect(response.headers.location).toBe("/login?registration=submitted");
		expect(response.headers["set-cookie"]).toBeUndefined();
		expect(backendFetch).toHaveBeenCalledOnce();
		expect(backendFetch.mock.calls[0]?.[0]).toBe("http://api.example/register");
		const login = await request(createApp())
			.get(response.headers.location)
			.expect(200);
		expect(login.text).toContain(
			"If registration can be completed, you can sign in.",
		);
	});

	it.each([
		{ status: 201, body: { accessToken: "legacy-token" } },
		{
			status: 409,
			body: { error: "An account with this email already exists" },
		},
	])(
		"handles a legacy backend $status response without creating a session",
		async ({ status, body }) => {
			vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
				Response.json(body, { status }),
			);
			const response = await request(createApp())
				.post("/register")
				.type("form")
				.send({
					_csrf: anonymousCsrfToken,
					"first-name": "Pat",
					"last-name": "Example",
					email: "person@example.test",
					password: "Example1!",
					"confirm-password": "Example1!",
				})
				.expect(302);
			expect(response.headers.location).toBe("/login?registration=submitted");
			expect(response.headers["set-cookie"]).toBeUndefined();
			expect(response.headers["cache-control"]).toContain("no-store");
		},
	);

	it("does not treat an unrelated legacy conflict as a successful registration", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
			Response.json({ error: "Another conflict occurred" }, { status: 409 }),
		);
		vi.spyOn(console, "error").mockImplementation(() => { });
		const response = await request(createApp())
			.post("/register")
			.type("form")
			.send({
				_csrf: anonymousCsrfToken,
				"first-name": "Pat",
				"last-name": "Example",
				email: "person@example.test",
				password: "Example1!",
				"confirm-password": "Example1!",
			})
			.expect(502);
		expect(response.text).not.toContain("Another conflict occurred");
	});
});
