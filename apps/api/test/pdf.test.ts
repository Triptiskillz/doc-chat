import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts, type PDFFont } from "pdf-lib";
import { parseDocument, UnsupportedDocumentError } from "../src/ingest/parse.js";
import { chunkBlocks } from "../src/ingest/chunk.js";

async function makePdf(build: (doc: PDFDocument, font: PDFFont) => void) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  build(doc, font);
  return Buffer.from(await doc.save());
}

describe("PDF parsing", () => {
  it("keeps table rows together, drops running footers, and reports blank pages", async () => {
    const buf = await makePdf((doc, font) => {
      for (let p = 1; p <= 4; p++) {
        const page = doc.addPage([600, 800]);
        page.drawText(`Acme Corp Confidential - Page ${p}`, { x: 50, y: 30, size: 9, font });
        if (p === 3) continue; // a "scanned" page: footer only
        if (p === 1) {
          page.drawText("Fee Schedule", { x: 50, y: 740, size: 20, font });
          page.drawText("The following fees apply to all accounts.", { x: 50, y: 700, size: 11, font });
          const rows = [["Service", "Fee", "Due"], ["Setup", "500 USD", "On signing"], ["Support", "120 USD / month", "Monthly"]];
          rows.forEach((r, i) => r.forEach((cell, j) => page.drawText(cell, { x: 50 + j * 170, y: 660 - i * 20, size: 11, font })));
        } else {
          page.drawText(`Body text for page ${p} explains the terms in more detail.`, { x: 50, y: 700, size: 11, font });
        }
      }
    });
    const parsed = await parseDocument(buf, "pdf");
    expect(parsed.pageCount).toBe(4);
    const texts = parsed.blocks.map((b) => b.text);
    expect(texts.some((t) => t.includes("Confidential"))).toBe(false);
    expect(parsed.blocks.filter((b) => b.kind === "row").map((b) => b.text)).toEqual([
      "Service | Fee | Due", "Setup | 500 USD | On signing", "Support | 120 USD / month | Monthly",
    ]);
    expect(parsed.blocks.find((b) => b.kind === "heading")?.text).toBe("Fee Schedule");
    expect(parsed.warnings.join(" ")).toMatch(/1 of 4 pages.*p\. 3/);

    const chunks = chunkBlocks(parsed.blocks);
    expect(chunks[0]).toMatchObject({ heading: "Fee Schedule", pageStart: 1 });
  });

  it("rejects a PDF with no text at all", async () => {
    const buf = await makePdf((doc) => { doc.addPage(); doc.addPage(); });
    await expect(parseDocument(buf, "pdf")).rejects.toBeInstanceOf(UnsupportedDocumentError);
  });

  it("rejects a file that isn't a PDF", async () => {
    await expect(parseDocument(Buffer.from("hello"), "pdf")).rejects.toBeInstanceOf(UnsupportedDocumentError);
  });
});
