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
| 2 | Upload and ingestion (PDF, DOCX, TXT, MD; tables; versions) | next |
| 3 | Retrieval and cited, verified answers | |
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

Open **http://localhost:3100**. Create an account, log out, log back in.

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
pnpm test          # 49 tests against a real PostgreSQL (database docsays_test, rebuilt each run)
pnpm run typecheck
```

What the tests prove so far: sign-up, login and logout; logout revokes the session on the
server; cookie flags; rate limits; one error format; and that a database query without a
user returns nothing, including a check that fails if a future table forgets row-level
security.
