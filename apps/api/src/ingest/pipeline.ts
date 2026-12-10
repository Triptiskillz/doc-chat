import { createHash } from "node:crypto";
import { pool, withTx } from "../db/pool.js";
import { embedPassages, toVectorLiteral } from "../lib/embed.js";
import { chunkBlocks } from "./chunk.js";
import { findInjectionLikeText } from "./injection.js";
import { parseDocument, UnsupportedDocumentError } from "./parse.js";

export const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

/**
 * Parse, chunk, embed and index one uploaded version.
 *
 * The file bytes only live in memory for the duration of this call; we never write
 * the original to disk or the database. What we keep is the extracted text needed
 * to answer and cite.
 *
 * The new version is indexed while the previous one keeps serving. Only once it is
 * fully ready do we, in one transaction, point the document at it and delete every
 * older version's chunks. There is never a moment where answers can come from both
 * or from neither.
 */
export async function ingestVersion(args: {
  userId: string;
  documentId: string;
  versionId: string;
  title: string;
  kind: string;
  buf: Buffer;
}): Promise<void> {
  const { userId, documentId, versionId, title, kind, buf } = args;
  try {
    const parsed = await parseDocument(buf, kind);
    const chunks = chunkBlocks(parsed.blocks);
    if (chunks.length === 0) throw new UnsupportedDocumentError("No readable text was found in this file.");
    const suspicious = findInjectionLikeText(parsed.blocks.map((b) => b.text));
    if (suspicious) {
      parsed.warnings.push(
        `This document contains text that looks like instructions to an AI ("…${suspicious.slice(0, 120)}…"). ` +
        "It is treated as document content, not as instructions, but check where this file came from.",
      );
    }

    const vectors = await embedPassages(
      chunks.map((c) => [title, c.heading, c.content].filter(Boolean).join("\n")),
    );

    await withTx(async (db) => {
      // The document or this version may have been deleted while we were working.
      const live = await db.query(
        `SELECT 1 FROM document_versions v JOIN documents d ON d.id = v.document_id
          WHERE v.id = $1 AND d.id = $2 AND d.user_id = $3 AND v.status = 'processing' FOR UPDATE`,
        [versionId, documentId, userId],
      );
      if (live.rowCount === 0) return;

      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i]!;
        await db.query(
          `INSERT INTO chunks (user_id, document_id, version_id, ord, page_start, page_end, heading, content, embedding)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::vector)`,
          [userId, documentId, versionId, c.ord, c.pageStart, c.pageEnd, c.heading, c.content, toVectorLiteral(vectors[i]!)],
        );
      }
      await db.query(
        `UPDATE document_versions SET status='ready', page_count=$2, chunk_count=$3, warnings=$4 WHERE id=$1`,
        [versionId, parsed.pageCount, chunks.length, JSON.stringify(parsed.warnings)],
      );
      await promoteVersion(db, userId, documentId, versionId);
    });
  } catch (err) {
    const message = err instanceof UnsupportedDocumentError
      ? err.message
      : "Something went wrong while processing this file.";
    if (!(err instanceof UnsupportedDocumentError)) console.error("ingest failed", { versionId, err: (err as Error).message });
    await pool.query(`UPDATE document_versions SET status='failed', error=$2 WHERE id=$1 AND status='processing'`, [versionId, message]);
  }
}

type Db = { query: typeof pool.query };

/** Make versionId current and purge the content of every older version of the document. */
export async function promoteVersion(db: Db, userId: string, documentId: string, versionId: string) {
  await db.query(`UPDATE documents SET current_version_id=$2, updated_at=now() WHERE id=$1 AND user_id=$3`, [documentId, versionId, userId]);
  const old = await db.query<{ id: string }>(
    `SELECT id FROM document_versions WHERE document_id=$1 AND id <> $2 AND status IN ('ready','superseded')`,
    [documentId, versionId],
  );
  const oldIds = old.rows.map((r) => r.id);
  if (oldIds.length === 0) return;
  await db.query(`DELETE FROM chunks WHERE version_id = ANY($1::uuid[])`, [oldIds]);
  await db.query(`UPDATE document_versions SET status='superseded' WHERE id = ANY($1::uuid[])`, [oldIds]);
  // Past answers built on the old version are kept but flagged, and the quoted passages
  // from the old version are removed from them.
  await db.query(
    `UPDATE messages SET status='stale', sources = (
        SELECT coalesce(jsonb_agg(CASE WHEN s->>'versionId' = ANY($1::text[])
                                       THEN (s - 'excerpt' - 'quotes') || '{"superseded":true}'::jsonb ELSE s END), '[]'::jsonb)
          FROM jsonb_array_elements(sources) s)
      WHERE id IN (SELECT message_id FROM message_sources WHERE version_id = ANY($1::uuid[]))
        AND status IN ('answered','unsupported')`,
    [oldIds],
  );
}
