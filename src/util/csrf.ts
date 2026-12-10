import crypto from "crypto";
import type { Request, Response } from "express";
const CSRF_SECRET = process.env.CSRF_SECRET;

if (!CSRF_SECRET) {
    throw new Error("CSRF_SECRET is not defined");
}

export function generateToken(jwt: string): string {
    const timestamp = Date.now();
    return btoa(timestamp + "." + crypto.createHmac("sha256", CSRF_SECRET!).update(jwt + timestamp).digest("hex"));
}

export function verify(jwt: string, token: string): boolean {
    let decoded: string;
    try {
        decoded = atob(token);
    } catch {
        return false;
    }

    const separator = decoded.indexOf(".");
    if (separator <= 0 || separator !== decoded.lastIndexOf(".")) {
        return false;
    }

    const timestamp = decoded.slice(0, separator);
    const hash = decoded.slice(separator + 1);
    if (!/^\d+$/.test(timestamp) || !/^[a-f0-9]{64}$/.test(hash)) {
        return false;
    }

    const issuedAt = Number(timestamp);
    if (!Number.isSafeInteger(issuedAt)) {
        return false;
    }

    const now = Date.now();
    if (issuedAt > now + 1000 * 60 || now - issuedAt > 1000 * 60 * 60) {
        return false;
    }

    const expected = crypto.createHmac("sha256", CSRF_SECRET!).update(jwt + timestamp).digest();
    const actual = Buffer.from(hash, "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(expected, actual);
}

export function protectCSRF(handler: (req: Request, res: Response) => any): (req: Request, res: Response) => any {
    return (req: Request, res: Response) => {
        const origin = req.get("Origin");
        const referer = req.get("Referer");
        const requestUrl = `${req.protocol}://${req.get("host")}`;
        const source = origin || referer;
        if (source) {
            try {
                const sourceHost = new URL(source).host;
                const host = new URL(requestUrl).host;
                const stripeFrontendOrigin = process.env.STRIPE_FRONTEND_ORIGIN;
                const isAllowedStripeOrigin =
                    req.originalUrl.startsWith("/checkout") &&
                    !!stripeFrontendOrigin &&
                    sourceHost === new URL(stripeFrontendOrigin).host;
                if (sourceHost !== host && !isAllowedStripeOrigin) {
                    return res.sendStatus(403);
                }
            } catch {
                return res.sendStatus(403);
            }
        }

        const submittedToken = req.body?._csrf;
        if (typeof submittedToken !== "string" ||
            !verify(req.cookies.JWT_TOKEN || "anonymous", submittedToken)) {
            return res.sendStatus(403);
        }
        return handler(req, res);
    };
};
