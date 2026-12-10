import { Router } from "express";
import bcrypt from "bcryptjs";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool } from "../db/pool.js";
import { clearSession, requireUser, setSession, userId } from "../lib/auth.js";

export const authRouter = Router();
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 12);

const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const creds = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
});

authRouter.post("/signup", limiter, async (req, res) => {
  const parsed = creds.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const { email, password } = parsed.data;
  const hash = await bcrypt.hash(password, 12);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO users (email, password_hash) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING id`,
    [email, hash],
  );
  if (!rows[0]) return res.status(409).json({ error: "An account with this email already exists" });
  setSession(res, rows[0].id);
  res.status(201).json({ user: { id: rows[0].id, email } });
});

authRouter.post("/login", limiter, async (req, res) => {
  const parsed = creds.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid email or password" });
  const { email, password } = parsed.data;
  const { rows } = await pool.query<{ id: string; password_hash: string }>(
    "SELECT id, password_hash FROM users WHERE email = $1", [email],
  );
  // Compare against a dummy hash when the user doesn't exist, so timing doesn't reveal accounts.
  const ok = await bcrypt.compare(password, rows[0]?.password_hash ?? DUMMY_HASH);
  if (!rows[0] || !ok) return res.status(401).json({ error: "Invalid email or password" });
  setSession(res, rows[0].id);
  res.json({ user: { id: rows[0].id, email } });
});

authRouter.post("/logout", (_req, res) => { clearSession(res); res.json({ ok: true }); });

authRouter.get("/me", requireUser, async (req, res) => {
  const { rows } = await pool.query("SELECT id, email FROM users WHERE id = $1", [userId(req)]);
  res.json({ user: rows[0] });
});

/** Delete the account and, through ON DELETE CASCADE, every document, chunk and conversation. */
authRouter.delete("/me", requireUser, async (req, res) => {
  await pool.query("DELETE FROM users WHERE id = $1", [userId(req)]);
  clearSession(res);
  res.json({ ok: true });
});
