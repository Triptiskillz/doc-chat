# DocChat: chat with your documents

Sign up, upload your documents (PDF, Word, text, Markdown, CSV), and ask questions in plain
language. Every answer shows the exact passages it came from. If the answer isn't in your documents,
it says so instead of guessing.

Next.js 16 + Tailwind 4 frontend, Express 5 backend, all TypeScript. Postgres + pgvector for storage
and search, a local embedding model, and either Claude (Opus 5.5) or a local model (via Ollama) for answers.

**Live:** https://web-production-61e3d268.up.railway.app (sign up with any email; deployed on Railway, answering with gpt-oss-120b via Groq)

**Demo video:** https://drive.google.com/file/d/1yMBj15z73Px289GGzImSUjH1f6q0sWqd/view

## Run it

You need Docker, plus either an Anthropic API key or a local model.

```bash
cp .env.example .env
# Fill in JWT_SECRET (e.g. `openssl rand -hex 32`) and ANTHROPIC_API_KEY
docker compose up --build
```

**Or use a free API (Groq):** get a key at console.groq.com, then in `.env` set
`LLM_PROVIDER=openai_compatible` and `LLM_API_KEY=<key>` (model `openai/gpt-oss-120b` by default).
Any other OpenAI-compatible API works by also setting `LLM_BASE_URL` and `LLM_MODEL`.

**Or run fully local (no API key, nothing leaves your machine):**

```bash
# Install Ollama from https://ollama.com (macOS: `brew install ollama`), start it, then:
ollama pull qwen2.5:14b          # ~9 GB download; needs ~16 GB RAM. Smaller: qwen2.5:7b
# in .env: LLM_PROVIDER=ollama   (and OLLAMA_MODEL=qwen2.5:7b if you pulled that)
docker compose up --build
```

Run Ollama natively rather than in Docker: on a Mac, Docker has no GPU access, so the model would run
on the CPU and be far slower. The API container reaches it at `host.docker.internal:11434`.

Open http://localhost:3000. If port 3000 is taken: `WEB_PORT=3005 docker compose up --build`.

The first start downloads the embedding model (~35 MB) into a Docker volume; uploads made in that
first minute wait for it.

**Local development** (hot reload):

```bash
npm install
docker compose up -d db      # Postgres + pgvector on :5433
npm run dev                  # API on :4000, web on :3000
npm test                     # API tests against the real database (Claude is mocked)
npm run typecheck
```

For local dev you can sign in with `ant auth login` instead of setting `ANTHROPIC_API_KEY`; the SDK picks either up.

## How it works

```
upload ──► parse (PDF/DOCX/MD/TXT/CSV) ──► blocks: heading | paragraph | table row, with page numbers
       ──► structure-aware chunks ──► local embeddings (bge-small, ONNX) ──► Postgres (pgvector + full text)

question ──► hybrid search (vector + keyword, fused) over the user's current versions only
         ──► nothing relevant? ──► "I couldn't find this in your documents."   (model never called)
         ──► Claude, with passages as search_result blocks ──► streamed answer + API-generated citations
```

**Ingestion** (`apps/api/src/ingest/`)
- **PDFs** are rebuilt from positioned text: items are grouped into lines by their y position, and
  wide horizontal gaps become cell boundaries, so a table row stays one line (`London | £220 | Manager`).
  Running headers and footers that repeat on most pages are dropped. Larger fonts become headings.
  Pages with no text layer are reported as a warning naming the pages; a PDF with none at all is rejected
  with "probably a scanned image".
- **Chunks** follow structure: a heading starts a chunk and is carried with everything under it; table
  rows are never split, and when a table continues into the next chunk its header row is repeated, so
  row 47 still says what its columns mean. Each chunk keeps its page range.
- The **original file is never stored**. It lives in memory while it is processed; only the extracted text
  needed to answer and cite is kept.

**Retrieval** (`apps/api/src/lib/retrieval.ts`): pgvector cosine search and Postgres full text search,
merged with reciprocal rank fusion. Keyword search catches what embeddings blur: clause numbers, product
codes, names, figures. Results below a similarity floor with no keyword match are dropped (the floor was
calibrated on bge-small: unrelated pairs scored 0.33–0.46, related ones 0.54+). Short follow-up questions
are also searched with the previous question prepended.

**Answering with Claude** (`apps/api/src/lib/answer.ts`): passages go to Claude as `search_result` content blocks with
citations enabled, one text block per line so a citation can point at a single table row. The API
returns the cited text verbatim; the UI shows those quotes under the answer, numbered, with document,
version, page and section. The system prompt says to answer only from the passages, say what is missing,
flag conflicts between sources, and treat document text as data rather than instructions.

**Answering with a local model** (`apps/api/src/lib/answer-local.ts`): local models have no API-level
citations, so every passage line gets an id (`S2.L3` = passage 2, line 3) and the model must cite those
ids after each claim. As the answer streams, the server checks each id, drops ones that don't exist,
and takes the quote from the stored passage line. So the model picks which line it cites, but the quote
the user sees always comes from the document. Text left without a valid citation is flagged, as with Claude.

Each answer gets a status the UI shows:
- **answered**: has at least one citation
- **not found**: nothing relevant, or the model said so
- **unsupported**: the model wrote text with no citation; shown with a "don't rely on this" warning
- **stale**: a document it used has since been replaced
- **redacted**: a document it quoted was deleted

## Measuring accuracy

`apps/api/eval/` generates test documents and checks answers against known facts:

```bash
npm run eval -w apps/api                # retrieval only: is the right passage among what the model sees?
npm run eval -w apps/api -- --answers   # also answer with the configured model and grade the answers
```

The set is a 4-page handbook PDF (a 45-row salary table spanning pages, running headers and
footers, a leave table) plus distractors that reuse the same words for different things: a sales
compensation plan with its own grades and bonus percentages, a travel policy with a different meal
allowance, a contractor agreement with a different notice period, and a 60-section operations manual
full of numbers. 19 questions, two of which must come back "not found".

| Model | Right passage found | Correct answers | Cites the line holding the answer |
|---|---|---|---|
| gpt-oss-120b (Groq, live demo) | 17/17 | 19/19 | 17/17 |
| qwen2.5:14b (local, Ollama) | 17/17 | 19/19 | 17/17 |

Running it found two real bugs before they reached users: gpt-oss writes citations as `【S1.L2】` and adds
markdown, so its answers were shown with raw markers and flagged as uncited (citations 3/17 before the
fix), and Groq's free tier (8,000 tokens/minute) failed most questions asked in quick succession (now
retried after the reset time, with a fallback model). The set is synthetic and small; real user
documents will find failures it doesn't.

## How each user concern is handled

| What users told us | What the app does |
|---|---|
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | No retrieval hit means no model call. Citations come from the API with the verbatim quoted text, not from `[1]` markers the model could invent. Uncited answers are flagged. |
| "My documents are private." | Every query is scoped to the user id from the signed session cookie, including the vector search. Tests check that a second user can't list, read, search, version, delete or chat over the first user's data. Embeddings run locally, so document text goes to at most one outside service (the answering model's provider), or none with a local model. |
| "I upload newer versions. Answers can't come from the old one." | "Upload new version" on a document (or uploading a file with the same name, after confirming). The new version is indexed while the old one keeps serving; then, in one transaction, the document switches to it and the old version's text is deleted. There is no moment when both or neither are searchable. Past answers built on the old version are marked stale and their old quotes removed. |
| "Long PDFs full of tables." | Table-aware PDF parsing, header rows repeated across chunks, page numbers on every citation, row-level citations. Pages without a text layer are named in a warning. |
| "Half my documents were written by other people." | Document text is only ever passed as data. Text that looks like instructions to an AI ("ignore previous instructions…") is flagged on the document so the user knows it is there. The model is told to mention such instructions, not follow them. |
| "When I delete something, I expect it to be gone." | Deleting a document deletes every version and chunk, and removes the answers that quoted it from conversation history. Deleting the account deletes everything. Original files were never stored. |

## Decisions and trade-offs

- **Citations from the API, not the model.** Using `search_result` blocks means the citation and the
  quoted text are produced by the API from the passages we sent. The model can still misread a passage,
  but it can't cite a passage that doesn't exist or misquote one. This is the decision I'd defend hardest.
- **Refuse before asking.** If retrieval finds nothing above the floor, the model is never called, so it
  can't fill the gap from general knowledge. The trade-off: some answerable questions phrased very
  differently from the document get "not found". I chose that over confident wrong answers.
- **Three answer providers.** Claude gives the best answers and real API citations. Any
  OpenAI-compatible API (Groq by default, used by the live demo because it has a free tier) and local
  Ollama use the validated line-id citations described above. The local option
  (`LLM_PROVIDER=ollama`) means no document text ever leaves the machine, which some users will need,
  at the cost of answer quality: a 7-14B model follows "only use the passages" and "cite every claim"
  less reliably and reads complex tables less accurately. Citation ids are validated either way.
- **Local embeddings (bge-small-en-v1.5).** No second vendor sees the documents, no per-upload cost, and
  it runs on a laptop. The trade-off is retrieval quality, mainly for non-English text; hybrid keyword
  search makes up some of the gap.
- **Not storing originals.** Less sensitive data held, and deletion is simpler to trust. The cost: no
  in-app PDF viewer, re-indexing after a parser improvement means re-uploading, and an upload interrupted
  by a server restart is marked failed and must be uploaded again.
- **Explicit versions rather than guessing.** The app doesn't decide on its own that two files are versions
  of the same document; the user does (it only suggests when file names match). Guessing wrong would
  silently delete a document's searchable text.
- **Postgres for everything.** One database for users, vectors, full text and chat history, with
  `ON DELETE CASCADE` doing the deletion work. A dedicated vector store isn't needed at this stage.
- **In-process ingestion queue,** one job at a time (embedding is CPU-bound). Simple, but it doesn't scale
  across API instances; see risks.
- **Session cookie (httpOnly, SameSite=Lax) behind a same-origin proxy,** plus an Origin check on writes.
  No tokens in browser storage.

## What I chose not to build, and why

- **OCR for scanned PDFs.** It's a large, separate pipeline and a quality risk of its own. Instead the app
  says clearly which pages couldn't be read, so users aren't misled into thinking those pages were searched.
- **Excel, PowerPoint, images.** PDF and Word cover most contracts, policies, manuals and reports; CSV
  covers simple tabular data.
- **Sharing, teams, roles.** Every document has exactly one owner, which keeps the privacy model easy to
  reason about and test. Sharing is the first thing I'd add next.
- **Password reset, email verification, SSO.** Needed for a real launch, but not what this version tests.
- **A re-ranking model and LLM query rewriting.** Worth measuring with an eval set first; without one I
  couldn't tell whether they help.
- **In-app document viewer** (needs the original file, see above).

## Biggest risks

1. **A cited answer can still be wrong.** The model can misread a correct passage, especially a complex
   table (merged cells, multi-row headers, footnotes). Showing the verbatim quote next to the answer is
   the mitigation; it doesn't remove the risk. An evaluation set of real questions is the next thing to build.
2. **PDF layout heuristics.** Multi-column pages, rotated tables and tables without visible gaps can
   be flattened in the wrong order, and bad parsing produces confident answers from scrambled text.
3. **Open models are weaker.** With Groq or `LLM_PROVIDER=ollama`, and more so with small local models, expect more "not found" answers, more
   uncited (flagged) answers, and more misread tables than with Claude. Small models are also easier to
   steer with instructions planted in a document.
4. **Prompt injection from third-party documents** can't be fully prevented. It's contained (document
   text never becomes instructions, the model has no tools, and output is only shown to the same user)
   and flagged, but a crafted document could still bias an answer.
5. **Retrieval misses.** If the relevant passage isn't retrieved, the user gets "not found" or a partial
   answer although the answer is in the document. The similarity floor was tuned on English with a small model.
6. **"Gone" has limits.** Deletion removes data from the live database, but database backups and
   Anthropic's API retention period still hold copies for a while. The privacy policy has to say so.
7. **The live demo runs on a free tier.** Groq's free tier limits requests and tokens per minute and per
   day. If several reviewers ask many questions at once, some get "the AI service is busy, wait a minute".
   A paid key (Groq or Anthropic) removes this; it's one variable on the server.
8. **Scale and cost.** One ingestion process per server, and no per-user spending limit beyond a request
   rate limit. A large upload burst queues; one heavy user could run up model costs.

## AI setup

- [CLAUDE.md](CLAUDE.md): the instructions given to Claude Code, mainly the product rules that must
  not be traded away.
- [docs/AI.md](docs/AI.md): how AI was used, and a place it was wrong.

## Layout

```
apps/api/src/
  routes/       auth.ts, documents.ts (upload, versions, delete), chat.ts (ask over SSE)
  ingest/       parse.ts (PDF/DOCX/text/CSV), chunk.ts, pipeline.ts (index + version swap), queue.ts, injection.ts
  lib/          retrieval.ts (hybrid search), answer.ts (Claude + citations), answer-local.ts (Ollama + validated citations), embed.ts, auth.ts
  db/           schema.sql, migrate.ts
apps/api/test/  api.test.ts (isolation, versions, deletion, not-found), pdf.test.ts, chunk.test.ts
apps/web/src/
  components/   Workspace, DocumentsPanel, ChatView, AnswerView (citations), AuthForm
```
