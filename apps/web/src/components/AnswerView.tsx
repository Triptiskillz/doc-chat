"use client";

import { useState } from "react";
import { pageLabel, type Message, type Source } from "@/lib/api";

/**
 * Renders a saved answer: the text with numbered citation markers after each cited
 * passage, then the cited sources with the exact quoted text. The quotes come from the
 * API's citation data, not from the model's prose, so they are verbatim from the document.
 */
export function AnswerView({ message }: { message: Message }) {
  const [openSource, setOpenSource] = useState<number | null>(null);
  const [showUncited, setShowUncited] = useState(false);

  if (message.status === "redacted") {
    return <Notice tone="stone">This answer was removed because a document it quoted was deleted.</Notice>;
  }

  const sources = message.sources ?? [];
  const segments = message.segments ?? [{ text: message.content, citations: [] }];
  const citedIdx = new Set(segments.flatMap((s) => s.citations));
  const cited = sources.filter((s) => citedIdx.has(s.index));
  const uncited = sources.filter((s) => !citedIdx.has(s.index) && !s.superseded);
  // Renumber cited sources 1..n in order of first appearance, for readable markers.
  const order = [...new Set(segments.flatMap((s) => s.citations))];
  const num = (idx: number) => order.indexOf(idx) + 1;

  return (
    <div className="space-y-3">
      {message.status === "not_found" && <Notice tone="amber">Not found in your documents</Notice>}
      {message.status === "unsupported" && (
        <Notice tone="amber">This reply doesn&apos;t cite any passage from your documents. Don&apos;t rely on it without checking.</Notice>
      )}
      {message.status === "stale" && (
        <Notice tone="amber">A document this answer used has since been replaced by a newer version. Ask again to get an answer from the current version.</Notice>
      )}
      {message.status === "error" && <Notice tone="red">{message.content}</Notice>}

      {message.status !== "error" && (
        <div className="whitespace-pre-wrap text-sm leading-relaxed text-stone-800">
          {segments.map((s, i) => (
            <span key={i}>
              {s.text}
              {s.citations.map((c) => (
                <button
                  key={c}
                  onClick={() => setOpenSource(openSource === c ? null : c)}
                  className="mx-0.5 inline-flex h-4 min-w-4 -translate-y-1 items-center justify-center rounded bg-sky-100 px-1 text-[10px] font-semibold text-sky-800 hover:bg-sky-200"
                  title="Show source"
                >{num(c)}</button>
              ))}
            </span>
          ))}
        </div>
      )}

      {cited.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">Sources</p>
          {[...cited].sort((a, b) => num(a.index) - num(b.index)).map((s) => (
            <SourceCard key={s.index} source={s} n={num(s.index)} open={openSource === s.index} onToggle={() => setOpenSource(openSource === s.index ? null : s.index)} />
          ))}
        </div>
      )}

      {uncited.length > 0 && (
        <div>
          <button onClick={() => setShowUncited(!showUncited)} className="text-xs text-stone-500 underline">
            {showUncited ? "Hide" : "Show"} {uncited.length} other passage{uncited.length === 1 ? "" : "s"} that were searched but not used
          </button>
          {showUncited && (
            <div className="mt-1.5 space-y-1.5">
              {uncited.map((s) => <SourceCard key={s.index} source={s} open onToggle={() => {}} muted />)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SourceCard({ source: s, n, open, onToggle, muted }: { source: Source; n?: number; open: boolean; onToggle: () => void; muted?: boolean }) {
  const page = pageLabel(s);
  const quotes = s.quotes ?? [];
  return (
    <div className={`rounded-md border text-xs ${open ? "border-sky-300 bg-sky-50/50" : "border-stone-200 bg-white"} ${muted ? "opacity-75" : ""}`}>
      <button onClick={onToggle} className="flex w-full items-center gap-2 px-3 py-2 text-left">
        {n !== undefined && <span className="inline-flex h-4 min-w-4 items-center justify-center rounded bg-sky-100 px-1 text-[10px] font-semibold text-sky-800">{n}</span>}
        <span className="font-medium text-stone-800">{s.title}</span>
        <span className="text-stone-500">
          {s.filename} · v{s.versionNo}{page ? ` · ${page}` : ""}{s.heading ? ` · ${s.heading}` : ""}
        </span>
        {s.superseded && <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] text-stone-500">replaced by a newer version</span>}
      </button>
      {open && !s.superseded && (
        <div className="space-y-2 border-t border-stone-200 px-3 py-2">
          {quotes.map((q, i) => (
            <blockquote key={i} className="border-l-2 border-sky-400 pl-2 whitespace-pre-wrap text-stone-800">{q}</blockquote>
          ))}
          {s.excerpt && (
            <details open={quotes.length === 0}>
              <summary className="cursor-pointer text-stone-500">Full passage</summary>
              <p className="mt-1 whitespace-pre-wrap text-stone-600">{s.excerpt}</p>
            </details>
          )}
        </div>
      )}
      {open && s.superseded && (
        <p className="border-t border-stone-200 px-3 py-2 text-stone-500">The text of this version was deleted when a newer version was uploaded.</p>
      )}
    </div>
  );
}

function Notice({ tone, children }: { tone: "amber" | "red" | "stone"; children: React.ReactNode }) {
  const cls = { amber: "bg-amber-50 text-amber-900 border-amber-200", red: "bg-red-50 text-red-800 border-red-200", stone: "bg-stone-100 text-stone-600 border-stone-200" }[tone];
  return <p className={`rounded-md border px-3 py-1.5 text-xs font-medium ${cls}`}>{children}</p>;
}
