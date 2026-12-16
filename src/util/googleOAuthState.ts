import { randomBytes, timingSafeEqual } from "node:crypto";
import { generateToken, verify } from "./csrf";

export type GoogleOAuthState = {
	state: string;
	codeVerifier: string;
	nonce: string;
	mode: "sign-in" | "link";
	reauthToken?: string;
};

export function createGoogleOAuthState(): {
	value: GoogleOAuthState;
	cookie: string;
};
export function createGoogleOAuthState(
	mode: "sign-in" | "link",
	reauthToken?: string,
): { value: GoogleOAuthState; cookie: string };
export function createGoogleOAuthState(
	mode: "sign-in" | "link" = "sign-in",
	reauthToken?: string,
): { value: GoogleOAuthState; cookie: string } {
	const value = {
		state: randomBytes(32).toString("base64url"),
		codeVerifier: randomBytes(32).toString("base64url"),
		nonce: randomBytes(32).toString("base64url"),
		mode,
		...(reauthToken ? { reauthToken } : {}),
	};
	const payload = JSON.stringify(value);
	const signature = generateToken(payload);

	return {
		value,
		cookie: `${Buffer.from(payload).toString("base64url")}.${Buffer.from(signature).toString("base64url")}`,
	};
}

export function verifyGoogleOAuthState(
	cookie: string | undefined,
	state: string,
): Pick<
	GoogleOAuthState,
	"codeVerifier" | "nonce" | "mode" | "reauthToken"
> | null {
	if (!cookie) {
		return null;
	}

	const [encodedPayload, encodedSignature, ...extra] = cookie.split(".");
	if (!encodedPayload || !encodedSignature || extra.length > 0) {
		return null;
	}

	const payload = Buffer.from(encodedPayload, "base64url").toString("utf8");
	const signature = Buffer.from(encodedSignature, "base64url").toString("utf8");
	if (!verify(payload, signature)) {
		return null;
	}

	let decoded: unknown;
	try {
		decoded = JSON.parse(payload);
	} catch (error) {
		if (error instanceof SyntaxError) {
			return null;
		}
		throw error;
	}

	if (
		typeof decoded !== "object" ||
		decoded === null ||
		!("state" in decoded) ||
		!("codeVerifier" in decoded) ||
		!("nonce" in decoded) ||
		!("mode" in decoded) ||
		typeof decoded.state !== "string" ||
		typeof decoded.codeVerifier !== "string" ||
		typeof decoded.nonce !== "string" ||
		(decoded.mode !== "sign-in" && decoded.mode !== "link") ||
		("reauthToken" in decoded && typeof decoded.reauthToken !== "string") ||
		(decoded.mode === "link" && !("reauthToken" in decoded))
	) {
		return null;
	}

	const reauthToken =
		"reauthToken" in decoded && typeof decoded.reauthToken === "string"
			? decoded.reauthToken
			: undefined;
	const storedState = Buffer.from(decoded.state);
	const receivedState = Buffer.from(state);
	if (
		storedState.length !== receivedState.length ||
		!timingSafeEqual(storedState, receivedState)
	) {
		return null;
	}

	return {
		codeVerifier: decoded.codeVerifier,
		nonce: decoded.nonce,
		mode: decoded.mode,
		...(reauthToken ? { reauthToken } : {}),
	};
}
