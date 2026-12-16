import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import { Router } from "express";
import z from "zod";
import ErrorResponse from "../schemas/error.schema";
import User from "../schemas/user.schema";
import { protectCSRF } from "../util/csrf";
import {
	createGoogleOAuthState,
	verifyGoogleOAuthState,
} from "../util/googleOAuthState";

const router = Router();
const stateCookieName = "GOOGLE_OAUTH_STATE";
const stateCookiePath = "/auth/google/callback";
const stateCookieMaxAge = 10 * 60 * 1000;

const apiAuthResponse = z.object({
	success: z.literal(true),
	token: z.string(),
});
const apiLinkResponse = z.object({ success: z.literal(true) });

type GoogleOAuthConfig = { clientId: string; redirectUri: string };

function googleOAuthConfig(): GoogleOAuthConfig | undefined {
	const clientId = process.env.GOOGLE_CLIENT_ID;
	const redirectUri = process.env.GOOGLE_REDIRECT_URI;
	if (!clientId || !redirectUri || !URL.canParse(redirectUri)) {
		return undefined;
	}

	const parsedUri = new URL(redirectUri);
	const isLocalHttp =
		process.env.NODE_ENV !== "production" &&
		parsedUri.protocol === "http:" &&
		["localhost", "127.0.0.1"].includes(parsedUri.hostname);
	if (
		(parsedUri.protocol !== "https:" && !isLocalHttp) ||
		parsedUri.username ||
		parsedUri.password ||
		parsedUri.pathname !== stateCookiePath ||
		parsedUri.search ||
		parsedUri.hash
	) {
		return undefined;
	}

	return { clientId, redirectUri };
}

function startGoogleOAuth(
	res: Response,
	config: GoogleOAuthConfig,
	mode: "sign-in" | "link",
	reauthToken?: string,
) {
	const { value, cookie } = createGoogleOAuthState(mode, reauthToken);
	const challenge = createHash("sha256")
		.update(value.codeVerifier)
		.digest("base64url");
	const authorizationUrl = new URL(
		"https://accounts.google.com/o/oauth2/v2/auth",
	);
	authorizationUrl.search = new URLSearchParams({
		client_id: config.clientId,
		redirect_uri: config.redirectUri,
		response_type: "code",
		scope: "openid email profile",
		state: value.state,
		nonce: value.nonce,
		code_challenge: challenge,
		code_challenge_method: "S256",
	}).toString();

	res.cookie(stateCookieName, cookie, {
		httpOnly: true,
		secure: process.env.NODE_ENV === "production",
		sameSite: "lax",
		path: stateCookiePath,
		maxAge: stateCookieMaxAge,
	});
	res.set("Cache-Control", "no-store");
	return res.redirect(authorizationUrl.toString());
}

function signInError(res: Response, message: string) {
	return res.redirect(`/login?error=${encodeURIComponent(message)}`);
}

function flowError(res: Response, message: string, isLinkFlow: boolean) {
	const destination = isLinkFlow ? "/account" : "/login";
	const returnUrl = `${destination}?error=${encodeURIComponent(message)}`;
	return isLinkFlow
		? res.render("google-return.njk", { returnUrl })
		: res.redirect(returnUrl);
}

router.get("/", (_req: Request, res: Response) => {
	const config = googleOAuthConfig();
	if (!config) {
		return res.status(503).send("Google sign-in is not configured");
	}

	return startGoogleOAuth(res, config, "sign-in");
});

router.post(
	"/link",
	protectCSRF(async (req: Request, res: Response) => {
		const config = googleOAuthConfig();
		const user = res.locals.me;
		if (!config) {
			return res.status(503).send("Google sign-in is not configured");
		}
		if (!user || !req.cookies.JWT_TOKEN) {
			return signInError(res, "Sign in before linking your Google account.");
		}
		if (!req.ip) {
			return res.status(500).send("Unable to determine client IP");
		}
		if (typeof req.body.password !== "string" || !req.body.password) {
			return res.redirect(
				`/account?error=${encodeURIComponent("Confirm your password to link Google.")}`,
			);
		}
		if (!process.env.API_ADDRESS) {
			return res
				.status(503)
				.send("Google sign-in is currently unavailable. Please try again.");
		}

		const response = await fetch(`${process.env.API_ADDRESS}/login`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				email: user.email,
				password: req.body.password,
				originalIp: req.ip,
			}),
			signal: AbortSignal.timeout(10_000),
		});
		if (response.status === 401) {
			const data = ErrorResponse.parse(await response.json());
			return res.redirect(`/account?error=${encodeURIComponent(data.error)}`);
		}
		if (!response.ok) {
			console.error(
				"Google account-link reauthentication failed with status:",
				response.status,
			);
			return res
				.status(502)
				.send("Google linking is currently unavailable. Please try again.");
		}

		const data = apiAuthResponse.parse(await response.json());
		return startGoogleOAuth(res, config, "link", data.token);
	}),
);

router.get("/callback", async (req: Request, res: Response) => {
	res.set("Cache-Control", "no-store");
	const state = typeof req.query.state === "string" ? req.query.state : "";
	const oauthState = verifyGoogleOAuthState(
		req.cookies[stateCookieName],
		state,
	);
	res.clearCookie(stateCookieName, {
		path: stateCookiePath,
		secure: process.env.NODE_ENV === "production",
		sameSite: "lax",
	});

	if (!oauthState) {
		return signInError(
			res,
			"Google sign-in could not be verified. Please try again.",
		);
	}
	const isLinkFlow = oauthState.mode === "link";

	if (req.query.error === "access_denied") {
		return flowError(res, "Google sign-in was cancelled.", isLinkFlow);
	}

	const code = typeof req.query.code === "string" ? req.query.code : "";
	if (!code || !process.env.API_ADDRESS) {
		return flowError(
			res,
			"Google sign-in could not be completed. Please try again.",
			isLinkFlow,
		);
	}

	if (isLinkFlow && !oauthState.reauthToken) {
		return flowError(res, "Sign in again before linking Google.", isLinkFlow);
	}

	const response = await fetch(
		`${process.env.API_ADDRESS}/auth/google${isLinkFlow ? "/link" : ""}`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				...(isLinkFlow
					? { Authorization: `Bearer ${oauthState.reauthToken}` }
					: {}),
			},
			body: JSON.stringify({
				code,
				codeVerifier: oauthState.codeVerifier,
				nonce: oauthState.nonce,
			}),
			signal: AbortSignal.timeout(10_000),
		},
	);

	if (response.status === 401 || response.status === 409) {
		const data = ErrorResponse.parse(await response.json());
		return flowError(res, data.error, isLinkFlow);
	}
	if (!response.ok) {
		console.error(
			"Google sign-in backend returned an unexpected status:",
			response.status,
		);
		return res
			.status(502)
			.send("Google sign-in is currently unavailable. Please try again.");
	}

	if (isLinkFlow) {
		apiLinkResponse.parse(await response.json());
		res.cookie("JWT_TOKEN", oauthState.reauthToken, {
			httpOnly: true,
			sameSite: "strict",
			secure: process.env.NODE_ENV === "production",
		});
		return res.render("google-return.njk", {
			returnUrl: "/account?google=linked",
		});
	}

	const data = apiAuthResponse.parse(await response.json());
	const userResponse = await fetch(`${process.env.API_ADDRESS}/me`, {
		headers: { Authorization: `Bearer ${data.token}` },
	});
	if (!userResponse.ok) {
		return signInError(
			res,
			"Google sign-in could not be completed. Please try again.",
		);
	}

	const user = User.parse(await userResponse.json());
	res.cookie("JWT_TOKEN", data.token, {
		httpOnly: true,
		sameSite: "strict",
		secure: process.env.NODE_ENV === "production",
	});
	return res.render("google-return.njk", {
		returnUrl: user.role === "admin" ? "/admin" : "/",
	});
});

export default router;
