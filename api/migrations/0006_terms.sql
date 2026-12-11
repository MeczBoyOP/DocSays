-- The words of each current document version, so a misspelt question ("deploment") can be
-- corrected towards words the user's own documents really contain ("deployment").
--
-- Same pattern as every user-data table: user_id, RLS enabled and forced, one owner policy,
-- rows tied to their version and document by (id, user_id) and deleted with them. Words
-- are written when a version becomes current and removed when it is replaced, in the same
-- transaction as the version switch (CLAUDE.md invariant 4).

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE version_terms (
  version_id  uuid NOT NULL,
  user_id     uuid NOT NULL,
  document_id uuid NOT NULL,
  term        text NOT NULL CHECK (char_length(term) BETWEEN 4 AND 40),
  PRIMARY KEY (version_id, term),
  CONSTRAINT version_terms_version_fk FOREIGN KEY (version_id, user_id)
    REFERENCES document_versions (id, user_id) ON DELETE CASCADE,
  CONSTRAINT version_terms_document_fk FOREIGN KEY (document_id, user_id)
    REFERENCES documents (id, user_id) ON DELETE CASCADE
);
CREATE INDEX version_terms_user_idx ON version_terms (user_id);
CREATE INDEX version_terms_document_idx ON version_terms (document_id);
CREATE INDEX version_terms_term_trgm_idx ON version_terms USING gin (term gin_trgm_ops);

ALTER TABLE version_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE version_terms FORCE ROW LEVEL SECURITY;
CREATE POLICY version_terms_owner ON version_terms
  FOR ALL TO docsays_app
  USING (user_id = (SELECT app_user_id()))
  WITH CHECK (user_id = (SELECT app_user_id()));

REVOKE ALL ON version_terms FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON version_terms TO docsays_app;

-- Words of versions that are already current. Forced row-level security hides every row
-- from a role that cannot bypass it, so only a superuser or BYPASSRLS owner can fill this
-- in; otherwise documents gain their words when their next version is uploaded, and
-- questions about them are simply not spell-corrected until then.
DO $$
BEGIN
  IF (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    INSERT INTO version_terms (version_id, user_id, document_id, term)
    SELECT DISTINCT c.version_id, c.user_id, c.document_id, w.term
      FROM chunks c
      JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id
     CROSS JOIN LATERAL regexp_split_to_table(lower(c.content), '[^[:alpha:]]+') AS w(term)
     WHERE char_length(w.term) BETWEEN 4 AND 40
    ON CONFLICT DO NOTHING;
  ELSE
    RAISE NOTICE 'version_terms not backfilled: the migration role cannot read other users'' rows.';
  END IF;
END
$$;
