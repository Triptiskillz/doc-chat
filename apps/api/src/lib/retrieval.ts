import { pool } from "../db/pool.js";
import { embedQuery, toVectorLiteral } from "./embed.js";

export interface RetrievedChunk {
  id: string;
  documentId: string;
  versionId: string;
  versionNo: number;
  title: string;
  filename: string;
  heading: string | null;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
  similarity: number;
  keywordHit: boolean;
  score: number;
}

/** Below this cosine similarity, with no keyword match either, we treat a chunk as noise. */
// Calibrated on bge-small: unrelated question/passage pairs scored 0.33-0.46, related ones 0.54+.
export const MIN_SIMILARITY = 0.5;
const CANDIDATES = 30;
const RRF_K = 60;

/**
 * Hybrid retrieval: semantic (pgvector) + keyword (Postgres full text), fused with
 * reciprocal rank fusion. Keyword search matters for exact terms that embeddings blur:
 * clause numbers, product codes, names, figures in tables.
 *
 * Every query is pinned to user_id AND to each document's current version. Superseded
 * versions have no chunks anyway, but the join means even a bug in cleanup cannot
 * surface an old version.
 */
export async function retrieve(userId: string, query: string, opts: { documentIds?: string[]; limit?: number } = {}) {
  const limit = opts.limit ?? 8;
  const vec = toVectorLiteral(await embedQuery(query));
  const docFilter = opts.documentIds?.length ? opts.documentIds : null;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // HNSW + a WHERE filter can otherwise return too few rows for a user with a small corpus.
    await client.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
    const { rows } = await client.query(
      `WITH scope AS (
         SELECT d.id AS document_id, d.current_version_id, d.title, v.version_no, v.filename
           FROM documents d JOIN document_versions v ON v.id = d.current_version_id
          WHERE d.user_id = $1 AND v.status = 'ready'
            AND ($4::uuid[] IS NULL OR d.id = ANY($4::uuid[]))
       ),
       vec AS (
         SELECT c.id, 1 - (c.embedding <=> $2::vector) AS sim
           FROM chunks c JOIN scope s ON s.current_version_id = c.version_id
          WHERE c.user_id = $1
          ORDER BY c.embedding <=> $2::vector
          LIMIT ${CANDIDATES}
       ),
       vec_ranked AS (SELECT id, sim, row_number() OVER (ORDER BY sim DESC) AS rnk FROM vec),
       q AS (SELECT nullif(replace(plainto_tsquery('english', $3)::text, '&', '|'), '')::tsquery AS tsq),
       kw AS (
         SELECT c.id, row_number() OVER (ORDER BY ts_rank_cd(c.tsv, q.tsq) DESC) AS rnk
           FROM chunks c JOIN scope s ON s.current_version_id = c.version_id, q
          WHERE c.user_id = $1 AND q.tsq IS NOT NULL AND c.tsv @@ q.tsq
          ORDER BY ts_rank_cd(c.tsv, q.tsq) DESC
          LIMIT ${CANDIDATES}
       ),
       fused AS (
         SELECT coalesce(v.id, k.id) AS id,
                coalesce(1.0 / (${RRF_K} + v.rnk), 0) + coalesce(1.0 / (${RRF_K} + k.rnk), 0) AS score,
                k.id IS NOT NULL AS keyword_hit
           FROM vec_ranked v FULL OUTER JOIN kw k ON k.id = v.id
       )
       SELECT c.id, c.document_id, c.version_id, s.version_no, s.title, s.filename, c.heading, c.content,
              c.page_start, c.page_end, f.score, f.keyword_hit,
              1 - (c.embedding <=> $2::vector) AS similarity
         FROM fused f
         JOIN chunks c ON c.id = f.id AND c.user_id = $1
         JOIN scope s ON s.current_version_id = c.version_id
        ORDER BY f.score DESC
        LIMIT $5`,
      [userId, vec, query, docFilter, limit],
    );
    await client.query("COMMIT");
    return rows
      .map((r): RetrievedChunk => ({
        id: r.id, documentId: r.document_id, versionId: r.version_id, versionNo: r.version_no,
        title: r.title, filename: r.filename, heading: r.heading, content: r.content,
        pageStart: r.page_start, pageEnd: r.page_end, similarity: Number(r.similarity),
        keywordHit: r.keyword_hit, score: Number(r.score),
      }))
      .filter((c) => c.keywordHit || c.similarity >= MIN_SIMILARITY);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
