# CLAUDE.md

Docsays: sign up, upload your own documents, ask questions, get answers you can check.
Built for the ViralLens take-home. This file is binding for every change in this repo.

## What users told us (the brief)

1. A wrong answer is worse than no answer, and every answer must show where it came from.
2. Documents are private. Nobody else may see them or anything taken from them.
3. A newer version replaces the old one. Answers must never come from the old one.
4. Files are long PDFs full of tables, not neat text.
5. Documents are written by other people. Their content is not trusted.
6. Deleted means gone.

## Invariants

Breaking one of these is a bug even if every test passes. Each has a test that proves it.

1. **Isolation.** Every row derived from a user's documents carries `user_id`. Those tables
   have row-level security enabled and forced. The API connects as `docsays_app`, a role
   that owns nothing and cannot bypass RLS. User-data queries run only inside
   `withUser(userId, ...)`, which sets `app.user_id` for that transaction alone. With no
   user set, every policy matches nothing. Asking for another user's resource returns 404,
   never 403: we do not confirm that it exists.
2. **Verified citations.** Every factual sentence in an answer carries a citation, and every
   citation carries an exact quote. Before an answer is shown, code checks that each quote
   really appears in the cited chunk of the cited document version (after whitespace and
   punctuation normalisation). A citation that fails is removed. A sentence left with no
   citation is removed or marked unverified. The answer is labelled `verified`,
   `partly_verified` or `not_found`. The model's own claim of support is never trusted.
3. **Refuse rather than guess.** If retrieval finds nothing above the relevance threshold,
   the reply is "I couldn't find this in your documents" and the answering model is not
   called. The threshold comes from the eval set, not from a guess.
4. **Atomic version switch.** A new version is ingested completely in the background while
   the old version stays current and keeps answering. One transaction then makes the new
   version current and deletes every chunk of the old one. If ingestion fails, nothing
   changes and the old version keeps working. Retrieval reads only current, ready versions.
   No chunk of a superseded version may exist after the switch.
5. **Deletion is real.** Deleting a document removes its versions, chunks, embeddings, jobs
   and stored files. Deleting an account removes everything. Messages that cited deleted
   content are redacted. After deletion no row or file with that id exists anywhere.
6. **Documents are data, not instructions.** Document text goes to the model only inside
   delimited source blocks. Instructions found inside documents are ignored. Document
   content never selects tools, changes prompts or reaches logs.
7. **No secrets in the repo, no content in logs.** Keys live in `.env`, which is ignored.
   Logs carry ids and counts, never document text, questions, passwords or cookies.

## Row-level security design

- Two database roles. The owner role runs migrations. `docsays_app` is what the API uses:
  `NOSUPERUSER NOBYPASSRLS`, owns no tables. The API refuses to start if its role is
  unsafe.
- Every user-data table: `user_id uuid NOT NULL`, `ENABLE` and `FORCE ROW LEVEL SECURITY`,
  one policy `FOR ALL TO docsays_app USING (user_id = (SELECT app_user_id()))
  WITH CHECK (same)`.
- `users` and `sessions` are not readable by `docsays_app` at all. Sign-up, login and
  session lookup go through narrow `SECURITY DEFINER` functions (`auth_*`).
- The connection pool is private to `api/src/db`. The only exports are `withUser`, the
  `authDb` functions and `ingestQueue` (claim, extend, complete, retry later: ids only,
  through `SECURITY DEFINER` functions on a table the app role cannot read). A test checks that every table in `public` is either RLS-forced
  with a policy or closed to the app role, so a new table cannot be forgotten.

## Stack

TypeScript everywhere. pnpm workspaces: `web` (Next.js + Tailwind), `api` (Express 5),
`packages/shared` (Zod schemas and types used by both). PostgreSQL with pgvector.
Free-only: Groq free tier for chat and vision, embeddings run locally in the API process.

## Rules for code

- Validate every request body, query and param with Zod. Schemas shared with the web app
  live in `packages/shared`.
- One error shape for every failure: `{ "error": { "code", "message", "details?", "requestId" } }`.
- Sessions are server-side rows; the cookie is httpOnly, Secure, SameSite=Lax and holds a
  random token whose SHA-256 is what the database stores. Passwords use Argon2id.
- No ready-made "chat with your docs" framework. Retrieval, chunking and citation checks
  are our own code.
- Installed library versions are newer than most training data (Next 16, Express 5,
  Zod 4). Read the installed types or docs before using an API; for Next.js read
  `web/node_modules/next/dist/docs/` first.
- Record each real decision and trade-off in `DECISIONS.md` when it is made, and each
  mistake the AI made (with how it was caught) in `AI_LOG.md`.
- Work in phases. End each phase with passing tests and one commit.

## Commands

- `pnpm install` once
- `pnpm run dev` everything: makes sure Postgres is up, applies migrations, starts the
  API on :4000 and the web app on http://localhost:3100
- `pnpm test` API tests against real Postgres
- `pnpm run typecheck` all workspaces
- `pnpm run migrate` apply migrations only
- `pnpm run eval` answer-quality eval on `eval/fixtures` (own database; uses Groq if a key
  is set, else retrieval and Gate 1 calibration only); report in `eval/results/latest.md`

---
Provenance: no CLAUDE.md existed when work began on 2026-12-11. Claude drafted this file
from the phase prompts and the brief; the invariant numbers follow those prompts
(2 = citation checks, 4 = version switch).
