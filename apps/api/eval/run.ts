/**
 * Accuracy evaluation.
 *
 *   npm run eval -w apps/api               retrieval only (free, local)
 *   npm run eval -w apps/api -- --answers  also answer each question with the configured LLM
 *
 * Creates a throwaway user, ingests the fixture documents through the real pipeline, runs
 * every question, prints a score, and deletes the user.
 */
import { randomUUID } from "node:crypto";
import { pool } from "../src/db/pool.js";
import { migrate } from "../src/db/migrate.js";
import { ingestVersion, sha256 } from "../src/ingest/pipeline.js";
import { retrieve } from "../src/lib/retrieval.js";
import { classifyAnswer, streamAnswer } from "../src/lib/answer.js";
import { config } from "../src/config.js";
import { CONTRACTOR_MD, handbookPdf, operationsManualMd, QUESTIONS, salesPlanMd, SECURITY_MD, TRAVEL_MD } from "./fixtures.js";

const withAnswers = process.argv.includes("--answers");
const norm = (s: string) => s.toLowerCase().replace(/[\s  ,]+/g, "");

async function addDoc(userId: string, title: string, filename: string, kind: string, buf: Buffer) {
  const d = await pool.query<{ id: string }>(`INSERT INTO documents (user_id, title) VALUES ($1,$2) RETURNING id`, [userId, title]);
  const v = await pool.query<{ id: string }>(
    `INSERT INTO document_versions (document_id, user_id, version_no, filename, mime_type, size_bytes, sha256, status)
     VALUES ($1,$2,1,$3,'application/octet-stream',$4,$5,'processing') RETURNING id`,
    [d.rows[0]!.id, userId, filename, buf.length, sha256(buf)],
  );
  await ingestVersion({ userId, documentId: d.rows[0]!.id, versionId: v.rows[0]!.id, title, kind, buf });
  const r = await pool.query(`SELECT status, error, chunk_count FROM document_versions WHERE id=$1`, [v.rows[0]!.id]);
  console.log(`ingested ${filename}: ${r.rows[0].status} (${r.rows[0].chunk_count ?? 0} chunks)${r.rows[0].error ? " " + r.rows[0].error : ""}`);
}

async function main() {
  await migrate();
  const userId = (await pool.query<{ id: string }>(
    `INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`eval-${randomUUID()}@example.invalid`],
  )).rows[0]!.id;
  try {
    await addDoc(userId, "Employee Handbook", "handbook-2026.pdf", "pdf", await handbookPdf());
    await addDoc(userId, "IT Security Policy", "it-security.md", "md", Buffer.from(SECURITY_MD));
    await addDoc(userId, "Sales Compensation Plan", "sales-comp-2026.md", "md", Buffer.from(salesPlanMd()));
    await addDoc(userId, "Travel Policy", "travel.md", "md", Buffer.from(TRAVEL_MD));
    await addDoc(userId, "Contractor Agreement", "contractor-agreement.md", "md", Buffer.from(CONTRACTOR_MD));
    await addDoc(userId, "Operations Manual", "ops-manual.md", "md", Buffer.from(operationsManualMd()));
    if (withAnswers) console.log(`answering with ${config.LLM_PROVIDER === "anthropic" ? config.CLAUDE_MODEL : config.LLM_PROVIDER === "ollama" ? config.OLLAMA_MODEL : config.LLM_MODEL}`);
    console.log("");

    let retrievable = 0, found = 0, rankSum = 0, correct = 0, cited = 0, answered = 0;
    for (const item of QUESTIONS) {
      const chunks = await retrieve(userId, item.q);
      let line = "";
      if (item.evidence) {
        retrievable++;
        const rank = chunks.findIndex((c) => norm(c.content).includes(norm(item.evidence!)));
        if (rank >= 0) { found++; rankSum += rank + 1; }
        line += rank >= 0 ? `retrieved #${rank + 1}/${chunks.length}` : `NOT RETRIEVED (${chunks.length} passages)`;
      } else {
        line += `${chunks.length} passages`;
      }

      if (withAnswers) {
        answered++;
        let ok = false; let text = ""; let hasCite = false;
        if (chunks.length === 0) { text = "(not found, model not called)"; ok = item.expect.length === 0; }
        else {
          try {
            const r = await streamAnswer({ question: item.q, history: [], chunks, onEvent: () => {} });
            text = r.segments.map((s) => s.text).join("");
            const status = classifyAnswer(r.segments);
            hasCite = r.segments.some((s) => s.citations.length > 0);
            ok = item.expect.length === 0 ? status === "not_found" : status !== "not_found" && item.expect.some((e) => norm(text).includes(norm(e)));
            if (item.expect.length && hasCite) {
              const quotes = r.sources.flatMap((s) => s.quotes);
              if (item.evidence && quotes.some((q) => norm(q).includes(norm(item.evidence!)))) cited++;
            }
          } catch (err) { text = `ERROR ${(err as Error).message}`; }
        }
        if (ok) correct++;
        line += ` | ${ok ? "CORRECT" : "WRONG  "} | ${text.replace(/\s+/g, " ").slice(0, 110)}`;
      }
      console.log(`${item.q.padEnd(62).slice(0, 62)} ${line}`);
    }

    console.log("\n--- score");
    console.log(`retrieval: ${found}/${retrievable} answerable questions had the right passage in what the model sees (mean rank ${(rankSum / Math.max(found, 1)).toFixed(1)})`);
    if (withAnswers) {
      console.log(`answers:   ${correct}/${answered} correct (incl. ${QUESTIONS.filter((q) => !q.expect.length).length} that must say "not found")`);
      console.log(`citations: ${cited}/${retrievable} answers quoted the line that contains the answer`);
    }
  } finally {
    await pool.query(`DELETE FROM users WHERE id=$1`, [userId]);
    await pool.end();
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
