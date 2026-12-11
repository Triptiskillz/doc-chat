"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

/**
 * In-app replacements for window.confirm / window.prompt. Each call returns a promise, so
 * callers read like the built-ins: `if (!(await dialog.confirm({...}))) return;`
 */

interface Choice { value: string; label: string; description?: string; tone?: "primary" | "danger" | "default" }

interface ConfirmOptions { title: string; message?: ReactNode; confirmLabel?: string; danger?: boolean }
interface PromptOptions {
  title: string; label: string; defaultValue?: string; confirmLabel?: string; maxLength?: number;
  danger?: boolean;
  /** The confirm button stays disabled until the input equals this exactly (for destructive actions). */
  mustMatch?: string;
}
interface ChooseOptions { title: string; message?: ReactNode; choices: Choice[] }

type Request =
  | ({ kind: "confirm"; resolve: (v: boolean) => void } & ConfirmOptions)
  | ({ kind: "prompt"; resolve: (v: string | null) => void } & PromptOptions)
  | ({ kind: "choose"; resolve: (v: string | null) => void } & ChooseOptions);

interface DialogApi {
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  prompt: (o: PromptOptions) => Promise<string | null>;
  choose: (o: ChooseOptions) => Promise<string | null>;
}

const DialogContext = createContext<DialogApi | null>(null);

export function useDialog(): DialogApi {
  const ctx = useContext(DialogContext);
  if (!ctx) throw new Error("useDialog must be used inside <DialogProvider>");
  return ctx;
}

export function DialogProvider({ children }: { children: ReactNode }) {
  const [req, setReq] = useState<Request | null>(null);

  const confirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => setReq({ kind: "confirm", resolve, ...o })), []);
  const prompt = useCallback((o: PromptOptions) => new Promise<string | null>((resolve) => setReq({ kind: "prompt", resolve, ...o })), []);
  const choose = useCallback((o: ChooseOptions) => new Promise<string | null>((resolve) => setReq({ kind: "choose", resolve, ...o })), []);

  const close = (value: boolean | string | null) => {
    if (!req) return;
    if (req.kind === "confirm") req.resolve(value === true);
    else req.resolve(typeof value === "string" ? value : null);
    setReq(null);
  };

  return (
    <DialogContext.Provider value={{ confirm, prompt, choose }}>
      {children}
      {req && <DialogView req={req} onClose={close} />}
    </DialogContext.Provider>
  );
}

const btn = {
  default: "rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-700 hover:bg-stone-50",
  primary: "rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-40",
  danger: "rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-40",
};

function DialogView({ req, onClose }: { req: Request; onClose: (v: boolean | string | null) => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState(req.kind === "prompt" ? req.defaultValue ?? "" : "");
  const cancelValue = req.kind === "confirm" ? false : null;
  const closeRef = useRef(() => onClose(cancelValue));
  useEffect(() => { closeRef.current = () => onClose(cancelValue); });

  // Focus the first field or the safe button, close on Escape, and restore focus afterwards.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = panel.current?.querySelector<HTMLElement>("input, [data-autofocus]");
    first?.focus();
    if (first instanceof HTMLInputElement) first.select();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); closeRef.current(); }
      // Keep Tab inside the dialog.
      if (e.key === "Tab" && panel.current) {
        const items = [...panel.current.querySelectorAll<HTMLElement>("button, input")].filter((el) => !el.hasAttribute("disabled"));
        if (items.length === 0) return;
        const [firstEl, lastEl] = [items[0]!, items[items.length - 1]!];
        if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
        else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); previous?.focus?.(); };
  }, []);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (req.kind === "prompt") { const v = value.trim(); if (v && (!req.mustMatch || v === req.mustMatch)) onClose(v); }
    else if (req.kind === "confirm") onClose(true);
  }

  const message = req.kind === "prompt" ? null : req.message;
  const danger = (req.kind === "confirm" || req.kind === "prompt") && Boolean(req.danger);
  const submitDisabled = req.kind === "prompt" && (!value.trim() || (req.mustMatch !== undefined && value.trim() !== req.mustMatch));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(cancelValue); }}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="dialog-title" className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">
        <form onSubmit={submit}>
          <h2 id="dialog-title" className="text-base font-semibold text-stone-900">{req.title}</h2>
          {message && <div className="mt-2 text-sm leading-relaxed text-stone-600">{message}</div>}

          {req.kind === "prompt" && (
            <label className="mt-4 block text-sm">
              <span className="text-stone-700">{req.label}</span>
              <input
                value={value} onChange={(e) => setValue(e.target.value)} maxLength={req.maxLength ?? 200}
                autoComplete="off" spellCheck={false}
                className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 outline-none focus:border-stone-500 focus:ring-2 focus:ring-stone-200"
              />
            </label>
          )}

          {req.kind === "choose" ? (
            <div className="mt-4 space-y-2">
              {req.choices.map((c, i) => (
                <button
                  key={c.value} type="button" data-autofocus={i === 0 ? true : undefined} onClick={() => onClose(c.value)}
                  className={`block w-full rounded-lg border px-3 py-2.5 text-left ${c.tone === "primary" ? "border-stone-900 bg-stone-900 text-white hover:bg-stone-700" : "border-stone-200 hover:bg-stone-50"}`}
                >
                  <span className="block text-sm font-medium">{c.label}</span>
                  {c.description && <span className={`mt-0.5 block text-xs ${c.tone === "primary" ? "text-stone-300" : "text-stone-500"}`}>{c.description}</span>}
                </button>
              ))}
              <div className="flex justify-end pt-1">
                <button type="button" onClick={() => onClose(null)} className={btn.default}>Cancel</button>
              </div>
            </div>
          ) : (
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => onClose(cancelValue)} className={btn.default} data-autofocus={req.kind === "confirm" && req.danger ? true : undefined}>
                Cancel
              </button>
              <button
                type="submit" disabled={submitDisabled}
                className={danger ? btn.danger : btn.primary}
                data-autofocus={req.kind === "confirm" && !req.danger ? true : undefined}
              >
                {req.confirmLabel ?? (req.kind === "prompt" ? "Save" : "OK")}
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
