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
import "dotenv/config";
import User from "./schemas/user.schema";
import { passwordResetController } from "./controllers/passwordReset";
import { generateToken, verify as verifyCsrfToken } from "./util/csrf";

export function createApp(): Express {
	const app = express();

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
				}
			}
		}
		res.locals.csrfToken = generateToken(req.cookies.JWT_TOKEN || "anonymous");
		next();
	});
	app.use((req, res, next) => {
		if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
			return next();
		}
		const mutationPath = /^\/(login|register|logout|checkout|basket)\/?$/i
			.test(req.path)
			|| /^\/products\/[^/]+\/add_review\/?$/i.test(req.path)
			|| /^\/admin\/(?:products\/new|(?:customer|customers)\/[^/]+\/delete|customers\/[^/]+|products\/[^/]+(?:\/visibility)?)\/?$/i
				.test(req.path);
		if (!mutationPath) {
			return next();
		}

		const origin = req.get("Origin");
		const referer = req.get("Referer");
		const requestUrl = `${req.protocol}://${req.get("host")}`;
		const source = origin || referer;
		if (source) {
			try {
				if (new URL(source).origin !== new URL(requestUrl).origin) {
					return res.sendStatus(403);
				}
			} catch {
				return res.sendStatus(403);
			}
		}

		const submittedToken = req.body?._csrf;
		if (typeof submittedToken !== "string" ||
			!verifyCsrfToken(req.cookies.JWT_TOKEN || "anonymous", submittedToken)) {
			return res.sendStatus(403);
		}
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
