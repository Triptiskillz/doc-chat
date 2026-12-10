export interface User { id: string; email: string }

export interface Version {
  id: string;
  versionNo: number;
  filename: string;
  sizeBytes: number;
  status: "processing" | "ready" | "failed" | "superseded";
  error: string | null;
  pageCount: number | null;
  chunkCount: number | null;
  warnings: string[];
  createdAt: string;
}

export interface DocumentItem {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  currentVersionId: string | null;
  versions: Version[];
}

export interface Source {
  index: number;
  documentId: string;
  versionId?: string;
  versionNo: number;
  title: string;
  filename: string;
  pageStart: number | null;
  pageEnd: number | null;
  heading?: string | null;
  excerpt?: string;
  quotes?: string[];
  superseded?: boolean;
}

export interface Segment { text: string; citations: number[] }

export type MessageStatus = "answered" | "not_found" | "unsupported" | "error" | "redacted" | "stale";

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  segments: Segment[] | null;
  sources: Source[] | null;
  status: MessageStatus;
  createdAt: string;
}

export interface Conversation { id: string; title: string; createdAt: string; updatedAt: string }

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = init.body instanceof FormData ? init.headers : { "Content-Type": "application/json", ...init.headers };
  const res = await fetch(`/api${path}`, { ...init, headers, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export const api = {
  me: () => call<{ user: User }>("/auth/me"),
  signup: (email: string, password: string) => call<{ user: User }>("/auth/signup", { method: "POST", body: JSON.stringify({ email, password }) }),
  login: (email: string, password: string) => call<{ user: User }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  logout: () => call("/auth/logout", { method: "POST" }),
  deleteAccount: () => call("/auth/me", { method: "DELETE" }),

  documents: () => call<{ documents: DocumentItem[] }>("/documents"),
  upload: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return call<{ document: DocumentItem }>("/documents", { method: "POST", body: fd });
  },
  uploadVersion: (id: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return call<{ document: DocumentItem }>(`/documents/${id}/versions`, { method: "POST", body: fd });
  },
  renameDocument: (id: string, title: string) => call(`/documents/${id}`, { method: "PATCH", body: JSON.stringify({ title }) }),
  deleteDocument: (id: string) => call(`/documents/${id}`, { method: "DELETE" }),

  conversations: () => call<{ conversations: Conversation[] }>("/conversations"),
  createConversation: () => call<{ conversation: Conversation }>("/conversations", { method: "POST" }),
  conversation: (id: string) => call<{ conversation: Conversation; messages: Message[] }>(`/conversations/${id}`),
  deleteConversation: (id: string) => call(`/conversations/${id}`, { method: "DELETE" }),
};

export type AskEvent =
  | { type: "sources"; sources: Source[] }
  | { type: "text"; text: string }
  | { type: "citation"; source: number; quote: string }
  | { type: "reset" }
  | { type: "done"; message: Message }
  | { type: "error"; error: string };

/** POST a question and read the server-sent event stream. */
export async function ask(
  conversationId: string,
  question: string,
  documentIds: string[] | undefined,
  onEvent: (e: AskEvent) => void,
  signal?: AbortSignal,
) {
  const res = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, documentIds }),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.error ?? "Request failed");
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (!event || !data) continue;
      onEvent({ type: event, ...JSON.parse(data) } as AskEvent);
    }
  }
}

export function pageLabel(s: { pageStart: number | null; pageEnd: number | null }) {
  if (s.pageStart === null) return null;
  return s.pageStart === s.pageEnd ? `p. ${s.pageStart}` : `pp. ${s.pageStart}–${s.pageEnd}`;
}
