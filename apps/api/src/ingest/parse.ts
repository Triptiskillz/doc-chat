import { extractTextItems, getDocumentProxy } from "unpdf";
import mammoth from "mammoth";

/**
 * Parsed document = ordered blocks, each tagged with the page it came from.
 * Tables are kept as rows ("a | b | c") so a row's cells stay together and the
 * chunker can repeat the header row when a table spans chunks.
 */
export type BlockKind = "heading" | "para" | "row";
export interface Block {
  kind: BlockKind;
  text: string;
  page: number | null;
  /** Rows of the same table share a tableId; the first row is treated as the header. */
  tableId?: number;
}
export interface ParsedDoc {
  blocks: Block[];
  pageCount: number | null;
  warnings: string[];
}

export class UnsupportedDocumentError extends Error {}

export const SUPPORTED_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
};

export function detectKind(filename: string, mime: string): string | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (["pdf", "docx", "txt", "md", "markdown", "csv"].includes(ext)) return ext === "markdown" ? "md" : ext;
  return SUPPORTED_TYPES[mime] ?? null;
}

export async function parseDocument(buf: Buffer, kind: string): Promise<ParsedDoc> {
  switch (kind) {
    case "pdf": return parsePdf(buf);
    case "docx": return parseDocx(buf);
    case "md":
    case "txt": return parseText(buf.toString("utf8"));
    case "csv": return parseCsv(buf.toString("utf8"));
    default: throw new UnsupportedDocumentError(`Unsupported file type: ${kind}`);
  }
}

// ---------------------------------------------------------------- PDF

interface Item { str: string; x: number; y: number; width: number; fontSize: number }
interface Line { y: number; fontSize: number; cells: string[]; text: string }

/** Group positioned text items into visual lines; big horizontal gaps become cell separators. */
export function itemsToLines(items: Item[]): Line[] {
  const usable = items.filter((i) => i.str.trim().length > 0);
  usable.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Item[][] = [];
  for (const it of usable) {
    const row = rows[rows.length - 1];
    const tol = Math.max(2, (it.fontSize || 10) * 0.45);
    if (row && Math.abs(row[0]!.y - it.y) <= tol) row.push(it);
    else rows.push([it]);
  }
  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const fontSize = median(row.map((r) => r.fontSize || 10));
    const cells: string[] = [];
    let current = "";
    let prevEnd: number | null = null;
    for (const it of row) {
      const gap = prevEnd === null ? 0 : it.x - prevEnd;
      if (prevEnd !== null && gap > fontSize * 1.6) {
        cells.push(current.trim());
        current = it.str;
      } else if (prevEnd !== null && gap > fontSize * 0.15 && !current.endsWith(" ") && !it.str.startsWith(" ")) {
        current += " " + it.str;
      } else {
        current += it.str;
      }
      prevEnd = it.x + it.width;
    }
    cells.push(current.trim());
    const clean = cells.map((c) => c.replace(/\s+/g, " ")).filter(Boolean);
    return { y: row[0]!.y, fontSize, cells: clean, text: clean.join(" ") };
  });
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

const normalizeForRepeat = (s: string) => s.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();

async function parsePdf(buf: Buffer): Promise<ParsedDoc> {
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buf));
  } catch (err) {
    const msg = String((err as Error)?.message ?? err);
    if (/password/i.test(msg)) throw new UnsupportedDocumentError("This PDF is password-protected. Remove the password and upload it again.");
    throw new UnsupportedDocumentError("This file could not be read as a PDF. It may be damaged.");
  }
  const { totalPages, items } = await extractTextItems(pdf);
  const pages = items.map((pageItems) => itemsToLines(pageItems as Item[]));

  // Running headers/footers (page numbers, "Confidential", document titles) repeat on most pages
  // and pollute every chunk. Drop lines near the top/bottom that repeat on >= half the pages.
  const edgeCounts = new Map<string, number>();
  for (const lines of pages) {
    const edges = new Set([...lines.slice(0, 2), ...lines.slice(-2)].map((l) => normalizeForRepeat(l.text)));
    for (const e of edges) edgeCounts.set(e, (edgeCounts.get(e) ?? 0) + 1);
  }
  const repeatThreshold = Math.max(3, Math.ceil(totalPages * 0.5));
  const isRepeated = (l: Line) => (edgeCounts.get(normalizeForRepeat(l.text)) ?? 0) >= repeatThreshold;

  const blocks: Block[] = [];
  const emptyPages: number[] = [];
  let tableSeq = 0;
  const bodySizes = pages.flat().map((l) => l.fontSize);
  const bodyFont = median(bodySizes) || 10;

  pages.forEach((lines, idx) => {
    const page = idx + 1;
    const kept = lines.filter((l, i) => !((i < 2 || i >= lines.length - 2) && isRepeated(l)));
    const charCount = kept.reduce((n, l) => n + l.text.length, 0);
    if (charCount < 20) { emptyPages.push(page); return; }

    let para: string[] = [];
    let prevY: number | null = null;
    let inTable: number | null = null;
    const flushPara = () => {
      if (para.length) blocks.push({ kind: "para", text: para.join(" ").replace(/-\s(?=[a-z])/g, ""), page });
      para = [];
    };
    for (const l of kept) {
      const isRow = l.cells.length >= 2 && l.text.length < 600;
      const isHeading = !isRow && l.fontSize >= bodyFont * 1.2 && l.text.length <= 120;
      const bigGap = prevY !== null && prevY - l.y > l.fontSize * 1.9;
      prevY = l.y;
      if (isRow) {
        flushPara();
        if (inTable === null) inTable = ++tableSeq;
        blocks.push({ kind: "row", text: l.cells.join(" | "), page, tableId: inTable });
        continue;
      }
      inTable = null;
      if (isHeading) { flushPara(); blocks.push({ kind: "heading", text: l.text, page }); continue; }
      if (bigGap) flushPara();
      para.push(l.text);
      // A line ending a sentence with a short length usually ends a paragraph.
      if (/[.:;!?]$/.test(l.text) && l.text.length < 60) flushPara();
    }
    flushPara();
  });

  const warnings: string[] = [];
  if (emptyPages.length === totalPages) {
    throw new UnsupportedDocumentError(
      "No readable text was found in this PDF. It is probably a scanned image; OCR is not supported yet.",
    );
  }
  if (emptyPages.length > 0) {
    warnings.push(
      `${emptyPages.length} of ${totalPages} pages have no readable text (likely scanned images or blank) and can't be searched: ${formatPages(emptyPages)}.`,
    );
  }
  return { blocks, pageCount: totalPages, warnings };
}

export function formatPages(pages: number[]): string {
  const ranges: string[] = [];
  let start = pages[0]!;
  let prev = start;
  for (const p of [...pages.slice(1), Infinity]) {
    if (p === prev + 1) { prev = p; continue; }
    ranges.push(start === prev ? `p. ${start}` : `pp. ${start}–${prev}`);
    start = p; prev = p;
  }
  return ranges.slice(0, 12).join(", ") + (ranges.length > 12 ? ", …" : "");
}

// ---------------------------------------------------------------- DOCX

const decode = (s: string) =>
  s.replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, " ").trim();

async function parseDocx(buf: Buffer): Promise<ParsedDoc> {
  const { value: html, messages } = await mammoth.convertToHtml({ buffer: buf });
  const blocks: Block[] = [];
  let tableSeq = 0;
  // mammoth emits a flat, predictable subset of HTML; tables are handled first so their
  // inner <p> tags don't get emitted as paragraphs.
  const re = /<table>([\s\S]*?)<\/table>|<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>|<(?:p|li)[^>]*>([\s\S]*?)<\/(?:p|li)>/g;
  for (const m of html.matchAll(re)) {
    if (m[1] !== undefined) {
      const tableId = ++tableSeq;
      for (const tr of m[1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
        const cells = [...tr[1]!.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => decode(c[1]!));
        if (cells.some(Boolean)) blocks.push({ kind: "row", text: cells.join(" | "), page: null, tableId });
      }
    } else if (m[2] !== undefined) {
      const t = decode(m[2]);
      if (t) blocks.push({ kind: "heading", text: t, page: null });
    } else if (m[3] !== undefined) {
      const t = decode(m[3]);
      if (t) blocks.push({ kind: "para", text: t, page: null });
    }
  }
  if (blocks.length === 0) throw new UnsupportedDocumentError("No readable text was found in this Word document.");
  const warnings = messages.some((m) => m.type === "error") ? ["Some parts of this document could not be converted."] : [];
  return { blocks, pageCount: null, warnings };
}

// ---------------------------------------------------------------- Text / Markdown / CSV

export function parseText(text: string): ParsedDoc {
  const blocks: Block[] = [];
  let tableSeq = 0;
  let inTable: number | null = null;
  let para: string[] = [];
  const flush = () => { if (para.length) blocks.push({ kind: "para", text: para.join(" "), page: null }); para = []; };
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (/^\|?\s*:?-{3,}/.test(line) && line.includes("|")) continue; // markdown table separator
    if (line.startsWith("|") && line.endsWith("|") && line.length > 2) {
      flush();
      if (inTable === null) inTable = ++tableSeq;
      const cells = line.slice(1, -1).split("|").map((c) => c.trim());
      blocks.push({ kind: "row", text: cells.join(" | "), page: null, tableId: inTable });
      continue;
    }
    inTable = null;
    if (!line) { flush(); continue; }
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) { flush(); blocks.push({ kind: "heading", text: h[1]!, page: null }); continue; }
    para.push(line);
  }
  flush();
  if (blocks.length === 0) throw new UnsupportedDocumentError("This file is empty.");
  return { blocks, pageCount: null, warnings: [] };
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur.trim()); cur = ""; }
    else cur += c;
  }
  out.push(cur.trim());
  return out;
}

function parseCsv(text: string): ParsedDoc {
  const lines = text.replace(/\r\n?/g, "\n").split("\n").filter((l) => l.trim());
  if (lines.length === 0) throw new UnsupportedDocumentError("This file is empty.");
  const blocks: Block[] = lines.map((l) => ({ kind: "row" as const, text: parseCsvLine(l).join(" | "), page: null, tableId: 1 }));
  return { blocks, pageCount: null, warnings: [] };
}
