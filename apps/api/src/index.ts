import { config } from "./config.js";
import { createApp } from "./app.js";
import { migrate } from "./db/migrate.js";
import { failInterruptedJobs } from "./ingest/queue.js";
import { warmUpEmbeddings } from "./lib/embed.js";

async function main() {
  await migrate();
  await failInterruptedJobs();
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    console.warn("ANTHROPIC_API_KEY is not set: uploads will work, but questions will fail until it is.");
  }
  createApp().listen(config.PORT, () => console.log(`api listening on :${config.PORT}`));
  // Load the embedding model in the background so the first upload isn't slow.
  warmUpEmbeddings().then(() => console.log("embedding model ready")).catch((e) => console.error("embedding model failed to load", e));
}

main().catch((err) => { console.error(err); process.exit(1); });
