"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type Conversation, type DocumentItem, type User } from "@/lib/api";
import { DocumentsPanel } from "./DocumentsPanel";
import { ChatView } from "./ChatView";
import { DialogProvider, useDialog } from "./Dialog";

/**
 * Leaving the signed-in area must be a full page load. With cacheComponents, Next keeps visited
 * pages mounted (hidden) during client navigation, so this user's documents and chats would stay
 * in memory and could flash on screen for the next person who signs in on this browser.
 */
function leaveTo(path: string) {
  window.location.replace(path);
}

export function Workspace() {
  return <DialogProvider><WorkspaceInner /></DialogProvider>;
}

function WorkspaceInner() {
  const dialog = useDialog();
  const accountMenu = useRef<HTMLDetailsElement>(null);
  const [user, setUser] = useState<User | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [scope, setScope] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const onAuthError = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) leaveTo("/login");
    else setError((err as Error).message);
  }, []);

  const refreshDocuments = useCallback(async () => {
    try {
      const { documents } = await api.documents();
      setDocuments(documents);
      // Drop deleted documents from the search scope.
      setScope((s) => s.filter((id) => documents.some((d) => d.id === id)));
    } catch (err) { onAuthError(err); }
  }, [onAuthError]);

  const refreshConversations = useCallback(async () => {
    try { setConversations((await api.conversations()).conversations); } catch (err) { onAuthError(err); }
  }, [onAuthError]);

  useEffect(() => {
    api.me().then(({ user }) => {
      setUser(user);
      void refreshDocuments();
      void refreshConversations();
    }).catch(onAuthError);
  }, [onAuthError, refreshDocuments, refreshConversations]);

  // Poll while anything is still processing.
  const processing = documents.some((d) => d.versions.some((v) => v.status === "processing"));
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(refreshDocuments, 2000);
    return () => clearInterval(t);
  }, [processing, refreshDocuments]);

  async function newChat() {
    setActiveId(null);
  }

  async function deleteChat(id: string) {
    const title = conversations.find((c) => c.id === id)?.title;
    const ok = await dialog.confirm({
      title: "Delete this conversation?",
      message: title ? <>&ldquo;{title}&rdquo; and all its messages will be permanently deleted.</> : "All its messages will be permanently deleted.",
      confirmLabel: "Delete conversation",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteConversation(id);
      if (activeId === id) setActiveId(null);
      await refreshConversations();
    } catch (err) { onAuthError(err); }
  }

  async function logout() {
    await api.logout().catch(() => {});
    leaveTo("/login");
  }

  async function deleteAccount() {
    accountMenu.current?.removeAttribute("open");
    const typed = await dialog.prompt({
      title: "Delete your account?",
      label: "Every document, all text taken from them and every conversation will be permanently deleted. This can't be undone. To confirm, type DELETE.",
      confirmLabel: "Delete account",
      danger: true,
      mustMatch: "DELETE",
    });
    if (typed !== "DELETE") return;
    try { await api.deleteAccount(); leaveTo("/signup"); } catch (err) { onAuthError(err); }
  }

  if (!user) return <div className="grid h-full place-items-center text-sm text-stone-500">Loading…</div>;

  return (
    <div className="flex h-full">
      <aside className="flex w-80 shrink-0 flex-col border-r border-stone-200 bg-white">
        <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3">
          <span className="font-semibold tracking-tight">DocChat</span>
          <details ref={accountMenu} className="relative">
            <summary className="cursor-pointer list-none rounded px-2 py-1 text-xs text-stone-600 hover:bg-stone-100">{user.email} ▾</summary>
            <div className="absolute right-0 z-10 mt-1 w-48 rounded-md border border-stone-200 bg-white py-1 text-sm shadow-lg">
              <button onClick={logout} className="block w-full px-3 py-1.5 text-left hover:bg-stone-100">Sign out</button>
              <button onClick={deleteAccount} className="block w-full px-3 py-1.5 text-left text-red-700 hover:bg-red-50">Delete account and data</button>
            </div>
          </details>
        </div>

        <DocumentsPanel documents={documents} scope={scope} setScope={setScope} onChange={refreshDocuments} onError={onAuthError} />

        <div className="border-t border-stone-200">
          <div className="flex items-center justify-between px-4 pt-3 pb-1">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Conversations</h2>
            <button onClick={newChat} className="rounded px-2 py-0.5 text-xs font-medium text-stone-700 hover:bg-stone-100">+ New</button>
          </div>
          <ul className="max-h-56 overflow-y-auto px-2 pb-3">
            {conversations.length === 0 && <li className="px-2 py-1 text-xs text-stone-400">No conversations yet.</li>}
            {conversations.map((c) => (
              <li key={c.id} className="group flex items-center">
                <button
                  onClick={() => setActiveId(c.id)}
                  className={`min-w-0 flex-1 truncate rounded px-2 py-1 text-left text-sm ${c.id === activeId ? "bg-stone-200 font-medium" : "hover:bg-stone-100"}`}
                >{c.title}</button>
                <button onClick={() => deleteChat(c.id)} aria-label="Delete conversation" className="invisible px-1 text-stone-400 group-hover:visible hover:text-red-600">×</button>
              </li>
            ))}
          </ul>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        {error && (
          <div role="alert" className="flex items-center justify-between bg-red-50 px-4 py-2 text-sm text-red-700">
            {error}<button onClick={() => setError(null)} className="ml-4 text-red-500">×</button>
          </div>
        )}
        <ChatView
          key={activeId ?? "new"}
          conversationId={activeId}
          documents={documents}
          scope={scope}
          onCreated={(id) => { setActiveId(id); void refreshConversations(); }}
          onAnswered={refreshConversations}
          onError={onAuthError}
        />
      </main>
    </div>
  );
}
