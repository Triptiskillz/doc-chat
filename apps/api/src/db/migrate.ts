import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { pool } from "./pool.js";

const here = path.dirname(fileURLToPath(import.meta.url));

export async function migrate(): Promise<void> {
  // schema.sql sits next to this file in src/; in the built image it is copied next to dist/db.
  const sql = await readFile(path.join(here, "schema.sql"), "utf8");
  await pool.query(sql);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  migrate()
    .then(() => { console.log("migrations applied"); return pool.end(); })
    .catch((err) => { console.error(err); process.exit(1); });
}
