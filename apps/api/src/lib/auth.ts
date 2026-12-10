import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { config } from "../config.js";
import { pool } from "../db/pool.js";

export const SESSION_COOKIE = "session";
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { userId?: string } }
}

export function setSession(res: Response, userId: string) {
  const token = jwt.sign({ sub: userId }, config.JWT_SECRET, { expiresIn: "7d", algorithm: "HS256" });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.NODE_ENV === "production",
    maxAge: MAX_AGE_MS,
    path: "/",
  });
}

export function clearSession(res: Response) {
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

/** Every data route goes through this. The user id comes only from the signed cookie. */
export async function requireUser(req: Request, res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return res.status(401).json({ error: "Not signed in" });
  try {
    const payload = jwt.verify(token, config.JWT_SECRET, { algorithms: ["HS256"] }) as { sub: string };
    const { rowCount } = await pool.query("SELECT 1 FROM users WHERE id = $1", [payload.sub]);
    if (!rowCount) { clearSession(res); return res.status(401).json({ error: "Not signed in" }); }
    req.userId = payload.sub;
    next();
  } catch {
    clearSession(res);
    return res.status(401).json({ error: "Not signed in" });
  }
}

export const userId = (req: Request) => {
  if (!req.userId) throw new Error("requireUser middleware missing");
  return req.userId;
};
