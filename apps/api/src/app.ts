import express, { type ErrorRequestHandler } from "express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import multer from "multer";
import { config } from "./config.js";
import { authRouter } from "./routes/auth.js";
import { chatRouter } from "./routes/chat.js";
import { documentsRouter } from "./routes/documents.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  // The web app proxies /api to this server, so requests are same-origin and need no CORS.
  // Reject cross-site state-changing requests as a CSRF backstop on top of SameSite=Lax cookies.
  // The Next proxy rewrites Host to the API's address and passes the browser's host in
  // X-Forwarded-Host (overwriting any client value), so compare the Origin's host to that.
  app.use((req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const origin = req.get("origin");
    if (!origin || origin === config.WEB_ORIGIN) return next();
    let originHost: string;
    try { originHost = new URL(origin).host; } catch { return res.status(403).json({ error: "Cross-site request blocked" }); }
    const forwarded = req.get("x-forwarded-host")?.split(",")[0]?.trim();
    if (originHost === forwarded || originHost === req.get("host")) return next();
    return res.status(403).json({ error: "Cross-site request blocked" });
  });

  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.use("/api/auth", authRouter);
  app.use("/api/documents", documentsRouter);
  app.use("/api/conversations", chatRouter);
  app.use("/api", (_req, res) => res.status(404).json({ error: "Not found" }));

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof multer.MulterError) {
      const msg = err.code === "LIMIT_FILE_SIZE" ? `Files must be smaller than ${config.MAX_UPLOAD_MB} MB.` : err.message;
      return res.status(400).json({ error: msg });
    }
    if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
    // Never echo internals or document content back; log only the message.
    console.error("unhandled error", { message: err?.message });
    res.status(500).json({ error: "Something went wrong" });
  };
  app.use(onError);
  return app;
}
