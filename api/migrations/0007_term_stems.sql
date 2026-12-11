-- A question word is "known" when the documents contain it in any form: "employees" is not
-- a misspelling of "employee". Each term gets its English stem (the full-text search
-- stemmer), as a generated column so existing rows are filled by the table rewrite itself,
-- with no row-level security in the way.
--
-- Also grants UPDATE, like every other user-data table (0006 left it out); row-level
-- security still confines it to the user's own rows.

CREATE FUNCTION term_stem(word text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
RETURN coalesce(nullif(array_to_string(tsvector_to_array(to_tsvector('pg_catalog.english'::regconfig, word)), ' '), ''), word);

ALTER TABLE version_terms
  ADD COLUMN stem text GENERATED ALWAYS AS (term_stem(term)) STORED;
CREATE INDEX version_terms_stem_idx ON version_terms (stem);

GRANT UPDATE ON version_terms TO docsays_app;
