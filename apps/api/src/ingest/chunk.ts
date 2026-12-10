import type { Block } from "./parse.js";

export interface Chunk {
  ord: number;
  heading: string | null;
  /** Lines separated by "\n". Each line becomes one citable unit when we ask Claude. */
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
}

export interface ChunkOptions {
  /** Soft target; a chunk closes once it passes this many characters. */
  targetChars: number;
  /** Hard ceiling; single blocks longer than this are split on sentence boundaries. */
  maxChars: number;
}

const DEFAULTS: ChunkOptions = { targetChars: 1100, maxChars: 1500 };

function splitLong(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if ((cur + s).length > max && cur) { out.push(cur.trim()); cur = ""; }
    if (s.length > max) {
      for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max).trim());
      continue;
    }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Structure-aware chunking:
 *  - a heading starts a new chunk and is carried as context for everything under it
 *  - table rows are never split; a table that continues into a new chunk gets its
 *    header row repeated, so "row 47" still says what its columns mean
 *  - chunks track the page range they cover, for citations
 */
export function chunkBlocks(blocks: Block[], opts: Partial<ChunkOptions> = {}): Chunk[] {
  const { targetChars, maxChars } = { ...DEFAULTS, ...opts };
  const chunks: Chunk[] = [];
  const tableHeaders = new Map<number, string>();

  let heading: string | null = null;
  let lines: string[] = [];
  let size = 0;
  let pageStart: number | null = null;
  let pageEnd: number | null = null;
  let openTable: number | null = null;

  const flush = () => {
    if (lines.length === 0) return;
    chunks.push({ ord: chunks.length, heading, content: lines.join("\n"), pageStart, pageEnd });
    lines = []; size = 0; pageStart = null; pageEnd = null;
  };
  const add = (text: string, page: number | null) => {
    lines.push(text);
    size += text.length + 1;
    if (page !== null) {
      pageStart = pageStart === null ? page : Math.min(pageStart, page);
      pageEnd = pageEnd === null ? page : Math.max(pageEnd, page);
    }
  };

  for (const b of blocks) {
    if (b.kind === "heading") {
      flush();
      openTable = null;
      heading = b.text.slice(0, 200);
      continue;
    }
    if (b.kind === "row" && b.tableId !== undefined) {
      const header = tableHeaders.get(b.tableId);
      if (header === undefined) tableHeaders.set(b.tableId, b.text);
      if (size + b.text.length > maxChars) flush();
      // New chunk in the middle of a table: repeat the header row for context.
      if (lines.length === 0 && header !== undefined && header !== b.text) add(header, b.page);
      add(b.text, b.page);
      openTable = b.tableId;
      continue;
    }
    if (openTable !== null) { openTable = null; if (size >= targetChars * 0.6) flush(); }
    for (const piece of splitLong(b.text, maxChars)) {
      if (size + piece.length > maxChars) flush();
      add(piece, b.page);
      if (size >= targetChars) flush();
    }
  }
  flush();
  return chunks;
}
