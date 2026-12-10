import { Router, type Request } from "express";
import multer from "multer";
import { z } from "zod";
import { config } from "../config.js";
import { pool, withTx } from "../db/pool.js";
import { requireUser, userId } from "../lib/auth.js";
import { detectKind } from "../ingest/parse.js";
import { enqueueIngest } from "../ingest/queue.js";
import { sha256 } from "../ingest/pipeline.js";

export const documentsRouter = Router();
documentsRouter.use(requireUser);

const upload = multer({
  storage: multer.memoryStorage(), // never written to disk
  limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
});

const uuid = z.string().uuid();

// multer decodes filenames as latin1; browsers send UTF-8.
const fileName = (f: Express.Multer.File) => Buffer.from(f.originalname, "latin1").toString("utf8");
const defaultTitle = (name: string) => name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || name;

function getUpload(req: Request) {
  const file = req.file;
  if (!file) return { error: "Choose a file to upload" } as const;
  const name = fileName(file);
  const kind = detectKind(name, file.mimetype);
  if (!kind) return { error: "Unsupported file type. Upload a PDF, Word (.docx), text, Markdown or CSV file." } as const;
  if (file.size === 0) return { error: "This file is empty." } as const;
  return { file, name, kind } as const;
}

const LIST_SQL = `
  SELECT d.id, d.title, d.created_at, d.updated_at, d.current_version_id,
         coalesce(json_agg(json_build_object(
           'id', v.id, 'versionNo', v.version_no, 'filename', v.filename, 'sizeBytes', v.size_bytes,
           'status', v.status, 'error', v.error, 'pageCount', v.page_count, 'chunkCount', v.chunk_count,
           'warnings', v.warnings, 'createdAt', v.created_at
         ) ORDER BY v.version_no DESC) FILTER (WHERE v.id IS NOT NULL), '[]') AS versions
    FROM documents d LEFT JOIN document_versions v ON v.document_id = d.id
   WHERE d.user_id = $1 AND ($2::uuid IS NULL OR d.id = $2)
   GROUP BY d.id
   ORDER BY d.updated_at DESC`;

const shape = (r: Record<string, unknown>) => ({
  id: r.id, title: r.title, createdAt: r.created_at, updatedAt: r.updated_at,
  currentVersionId: r.current_version_id, versions: r.versions,
});

documentsRouter.get("/", async (req, res) => {
  const { rows } = await pool.query(LIST_SQL, [userId(req), null]);
  res.json({ documents: rows.map(shape) });
});

documentsRouter.get("/:id", async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Not found" });
  const { rows } = await pool.query(LIST_SQL, [userId(req), id.data]);
  if (!rows[0]) return res.status(404).json({ error: "Not found" });
  res.json({ document: shape(rows[0]) });
});

/** Upload a brand-new document (version 1). */
documentsRouter.post("/", upload.single("file"), async (req, res) => {
  const u = getUpload(req);
  if ("error" in u) return res.status(400).json({ error: u.error });
  const uid = userId(req);
  const title = (typeof req.body?.title === "string" && req.body.title.trim().slice(0, 200)) || defaultTitle(u.name);
  const hash = sha256(u.file.buffer);

  const { documentId, versionId } = await withTx(async (db) => {
    const d = await db.query<{ id: string }>(`INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id`, [uid, title]);
    const v = await db.query<{ id: string }>(
      `INSERT INTO document_versions (document_id, user_id, version_no, filename, mime_type, size_bytes, sha256, status)
       VALUES ($1,$2,1,$3,$4,$5,$6,'processing') RETURNING id`,
      [d.rows[0]!.id, uid, u.name, u.file.mimetype, u.file.size, hash],
    );
    return { documentId: d.rows[0]!.id, versionId: v.rows[0]!.id };
  });

  enqueueIngest({ userId: uid, documentId, versionId, title, kind: u.kind, buf: u.file.buffer });
  const { rows } = await pool.query(LIST_SQL, [uid, documentId]);
  res.status(202).json({ document: shape(rows[0]) });
});

/** Upload a newer version of an existing document. Answers switch to it once it's processed. */
documentsRouter.post("/:id/versions", upload.single("file"), async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Not found" });
  const u = getUpload(req);
  if ("error" in u) return res.status(400).json({ error: u.error });
  const uid = userId(req);
  const hash = sha256(u.file.buffer);

  const result = await withTx(async (db) => {
    const doc = await db.query<{ title: string; current_sha: string | null }>(
      `SELECT d.title, cv.sha256 AS current_sha FROM documents d
         LEFT JOIN document_versions cv ON cv.id = d.current_version_id
        WHERE d.id = $1 AND d.user_id = $2 FOR UPDATE OF d`,
      [id.data, uid],
    );
    if (!doc.rows[0]) return { ok: false as const, status: 404, error: "Not found" };
    if (doc.rows[0].current_sha === hash) return { ok: false as const, status: 409, error: "This file is identical to the current version." };
    const busy = await db.query(`SELECT 1 FROM document_versions WHERE document_id = $1 AND status = 'processing'`, [id.data]);
    if (busy.rowCount) return { ok: false as const, status: 409, error: "A version of this document is still processing. Try again when it finishes." };
    const v = await db.query<{ id: string }>(
      `INSERT INTO document_versions (document_id, user_id, version_no, filename, mime_type, size_bytes, sha256, status)
       VALUES ($1,$2,(SELECT coalesce(max(version_no),0)+1 FROM document_versions WHERE document_id=$1),$3,$4,$5,$6,'processing')
       RETURNING id`,
      [id.data, uid, u.name, u.file.mimetype, u.file.size, hash],
    );
    await db.query(`UPDATE documents SET updated_at = now() WHERE id = $1`, [id.data]);
    return { ok: true as const, versionId: v.rows[0]!.id, title: doc.rows[0].title };
  });
  if (!result.ok) return res.status(result.status).json({ error: result.error });

  enqueueIngest({ userId: uid, documentId: id.data, versionId: result.versionId, title: result.title, kind: u.kind, buf: u.file.buffer });
  const { rows } = await pool.query(LIST_SQL, [uid, id.data]);
  res.status(202).json({ document: shape(rows[0]) });
});

documentsRouter.patch("/:id", async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  const title = z.string().trim().min(1).max(200).safeParse(req.body?.title);
  if (!id.success) return res.status(404).json({ error: "Not found" });
  if (!title.success) return res.status(400).json({ error: "Enter a title" });
  const { rowCount } = await pool.query(`UPDATE documents SET title=$3 WHERE id=$1 AND user_id=$2`, [id.data, userId(req), title.data]);
  if (!rowCount) return res.status(404).json({ error: "Not found" });
  res.json({ ok: true });
});

/**
 * Delete a document: every version, every chunk, and every excerpt of it quoted in past
 * answers. Answers that drew on it are redacted rather than left behind with its content.
 */
documentsRouter.delete("/:id", async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Not found" });
  const uid = userId(req);
  const deleted = await withTx(async (db) => {
    const d = await db.query(`SELECT 1 FROM documents WHERE id=$1 AND user_id=$2 FOR UPDATE`, [id.data, uid]);
    if (!d.rowCount) return false;
    await redactAnswersFor(db, uid, id.data);
    await db.query(`DELETE FROM documents WHERE id=$1 AND user_id=$2`, [id.data, uid]); // cascades to versions + chunks
    return true;
  });
  if (!deleted) return res.status(404).json({ error: "Not found" });
  res.json({ ok: true });
});

export async function redactAnswersFor(db: { query: typeof pool.query }, uid: string, documentId: string) {
  await db.query(
    `UPDATE messages SET content = '', segments = NULL, sources = NULL, status = 'redacted'
      WHERE user_id = $1 AND id IN (SELECT message_id FROM message_sources WHERE document_id = $2)`,
    [uid, documentId],
  );
  await db.query(`DELETE FROM message_sources WHERE document_id = $1`, [documentId]);
}
