import "dotenv/config";
import express, { type Express } from "express";
import nunjucks from "nunjucks";
import { healthController } from "./controllers/health";
import basketController from "./controllers/basket";
import registerController from "./controllers/register";
import productReviewsController, { productController, productsController } from "./controllers/products";
import { confirmationController } from "./controllers/confirmation";
import cookieParser from "cookie-parser";
import checkoutController from "./controllers/checkout";
import loginController from "./controllers/login";
import { logoutController } from "./controllers/logout";
import { accountController } from "./controllers/account";
import adminController from "./controllers/admin";
import bodyParser from "body-parser";
import User from "./schemas/user.schema";
import { passwordResetController } from "./controllers/passwordReset";
import { generateToken } from "./util/csrf";
import { randomBytes } from "crypto";
import { rateLimit } from "express-rate-limit";

export function createApp(): Express {
	const app = express();

	app.disable("x-powered-by");

	if (process.env.TRUST_AZURE_INGRESS === "true") {
		app.set("trust proxy", 1);
	}

	if (!process.env.ISTEST) {
		app.use(rateLimit({
			windowMs: 15 * 60 * 1000,
			limit: 500,
			standardHeaders: true,
			ipv6Subnet: 56
		}));
	}

	app.use((_req, res, next) => {
		res.setHeader("Referrer-Policy", "same-origin");
		res.setHeader("X-Frame-Options", "DENY");
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.setHeader("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
		next();
	});

	app.get("/health", healthController);
	app.use(cookieParser());
	app.use(bodyParser.urlencoded({ extended: true }));
	app.use(async (req, res, next) => {
		if (req.cookies.JWT_TOKEN) {
			const token = req.cookies.JWT_TOKEN;
			const me = await fetch(`${process.env.API_ADDRESS}/me`, {
				headers: {
					Authorization: `Bearer ${token}`
				}
			});
			if (me.status === 200) {
				const meData = User.parse(await me.json());
				res.locals.me = meData;
			} else {
				if (me.status === 401 || me.status === 403) {
					res.clearCookie("JWT_TOKEN");
					req.cookies.JWT_TOKEN = undefined;
				}
			}
		}
		res.locals.csrfToken = generateToken(req.cookies.JWT_TOKEN || "anonymous");
		next();
	});

	app.use((_req, res, next) => {
		res.locals.nonce = randomBytes(16).toString("base64");
		res.setHeader(`Content-Security-Policy`, `script-src 'nonce-${res.locals.nonce}'; object-src 'none'; base-uri 'none'; style-src 'self'`);
		next();
	});

	const env = nunjucks.configure("views", {
		autoescape: true,
		express: app,
		noCache: true,
	});

	env.addFilter('pounds', function (num, length) {
		return num.toFixed(length || 2);
	});

	const asyncHandler = (fn: (req: express.Request, res: express.Response) => Promise<any>) =>
		(req: express.Request, res: express.Response, next: express.NextFunction) => Promise.resolve(fn(req, res)).catch(next);

	app.use("/login", loginController);
	app.use("/register", registerController);
	app.get("/password-reset", passwordResetController);

	app.use("/checkout", checkoutController);

	app.get("/", asyncHandler(productsController));
	app.get("/products", asyncHandler(productsController));
	app.get("/products/:id", asyncHandler(productController));
	app.use("/products", productReviewsController);

	app.get("/confirmation", confirmationController);
	app.use("/basket", basketController);

	app.use(express.static("public"));
	app.get("/account", accountController);
	app.use("/admin", adminController);
	app.post("/logout", logoutController);

	app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
		console.error("Unhandled error:", err);
		res.status(500).render("error.njk", { error: err.message });
	});

	return app;

}
