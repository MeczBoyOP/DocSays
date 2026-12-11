-- Deleting an account (CLAUDE.md invariant 5: "Deleting an account removes everything").
--
-- The API first deletes the user's chats and documents itself, inside withUser, where
-- row-level security limits it to that user's rows; their cascades remove messages,
-- citations, versions, stored files, chunks and jobs. Then, in the same transaction, this
-- function removes the account row, which cascades to every session.
--
-- The app role cannot touch `users`, so this is one more narrow SECURITY DEFINER door. It
-- only acts for a live session of that same user, so the API cannot be talked into
-- deleting anyone else's account by passing another id.

CREATE FUNCTION auth_delete_account(p_user_id uuid, p_token_hash bytea)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.sessions s
     WHERE s.token_hash = p_token_hash AND s.user_id = p_user_id AND s.expires_at > now()
  ) THEN
    RETURN false;
  END IF;
  DELETE FROM public.users WHERE id = p_user_id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION auth_delete_account(uuid, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_delete_account(uuid, bytea) TO docsays_app;
