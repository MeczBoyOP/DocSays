# Decisions and trade-offs

Newest at the bottom. Each entry: what we chose, what we gave up, why.

## Phase 1: skeleton and auth

**D1. Everything must be free.** No paid model, embedding API or host. Groq's free tier
is the only hosted model provider; embeddings will run inside the API process. Cost: slower
ingestion and tighter rate limits than a paid stack. Why: project constraint.

**D2. Server-side sessions, not JWTs.** The cookie holds a random 256-bit token; Postgres
holds its SHA-256 and an expiry. Cost: one indexed lookup per request. Why: logout must
really revoke ("I expect it to be gone" applies to access too), and a leaked database must
not hand out working sessions.

**D3. The database enforces isolation, not just the code.** User-data tables have forced
row-level security. The API connects as `docsays_app`, which owns nothing and cannot bypass
RLS, and sets `app.user_id` per transaction. With no user set, every policy matches nothing.
Cost: every query runs in a transaction; background jobs need an explicit user context.
Why: one forgotten `WHERE user_id = ...` must not leak another person's documents.

**D4. The API cannot read the accounts table.** `users` and `sessions` are closed to
`docsays_app`. Sign-up, login and session lookup go through six narrow `SECURITY DEFINER`
functions. Cost: account logic lives partly in SQL. Why: a bug or injection in the API
cannot dump emails and password hashes; it can only look up one known email or token.
Limit: the API role can still call those functions, so a fully compromised API process
could create a session for a known user id. RLS guards against bugs, not a takeover.

**D5. The API refuses to start with an unsafe database role.** If `DATABASE_URL` points at
a superuser, a BYPASSRLS role or a table owner, start-up fails. Why: that mistake would
silently switch isolation off.

**D6. The browser only talks to the Next.js server.** `/api/*` is proxied to Express, so the
session cookie is first-party: `__Host-` prefix, httpOnly, Secure, SameSite=Lax. Cost: one
extra hop; long uploads and streams pass through the proxy. Why: no cross-site cookie
configuration to get wrong. Added an Origin / Sec-Fetch-Site check on state-changing
requests as a second CSRF layer.

**D7. Sign-up says when an email is taken.** Cost: someone can test whether an email has an
account. Avoiding that needs an email-verification flow, which needs an email service.
Mitigated by rate limits. Login never reveals which of email or password was wrong, and
takes the same time for unknown emails.

**D8. Rate limits live in process memory**, per client address and per target email.
Cost: limits reset on restart and are per instance. Fine for one API instance; several
instances would need a shared store. The per-email limit lets an attacker slow one
victim's logins for a window; successful logins do not count against it.

**D9. Argon2id via `@node-rs/argon2`** at 19 MiB, 2 iterations (OWASP minimum). Chosen over
the `argon2` package because it ships prebuilt binaries for every platform, so no compiler
is needed on Windows or in a slim container.

**D10. Our own 100-line migration runner** instead of a migration library. Forward-only SQL
files, checksummed, advisory-locked, run with the owner connection before the API opens its
unprivileged pool. Cost: no down-migrations. Why: fewer moving parts, and it also creates
the app role so one mechanism works locally, in a container and on a managed database.

**D11. pnpm workspaces; one command (`pnpm run dev`).** It makes sure Postgres is reachable
(starting a private cluster on Windows without Docker), applies migrations, and starts the
API and the web app.

**D12. Web on port 3100, API on 4000.** Port 3000 is commonly taken by other local apps;
when it is, Next.js silently moves to another port and the API's origin check then rejects
every login. A fixed, less common port avoids that.

**D13. UI echoes the ViralLens site** (Be Vietnam Pro + Inter, white and cream surfaces,
ink text, strong blue, large rounding) with our own shades, wordmark and layouts.

**D14. Local dev database is PostgreSQL 16 + pgvector 0.8.6 from conda-forge.** No official
pgvector build exists for PostgreSQL 18 on Windows. Compiling one needs the MSVC Build Tools
(admin rights, about 4–6 GB), and the community DLLs are unsigned. `scripts/dev-db.ps1
install` uses micromamba (checksum-checked) to put a matched PostgreSQL 16 and pgvector in a
user folder with no admin and no compiler. Cost: the dev database is 16, not 18. Nothing in
the schema needs 17+, and Docker or hosted setups can run any version that has pgvector.

**D15. Per-address rate limits only count behind a proxy that sets the address.** The
Next.js proxy forwards `X-Forwarded-For` as the browser sent it, so locally `TRUST_PROXY=0`
and every browser shares one per-address counter (all traffic arrives from Next.js). The
per-email login limit still applies to each account. In a deployment behind a load
balancer that sets the header, `TRUST_PROXY=1` gives real per-client limits.

**Deferred on purpose:** Docker Compose, hosting and the fresh-clone check come after the
application code works (owner's call on 2026-12-11).
