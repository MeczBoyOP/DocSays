-- Chats, their messages, and the citations behind every answer.
--
-- Same pattern as every user-data table: user_id, RLS enabled and forced, one owner
-- policy, children tied to parents by (id, user_id).
--
-- A citation keeps a snapshot (document name, version number, pages, the quoted words) so
-- an old answer can still be shown after a newer version replaces the one it was based
-- on. When a document is deleted, everything quoted from it is redacted at once by the
-- trigger below (CLAUDE.md invariant 5): the quote, the names, and any answer sentence
-- supported only by that document.

CREATE TABLE chats (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title      text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chats_id_user_key UNIQUE (id, user_id)
);
CREATE INDEX chats_user_idx ON chats (user_id, updated_at DESC);

CREATE TABLE messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL,
  chat_id             uuid NOT NULL,
  role                text NOT NULL CHECK (role IN ('user', 'assistant')),
  -- The question (user) or the error/not-found text (assistant). Answer text lives in
  -- `sentences`, so a deleted document's sentences can be removed one by one.
  content             text NOT NULL DEFAULT '',
  status              text CHECK (status IN ('verified', 'partly_verified', 'not_found', 'error')),
  sentences           jsonb NOT NULL DEFAULT '[]'::jsonb,
  standalone_question text,
  document_ids        uuid[] NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT messages_id_user_key UNIQUE (id, user_id),
  CONSTRAINT messages_chat_fk FOREIGN KEY (chat_id, user_id)
    REFERENCES chats (id, user_id) ON DELETE CASCADE,
  CONSTRAINT messages_status_role CHECK ((role = 'assistant') = (status IS NOT NULL))
);
CREATE INDEX messages_chat_idx ON messages (chat_id, created_at);
CREATE INDEX messages_user_idx ON messages (user_id);

CREATE TABLE message_citations (
  message_id     uuid NOT NULL,
  user_id        uuid NOT NULL,
  n              integer NOT NULL CHECK (n > 0),
  document_id    uuid,
  version_id     uuid,
  document_name  text,
  version_number integer,
  section        text,
  page_start     integer,
  page_end       integer,
  quote          text,
  redacted       boolean NOT NULL DEFAULT false,
  PRIMARY KEY (message_id, n),
  CONSTRAINT message_citations_message_fk FOREIGN KEY (message_id, user_id)
    REFERENCES messages (id, user_id) ON DELETE CASCADE,
  CONSTRAINT message_citations_document_fk FOREIGN KEY (document_id, user_id)
    REFERENCES documents (id, user_id) ON DELETE SET NULL (document_id),
  CONSTRAINT message_citations_version_fk FOREIGN KEY (version_id, user_id)
    REFERENCES document_versions (id, user_id) ON DELETE SET NULL (version_id),
  CONSTRAINT message_citations_redacted CHECK (NOT redacted OR (quote IS NULL AND document_name IS NULL))
);
CREATE INDEX message_citations_user_idx ON message_citations (user_id);
CREATE INDEX message_citations_document_idx ON message_citations (document_id);
CREATE INDEX message_citations_version_idx ON message_citations (version_id);

/* ---------------------------------------------------------------- redaction on delete */

-- Runs as the deleting user (no SECURITY DEFINER): it can only touch rows that user's
-- policy already allows, which are exactly the rows citing their own document.
CREATE FUNCTION redact_citations_of_document()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE message_citations
     SET quote = NULL, document_name = NULL, section = NULL, redacted = true
   WHERE document_id = OLD.id AND user_id = OLD.user_id;

  -- A sentence whose citations are now all redacted came only from the deleted document:
  -- its words go too. Sentences also supported by another document stay.
  UPDATE messages m
     SET sentences = (
           SELECT coalesce(jsonb_agg(
                    CASE WHEN jsonb_array_length(s.value -> 'citations') > 0
                          AND NOT EXISTS (
                                SELECT 1
                                  FROM jsonb_array_elements_text(s.value -> 'citations') AS c(n)
                                  JOIN message_citations mc ON mc.message_id = m.id AND mc.n = c.n::int
                                 WHERE NOT mc.redacted)
                         THEN jsonb_set(s.value, '{text}', 'null'::jsonb)
                         ELSE s.value END
                    ORDER BY s.ordinality), '[]'::jsonb)
             FROM jsonb_array_elements(m.sentences) WITH ORDINALITY AS s(value, ordinality))
   WHERE m.user_id = OLD.user_id
     AND m.id IN (SELECT mc.message_id FROM message_citations mc
                   WHERE mc.document_id = OLD.id AND mc.user_id = OLD.user_id);
  RETURN OLD;
END;
$$;

CREATE TRIGGER documents_redact_citations
  BEFORE DELETE ON documents
  FOR EACH ROW EXECUTE FUNCTION redact_citations_of_document();

/* ---------------------------------------------------------------- RLS */

ALTER TABLE chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE chats FORCE ROW LEVEL SECURITY;
CREATE POLICY chats_owner ON chats
  FOR ALL TO docsays_app
  USING (user_id = (SELECT app_user_id()))
  WITH CHECK (user_id = (SELECT app_user_id()));

ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages FORCE ROW LEVEL SECURITY;
CREATE POLICY messages_owner ON messages
  FOR ALL TO docsays_app
  USING (user_id = (SELECT app_user_id()))
  WITH CHECK (user_id = (SELECT app_user_id()));

ALTER TABLE message_citations ENABLE ROW LEVEL SECURITY;
ALTER TABLE message_citations FORCE ROW LEVEL SECURITY;
CREATE POLICY message_citations_owner ON message_citations
  FOR ALL TO docsays_app
  USING (user_id = (SELECT app_user_id()))
  WITH CHECK (user_id = (SELECT app_user_id()));

REVOKE ALL ON chats, messages, message_citations FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON chats, messages, message_citations TO docsays_app;
REVOKE ALL ON FUNCTION redact_citations_of_document() FROM PUBLIC;
