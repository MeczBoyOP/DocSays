-- Deleting a document must leave no row that carries its id (CLAUDE.md invariant 5).
-- Citations were already redacted on delete, but a question that was limited to chosen
-- documents kept their ids in messages.document_ids. The redaction trigger now removes the
-- deleted document's id from those lists too. Everything else in the function is unchanged.
--
-- Found while writing the deletion suite (api/test/deletion.test.ts), which now looks for a
-- deleted id in every column of every table and would fail without this.

CREATE OR REPLACE FUNCTION redact_citations_of_document()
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

  -- Questions limited to this document forget it was ever chosen.
  UPDATE messages
     SET document_ids = array_remove(document_ids, OLD.id)
   WHERE user_id = OLD.user_id AND document_ids @> ARRAY[OLD.id];
  RETURN OLD;
END;
$$;

CREATE INDEX messages_document_ids_idx ON messages USING gin (document_ids);
