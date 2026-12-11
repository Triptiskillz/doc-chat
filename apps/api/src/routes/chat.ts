import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { pool, withTx } from "../db/pool.js";
import { requireUser, userId } from "../lib/auth.js";
import { LocalModelError } from "../lib/answer-local.js";
import { retrieve, type RetrievedChunk } from "../lib/retrieval.js";
import { classifyAnswer, NOT_FOUND_PHRASE, streamAnswer, type HistoryTurn, type Segment, type SourceRef } from "../lib/answer.js";

export const chatRouter = Router();
chatRouter.use(requireUser);

const uuid = z.string().uuid();

chatRouter.get("/", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, title, created_at AS "createdAt", updated_at AS "updatedAt"
       FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 200`,
    [userId(req)],
  );
  res.json({ conversations: rows });
});

chatRouter.post("/", async (req, res) => {
  const { rows } = await pool.query(
    `INSERT INTO conversations (user_id, title) VALUES ($1, 'New chat')
     RETURNING id, title, created_at AS "createdAt", updated_at AS "updatedAt"`,
    [userId(req)],
  );
  res.status(201).json({ conversation: rows[0] });
});

chatRouter.get("/:id", async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Not found" });
  const uid = userId(req);
  const conv = await pool.query(`SELECT id, title FROM conversations WHERE id=$1 AND user_id=$2`, [id.data, uid]);
  if (!conv.rows[0]) return res.status(404).json({ error: "Not found" });
  const { rows } = await pool.query(
    `SELECT id, role, content, segments, sources, status, created_at AS "createdAt"
       FROM messages WHERE conversation_id=$1 AND user_id=$2 ORDER BY created_at, role DESC`,
    [id.data, uid],
  );
  res.json({ conversation: conv.rows[0], messages: rows });
});

chatRouter.delete("/:id", async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Not found" });
  const { rowCount } = await pool.query(`DELETE FROM conversations WHERE id=$1 AND user_id=$2`, [id.data, userId(req)]);
  if (!rowCount) return res.status(404).json({ error: "Not found" });
  res.json({ ok: true });
});

const askSchema = z.object({
  question: z.string().trim().min(1, "Ask a question").max(4000),
  documentIds: z.array(z.string().uuid()).max(100).optional(),
});

const askLimiter = rateLimit({
  windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => req.userId ?? "anon",
  message: { error: "Too many questions in a short time. Wait a minute and try again." },
});

/**
 * Follow-ups like "and for contractors?" retrieve badly on their own, so for short
 * questions with history we also search with the previous question prepended. The
 * standalone results come first, so a change of topic isn't drowned by the old topic.
 */
export function followUpQuery(question: string, history: HistoryTurn[]): string | null {
  const prevUser = [...history].reverse().find((h) => h.role === "user");
  if (prevUser && question.split(/\s+/).length < 12) return `${prevUser.content}\n${question}`;
  return null;
}

async function retrieveForQuestion(uid: string, question: string, history: HistoryTurn[], documentIds?: string[]) {
  const direct = await retrieve(uid, question, { documentIds });
  const combined = followUpQuery(question, history);
  if (!combined) return direct;
  const extra = await retrieve(uid, combined, { documentIds });
  const seen = new Set(direct.map((c) => c.id));
  return [...direct, ...extra.filter((c) => !seen.has(c.id))].slice(0, 8);
}

/** Ask a question. Responds with a server-sent event stream. */
chatRouter.post("/:id/messages", askLimiter, async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Not found" });
  const body = askSchema.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.issues[0]?.message });
  const uid = userId(req);
  const { question, documentIds } = body.data;

  const conv = await pool.query(`SELECT id, title FROM conversations WHERE id=$1 AND user_id=$2`, [id.data, uid]);
  if (!conv.rows[0]) return res.status(404).json({ error: "Not found" });

  const historyRows = await pool.query<{ role: "user" | "assistant"; content: string }>(
    `SELECT role, content FROM (
       SELECT role, content, created_at FROM messages
        WHERE conversation_id=$1 AND user_id=$2 AND status <> 'redacted' AND status <> 'error'
        ORDER BY created_at DESC LIMIT 6) t
     ORDER BY created_at`,
    [id.data, uid],
  );
  // The API requires alternating turns starting with the user.
  const history: HistoryTurn[] = [];
  for (const h of historyRows.rows) {
    if (!h.content.trim()) continue;
    if (history.length === 0 && h.role !== "user") continue;
    if (history.at(-1)?.role === h.role) history.pop();
    history.push({ role: h.role, content: h.content });
  }
  if (history.at(-1)?.role === "user") history.pop();

  await pool.query(
    `INSERT INTO messages (conversation_id, user_id, role, content) VALUES ($1,$2,'user',$3)`,
    [id.data, uid, question],
  );
  if (conv.rows[0].title === "New chat") {
    await pool.query(`UPDATE conversations SET title=$2 WHERE id=$1`, [id.data, question.slice(0, 80)]);
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const abort = new AbortController();
  res.on("close", () => abort.abort());

  const save = async (status: string, segments: Segment[], sources: SourceRef[]) => {
    const content = segments.map((s) => s.text).join("");
    return withTx(async (db) => {
      const m = await db.query<{ id: string; createdAt: string }>(
        `INSERT INTO messages (conversation_id, user_id, role, content, segments, sources, status)
         VALUES ($1,$2,'assistant',$3,$4,$5,$6) RETURNING id, created_at AS "createdAt"`,
        [id.data, uid, content, JSON.stringify(segments), JSON.stringify(sources), status],
      );
      const versions = new Map(sources.map((s) => [s.versionId, s.documentId]));
      for (const [versionId, documentId] of versions) {
        await db.query(`INSERT INTO message_sources (message_id, document_id, version_id) VALUES ($1,$2,$3)`, [m.rows[0]!.id, documentId, versionId]);
      }
      await db.query(`UPDATE conversations SET updated_at=now() WHERE id=$1`, [id.data]);
      return { id: m.rows[0]!.id, role: "assistant", content, segments, sources, status, createdAt: m.rows[0]!.createdAt };
    });
  };

  try {
    const ready = await pool.query(
      `SELECT count(*)::int AS n FROM documents d JOIN document_versions v ON v.id = d.current_version_id
        WHERE d.user_id=$1 AND v.status='ready'`, [uid],
    );
    if (ready.rows[0].n === 0) {
      const text = "You don't have any processed documents yet. Upload a document first, then ask about it.";
      send("text", { text });
      send("done", { message: await save("not_found", [{ text, citations: [] }], []) });
      return res.end();
    }

    const chunks: RetrievedChunk[] = await retrieveForQuestion(uid, question, history, documentIds);
    if (chunks.length === 0) {
      // Nothing relevant enough: say so without asking the model, so it can't improvise.
      const text = `${NOT_FOUND_PHRASE} Nothing in ${documentIds?.length ? "the selected documents" : "your documents"} closely matches this question. Try different wording, or check that the right document is uploaded.`;
      send("text", { text });
      send("done", { message: await save("not_found", [{ text, citations: [] }], []) });
      return res.end();
    }

    send("sources", {
      sources: chunks.map((c, i) => ({
        index: i + 1, documentId: c.documentId, title: c.title, filename: c.filename, versionNo: c.versionNo,
        pageStart: c.pageStart, pageEnd: c.pageEnd,
      })),
    });

    const result = await streamAnswer({
      question, history, chunks, signal: abort.signal,
      onEvent: (e) => send(e.type, e),
    });

    if (result.refused) {
      const text = "I can't help with this request.";
      send("reset", {});
      send("text", { text });
      send("done", { message: await save("error", [{ text, citations: [] }], []) });
      return res.end();
    }
    const status = classifyAnswer(result.segments);
    send("done", { message: await save(status, result.segments, result.sources) });
    res.end();
  } catch (err) {
    if (abort.signal.aborted) return;
    let message = "Something went wrong while answering. Please try again.";
    if (err instanceof LocalModelError) message = err.userMessage;
    else if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.CredentialsError) message = "The AI service isn't configured on this server (invalid or missing ANTHROPIC_API_KEY).";
    else if (err instanceof Anthropic.RateLimitError) message = "The AI service is busy right now. Please try again in a minute.";
    else if (err instanceof Anthropic.APIError) message = `The AI service returned an error (${err.status ?? "network"}). Please try again.`;
    console.error("answer failed", { err: (err as Error).message });
    send("error", { error: message });
    res.end();
  }
});
