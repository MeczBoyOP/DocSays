# Where the AI was wrong, and how it was caught

Kept as work happens. Required by the brief ("one place the AI was wrong and how you caught it").

## 1. Dev database script hung forever (Phase 1)
**Wrong:** `scripts/dev-db.ps1` started PostgreSQL with `pg_ctl ... start | Out-Null`. On
Windows the server process inherits the pipe, so the calling shell waited on a pipe that
never closes. The command sat until its 3-minute timeout.
**Caught by:** the start command never returning while `pg_ctl status` and the server log
both said "ready to accept connections".
**Fix:** start `pg_ctl` with `Start-Process` (no inherited handles) and wait on that process only.

## 2. A rate-limit test that proved nothing (Phase 1)
**Wrong:** the first "per-email limit" test used the same client address for every attempt,
so the per-address limit fired at the same moment and the test could not tell the two apart.
Its comment even claimed the opposite of what the code did.
**Caught by:** re-reading the test before running it.
**Fix:** the test now sends each attempt from a different address, so only the per-email
limit can fire, and a second test proves successful logins are not counted.

## 3. Assumed port 3000 was free (Phase 1)
**Wrong:** the API allowed only `http://localhost:3000` as the web origin. Another program
on the dev machine already had port 3000, so Next.js silently started on 3001, where every
login would have been rejected by the origin check.
**Caught by:** the first end-to-end `curl` of `/login` returning a 400 from a different
Express app in 20 ms.
**Fix:** fixed ports (web 3100, API 4000) in the dev scripts and config. See DECISIONS D12.

## 4. `npm install` died with exit code 139 and no output (Phase 1)
**Wrong:** the first install was launched from Git Bash in a background subshell; it
crashed immediately, leaving no `node_modules`, and the follow-up check reported every
package as "not hoisted" instead of "nothing installed".
**Caught by:** reading the exit code in the log rather than trusting the version listing.
**Fix:** ran the install through `cmd`, then moved the project to pnpm.

## 5. Trusted a proxy header that nobody sets (Phase 1)
**Wrong:** I set `TRUST_PROXY=1` because "the Next.js server is one proxy hop". The Next.js
rewrite proxy does not add the browser's address to `X-Forwarded-For`; it forwards whatever
the browser sent. So the per-address limit keyed on a value any client can choose, and
without the header every visitor shared one counter.
**Caught by:** an independent review agent that read the installed Next.js proxy code
(`proxy-request.js` builds the proxy without `xfwd`) and confirmed it in-process.
**Fix:** `TRUST_PROXY=0` for local runs; set it to 1 only behind a load balancer that sets
the header. The per-email limit, which does not depend on addresses, is unaffected.

## 6. Normalised in the wrong order (Phase 1)
**Wrong:** the per-email limiter checked the raw length (≤ 254) before trimming, while the
login schema trims first. An email padded with 300 spaces logged in fine but was never
counted against that account.
**Caught by:** the same review; reproduced with the installed Zod.
**Fix:** the limiter now runs the shared `emailSchema` itself, and a test sends padded
emails from different addresses.

## 7. Migrations would fail on a managed database (Phase 1)
**Wrong:** the runner re-ran `ALTER ROLE docsays_app ... NOSUPERUSER NOBYPASSRLS` on every
start. PostgreSQL requires superuser just to name those attributes, which a hosted
database's owner is not, so every start after the first would have failed there.
**Caught by:** the database review lens, from the PostgreSQL ALTER ROLE reference.
**Fix:** create the role once; afterwards check its attributes and refuse to start if it is
unsafe, and only update the password (sent as a SCRAM hash, never in plain text).
