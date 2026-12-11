-- Fenced job leases.
--
-- A lease can expire while its worker is still busy (a slow model call, a suspended
-- laptop). Another worker may then claim the job. Without a fence, the first worker would
-- carry on writing chunks and could switch in a version the second worker had just
-- emptied. Every claim now gets a fresh random lease token; every queue call names it; and
-- every write the pipeline makes first takes ingest_hold(), which locks the job row for the
-- rest of that transaction and succeeds only for the current holder. A worker that lost
-- its lease therefore cannot write anything, and a claim cannot steal a job while a write
-- is in progress (claims skip locked rows).

ALTER TABLE ingest_jobs ADD COLUMN lease uuid;

DROP FUNCTION ingest_claim(integer);
DROP FUNCTION ingest_extend(uuid, integer);
DROP FUNCTION ingest_complete(uuid);
DROP FUNCTION ingest_retry_later(uuid, integer);

-- Re-queuing a version (retry) also revokes any lease still out on it.
CREATE OR REPLACE FUNCTION ingest_enqueue_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO public.ingest_jobs (version_id, user_id)
  VALUES (NEW.id, NEW.user_id)
  ON CONFLICT (version_id) DO UPDATE
    SET attempts = 0, run_after = now(), locked_until = NULL, lease = NULL;
  RETURN NULL;
END;
$$;

-- Takes the next due job and leases it under a new token. Returns ids only.
CREATE FUNCTION ingest_claim(p_lease_seconds integer)
RETURNS TABLE (version_id uuid, user_id uuid, attempts integer, lease uuid)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE public.ingest_jobs AS j
     SET attempts = j.attempts + 1,
         locked_until = now() + make_interval(secs => p_lease_seconds),
         lease = gen_random_uuid()
   WHERE j.version_id = (
           SELECT q.version_id FROM public.ingest_jobs AS q
            WHERE q.run_after <= now()
              AND (q.locked_until IS NULL OR q.locked_until < now())
            ORDER BY q.run_after, q.created_at
            LIMIT 1
            FOR UPDATE SKIP LOCKED)
  RETURNING j.version_id, j.user_id, j.attempts, j.lease
$$;

-- Keeps a lease alive. False when the lease is no longer ours: the job was claimed by
-- another worker, re-queued, or deleted together with its document.
CREATE FUNCTION ingest_extend(p_version_id uuid, p_lease uuid, p_lease_seconds integer)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH extended AS (
    UPDATE public.ingest_jobs
       SET locked_until = now() + make_interval(secs => p_lease_seconds)
     WHERE version_id = p_version_id AND lease = p_lease
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM extended)
$$;

-- Locks the job row until the caller's transaction ends, if the caller still holds the
-- lease. The pipeline calls this first in every transaction that writes.
CREATE FUNCTION ingest_hold(p_version_id uuid, p_lease uuid)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.ingest_jobs
     WHERE version_id = p_version_id AND lease = p_lease
     FOR UPDATE)
$$;

-- The job is finished (done, or failed for good): remove it, if it is still ours.
CREATE FUNCTION ingest_complete(p_version_id uuid, p_lease uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  DELETE FROM public.ingest_jobs WHERE version_id = p_version_id AND lease = p_lease
$$;

-- A transient failure: give the lease back and try again after a delay.
CREATE FUNCTION ingest_retry_later(p_version_id uuid, p_lease uuid, p_delay_seconds integer)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE public.ingest_jobs
     SET locked_until = NULL,
         lease = NULL,
         run_after = now() + make_interval(secs => p_delay_seconds)
   WHERE version_id = p_version_id AND lease = p_lease
$$;

REVOKE ALL ON FUNCTION ingest_claim(integer), ingest_extend(uuid, uuid, integer), ingest_hold(uuid, uuid),
                       ingest_complete(uuid, uuid), ingest_retry_later(uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingest_claim(integer), ingest_extend(uuid, uuid, integer), ingest_hold(uuid, uuid),
                          ingest_complete(uuid, uuid), ingest_retry_later(uuid, uuid, integer) TO docsays_app;
