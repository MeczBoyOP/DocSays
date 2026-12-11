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
