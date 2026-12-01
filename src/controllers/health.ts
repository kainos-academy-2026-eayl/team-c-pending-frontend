import type { Request, Response } from "express";

export const healthController = (_req: Request, res: Response) => {
    res.set("Cache-Control", "no-store").status(200).json({ status: "up" });
};