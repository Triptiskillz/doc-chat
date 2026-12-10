import { describe, expect, it } from "vitest";
import { chunkBlocks } from "../src/ingest/chunk.js";
import { formatPages, itemsToLines, parseText, type Block } from "../src/ingest/parse.js";

describe("chunkBlocks", () => {
  it("repeats a table's header row when the table spans chunks", () => {
    const header = "Plan | Price | Seats";
    const blocks: Block[] = [{ kind: "row", text: header, page: 1, tableId: 1 }];
    for (let i = 0; i < 60; i++) {
      blocks.push({ kind: "row", text: `Plan ${i} | USD ${i * 10} | ${i}`, page: 1 + Math.floor(i / 20), tableId: 1 });
    }
    const chunks = chunkBlocks(blocks, { targetChars: 300, maxChars: 400 });
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) expect(c.content.split("\n")[0]).toBe(header);
    // No data row is lost or duplicated.
    const rows = chunks.flatMap((c) => c.content.split("\n").filter((l) => l !== header));
    expect(rows).toHaveLength(60);
  });

  it("carries the heading and tracks page ranges", () => {
    const blocks: Block[] = [
      { kind: "heading", text: "4. Termination", page: 3 },
      { kind: "para", text: "Either party may terminate with 30 days notice.", page: 3 },
      { kind: "para", text: "Fees paid are non-refundable.", page: 4 },
      { kind: "heading", text: "5. Liability", page: 4 },
      { kind: "para", text: "Liability is capped at fees paid in 12 months.", page: 5 },
    ];
    const chunks = chunkBlocks(blocks);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toMatchObject({ heading: "4. Termination", pageStart: 3, pageEnd: 4 });
    expect(chunks[1]).toMatchObject({ heading: "5. Liability", pageStart: 5, pageEnd: 5 });
  });

  it("splits a very long paragraph without losing text", () => {
    const sentence = "This sentence is part of a very long paragraph. ";
    const text = sentence.repeat(100).trim();
    const chunks = chunkBlocks([{ kind: "para", text, page: 1 }], { targetChars: 500, maxChars: 600 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(600);
    expect(chunks.map((c) => c.content).join(" ").replace(/\s+/g, " ")).toBe(text);
  });
});

describe("parseText", () => {
  it("parses markdown headings and tables", () => {
    const doc = parseText("# Pricing\n\nIntro text.\n\n| Plan | Price |\n|---|---|\n| Basic | 10 |\n| Pro | 20 |\n\nAfter.");
    expect(doc.blocks.map((b) => [b.kind, b.text])).toEqual([
      ["heading", "Pricing"], ["para", "Intro text."],
      ["row", "Plan | Price"], ["row", "Basic | 10"], ["row", "Pro | 20"], ["para", "After."],
    ]);
  });
});

describe("itemsToLines", () => {
  it("joins words on a line and separates widely spaced columns", () => {
    const item = (str: string, x: number, y: number) => ({ str, x, y, width: str.length * 5, fontSize: 10 });
    const lines = itemsToLines([
      item("Total", 50, 700), item("revenue", 80, 700), item("1,200", 300, 700),
      item("Next", 50, 680), item("line", 75, 681),
    ]);
    expect(lines.map((l) => l.cells)).toEqual([["Total revenue", "1,200"], ["Next line"]]);
  });
});

describe("formatPages", () => {
  it("collapses ranges", () => expect(formatPages([1, 2, 3, 7, 9, 10])).toBe("pp. 1–3, p. 7, pp. 9–10"));
});
