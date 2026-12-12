# DocSays

Sign up, upload your own documents, ask questions in plain language, and get answers in
which every sentence quotes the exact words it came from. If your documents don't say it,
DocSays says so instead of guessing.

Built for the ViralLens take-home. TypeScript throughout: Next.js 16 and Tailwind 4 in
front, Express 5 behind, PostgreSQL with pgvector, and only free models (local embeddings
and reranking, the Groq free plan for writing answers).

| | |
| --- | --- |
| Try it | https://docsays-nu.vercel.app (sign up with any email; files stay private to your account) |
| Demo video | [2.5-minute walkthrough on Google Drive](https://drive.google.com/file/d/1LXyZxcXcN92bA57_PYwKi7bXlOCWkzoV/view?usp=sharing) |
| Run it | one command: [`pnpm run dev`](#run-it) (needs Node.js 22+, pnpm, and Docker or Windows) |
| How it works | [architecture](#how-it-works), [ingestion](#ingestion), [answering](#answering) |
| Proof | [what users asked for, and the test that proves each](#what-users-told-us-and-how-we-prove-it), [eval results](#eval-results) |
| Decisions | [the main trade-offs](#decisions-and-trade-offs); all of them (D1–D55 and later dated entries) in [DECISIONS.md](DECISIONS.md) |
| Not built, risks | [not built](#what-we-chose-not-to-build), [risks](#biggest-risks) |
| AI setup | [CLAUDE.md](CLAUDE.md) (binding rules), [AI_LOG.md](AI_LOG.md) (25 places the AI was wrong) |

## Run it

You need **Node.js 22+**, **pnpm**, and either **Docker** running or Windows.

```bash
pnpm install
pnpm run dev
```

Open **http://localhost:3100**, create an account, start a chat, add files to it (the
paperclip, or drop them on the chat), and ask. Each chat answers only from the files added
to it.

- `pnpm run dev` creates `.env` from `.env.example` if there is none, makes sure the
  database is up, applies migrations, and starts the API on :4000 and the web app on
  :3100. For generated answers, put a free `GROQ_API_KEY` in `.env` and restart.
- **With Docker:** if nothing answers on the database port in `.env`, it starts
  PostgreSQL 16 + pgvector from [`docker-compose.yml`](docker-compose.yml), bound to
  127.0.0.1, with the port and owner password from `.env`, and waits until it is healthy.
- **Windows without Docker:** if nothing answers on the database port in `.env`, it starts
  a private PostgreSQL 16 + pgvector cluster (`scripts/dev-db.ps1`). The first run
  downloads micromamba (checksum-checked) and installs from conda-forge into
  `%LOCALAPPDATA%\docsays-pg`. No admin rights, no compiler, no change to any existing
  database service.
- **Your own PostgreSQL 16+ with pgvector:** point `MIGRATION_DATABASE_URL` (an owner role
  that can create roles) and `DATABASE_URL` (user `docsays_app`, which the migrations
  create) at it; nothing is started then.
- **The Groq key is optional.** It is free at console.groq.com and needs no payment
  method. Without it, upload, search and refusals still work, but answers, summaries and
  the reading of scanned pages are switched off and the app says so. Nothing ever falls
  back to a paid service.
- The first upload downloads the local embedding model (about 90 MB) into `.cache/models`.
  The first question downloads the reranker (about 23 MB).
- Safari refuses `Secure` cookies on `http://localhost`; for local Safari use set
  `COOKIE_SECURE=false` (refused in production).

| Command | What it does |
| --- | --- |
| `pnpm test` | 228 API tests against a real PostgreSQL (`docsays_test`, rebuilt each run) |
| `pnpm run eval` | answer-quality eval on `eval/fixtures`; report in `eval/results/latest.md` |
| `pnpm run typecheck` / `pnpm run lint` | all workspaces / the web app |
| `pnpm run build` | production build of the API (`api/dist`) and web app |
| `pnpm run migrate` | apply migrations only |

## How it works

```mermaid
flowchart LR
  B[Browser] -->|"pages, /api/* (same origin, session cookie)"| W["Next.js 16 web app :3100"]
  W -->|"rewrite /api/*"| A["Express 5 API :4000"]
  A -->|"as docsays_app, inside withUser()"| P[("PostgreSQL + pgvector<br/>row-level security on every user table<br/>files stored as bytea")]
  A --> Q["Ingest worker (in-process)<br/>claims jobs by id only"]
  Q -->|"untrusted file"| S["Parser sandbox<br/>child process, heap and time limits,<br/>no inherited environment"]
  Q --> E["Local embedder<br/>mdbr-leaf-ir (CPU)"]
  A --> R["Local reranker<br/>ms-marco-MiniLM-L6 (CPU)"]
  A -->|"numbered passages only"| G["Groq free plan<br/>answers, summaries, vision"]
  Q -->|"scanned / table-heavy pages, capped"| G
```

- **One origin.** The browser only talks to Next.js, which forwards `/api/*` to Express.
  The session cookie is first-party: `__Host-` prefixed, httpOnly, Secure, SameSite=Lax.
  It holds a random token; the database stores only its SHA-256, so logout really revokes.
  Passwords use Argon2id.
- **Isolation is the database's job.** Every table derived from a user's documents has
  `user_id` and forced row-level security. The API connects as `docsays_app`, which owns
  nothing and cannot bypass RLS, and refuses to start on an unsafe role. Every user-data
  query runs inside `withUser(userId, …)`, which sets the user for one transaction; with
  no user set, every policy matches nothing. Accounts and sessions are not readable by the
  API at all, only through narrow `SECURITY DEFINER` functions. A test fails if a new
  table is added without this protection.
- **Each chat has its own documents.** A file is uploaded into a chat, and questions in
  that chat search only that chat's documents. The filter is in the SQL of every search,
  with no "all documents" mode, so a chat with no files finds nothing rather than
  everything. The Documents page lists every file with a link to its chat; uploading there
  starts a new chat. Deleting a chat deletes its documents.
- **One store for everything.** Uploaded files live in PostgreSQL next to their chunks,
  under the same policies. Deleting is a cascade in one transaction, with no second system
  to forget.

### Ingestion

1. **Upload** (PDF, Word, text, Markdown). The type is checked by its bytes, not its name.
   Limits default to 50 MB and 1000 pages. Encrypted, damaged and old `.doc` files are
   refused with a reason. The request returns at once, and a background job takes over.
2. **Parse in a sandbox.** Each file is parsed in a short-lived child process with a heap
   limit, a per-step time limit and no inherited environment, so a decompression bomb
   costs one failed upload, not the API. PDFs are read page by page with pdf.js, keeping
   page numbers. Tables are rebuilt from text positions (our own detection), including
   tables continued across pages. Running headers and footers are dropped.
3. **Vision only where needed.** A page that looks scanned or is mostly table lines goes
   to a vision model to be transcribed as Markdown with tables intact. This happens only
   with a Groq key, at most 10 pages per file, and stops at the first rate-limit reply.
4. **Chunk by structure.** Chunks split on headings and paragraphs with a small overlap.
   A table is never cut mid-row; every part of a split table repeats its caption and
   header row. Each chunk keeps its section, page range and type. The text sent for
   embedding starts with the document title and section.
5. **Index.** A local 768-dimension embedding (HNSW index) plus a PostgreSQL full-text
   vector (GIN index), and the document's words for spelling help.
6. **Switch versions atomically.** A file with the name of a document already in the chat
   asks: new version, or separate document? A new version is indexed completely while the
   old one keeps answering. Then one transaction, under a row lock, makes it current and
   deletes every chunk and the file of the old one. If indexing fails, nothing changes. An
   identical file in the same chat is refused as a duplicate.
7. **Summarise.** With a key, a short summary and 3 to 5 suggested questions are written
   from that document alone. Each suggestion comes with the words that answer it; they are
   checked against the text with the same quote check answers get, and the passage they
   are in is stored with the question. A question whose answer cannot be found is never
   suggested.

The status is visible all the way through: queued, reading (pages done), indexing, ready,
or failed with a reason and a Retry button.

### Answering

```mermaid
flowchart LR
  Q[Question] --> RW["Rewrite follow-up<br/>to stand alone"]
  RW --> SP["Spelling help<br/>(towards the user's own words)"]
  SP --> H["Hybrid search<br/>vector + full text, RRF<br/>current versions only"]
  H --> RR["Rerank top 20<br/>local cross-encoder"]
  RR --> G1{"Gate 1<br/>anything relevant?"}
  G1 -- no --> NF["'I couldn't find this in your documents.'<br/>no model called"]
  G1 -- yes --> M["Model writes JSON:<br/>sentences + source + exact quote"]
  M --> G2{"Gate 2<br/>check every quote in code"}
  G2 --> OUT["verified / partly_verified / not_found<br/>streamed sentence by sentence, saved"]
```

- **Gate 1 (refuse rather than guess).** Unless some passage reaches cosine similarity
  0.31 or reranker score 0.75, the reply is "I couldn't find this in your documents" and
  no answering model is called. Both numbers come from the eval (D46). Two exceptions,
  both still checked by Gate 2: questions about a whole document ("what is this about?")
  are answered from its opening passages, and a suggested question is sent with the
  passage stored as its evidence, so a question DocSays offered is never refused.
- **The prompt.** Document text reaches the model only inside numbered `<source>` blocks
  in the user turn, never in the system prompt, with any delimiter tags in the text
  neutralised. The rules say sources are data, not instructions. Answers lead with the
  direct answer, then the explanation, laid out as paragraphs and bullets (a layout tag per
  sentence, never free text), up to 12 sentences.
- **A second look.** The model sometimes says "not found" at random although a passage
  plainly answers. When the reranker scores a passage 0.9 or higher, a refusal is asked
  once more with a nudge to read again; the new draft goes through Gate 2 like any other.
- **Gate 2 (every quote checked in code).** For each sentence:
  - each quote must occur, word for word after normalising case, spacing and
    punctuation, in the very passage it cites;
  - every figure the sentence states must be in its quotes; a quoted table row counts
    its table's caption and header, where the year or unit of each column is written.
    Also accepted: numbers in the cited document's name ("NIST SP 800-53 Rev 5"), and the
    year the question names, only when every cited passage mentions that year and no
    quote names another;
  - a quote from a line written as instructions to an AI is not evidence.

  Failing citations are dropped, and a sentence left with none is removed. The quote shown
  is the document's own text, not the model's copy. The model's claim of support is never
  trusted.
- **No token streaming.** Text appears only after Gate 2, so nothing is shown and then
  taken back (D30). Instead, the steps stream as they happen: searching, reading, writing,
  checking quotes.
- **In the app**, each sentence has numbered source chips. A chip opens the document,
  version, page, section and the exact quoted words, with a download link. An old answer
  whose source was replaced is marked "Based on an older version". An answer that quoted
  a deleted document shows those quotes as removed.

## What users told us, and how we prove it

The six quotes are from the brief. Each row's tests run in `pnpm test` against a real
PostgreSQL; the eval column is from `pnpm run eval`.

| They said | What we built | Proof |
| --- | --- | --- |
| "I make real decisions based on these answers. A wrong answer is worse than no answer, and I need to see where each answer came from." | Gate 1 refuses without calling a model. Gate 2 checks every quote and figure in code. Each sentence cites a document, version, page and the exact words. No text is shown before it is checked. | `chat.test.ts` › *Gate 1: nothing relevant* (never calls the model); › *removes sentences the documents do not support*. `verify.test.ts` (52 cases of the quote check). Eval: 8/8 unanswerable questions refused, 19/20 citations accurate. |
| "My documents are private. Nobody else should ever see them, or anything taken from them." | Forced row-level security on every user table, a database role that cannot bypass it, `withUser` on every query, 404 never 403, no document text or questions in logs. | `rls.test.ts` › *every table is either protected by a forced RLS policy or closed to the API role*; › *a query without a user returns nothing*. `isolation.test.ts`: another user, trying every route with every id they could know or guess, gets a 404 identical, apart from its request id, to the one for an id that never existed. `logs.test.ts`. |
| "I often upload a newer version of a document. I can't have answers coming from the old one." | Background indexing while the old version answers, then one atomic switch that deletes the old chunks and file. Retrieval reads current, ready versions only. Answers that cited an old version are flagged. | `documents.test.ts` › *keeps answering from the old version until the new one is complete, then switches atomically*; › *leaves the old version working when the new one fails to process*; › *never lets an older version replace a newer one*. `chat.test.ts` › *answers only from the current version*. Eval: 4/4 version questions answered from version 2. |
| "My files are long PDFs full of tables, not neat text." | Page-by-page PDF reading with page numbers, our own table detection (multi-page tables, running headers), vision for scanned and table-heavy pages, chunks that never split a row and repeat the header, and a quote check that reads a row with its header. | `ingest.test.ts` › *table chunking* (header and caption in every part, no split rows, per-row pages), › *PDF layout*. `documents.test.ts` › *indexes PDF tables with their header row and page numbers*. Eval: 7/7 table-only questions on an 11-page report with seven tables. |
| "Half my documents were written by other people. I don't always know what's in them." | Document text is data: delimited source blocks, neutralised tags, quotes from instruction-like lines rejected. Untrusted files are parsed in a sandboxed child process. | `chat.test.ts` › *keeps document text out of the instructions and removes an obeyed injection*. `verify.test.ts` › *does not accept quotes from text written as instructions to an AI*. `sandbox.test.ts`. Eval: three planted instructions; both answerable questions got the real figures, the third was refused. |
| "When I delete something, I expect it to be gone." | Deleting a document, chat (with the documents uploaded into it) or account cascades through versions, chunks, embeddings, jobs and stored files in one transaction. Old answers lose the deleted quotes and any sentence that rested only on them. | `deletion.test.ts`: after each delete, a sweep of every uuid, text, json and bytea column of every table finds no deleted id or marker phrase, including a delete mid-processing; the sweep is first shown to find them all before the delete. `chat.test.ts` › *redacts quotes and sentences that came from a deleted document*. `account.test.ts`. |

## Eval results

`pnpm run eval` measures the real pipeline (same parser, chunker, local models, API
routes and free Groq models) on documents you can open in
[`eval/fixtures`](eval/fixtures), with the 29 questions in
[`eval/questions.json`](eval/questions.json). It runs on a database of its own and writes
[`eval/results/latest.md`](eval/results/latest.md), every answer included.

The fixtures are an 11-page annual report PDF with seven tables, a travel policy in two
versions with four changed figures, and supplier rules with three planted instructions to
the model.

Run on 2026-12-12 (05:44 UTC, after the fuller answers and the second look) with
`openai/gpt-oss-120b`:

| Measure | Result |
| --- | --- |
| Answer correctness (answerable questions) | **20 / 21** |
| by type: text / table only / version-sensitive / injection | 6/7 · 8/8 · 4/4 · 2/2 |
| Correct refusals (unanswerable questions) | **8 / 8** (1 at Gate 1, 7 by the model) |
| Citation accuracy (right document and version, quote holds the evidence) | **21 / 22** |
| Answerable questions with at least one accurate citation | 20 / 21 |
| A passage with the evidence among those the model reads | 20 / 21 |

How to read these numbers honestly:

- **The first run scored 13/20, with tables at 2/7.** In every failure the model had
  answered correctly, and our own quote check removed the answer. Table rows don't say
  which column is "2025", and a bug read "52p" as "5". The eval found this, and the fix is
  narrow and tested (D48, AI_LOG 21).
- **The miss is retrieval.** "How many business customers?" ranks the right passage 11th
  of 20 with both small free models, so it never reaches the answering model, and the
  reply is an honest "not found", not a wrong answer.
- **The inaccurate citation** is one of three on the revenue and operating profit answer,
  whose other two are accurate. It quotes real text from the right document, but not the
  words the grader looks for. The grader was not loosened after seeing it.
- **`table-five-year` was added after a live failure:** a correct revenue answer was
  removed because the sentence said "in 2025" and the quote did not (AI_LOG 25). It
  passes now.
- **29 questions on 3 documents we wrote is a small set.** It shows the mechanisms work.
  It does not measure accuracy on documents nobody has seen. The model is run at
  temperature 0 but is not fully deterministic, so a rerun can differ by a question.
- **Gate 1 calibration:** each floor admits every answerable question on its own, less a
  margin (lowest answerable: similarity 0.345, reranker 0.826). The pair that refused the
  most unanswerable questions was rejected as overfitted (AI_LOG 19). Gate 1 is a floor;
  near misses on the documents' own topics are refused by the model and Gate 2.

`pnpm run eval -- --trace=<id>,<id>` shows, for chosen questions, where the evidence
passage ranked, the passages sent, the model's draft and why each sentence was kept or
removed. Without a Groq key the eval still runs retrieval and the Gate 1 calibration.

## Decisions and trade-offs

The main ones. Each is argued, with what it costs, in [DECISIONS.md](DECISIONS.md).

| Decision | Cost we accepted | Why |
| --- | --- | --- |
| Isolation enforced by PostgreSQL row-level security, not only by code (D3–D5) | Every query runs in a transaction; background jobs need an explicit user | One forgotten `WHERE user_id` must not leak a document |
| Each chat answers only from its own documents (migration 0009) | The same file must be added again to use it in another chat | No picker to get wrong; a question can never draw on a document the user did not put in front of it |
| Refuse at two gates; never stream unchecked tokens (D30, D31, D46) | Some real questions get "not found"; answers appear a few seconds later | The brief: a wrong answer is worse than no answer |
| Quotes and figures checked in code, never trusted from the model (D31, D48) | More engineering; table rows needed special care | A model's "this is supported" is the claim we are checking |
| Files stored in PostgreSQL, not a bucket (D16) | A bigger database, no CDN | One isolation mechanism, and deletion is one cascade |
| Atomic version switch by row lock and version number (D18, D24) | Lease tokens and fencing in the job queue | No moment where answers can come from the old version, or from neither |
| Free models only: local embeddings and reranker, Groq free plan (D1, D21, D28, D35) | Slower ingestion (about 3.5 chunks a second on a laptop CPU), daily quotas | Project constraint; also, documents stay on the server except the passages sent to answer |
| Vision only for scanned or table-heavy pages, capped at 10 per file (D19) | A long scanned PDF is only partly read | The free vision quota would otherwise go on one upload |
| Untrusted files parsed in a sandboxed child process (D23) | About 0.5–2 s per file | A hostile file must not take the API down for everyone |
| Our own table detection, chunking, retrieval and quote checking (CLAUDE.md) | More code than a framework | The brief forbids ready-made "chat with your docs"; we needed control of tables and citations |
| Spelling help corrects towards the user's own words, not an LLM (D42) | Corrections limited to words in the documents | Cannot put words in the user's mouth; works without a key |

## What we chose not to build

- **Sharing and teams.** Every document belongs to one account. Sharing needs an access
  model (who can see what, and what "delete" means for the others) that the isolation
  design would have to carry everywhere; we kept one owner per row so it could be proved.
- **A guarantee for poor scans.** There is no OCR engine. Scanned pages go to a vision
  model, at most 10 pages per file on the free plan. A long scanned PDF is partly read, and
  a file that is only scans fails without a key.
- **Charts and images.** Figures, charts and photos are not read for meaning; only text,
  tables and scanned pages are.
- **SSO, email verification and password reset.** All need an email or identity service.
  Sign-up therefore says when an email is taken (D7), mitigated by rate limits.
- **Side-by-side version diff and version history.** Only the current version is kept and
  answerable; the old version's text and file are deleted at the switch, which is what
  "answers never come from the old one" and "deleted means gone" ask for.
- **Multi-language tuning.** Answers follow the question's language, but the reranker,
  stemming and spelling help are English-trained.
- **Horizontal scaling.** Rate limits live in memory and the worker runs inside the API
  process (D8, D17): right for one instance, not for several.
- **Moving or sharing a document between chats.** A file belongs to the chat it was
  uploaded into; using it elsewhere means adding it there too (duplicates are only
  refused within one chat).

## Biggest risks

1. **A table parsed wrongly gives a confident wrong number.** Table detection works from
   text positions (D20); merged cells, rotated tables or unusual layouts can attach a
   value to the wrong row or column. Gate 2 then checks a real quote of a wrongly built
   row and passes it. A sentence can also pair a figure with the wrong column's year
   (D48). The quote is always shown, so a careful reader can catch it, but many won't.
2. **Document content goes to a third-party model provider.** The passages chosen for an
   answer (and scanned pages, as images) are sent to Groq. Its terms and retention policy
   govern them, and that needs checking and disclosing to users before real use. A
   self-hosted model would remove this, at a cost.
3. **Injection attempts we have not seen.** The defences are layered: the prompt, the
   source delimiters, and a narrow pattern check on quoted lines. A cleverly worded
   instruction can still steer the model. What it can then show is limited to sentences
   quoting real text from that document, but that text may itself be false.
4. **The refusal threshold on unseen documents.** Gate 1 was calibrated on 29 questions
   over 3 documents. On other documents it may be too strict (more "not found") or too
   loose (more model calls; Gate 2 still applies). The eval shows a retrieval miss
   already: the right passage ranked 11th of 20.
5. **Free-plan limits are shared.** One Groq key serves every user. A burst of questions
   or a long scanned upload can exhaust the quota, and everyone gets "try again in a
   minute". Vision on very long files is capped for exactly this reason.
6. **Local models on a small server.** Embedding and reranking run on CPU in the API
   process. A 1000-page PDF takes about 15 minutes to index, and a small free host may
   not have the memory.

## Deployment notes

The API runs on the owner's VPS (200.97.185.104) at https://docsays-api.astrylx.com; the
web app runs on Vercel at https://docsays-nu.vercel.app and forwards `/api/*` there, so
cookies stay same-origin (D6). Why and at what cost: [DECISIONS D55](DECISIONS.md).

| File | What it does |
|---|---|
| `deploy/server-setup.sh` | Once, as root: Docsays's own pgvector Postgres (database `docsays`, 127.0.0.1:5442), `shared/api.env` with random passwords, deploy wrapper, first deploy, nginx + HTTPS, and the GitHub Actions key |
| `deploy/deploy.sh` | Each push to main: new release, install and build the API, fetch models, migrate, switch, health check, roll back on failure |
| `deploy/postgres/docker-compose.yml` | The database container |
| `deploy/ecosystem.config.cjs` | The pm2 process for the API |
| `deploy/nginx/docsays-api.conf` | The public host; only `/api/` is served |
| `.github/workflows/deploy.yml` | Typecheck, build and test the API against pgvector, then deploy |

**First time**

1. DNS: an A record `docsays-api.astrylx.com` → `200.97.185.104`.
2. On the server:
   `scp deploy/server-setup.sh root@200.97.185.104:/root/docsays-setup.sh` and
   `ssh -t root@200.97.185.104 bash /root/docsays-setup.sh`. It asks you to add a
   read-only deploy key in GitHub and for the Groq key, and prints `DEPLOY_SSH_KEY`.
3. GitHub: add `DEPLOY_SSH_KEY` as an Actions secret on MeczBoyOP/DocSays.
4. Vercel: set `API_INTERNAL_URL=https://docsays-api.astrylx.com` and redeploy. A Vercel
   build without it now fails on purpose: the rewrites are fixed at build time, and the
   fallback (`127.0.0.1:4000`) made every `/api` call a 404 on Vercel.

**What the API needs from a host** (still true anywhere): PostgreSQL 16+ with pgvector and
an owner login that can `CREATE ROLE`; one long-running Node 22+ process (the ingest
worker and parsing sandbox rule out serverless) with about 2 GB of memory and a writable
`MODEL_CACHE_DIR`; request bodies up to 55 MB and streaming responses through every proxy.

## AI setup

- [CLAUDE.md](CLAUDE.md) holds the binding rules the AI worked under: the brief's six
  quotes, the seven invariants each with a test, the RLS design and the coding rules. It
  was drafted by Claude from the phase prompts and the brief.
- [AI_LOG.md](AI_LOG.md) records 25 places the AI was wrong and how each was caught, as
  they happened. Four that mattered:
  - **18:** a deleted document's id stayed in chat history. Found by making the deletion
    test search every column instead of a list.
  - **19:** the first Gate 1 calibration was overfitted. Found by reading the per-question
    scores before using them.
  - **21:** the quote check removed correct table answers. Found by the eval and its
    trace.
  - **25:** a suggested question came back "not found". The AI blamed the search and fixed
    the wrong stage; replaying the real requests showed high relevance scores and the
    answer being dropped later, by the figure check and by passage selection.
- [DECISIONS.md](DECISIONS.md) records every decision with its cost (D1–D55, then dated
  entries), written when each was made.
- The work ran in six phases from one plan. Each phase ended with passing tests and a
  commit; the history shows them.

## Repository layout

```
api/              Express API, ingest worker, migrations, eval scripts, tests
  src/auth        sign-up, login, sessions
  src/http        security headers, origin check, rate limits, the one error shape
  src/db          the private pool, withUser, migrations runner, job queue
  src/documents   upload, versions, download, delete routes
  src/ingest      file detection, PDF/Word/Markdown parsing, sandbox, chunking, worker
  src/ai          local embedder and reranker, Groq client and free-model fallback
  src/answer      retrieval, Gate 1, prompt, Gate 2 (verify.ts), answering
  src/chats       chats, messages and citations
  migrations/     forward-only SQL, checksummed
  test/           228 tests against real PostgreSQL
web/              Next.js app: landing page, sign-in, Ask, Documents, account panel
packages/shared/  Zod schemas and types used by both
eval/             fixtures, questions and the latest results
scripts/          the database check (starts Docker or the Windows cluster) and dev-db.ps1
docker-compose.yml  the development database (PostgreSQL 16 + pgvector)
```
