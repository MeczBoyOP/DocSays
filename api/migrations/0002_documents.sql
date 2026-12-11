-- Documents, their versions, stored files, searchable chunks and the ingestion queue.
--
-- Every table holding user content follows the pattern from 0001: user_id, RLS enabled and
-- forced, one owner policy for docsays_app. Child rows reference their parent by
-- (id, user_id), so a row can never point at another user's parent even if a bug passed
-- the wrong id. Deleting a document cascades to everything derived from it.

CREATE EXTENSION IF NOT EXISTS vector;

/* ---------------------------------------------------------------- documents */

ALTER TABLE documents
  ADD COLUMN current_version_id uuid,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT documents_name_length CHECK (char_length(name) BETWEEN 1 AND 255),
  ADD CONSTRAINT documents_id_user_key UNIQUE (id, user_id);

CREATE INDEX documents_user_name_idx ON documents (user_id, lower(name));

/* ---------------------------------------------------------------- versions */

CREATE TABLE document_versions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL,
  document_id         uuid NOT NULL,
  version_number      integer NOT NULL CHECK (version_number > 0),
  status              text NOT NULL DEFAULT 'queued'
                      CHECK (status IN ('queued', 'parsing', 'indexing', 'ready', 'failed', 'superseded')),
  error               text,
  file_name           text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 255),
  file_type           text NOT NULL CHECK (file_type IN ('pdf', 'docx', 'txt', 'md')),
  byte_size           bigint NOT NULL CHECK (byte_size > 0),
  content_sha256      bytea NOT NULL CHECK (octet_length(content_sha256) = 32),
  page_count          integer,
  pages_done          integer NOT NULL DEFAULT 0,
  chunk_count         integer NOT NULL DEFAULT 0,
  vision_pages        integer NOT NULL DEFAULT 0,
  summary             text,
  suggested_questions jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  ready_at            timestamptz,
  CONSTRAINT document_versions_number_key UNIQUE (document_id, version_number),
  CONSTRAINT document_versions_id_user_key UNIQUE (id, user_id),
  CONSTRAINT document_versions_document_fk FOREIGN KEY (document_id, user_id)
    REFERENCES documents (id, user_id) ON DELETE CASCADE
);

CREATE INDEX document_versions_user_idx ON document_versions (user_id);
CREATE INDEX document_versions_document_idx ON document_versions (document_id);
-- The same bytes may not be live twice for one user. Failed and superseded versions do
-- not count, so a failed upload can be tried again and an old file can be restored.
CREATE UNIQUE INDEX document_versions_live_content_key
  ON document_versions (user_id, content_sha256)
  WHERE status NOT IN ('failed', 'superseded');

ALTER TABLE documents
  ADD CONSTRAINT documents_current_version_fk FOREIGN KEY (current_version_id, user_id)
    REFERENCES document_versions (id, user_id) ON DELETE SET NULL (current_version_id);

/* ---------------------------------------------------------------- stored files */

-- The uploaded bytes live in the database, not on disk: they fall under the same RLS
-- policy, are deleted by the same cascade, and there is no orphan file to forget.
CREATE TABLE version_files (
  version_id uuid PRIMARY KEY,
  user_id    uuid NOT NULL,
  bytes      bytea NOT NULL,
  CONSTRAINT version_files_version_fk FOREIGN KEY (version_id, user_id)
    REFERENCES document_versions (id, user_id) ON DELETE CASCADE
);
-- PDFs and DOCX files are already compressed: do not spend CPU compressing them again.
ALTER TABLE version_files ALTER COLUMN bytes SET STORAGE EXTERNAL;
CREATE INDEX version_files_user_idx ON version_files (user_id);

/* ---------------------------------------------------------------- chunks */

CREATE TABLE chunks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,
  document_id uuid NOT NULL,
  version_id  uuid NOT NULL,
  ordinal     integer NOT NULL CHECK (ordinal >= 0),
  kind        text NOT NULL CHECK (kind IN ('text', 'table')),
  -- 'vision' when the text was transcribed from a page image by a model, not read from
  -- the file's own text. Answers can say so.
  source      text NOT NULL DEFAULT 'file' CHECK (source IN ('file', 'vision')),
  section     text,
  page_start  integer CHECK (page_start > 0),
  page_end    integer CHECK (page_end >= page_start),
  content     text NOT NULL CHECK (char_length(content) > 0),
  embedding   vector(768) NOT NULL,
  tsv         tsvector GENERATED ALWAYS AS (
                to_tsvector('english', coalesce(section, '') || ' ' || content)
              ) STORED,
  CONSTRAINT chunks_version_ordinal_key UNIQUE (version_id, ordinal),
  CONSTRAINT chunks_version_fk FOREIGN KEY (version_id, user_id)
    REFERENCES document_versions (id, user_id) ON DELETE CASCADE,
  CONSTRAINT chunks_document_fk FOREIGN KEY (document_id, user_id)
    REFERENCES documents (id, user_id) ON DELETE CASCADE
);

CREATE INDEX chunks_user_idx ON chunks (user_id);
CREATE INDEX chunks_document_idx ON chunks (document_id);
CREATE INDEX chunks_embedding_idx ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX chunks_tsv_idx ON chunks USING gin (tsv);

/* ---------------------------------------------------------------- RLS */

ALTER TABLE document_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY document_versions_owner ON document_versions
  FOR ALL TO docsays_app
  USING (user_id = (SELECT app_user_id()))
  WITH CHECK (user_id = (SELECT app_user_id()));

ALTER TABLE version_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE version_files FORCE ROW LEVEL SECURITY;
CREATE POLICY version_files_owner ON version_files
  FOR ALL TO docsays_app
  USING (user_id = (SELECT app_user_id()))
  WITH CHECK (user_id = (SELECT app_user_id()));

ALTER TABLE chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY chunks_owner ON chunks
  FOR ALL TO docsays_app
  USING (user_id = (SELECT app_user_id()))
  WITH CHECK (user_id = (SELECT app_user_id()));

REVOKE ALL ON document_versions, version_files, chunks FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON document_versions, version_files, chunks TO docsays_app;

/* ---------------------------------------------------------------- ingestion queue */

-- The background worker must find work across all users before it knows whose it is.
-- So the queue holds ids only (no content) and is closed to the app role: it is reached
-- only through the narrow functions below. All reading of the document itself then
-- happens inside withUser() for the job's user.
CREATE TABLE ingest_jobs (
  version_id   uuid PRIMARY KEY,
  user_id      uuid NOT NULL,
  attempts     integer NOT NULL DEFAULT 0,
  run_after    timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ingest_jobs_version_fk FOREIGN KEY (version_id, user_id)
    REFERENCES document_versions (id, user_id) ON DELETE CASCADE
);
CREATE INDEX ingest_jobs_user_idx ON ingest_jobs (user_id);
CREATE INDEX ingest_jobs_due_idx ON ingest_jobs (run_after);

ALTER TABLE ingest_jobs ENABLE ROW LEVEL SECURITY; -- no policy: closed to docsays_app
REVOKE ALL ON ingest_jobs FROM PUBLIC;
REVOKE ALL ON ingest_jobs FROM docsays_app;

-- A version that is (re)queued gets a job. Runs as the owner so it can write the queue;
-- it only ever uses the row that RLS already let the user insert or update.
CREATE FUNCTION ingest_enqueue_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO public.ingest_jobs (version_id, user_id)
  VALUES (NEW.id, NEW.user_id)
  ON CONFLICT (version_id) DO UPDATE
    SET attempts = 0, run_after = now(), locked_until = NULL;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION ingest_enqueue_trigger() FROM PUBLIC;

CREATE TRIGGER document_versions_enqueue
  AFTER INSERT OR UPDATE OF status ON document_versions
  FOR EACH ROW WHEN (NEW.status = 'queued')
  EXECUTE FUNCTION ingest_enqueue_trigger();

-- Takes the next due job and leases it. Returns ids only.
CREATE FUNCTION ingest_claim(p_lease_seconds integer)
RETURNS TABLE (version_id uuid, user_id uuid, attempts integer)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE public.ingest_jobs AS j
     SET attempts = j.attempts + 1,
         locked_until = now() + make_interval(secs => p_lease_seconds)
   WHERE j.version_id = (
           SELECT q.version_id FROM public.ingest_jobs AS q
            WHERE q.run_after <= now()
              AND (q.locked_until IS NULL OR q.locked_until < now())
            ORDER BY q.run_after, q.created_at
            LIMIT 1
            FOR UPDATE SKIP LOCKED)
  RETURNING j.version_id, j.user_id, j.attempts
$$;

-- Keeps a long job's lease alive.
CREATE FUNCTION ingest_extend(p_version_id uuid, p_lease_seconds integer)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE public.ingest_jobs
     SET locked_until = now() + make_interval(secs => p_lease_seconds)
   WHERE version_id = p_version_id
  RETURNING true
$$;

-- The job is finished (done, or failed for good): remove it.
CREATE FUNCTION ingest_complete(p_version_id uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  DELETE FROM public.ingest_jobs WHERE version_id = p_version_id
$$;

-- A transient failure: try again after a delay.
CREATE FUNCTION ingest_retry_later(p_version_id uuid, p_delay_seconds integer)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE public.ingest_jobs
     SET locked_until = NULL,
         run_after = now() + make_interval(secs => p_delay_seconds)
   WHERE version_id = p_version_id
$$;

REVOKE ALL ON FUNCTION ingest_claim(integer), ingest_extend(uuid, integer),
                       ingest_complete(uuid), ingest_retry_later(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingest_claim(integer), ingest_extend(uuid, integer),
                          ingest_complete(uuid), ingest_retry_later(uuid, integer) TO docsays_app;
