# Docsays

Sign up, upload your own documents, ask questions in plain language, and get answers that
show exactly where they came from.

> Work in progress. Built in phases; this README is replaced by the full version
> (architecture, decisions, eval results, risks) at the end. Decisions so far are in
> [DECISIONS.md](DECISIONS.md); the rules the build follows are in [CLAUDE.md](CLAUDE.md).

## Status

| Phase | What | State |
| --- | --- | --- |
| 1 | Accounts, sessions, database isolation | done |
| 2 | Upload and ingestion (PDF, DOCX, TXT, MD; tables; versions) | done |
| 3 | Retrieval and cited, verified answers | done |
| 4 | Full interface: chat, sources, settings | done |
| 5 | Isolation, deletion and answer-quality proof | next |
| 6 | Final README and submission files | |

## Run it locally

You need Node.js 22 or newer and pnpm. On Windows the database is set up for you; elsewhere
you need PostgreSQL 16 or newer with the pgvector extension.

```bash
pnpm install
cp .env.example .env      # then set the two database passwords in it
pnpm run dev
```

Open **http://localhost:3100** (the landing page), create an account, drop files on the
**Documents** page, then ask questions on the **Ask** page (`/ask`).

The moon/sun button switches between light and dark; **Settings → Appearance** can also
follow the system setting. On a phone (or a window narrower than 768px) the app uses a
bottom tab bar and bottom sheets, like a mobile app.

## Uploading documents

- **Types:** PDF, Word (.docx), plain text and Markdown, recognised by their content, not
  their name. Limits: 50 MB and 1000 pages (`UPLOAD_MAX_MB`, `UPLOAD_MAX_PAGES`).
  Password-protected, damaged and old `.doc` files are refused with a reason.
- **Processing runs in the background.** The upload returns at once; the card shows
  queued, reading (with pages done), indexing, ready, or failed with the reason and a
  Retry button.
- **Tables stay whole.** A table is never cut mid-row; when one is split across chunks,
  each part repeats the caption and the header row. Every chunk keeps its section heading
  and page range.
- **Scanned pages and table-heavy pages** are read by a vision model when a Groq key is set
  (`GROQ_API_KEY`, free plan; at most `VISION_MAX_PAGES_PER_DOCUMENT` pages per file).
  Without a key the app still works: text pages are read directly, and a file that is only
  scans fails with a clear message.
- **New versions.** Uploading a file with the same name asks whether it is a new version
  or a separate document. A new version is processed while the old one keeps answering,
  then replaces it in one step; the old version's text and file are deleted. The same
  content uploaded twice is refused as a duplicate.
- **Summary and suggested questions** are written from each document after indexing when a
  Groq key is set.

**Models.** Embeddings run on your machine (`MongoDB/mdbr-leaf-ir`, about 90 MB, downloaded
into `.cache/models` the first time a file is processed; `pnpm --filter @docsays/api run
models` fetches it ahead of time and prints a speed check). Chat, summaries and vision use
the Groq free plan only; when Groq says "try again later" the app waits or reports it and
never switches to a paid service.

## Asking questions

Each question goes through these steps:

1. **Rewrite.** A follow-up such as "and in 2023?" is rewritten to stand alone using the
   chat so far (fast free model). If that fails, the question is searched as typed.
2. **Search.** A misspelt word ("deploment") is first corrected to the closest word your
   own documents contain ("deployment"); the question shows "Searched as: …". Vector
   search and full-text search then run over the current version of each document only,
   and their results are merged by rank. A local cross-encoder
   (`Xenova/ms-marco-MiniLM-L-6-v2`, about 23 MB, downloaded on the first question) then
   rereads the top 20 passages and scores each one against the question.
3. **Gate 1.** If no passage is close enough in meaning (`ANSWER_MIN_SIMILARITY`) and none
   scores high enough with the cross-encoder (`ANSWER_MIN_RELEVANCE`), the reply is "I
   couldn't find this in your documents." and no answering model is called. A question
   about a whole document ("what is this about?", "summarise it") is answered from the
   document's opening passages instead.
4. **Answer.** Up to five passages go to the chat model as numbered, delimited sources.
   The model must give, for every sentence, the source and an exact quote, and must treat
   anything in the sources as data.
5. **Gate 2.** Code checks each quote:
   - it must be in the passage the sentence cites;
   - it must be at least two words;
   - every number the sentence states must be in it;
   - it must not come from a line written as instructions to an AI.

   Citations that fail are removed, and a sentence left without one is removed. The answer
   is marked `verified`, `partly_verified` or `not_found`.
6. **Save and send.** The checked sentences are streamed with their citations (document,
   version, pages, the document's own words) and saved.
   - Old answers show when a newer version has replaced the one they cite.
   - Deleting a document removes its quotes, and any sentence that came only from it,
     from every old answer.

### In the app

- **Ask** (the home page). Type a question, or pick one of the suggested questions written
  from your documents.
  - While the answer is prepared you see what is happening: searching, reading, writing,
    checking quotes.
  - The checked sentences then appear, each with numbered source chips.
  - **Search in** limits a question to chosen documents.
  - Earlier chats are listed on the left. Each chat has its own address
    (`/ask?chat=<id>`), so it can be reopened or bookmarked.
- **Source panel.** Click a chip to see:
  - the document, its version, the page and section;
  - the exact words the sentence is based on.
- **Answer labels.**
  - **Verified:** every sentence is backed by a checked quote.
  - **Partly verified:** some statements were removed.
  - **Not found:** a card says nothing in your documents answers the question; nothing
    is made up.
- **Old answers.**
  - An answer whose source has since been replaced is marked "Based on an older version",
    with an **Ask again** button.
  - Quotes from a deleted document show as removed.
- **Documents.** Upload, replace, retry or delete. A suggested question opens the Ask page
  with it filled in.
- **Settings.** **Delete my account** asks for your password, then deletes the account and
  everything in it in one step: documents, files, everything indexed, and all chats.

### Through the API

The examples below are in bash; in Windows PowerShell type `curl.exe`, not `curl`. Sign in
and keep the session cookie, create a chat, then ask a question:

```bash
curl -c jar -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"your-password"}' http://localhost:4000/api/auth/login
curl -b jar -H 'content-type: application/json' -d '{}' http://localhost:4000/api/chats
curl -N -b jar -H 'content-type: application/json' \
  -d '{"question":"What is the holiday allowance?"}' http://localhost:4000/api/chats/<chat id>/messages
```

**The stream.** The last command prints server-sent events in this order:
- `question`
- `stage` (searching, reading, answering, verifying)
- one `sentence` per checked sentence
- `done`, carrying the saved answer.

`GET /api/chats/<id>` returns the whole conversation with citations. To limit a question
to some documents, add `"documentIds": [...]` to the request.

**Without a Groq key**, the search and Gate 1 still run. A question your documents cannot
answer still gets "not found". A question they can answer says that answering needs a
model.

`pnpm run dev` checks that PostgreSQL is reachable, applies migrations, and starts the API
(port 4000) and the web app (port 3100).

- **Windows without Docker:** if nothing answers on the database port in `.env`, the
  command starts a private PostgreSQL cluster (`scripts/dev-db.ps1`). The first time, it
  downloads micromamba (checksum-checked) and installs PostgreSQL 16 with pgvector from
  conda-forge into `%LOCALAPPDATA%\docsays-pg`: no admin rights and no compiler. It has its
  own data folder and port and does not touch any existing database service.
- **Anything else:** point `MIGRATION_DATABASE_URL` (an owner role) and `DATABASE_URL`
  (must be the `docsays_app` role; the migration runner creates it) at your PostgreSQL.

Safari does not accept `Secure` cookies on `http://localhost`. For local use in Safari set
`COOKIE_SECURE=false` in `.env`. This setting is refused when `NODE_ENV=production`.

## Test

```bash
pnpm test          # tests against a real PostgreSQL (database docsays_test, rebuilt each run)
pnpm run typecheck
```

What the tests prove so far:

- **Accounts:** sign-up, login and logout; logout revokes the session on the server;
  cookie flags; rate limits; one error format.
- **Isolation:** a database query without a user returns nothing, and a check fails if a
  future table forgets row-level security. Another user's document, version, file or
  retry returns 404.
- **Tables:** chunking keeps the header row and caption on every part and never splits a
  row, including tables that continue across PDF pages.
- **Versions:** while a new version is processing, only the old one is searchable; after
  the switch no chunk or file of the old version exists; a failed new version leaves the
  old one working; an older version never replaces a newer one.
- **Deletion:** deleting a document removes its versions, chunks, files and jobs, also when
  it is deleted while still processing. Old answers that quoted it lose those quotes and
  any sentence that came only from it; nothing quoted from it remains in the database.
- **Answers:**
  - A question with nothing relevant gets "not found", and the answering model is never
    called.
  - Sentences whose quotes are not in the cited passage, or whose numbers are not in their
    quotes, are removed before anything is sent.
  - A model that obeys an instruction hidden in a document cannot get that claim through.
  - Answers come only from the current version; an old answer is flagged once its version
    is replaced.
  - Another user's chat or document returns 404.
  - Questions and answers never appear in logs.
- **Account deletion:** a wrong password changes nothing. After deletion no row in any
  table carries the user's id, the old cookie no longer works, and other users' data is
  untouched.
