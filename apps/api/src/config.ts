import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().default("postgres://docchat:docchat@localhost:5433/docchat"),
  JWT_SECRET: z.string().min(16, "JWT_SECRET must be at least 16 characters").default("dev-only-secret-change-me-please"),
  // Credentials for Claude are resolved by the SDK (ANTHROPIC_API_KEY etc.); we only check presence for a clear error.
  ANTHROPIC_API_KEY: z.string().optional(),
  CLAUDE_MODEL: z.string().default("claude-opus-5-5"),
  // "anthropic" (Claude) or "ollama" (a local model; no document text leaves the machine).
  LLM_PROVIDER: z.enum(["anthropic", "ollama"]).default("anthropic"),
  OLLAMA_URL: z.string().default("http://localhost:11434"),
  OLLAMA_MODEL: z.string().default("qwen2.5:14b"),
  EMBEDDING_MODEL: z.string().default("Xenova/bge-small-en-v1.5"),
  MAX_UPLOAD_MB: z.coerce.number().default(25),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
});

const parsed = schema.parse(process.env);

if (parsed.NODE_ENV === "production" && parsed.JWT_SECRET.startsWith("dev-only")) {
  throw new Error("Set a real JWT_SECRET in production");
}

export const config = parsed;
