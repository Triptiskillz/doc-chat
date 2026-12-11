"use client";

import { useRef, useState, type DragEvent } from "react";
import { api, type DocumentItem, type Version } from "@/lib/api";
import { useDialog } from "./Dialog";

const ACCEPT = ".pdf,.docx,.txt,.md,.markdown,.csv";
const MAX_MB = 25;

function formatSize(n: number) {
  return n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function StatusBadge({ v }: { v: Version }) {
  const styles: Record<Version["status"], string> = {
    processing: "bg-amber-100 text-amber-800",
    ready: "bg-emerald-100 text-emerald-800",
    failed: "bg-red-100 text-red-800",
    superseded: "bg-stone-100 text-stone-500",
  };
  const label = { processing: "Processing…", ready: "Ready", failed: "Failed", superseded: "Replaced" }[v.status];
  return <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${styles[v.status]}`}>{label}</span>;
}

export function DocumentsPanel(props: {
  documents: DocumentItem[];
  scope: string[];
  setScope: (fn: (s: string[]) => string[]) => void;
  onChange: () => Promise<void>;
  onError: (err: unknown) => void;
}) {
  const { documents, scope, setScope, onChange, onError } = props;
  const dialog = useDialog();
  const fileInput = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const [versionTarget, setVersionTarget] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  function tooBig(f: File) {
    if (f.size > MAX_MB * 1024 * 1024) { setNotice(`${f.name} is larger than ${MAX_MB} MB.`); return true; }
    return false;
  }

  async function uploadFiles(files: File[]) {
    setNotice(null);
    setBusy(true);
    for (const f of files) {
      if (tooBig(f)) continue;
      // If a document with the same file name exists, a new upload is most likely a newer version of it.
      const sameName = documents.find((d) => d.versions[0]?.filename === f.name);
      try {
        const choice = sameName
          ? await dialog.choose({
              title: `"${sameName.title}" already exists`,
              message: <>You&apos;re uploading <span className="font-medium text-stone-800">{f.name}</span>. Is it a newer version of that document?</>,
              choices: [
                { value: "version", label: "Upload as a new version", description: "Answers will only use the new version. The old version's text is deleted.", tone: "primary" },
                { value: "separate", label: "Keep both as separate documents", description: "Both stay searchable." },
              ],
            })
          : "separate";
        if (choice === "version") await api.uploadVersion(sameName!.id, f);
        else if (choice === "separate") await api.upload(f);
      } catch (err) { onError(err); }
    }
    setBusy(false);
    await onChange();
  }

  async function uploadVersion(file: File) {
    if (!versionTarget || tooBig(file)) return;
    setBusy(true);
    try { await api.uploadVersion(versionTarget, file); } catch (err) { onError(err); }
    setBusy(false);
    setVersionTarget(null);
    await onChange();
  }

  async function rename(d: DocumentItem) {
    const title = await dialog.prompt({ title: "Rename document", label: "Title", defaultValue: d.title, confirmLabel: "Rename" });
    if (!title || title === d.title) return;
    try { await api.renameDocument(d.id, title); await onChange(); } catch (err) { onError(err); }
  }

  async function remove(d: DocumentItem) {
    const ok = await dialog.confirm({
      title: `Delete "${d.title}"?`,
      message: (
        <ul className="list-disc space-y-1 pl-5">
          <li>All {d.versions.length > 1 ? `${d.versions.length} versions` : "versions"} and all text taken from it are permanently deleted.</li>
          <li>Past answers that quoted it are removed from your conversations.</li>
          <li>This can&apos;t be undone.</li>
        </ul>
      ),
      confirmLabel: "Delete document",
      danger: true,
    });
    if (!ok) return;
    try { await api.deleteDocument(d.id); await onChange(); } catch (err) { onError(err); }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    void uploadFiles([...e.dataTransfer.files]);
  }

  const toggleScope = (id: string) => setScope((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between px-4 pt-3 pb-1">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Documents</h2>
        {scope.length > 0 && (
          <button onClick={() => setScope(() => [])} className="text-xs text-stone-500 underline">Search all</button>
        )}
      </div>

      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`mx-3 mb-2 rounded-lg border-2 border-dashed px-3 py-3 text-center text-xs ${dragging ? "border-stone-500 bg-stone-100" : "border-stone-300"}`}
      >
        <button disabled={busy} onClick={() => fileInput.current?.click()} className="rounded-md bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-700 disabled:opacity-50">
          {busy ? "Uploading…" : "Upload documents"}
        </button>
        <p className="mt-1.5 text-stone-500">or drop files here · PDF, Word, text, Markdown, CSV · up to {MAX_MB} MB</p>
        <input ref={fileInput} type="file" multiple accept={ACCEPT} hidden onChange={(e) => { void uploadFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
        <input ref={versionInput} type="file" accept={ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadVersion(f); e.target.value = ""; }} />
      </div>
      {notice && <p className="mx-3 mb-2 rounded bg-amber-50 px-2 py-1 text-xs text-amber-800">{notice}</p>}

      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {documents.length === 0 && <li className="px-2 py-2 text-xs text-stone-400">Upload a document to start asking questions about it.</li>}
        {documents.map((d) => {
          const latest = d.versions[0];
          const current = d.versions.find((v) => v.id === d.currentVersionId);
          const pending = latest && latest.id !== d.currentVersionId ? latest : null;
          const warnings = current?.warnings ?? [];
          const open = expanded === d.id;
          const searchable = current?.status === "ready";
          return (
            <li key={d.id} className="mb-1 rounded-md border border-transparent hover:border-stone-200">
              <div className="flex items-start gap-2 px-2 py-1.5">
                <input
                  type="checkbox" className="mt-1" disabled={!searchable} checked={scope.includes(d.id)} onChange={() => toggleScope(d.id)}
                  title={searchable ? "Only search selected documents" : "Not searchable yet"}
                />
                <button onClick={() => setExpanded(open ? null : d.id)} className="min-w-0 flex-1 text-left">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{d.title}</span>
                    {warnings.length > 0 && <span title="This document has warnings" className="text-amber-600">⚠</span>}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-stone-500">
                    {current && <span>v{current.versionNo}</span>}
                    {current && <StatusBadge v={current} />}
                    {pending && <><span>v{pending.versionNo}</span><StatusBadge v={pending} /></>}
                    {!current && !pending && latest && <StatusBadge v={latest} />}
                  </div>
                </button>
              </div>
              {open && (
                <div className="space-y-2 px-3 pb-2 text-xs">
                  {pending?.status === "processing" && current && (
                    <p className="rounded bg-amber-50 px-2 py-1 text-amber-800">Version {pending.versionNo} is processing. Answers use version {current.versionNo} until it is ready, then switch over; older versions are never searched.</p>
                  )}
                  {pending?.status === "failed" && (
                    <p className="rounded bg-red-50 px-2 py-1 text-red-800">Version {pending.versionNo} failed: {pending.error}{current ? ` Answers still use version ${current.versionNo}.` : ""}</p>
                  )}
                  {warnings.map((w, i) => <p key={i} className="rounded bg-amber-50 px-2 py-1 text-amber-800">⚠ {w}</p>)}
                  <ul className="space-y-0.5 text-stone-600">
                    {d.versions.map((v) => (
                      <li key={v.id} className="flex items-center gap-1.5">
                        <span className="w-6 shrink-0">v{v.versionNo}</span>
                        <span className="min-w-0 flex-1 truncate" title={v.filename}>{v.filename}</span>
                        <span className="shrink-0 text-stone-400">{formatSize(v.sizeBytes)}{v.pageCount ? ` · ${v.pageCount} p` : ""}</span>
                        <StatusBadge v={v} />
                      </li>
                    ))}
                  </ul>
                  {d.versions.some((v) => v.status === "superseded") && (
                    <p className="text-stone-400">Replaced versions keep only their name and size; their text has been deleted.</p>
                  )}
                  <div className="flex gap-3 pt-1">
                    <button onClick={() => { setVersionTarget(d.id); versionInput.current?.click(); }} className="font-medium text-stone-800 underline">Upload new version</button>
                    <button onClick={() => rename(d)} className="text-stone-600 underline">Rename</button>
                    <button onClick={() => remove(d)} className="text-red-700 underline">Delete</button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
