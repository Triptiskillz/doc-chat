"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api, ask, type DocumentItem, type Message, type Source } from "@/lib/api";
import { AnswerView } from "./AnswerView";

interface Pending { question: string; text: string; sources: Source[]; error: string | null }

export function ChatView(props: {
  conversationId: string | null;
  documents: DocumentItem[];
  scope: string[];
  onCreated: (id: string) => void;
  onAnswered: () => void;
  onError: (err: unknown) => void;
}) {
  const { conversationId, documents, scope, onCreated, onAnswered, onError } = props;
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(Boolean(conversationId));
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!conversationId) return;
    api.conversation(conversationId)
      .then(({ messages }) => setMessages(messages))
      .catch(onError)
      .finally(() => setLoading(false));
  }, [conversationId, onError]);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [messages, pending?.text]);

  const ready = documents.filter((d) => d.versions.some((v) => v.id === d.currentVersionId && v.status === "ready"));
  const scopeTitles = scope.map((id) => documents.find((d) => d.id === id)?.title).filter(Boolean);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const question = input.trim();
    if (!question || (pending && !pending.error)) return;
    setInput("");
    setPending({ question, text: "", sources: [], error: null });
    const ac = new AbortController();
    abortRef.current = ac;

    let id = conversationId;
    let created = false;
    try {
      if (!id) { id = (await api.createConversation()).conversation.id; created = true; }
      let finalMessage: Message | null = null;
      await ask(id, question, scope.length ? scope : undefined, (ev) => {
        if (ev.type === "sources") setPending((p) => p && { ...p, sources: ev.sources });
        else if (ev.type === "text") setPending((p) => p && { ...p, text: p.text + ev.text });
        else if (ev.type === "reset") setPending((p) => p && { ...p, text: "" });
        else if (ev.type === "error") setPending((p) => p && { ...p, error: ev.error });
        else if (ev.type === "done") finalMessage = ev.message;
      }, ac.signal);
      const done = finalMessage as Message | null;
      if (done) {
        const userMsg: Message = { id: `u-${done.id}`, role: "user", content: question, segments: null, sources: null, status: "answered", createdAt: done.createdAt };
        setMessages((m) => [...m, userMsg, done]);
        setPending(null);
      }
      if (created) onCreated(id); else onAnswered();
    } catch (err) {
      if (ac.signal.aborted) return;
      setPending((p) => p && { ...p, error: (err as Error).message });
      onError(err);
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit(); }
  }

  const empty = !loading && messages.length === 0 && !pending;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-6 py-8">
          {loading && <p className="text-sm text-stone-500">Loading…</p>}
          {empty && (
            <div className="mt-16 text-center">
              <h1 className="text-xl font-semibold">Ask about your documents</h1>
              <p className="mx-auto mt-2 max-w-md text-sm text-stone-600">
                {ready.length === 0
                  ? "Upload a document on the left. Once it shows Ready, ask anything about it."
                  : `Answers come only from your ${ready.length} document${ready.length === 1 ? "" : "s"}, with the exact passages they're based on. If the answer isn't there, you'll be told so.`}
              </p>
            </div>
          )}
          {messages.map((m) =>
            m.role === "user"
              ? <UserBubble key={m.id} text={m.content} />
              : <AnswerView key={m.id} message={m} />,
          )}
          {pending && (
            <>
              <UserBubble text={pending.question} />
              {pending.error ? (
                <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{pending.error}</p>
              ) : (
                <div className="text-sm leading-relaxed text-stone-800">
                  {pending.text
                    ? <p className="whitespace-pre-wrap">{pending.text}<span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-stone-400 align-middle" /></p>
                    : <p className="text-stone-500">{pending.sources.length ? `Reading ${pending.sources.length} passages…` : "Searching your documents…"}</p>}
                </div>
              )}
            </>
          )}
          <div ref={bottom} />
        </div>
      </div>

      <form onSubmit={submit} className="border-t border-stone-200 bg-white px-6 py-4">
        <div className="mx-auto max-w-3xl">
          <p className="mb-1.5 text-xs text-stone-500">
            {scopeTitles.length ? <>Searching only: <span className="font-medium text-stone-700">{scopeTitles.join(", ")}</span></> : "Searching all your documents"}
          </p>
          <div className="flex items-end gap-2">
            <textarea
              value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey} rows={2} maxLength={4000}
              placeholder={ready.length ? "Ask a question…" : "Upload a document first"}
              className="min-h-[44px] flex-1 resize-none rounded-md border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-500 focus:ring-2 focus:ring-stone-200"
            />
            <button type="submit" disabled={!input.trim() || Boolean(pending && !pending.error)} className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-40">
              Ask
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-stone-900 px-4 py-2 text-sm text-white">{text}</p>
    </div>
  );
}
