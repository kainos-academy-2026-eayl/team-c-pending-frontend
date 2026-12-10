import type { Request, Response } from "express";
import { protectCSRF } from "../util/csrf";

export const logoutController = protectCSRF((_req: Request, res: Response) => {
    res.clearCookie("JWT_TOKEN");
    res.redirect("/login");
});
