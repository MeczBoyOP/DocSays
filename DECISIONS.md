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

## Phase 2: upload and ingestion

**D16. Uploaded files are stored in PostgreSQL** (`version_files.bytes`, stored uncompressed
outside the row), under the same row-level security as everything else. Cost: a large
database and no CDN-style serving. Why: one store means one isolation mechanism, deletion
is a cascade inside one transaction ("deleted means gone" has no second system to forget),
and there is no bucket to configure for a free deployment. Only the current version's file
is kept; a superseded version's file is deleted at the switch.

**D17. The job queue holds ids only and the app role cannot read it.** A trigger enqueues a
version when its status becomes `queued`; the worker claims with `FOR UPDATE SKIP LOCKED`
and a lease through four `SECURITY DEFINER` functions. All real work then happens inside
`withUser` for the job's owner, so the worker gets no more access than a request. Cost: a
poll loop (3 s) instead of a broker. Why: no extra service, and a crash leaves the job to be
picked up again when the lease runs out.

**D18. Atomic switch under a row lock, decided by version number.** The switch locks the
document row, then makes the new version current and deletes the old version's chunks and
file in the same transaction. If a newer version already became current (two uploads
finishing out of order), the older one is marked superseded instead. Retrieval (Phase 3) reads
chunks only through `documents.current_version_id`, so a reader sees one version or the
other, never both and never neither.

**D19. PDF text first, vision only where needed, with a budget.** pdfjs reads every page
with page numbers. A page goes to the vision model only if it looks scanned (almost no
text but an image) or is mostly table lines; scanned pages are sent first. At most
`VISION_MAX_PAGES_PER_DOCUMENT` (10) pages per file, `VISION_CONCURRENCY` at a time, and
vision stops for that file at the first rate-limit reply. Cost: a long scanned PDF is only
partly read. Why: the Groq free plan allows about 200K tokens a day per model and each page
image costs over 2K; spending it all on one upload would block everyone's answers.

**D20. Our own table detection from text positions.** Lines are rebuilt from pdfjs text
items, cells split on large horizontal gaps, and three or more lines sharing column
positions become a table. Tables continued on the next page are merged and keep a page per
row, so a chunk's page range is exact. Cost: unusual layouts (merged cells, rotated
tables) are detected as paragraphs; the vision path is the fallback for pages that are
mostly tables.

**D21. Embeddings run locally (`MongoDB/mdbr-leaf-ir`, 768 dimensions, CPU).** Groq has
no embedding endpoint and the project is free-only. On this machine it embeds about 3.5
chunks a second, so a 1000-page PDF takes about 15 minutes. The embedding text starts with
the document title and section so a chunk such as "Total: 4,210" still carries its context.

**D22. Upload size is enforced twice.** The Next.js rewrite proxy buffers request bodies
and refuses anything over 10 MB unless `proxyClientMaxBodySize` is raised; it is set to
55 MB so the API's own 50 MB limit is the one users hit, with a proper 413 error.

**D23. Untrusted files are parsed in a child process.** A few-KB PDF or Word file can
unpack to gigabytes, and pdf.js runs on the calling thread in Node, so one hostile upload
could stall or crash the API for everyone. Every parse (including the page count at
upload) now runs in a short-lived child with a heap limit, a per-step time limit
(`PARSE_TIMEOUT_SECONDS`), no stdout/stderr and no inherited environment (no database URL
or API key). A child that dies or overruns becomes a plain "needs too much memory or time"
failure for that one version. Cost: about 0.5–2 s to start a child per file. The heap
limit does not cover pdf.js's raw byte buffers, so the time limit and the separate
process are what really contain a bomb; a hard OS memory cap needs a container
(deployment note). Word files are also checked by really inflating every part with a
hard output cap (100 MB), because the sizes a zip declares are written by the attacker.

**D24. Job leases are fenced by a token.** Each claim gets a random lease; every queue
call and every pipeline write must present it, and each write first takes `ingest_hold`,
which locks the job row for that transaction. A worker whose lease expired and was taken
over can therefore write nothing and switch nothing in, and the switch also checks that
the stored chunk count matches. A 10-second heartbeat extends the lease and, when the lease
is gone (deleted document, re-queued, taken over), aborts the job, cancelling a model call
in flight. Claims count as attempts, so a file that keeps crashing the process is failed
after three claims instead of looping forever.

**D25. One lock order for every write: document, then job, then versions and chunks.**
Delete takes the document row first and cascades down; the pipeline does the same (a
KEY SHARE lock that only conflicts with delete), so a delete during indexing waits a
moment instead of deadlocking.

**D26. Uploads are capped in flight, not only per hour.** Each upload is held in memory
until it is stored, so at most 2 per user and 6 in total are received at once (429
otherwise). Retries count against the upload rate limit, because a retry re-runs vision.

**D27. Parsing choices that favour keeping facts attached to their labels.**
- Heading text is written into the content of the chunk that follows it (as well as the
  section label), so a heading can be found and quoted and two headings in a row never
  lose one.
- A Word cell merged across rows or columns is repeated into every slot it covers, not
  left blank: each table row is quoted on its own and may land in a different chunk, so a
  blank would detach the value from its row. A body cell spanning the full width is a
  group label and is kept once.
- Running headers and footers are lines at the top or bottom edge that repeat, digits
  ignored, within two pages; they are dropped, and a table continued across them is
  joined. Known misfire: a short total line repeated at the foot of every page would be
  dropped too.
- A one-cell line in column 0 inside a table is a group label row; a line much closer
  than the usual row spacing, or with an empty first column and no numbers, continues the
  row above. Known misfire: a sentence between two tables at normal spacing joins them.
- A page is a scan when images cover at least half of it and it has under 400 characters
  of text (a stamp or page number no longer hides a scan); pages with a lot of rotated
  text go to vision as tables.

**Deferred on purpose:** Docker Compose, hosting and the fresh-clone check come after the
application code works (owner's call on 2026-12-11).
