import { describe, expect, it } from "vitest";
import { createCitationParser, formatPassages, parseDuration } from "../src/lib/answer-local.js";
import type { AnswerEvent, SourceRef } from "../src/lib/answer.js";
import type { RetrievedChunk } from "../src/lib/retrieval.js";

const chunk = (content: string, title = "Travel Policy"): RetrievedChunk => ({
  id: "c", documentId: "d", versionId: "v", versionNo: 2, title, filename: "policy.pdf", heading: "Hotels",
  content, pageStart: 3, pageEnd: 3, similarity: 0.7, keywordHit: true, score: 1,
});
const chunks = [
  chunk("City | Nightly limit\nLondon | £220\nParis | €200"),
  chunk("Bookings go through the travel portal.", "Booking Guide"),
];
const sources = (): SourceRef[] => chunks.map((c, i) => ({
  index: i + 1, chunkId: c.id, documentId: c.documentId, versionId: c.versionId, versionNo: c.versionNo, title: c.title,
  filename: c.filename, pageStart: c.pageStart, pageEnd: c.pageEnd, heading: c.heading, excerpt: c.content, quotes: [],
}));

/** Feed text in the given pieces, as a stream would. */
function run(pieces: string[]) {
  const srcs = sources();
  const events: AnswerEvent[] = [];
  const p = createCitationParser(srcs, chunks, (e) => events.push(e));
  for (const t of pieces) p.push(t);
  const { segments, invalidCitations } = p.end();
  const streamed = events.filter((e) => e.type === "text").map((e) => (e as { text: string }).text).join("");
  return { segments, invalidCitations, srcs, streamed };
}

describe("local model citations", () => {
  it("numbers passages and lines", () => {
    expect(formatPassages(chunks)).toContain("[S1] Travel Policy (policy.pdf, version 2, p. 3), section: Hotels\nS1.L1: City | Nightly limit\nS1.L2: London | £220\nS1.L3: Paris | €200");
  });

  it("turns markers into citations with the verbatim line as the quote", () => {
    const r = run(["The Paris limit is €200 [S1.L3]. Book via the portal [S2.L1]."]);
    expect(r.segments).toEqual([
      { text: "The Paris limit is €200", citations: [1] },
      { text: ". Book via the portal", citations: [2] },
      { text: ".", citations: [] },
    ]);
    expect(r.srcs[0]!.quotes).toEqual(["Paris | €200"]);
    expect(r.srcs[1]!.quotes).toEqual(["Bookings go through the travel portal."]);
    expect(r.streamed).not.toContain("[S");
  });

  it("handles markers split across stream chunks, and lists of ids", () => {
    const r = run(["London is £220 [", "S1", ".L", "2, S1.L1", "] and more."]);
    expect(r.segments[0]).toEqual({ text: "London is £220", citations: [1] });
    expect(r.srcs[0]!.quotes).toEqual(["London | £220", "City | Nightly limit"]);
    expect(r.segments[1]).toEqual({ text: " and more.", citations: [] });
    expect(r.streamed).not.toContain("[");
  });

  it("drops ids that don't exist, so the answer is left uncited", () => {
    const r = run(["Rome is €300 [S1.L9] [S7.L1]."]);
    expect(r.invalidCitations).toBe(2);
    expect(r.segments.every((s) => s.citations.length === 0)).toBe(true);
    expect(r.srcs.every((s) => s.quotes.length === 0)).toBe(true);
  });

  it("trims unusual spaces before a marker", () => {
    const r = run(["Approved by a Manager\u202f[S1.L3]."]);
    expect(r.segments[0]).toEqual({ text: "Approved by a Manager", citations: [1] });
  });

  it("accepts 【】 citations and strips markdown bold (gpt-oss style)", () => {
    const r = run(["The limit is **€200**【S1", ".L3】."]);
    expect(r.segments[0]).toEqual({ text: "The limit is €200", citations: [1] });
    expect(r.srcs[0]!.quotes).toEqual(["Paris | €200"]);
    expect(r.streamed).not.toMatch(/[【】*]/);
  });

  it("parses rate-limit reset times", () => {
    expect(parseDuration("36.997s")).toBeCloseTo(36.997);
    expect(parseDuration("1m2.5s")).toBeCloseTo(62.5);
    expect(parseDuration("450ms")).toBeCloseTo(0.45);
    expect(parseDuration("12")).toBe(12);
    expect(parseDuration("12m57.6s")).toBeCloseTo(777.6);
    expect(parseDuration(null)).toBeNull();
  });

  it("leaves ordinary brackets alone", () => {
    const r = run(["See clause [4] and [note]", " here."]);
    expect(r.streamed).toBe("See clause [4] and [note] here.");
    expect(r.segments).toEqual([{ text: "See clause [4] and [note] here.", citations: [] }]);
  });

  it("flushes an unfinished bracket at the end", () => {
    expect(run(["Total [S1"]).streamed).toBe("Total [S1");
  });
});
