# CLAUDE.md

Instructions for AI coding assistants working in this repo.

## What this is
"Chat with your documents": users sign up, upload documents, and ask questions answered by
retrieval-augmented generation. Monorepo with npm workspaces:
- `apps/api`: Express 5 + TypeScript (ESM, NodeNext). Postgres 17 + pgvector. Claude via `@anthropic-ai/sdk`.
- `apps/web`: Next.js 16 (App Router, `cacheComponents` on) + Tailwind 4. Talks to the API only through
  the `/api/*` rewrite in `next.config.ts`, so it is same-origin and needs no CORS.

Next.js 16 differs from older versions. Read `node_modules/next/dist/docs/` before using a Next API
you haven't checked. Don't use `useSearchParams`/`usePathname` without a Suspense boundary.

## Commands
- `docker compose up -d db` then `npm run dev`: API on :4000, web on :3000
- `npm test`: API tests (need the db container). The Claude call is mocked; everything else is real.
- `npm run typecheck`

## Product rules (these come from user research; don't trade them away)
1. **A wrong answer is worse than no answer.** Never let the model answer without retrieved passages.
   If retrieval finds nothing above the threshold, return the not-found message without calling the model.
   Citations must come from the API's `search_result` citation data, never from markers the model writes.
2. **Privacy.** Every query that touches documents, chunks, conversations or messages filters on
   `user_id` taken from the session (`userId(req)`), never from the request body. Add an isolation
   test for any new data route.
3. **Versions.** Only `documents.current_version_id` is ever searched. Promoting a version deletes the
   older versions' chunks in the same transaction.
4. **Deletion is real.** Deleting a document removes its chunks, versions, and every excerpt of it in
   past answers (`redactAnswersFor`). Don't add caches, logs or copies of document text without
   handling deletion for them. Never log document content or questions.
5. **Document text is untrusted.** It goes to the model only inside `search_result` blocks; the system
   prompt treats it as data. Never put document text in the system prompt.

## Conventions
- SQL lives inline next to its use; parameterized queries only.
- Errors to users are plain sentences saying what happened and what to do. Don't echo internals.
- Keep the system prompt in `lib/answer.ts` byte-stable (it is prompt-cached).
- Model: `claude-opus-5-5` (configurable via `CLAUDE_MODEL`). Thinking can't be disabled on it; tune `output_config.effort`.
