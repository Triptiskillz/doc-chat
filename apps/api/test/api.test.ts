/**
 * Integration tests against a real Postgres (docker compose up -d db).
 * The Claude call is mocked; retrieval, versioning, deletion and isolation are real.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { RetrievedChunk } from "../src/lib/retrieval.js";

vi.mock("../src/lib/answer.js", async (orig) => {
  const actual = await orig<typeof import("../src/lib/answer.js")>();
  return {
    ...actual,
    // Echo the first retrieved line back as a "cited" answer, so tests can see what was retrieved.
    streamAnswer: vi.fn(async ({ chunks, onEvent }: { chunks: RetrievedChunk[]; onEvent: (e: unknown) => void }) => {
      const first = chunks[0]!;
      const quote = first.content.split("\n")[0]!;
      onEvent({ type: "text", text: quote });
      onEvent({ type: "citation", source: 1, quote });
      return {
        segments: [{ text: quote, citations: [1] }],
        sources: chunks.map((c, i) => ({
          index: i + 1, chunkId: c.id, documentId: c.documentId, versionId: c.versionId, versionNo: c.versionNo,
          title: c.title, filename: c.filename, pageStart: c.pageStart, pageEnd: c.pageEnd, heading: c.heading,
          excerpt: c.content, quotes: i === 0 ? [quote] : [],
        })),
        refused: false,
      };
    }),
  };
});

const { createApp } = await import("../src/app.js");
const { migrate } = await import("../src/db/migrate.js");
const { pool } = await import("../src/db/pool.js");
const { whenIdle } = await import("../src/ingest/queue.js");
const { retrieve } = await import("../src/lib/retrieval.js");

const app = createApp();
const suffix = Date.now();
const alice = request.agent(app);
const bob = request.agent(app);
let aliceId = "";
let bobId = "";

const POLICY_V1 = `# Leave Policy\n\nEmployees receive 20 days of paid annual leave per year.\n\nUnused leave can be carried over up to 5 days.`;
const POLICY_V2 = `# Leave Policy\n\nEmployees receive 25 days of paid annual leave per year.\n\nUnused leave cannot be carried over.`;

function parseSse(text: string) {
  return text.split("\n\n").filter(Boolean).map((block) => {
    const event = /^event: (.*)$/m.exec(block)?.[1];
    const data = /^data: (.*)$/m.exec(block)?.[1];
    return { event, data: data ? JSON.parse(data) : null };
  });
}

async function upload(agent: ReturnType<typeof request.agent>, path: string, name: string, body: string) {
  const res = await agent.post(path).set("Origin", "http://localhost:3000").attach("file", Buffer.from(body), { filename: name, contentType: "text/markdown" });
  await whenIdle();
  return res;
}

beforeAll(async () => {
  await migrate();
  const a = await alice.post("/api/auth/signup").send({ email: `alice-${suffix}@example.com`, password: "correct horse battery" });
  const b = await bob.post("/api/auth/signup").send({ email: `bob-${suffix}@example.com`, password: "correct horse battery" });
  expect(a.status).toBe(201);
  expect(b.status).toBe(201);
  aliceId = a.body.user.id;
  bobId = b.body.user.id;
});

afterAll(async () => {
  await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [[aliceId, bobId]]);
  await pool.end();
});

describe("auth", () => {
  it("rejects unauthenticated access", async () => {
    expect((await request(app).get("/api/documents")).status).toBe(401);
  });
  it("rejects a duplicate signup and a wrong password", async () => {
    const dup = await request(app).post("/api/auth/signup").send({ email: `ALICE-${suffix}@example.com`, password: "whatever123" });
    expect(dup.status).toBe(409);
    const bad = await request(app).post("/api/auth/login").send({ email: `alice-${suffix}@example.com`, password: "wrong-password" });
    expect(bad.status).toBe(401);
  });
  it("blocks cross-site writes", async () => {
    const res = await alice.post("/api/conversations").set("Origin", "https://evil.example");
    expect(res.status).toBe(403);
  });
  it("allows same-origin writes arriving through the web proxy on any host/port", async () => {
    // Regression: Next's rewrite proxy sets Host to the API address and the browser's host in
    // X-Forwarded-Host. The first version compared Origin to Host and blocked every real request
    // whenever the web app wasn't on exactly WEB_ORIGIN.
    const ok = await alice.post("/api/conversations").set("Origin", "http://localhost:3002").set("X-Forwarded-Host", "localhost:3002");
    expect(ok.status).toBe(201);
    const spoof = await alice.post("/api/conversations").set("Origin", "https://evil.example").set("X-Forwarded-Host", "localhost:3002");
    expect(spoof.status).toBe(403);
  });
});

describe("documents, versions, isolation and deletion", () => {
  let docId = "";
  let convId = "";

  it("ingests an upload", async () => {
    const res = await upload(alice, "/api/documents", "leave-policy.md", POLICY_V1);
    expect(res.status).toBe(202);
    docId = res.body.document.id;
    const doc = await alice.get(`/api/documents/${docId}`);
    expect(doc.body.document.versions[0]).toMatchObject({ versionNo: 1, status: "ready" });
  });

  it("never shows one user's documents to another", async () => {
    expect((await bob.get("/api/documents")).body.documents).toEqual([]);
    expect((await bob.get(`/api/documents/${docId}`)).status).toBe(404);
    expect((await bob.delete(`/api/documents/${docId}`)).status).toBe(404);
    const v = await bob.post(`/api/documents/${docId}/versions`).attach("file", Buffer.from("x"), "x.md");
    expect(v.status).toBe(404);
    expect(await retrieve(bobId, "paid annual leave days")).toEqual([]);
    expect((await retrieve(aliceId, "paid annual leave days")).length).toBeGreaterThan(0);
  });

  it("answers from the document over SSE, with citations", async () => {
    convId = (await alice.post("/api/conversations")).body.conversation.id;
    const res = await alice.post(`/api/conversations/${convId}/messages`).send({ question: "How many days of annual leave do employees get?" });
    const events = parseSse(res.text);
    const done = events.find((e) => e.event === "done")!.data.message;
    expect(done.status).toBe("answered");
    expect(done.sources[0]).toMatchObject({ documentId: docId, versionNo: 1 });
    expect(done.sources.some((s: { excerpt: string }) => s.excerpt.includes("20 days"))).toBe(true);
    // Bob can't read Alice's conversation.
    expect((await bob.get(`/api/conversations/${convId}`)).status).toBe(404);
    const bobAsk = await bob.post(`/api/conversations/${convId}/messages`).send({ question: "leave?" });
    expect(bobAsk.status).toBe(404);
  });

  it("rejects re-uploading an identical file as a new version", async () => {
    const res = await alice.post(`/api/documents/${docId}/versions`).attach("file", Buffer.from(POLICY_V1), "leave-policy.md");
    expect(res.status).toBe(409);
  });

  it("answers only from the newest version once it is uploaded", async () => {
    const res = await upload(alice, `/api/documents/${docId}/versions`, "leave-policy-2025.md", POLICY_V2);
    expect(res.status).toBe(202);
    const doc = (await alice.get(`/api/documents/${docId}`)).body.document;
    expect(doc.versions.map((v: { versionNo: number; status: string }) => [v.versionNo, v.status])).toEqual([[2, "ready"], [1, "superseded"]]);

    const hits = await retrieve(aliceId, "how many days of paid annual leave");
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) {
      expect(h.versionNo).toBe(2);
      expect(h.content).not.toContain("20 days");
    }
    // Old version's text is purged from the database, not just hidden.
    const old = await pool.query(`SELECT count(*)::int n FROM chunks WHERE content LIKE '%20 days%' AND user_id=$1`, [aliceId]);
    expect(old.rows[0].n).toBe(0);
    // The earlier answer is flagged as based on an outdated version, with old excerpts removed.
    const msgs = (await alice.get(`/api/conversations/${convId}`)).body.messages;
    const prev = msgs.find((m: { role: string }) => m.role === "assistant");
    expect(prev.status).toBe("stale");
    expect(JSON.stringify(prev.sources)).not.toContain("20 days");
  });

  it("says it can't find an answer instead of guessing", async () => {
    const fresh = (await alice.post("/api/conversations")).body.conversation.id;
    const res = await alice.post(`/api/conversations/${fresh}/messages`).send({ question: "What is the capital of Mongolia?" });
    const done = parseSse(res.text).find((e) => e.event === "done")!.data.message;
    expect(done.status).toBe("not_found");
  });

  it("deletes the document, its content, and answers derived from it", async () => {
    const ask = await alice.post(`/api/conversations/${convId}/messages`).send({ question: "Can unused annual leave be carried over?" });
    expect(parseSse(ask.text).find((e) => e.event === "done")!.data.message.status).toBe("answered");

    expect((await alice.delete(`/api/documents/${docId}`)).status).toBe(200);
    const left = await pool.query(
      `SELECT (SELECT count(*) FROM chunks WHERE document_id=$1)::int AS chunks,
              (SELECT count(*) FROM document_versions WHERE document_id=$1)::int AS versions`, [docId],
    );
    expect(left.rows[0]).toEqual({ chunks: 0, versions: 0 });

    const msgs = (await alice.get(`/api/conversations/${convId}`)).body.messages;
    const assistant = msgs.filter((m: { role: string; status: string }) => m.role === "assistant" && m.status !== "not_found");
    expect(assistant.length).toBeGreaterThan(0);
    for (const m of assistant) {
      expect(m.status).toBe("redacted");
      expect(m.content).toBe("");
      expect(m.sources).toBeNull();
    }
    const anywhere = await pool.query(`SELECT count(*)::int n FROM messages WHERE user_id=$1 AND (content LIKE '%25 days%' OR sources::text LIKE '%25 days%')`, [aliceId]);
    expect(anywhere.rows[0].n).toBe(0);
  });

  it("deleting the account removes everything", async () => {
    await upload(bob, "/api/documents", "notes.md", "# Notes\n\nBob's private note about the quarterly budget.");
    expect((await bob.delete("/api/auth/me").set("Origin", "http://localhost:3000")).status).toBe(200);
    const left = await pool.query(`SELECT count(*)::int n FROM chunks WHERE user_id=$1`, [bobId]);
    expect(left.rows[0].n).toBe(0);
    expect((await bob.get("/api/documents")).status).toBe(401);
  });
});
