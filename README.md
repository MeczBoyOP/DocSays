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
| 3 | Retrieval and cited, verified answers | next |
| 4 | Full interface | |
| 5 | Isolation, deletion and answer-quality proof | |
| 6 | Final README and submission files | |

## Run it locally

You need Node.js 22 or newer and pnpm. On Windows the database is set up for you; elsewhere
you need PostgreSQL 16 or newer with the pgvector extension.

```bash
pnpm install
cp .env.example .env      # then set the two database passwords in it
pnpm run dev
```

Open **http://localhost:3100**, create an account, and drop files on the Documents page.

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
  it is deleted while still processing.
