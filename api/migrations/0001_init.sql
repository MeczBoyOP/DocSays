-- 0001_init: accounts, sessions and the row-level-security foundation.
--
-- Runs as the owner role. The application role "docsays_app" already exists: the
-- migration runner creates it before the first migration. The API connects as
-- docsays_app, which owns nothing and cannot bypass row-level security.

-- ---------------------------------------------------------------------------
-- Accounts and sessions. The app role gets NO direct access to these tables.
-- ---------------------------------------------------------------------------

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_key UNIQUE (email),
  CONSTRAINT users_email_lowercase CHECK (email = lower(email))
);

CREATE TABLE sessions (
  -- SHA-256 of the cookie token. The raw token is never stored, so a leaked
  -- database does not hand out working sessions.
  token_hash bytea PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT sessions_token_hash_length CHECK (octet_length(token_hash) = 32)
);

CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

-- Deny by default: RLS on with no policy, and no table privileges for the app role.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON users, sessions FROM PUBLIC;
REVOKE ALL ON users, sessions FROM docsays_app;

-- ---------------------------------------------------------------------------
-- Narrow doors into users/sessions. SECURITY DEFINER: they run as the owner, so
-- the app role can do exactly these lookups and nothing else (no "SELECT * FROM
-- users"). search_path is pinned and every object is schema-qualified.
-- ---------------------------------------------------------------------------

-- Returns the new id, or NULL when the email is already registered.
CREATE FUNCTION auth_create_user(p_email text, p_password_hash text)
RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.users (email, password_hash)
  VALUES (p_email, p_password_hash)
  ON CONFLICT (email) DO NOTHING
  RETURNING id
$$;

CREATE FUNCTION auth_get_user_by_email(p_email text)
RETURNS TABLE (id uuid, email text, password_hash text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id, u.email, u.password_hash
  FROM public.users u
  WHERE u.email = p_email
$$;

CREATE FUNCTION auth_create_session(p_user_id uuid, p_token_hash bytea, p_ttl_seconds integer)
RETURNS timestamptz
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.sessions (token_hash, user_id, expires_at)
  VALUES (p_token_hash, p_user_id, now() + make_interval(secs => p_ttl_seconds))
  RETURNING expires_at
$$;

-- Only unexpired sessions are returned.
CREATE FUNCTION auth_get_session(p_token_hash bytea)
RETURNS TABLE (user_id uuid, email text, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.user_id, u.email, s.expires_at
  FROM public.sessions s
  JOIN public.users u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash
    AND s.expires_at > now()
$$;

CREATE FUNCTION auth_delete_session(p_token_hash bytea)
RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH deleted AS (
    DELETE FROM public.sessions WHERE token_hash = p_token_hash RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM deleted)
$$;

CREATE FUNCTION auth_delete_expired_sessions()
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH deleted AS (
    DELETE FROM public.sessions WHERE expires_at <= now() RETURNING 1
  )
  SELECT count(*)::integer FROM deleted
$$;

-- Functions are executable by everyone by default: close that, then open to the app role.
REVOKE ALL ON FUNCTION
  auth_create_user(text, text),
  auth_get_user_by_email(text),
  auth_create_session(uuid, bytea, integer),
  auth_get_session(bytea),
  auth_delete_session(bytea),
  auth_delete_expired_sessions()
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  auth_create_user(text, text),
  auth_get_user_by_email(text),
  auth_create_session(uuid, bytea, integer),
  auth_get_session(bytea),
  auth_delete_session(bytea),
  auth_delete_expired_sessions()
TO docsays_app;

-- ---------------------------------------------------------------------------
-- Row-level security for user data.
-- ---------------------------------------------------------------------------

-- The user the current transaction acts for. NULL when nothing was set, which
-- makes every policy below match no rows. A malformed value raises an error
-- (fail closed) instead of being treated as "no user".
CREATE FUNCTION app_user_id()
RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

REVOKE ALL ON FUNCTION app_user_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_user_id() TO docsays_app;

-- First user-data table. Later migrations add versions, chunks, chats and messages
-- following exactly this pattern: user_id column, RLS enabled and forced, one policy.
CREATE TABLE documents (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX documents_user_id_idx ON documents (user_id);

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents FORCE ROW LEVEL SECURITY;

CREATE POLICY documents_owner ON documents
  FOR ALL TO docsays_app
  USING (user_id = (SELECT app_user_id()))
  WITH CHECK (user_id = (SELECT app_user_id()));

REVOKE ALL ON documents FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON documents TO docsays_app;
