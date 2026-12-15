import type { Request, Response } from "express";
import { Router } from "express";
import z from "zod";
import ValidationError from "../schemas/validation-error.schema";
import { protectCSRF } from "../util/csrf";

const router = Router();

const emailSchema = z.email("Enter a valid email address");
const registrationSchema = z.object({
	firstName: z
		.string()
		.trim()
		.min(1, "Enter your name")
		.max(30, "Name must be at most 30 characters"),
	lastName: z
		.string()
		.trim()
		.min(1, "Enter your surname")
		.max(40, "Surname must be at most 40 characters"),
	email: emailSchema,
	password: z
		.string()
		.min(8, "Password must be at least 8 characters")
		.regex(/[A-Z]/, "Password must include an uppercase letter")
		.regex(/[a-z]/, "Password must include a lowercase letter")
		.regex(/[0-9]/, "Password must include a number")
		.regex(/[^A-Za-z0-9]/, "Password must include a special character")
		.refine(
			(value) => Buffer.byteLength(value, "utf8") <= 72,
			"Password must be at most 72 UTF-8 bytes",
		),
});
const registrationResult = z.object({
	message: z.literal("If registration can be completed, you can sign in."),
});
const legacyRegistrationResult = z.object({ accessToken: z.string() });
const legacyDuplicateResult = z.object({
	error: z.literal("An account with this email already exists"),
});

router.get("/", (req: Request, res: Response) => {
	const error = req.query.error as string | undefined;
	res.render("register.njk", { error });
});

router.post(
	"/",
	protectCSRF(async (req: Request, res: Response) => {
		const {
			email,
			password,
			"first-name": firstName,
			"last-name": lastName,
			"confirm-password": confirmPassword,
			passwordVisibility,
		} = req.body;

		if (
			passwordVisibility === "show-password" ||
			passwordVisibility === "hide-password" ||
			passwordVisibility === "show-confirm-password" ||
			passwordVisibility === "hide-confirm-password"
		) {
			res.set("Cache-Control", "no-store");
			return res.render("register.njk", {
				email: typeof email === "string" ? email : "",
				firstName: typeof firstName === "string" ? firstName : "",
				lastName: typeof lastName === "string" ? lastName : "",
				password: typeof password === "string" ? password : "",
				confirmPassword:
					typeof confirmPassword === "string" ? confirmPassword : "",
				visiblePasswordField: passwordVisibility.startsWith("show-")
					? passwordVisibility.slice("show-".length)
					: null,
			});
		}

		const errors: string[] = [];
		const validation = registrationSchema.safeParse({
			email,
			password,
			firstName,
			lastName,
		});
		if (!validation.success) {
			errors.push(...validation.error.issues.map((issue) => issue.message));
		}
		if (password !== confirmPassword) {
			errors.push("Passwords do not match");
		}
		if (errors.length) {
			res.set("Cache-Control", "no-store");
			return res.status(400).render("register.njk", {
				errors,
				email,
				firstName,
				lastName,
			});
		}
		const response = await fetch(`${process.env.API_ADDRESS}/register`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ email, password, firstName, lastName }),
		});

		if (
			response.status === 409 &&
			legacyDuplicateResult.safeParse(await response.json()).success
		) {
			res.set("Cache-Control", "no-store");
			return res.redirect("/login?registration=submitted");
		}
		if (!response.ok) {
			if (response.status === 400) {
				const data = ValidationError.parse(await response.json());
				res.set("Cache-Control", "no-store");
				return res.status(400).render("register.njk", {
					errors: data.issues.map((issue) => issue.message),
					email,
					firstName,
					lastName,
				});
			}
			console.error(
				"Registration backend returned an unexpected status:",
				response.status,
			);
			return res
				.status(502)
				.send("Registration is currently unavailable. Please try again.");
		}
		if (response.status === 202) {
			registrationResult.parse(await response.json());
		} else if (response.status === 201) {
			legacyRegistrationResult.parse(await response.json());
		} else {
			console.error(
				"Registration backend returned an unexpected status:",
				response.status,
			);
			return res
				.status(502)
				.send("Registration is currently unavailable. Please try again.");
		}
		res.set("Cache-Control", "no-store");
		res.redirect("/login?registration=submitted");
	}),
);

export default router;
