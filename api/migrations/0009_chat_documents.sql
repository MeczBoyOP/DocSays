-- Each chat has its own documents. A file is uploaded into a chat, and questions in that
-- chat are answered from that chat's documents only (no picker, no "all documents").
--
-- documents.chat_id ties a document to its chat by (chat_id, user_id), like every other
-- child row, so a document can never sit in another user's chat. Deleting a chat deletes
-- its documents, and by the cascades from 0002 their versions, stored files, chunks,
-- terms and jobs (CLAUDE.md invariant 5).
--
-- Documents uploaded before this migration have no chat. They stay listed on the
-- Documents page and can be deleted, but no chat searches them.

ALTER TABLE documents
  ADD COLUMN chat_id uuid,
  ADD CONSTRAINT documents_chat_fk FOREIGN KEY (chat_id, user_id)
    REFERENCES chats (id, user_id) ON DELETE CASCADE;

CREATE INDEX documents_chat_idx ON documents (chat_id);

-- The same bytes may be live once per chat (before: once per user), so a file can be used
-- in a second chat. The unique index needs the chat on the version row itself; it is
-- copied from the document when the version is inserted and never changes after.
ALTER TABLE document_versions ADD COLUMN chat_id uuid;

UPDATE document_versions v SET chat_id = d.chat_id FROM documents d WHERE d.id = v.document_id;

-- Runs as the inserting user (no SECURITY DEFINER): row-level security limits the lookup
-- to their own documents, and a version always belongs to one of those.
CREATE FUNCTION document_versions_set_chat()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  NEW.chat_id := (SELECT d.chat_id FROM documents d WHERE d.id = NEW.document_id);
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION document_versions_set_chat() FROM PUBLIC;

CREATE TRIGGER document_versions_set_chat
  BEFORE INSERT OR UPDATE OF chat_id, document_id ON document_versions
  FOR EACH ROW EXECUTE FUNCTION document_versions_set_chat();

DROP INDEX document_versions_live_content_key;
-- Same name as before: the API maps a violation of it to "already uploaded".
CREATE UNIQUE INDEX document_versions_live_content_key
  ON document_versions (user_id, chat_id, content_sha256) NULLS NOT DISTINCT
  WHERE status NOT IN ('failed', 'superseded');
