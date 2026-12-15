-- Sign one account out everywhere, without touching the account itself.
--
-- Ends every refresh session of the account (auth_sessions), clears the
-- pre-session refresh token on the user row, and moves sessions_valid_from to
-- now, so no session started before this moment can be refreshed again. The
-- account, its role, its status and its password are left exactly as they are;
-- signing in again works at once and opens a new session.
--
-- Access tokens already issued:
--   * builds that include fix/auth-session-lifecycle: refused at once (the
--     token names its session, and the session is now ended);
--   * older builds (e.g. 8666b5b): still accepted until they expire
--     (JWT_ACCESS_EXPIRES_IN, 15 minutes unless configured otherwise).
--
-- Safety: one transaction. It aborts, changing nothing, unless the connected
-- database is exactly ops.expected_db and exactly one account has ops.email,
-- and it re-checks the result before committing.
--
-- Edit the two values below, then run, for example:
--   psql -X -v ON_ERROR_STOP=1 -h <host> -U <user> -d crm_staging -f revoke-user-sessions.sql

BEGIN;

SELECT set_config('ops.expected_db', 'crm_staging', true),
       set_config('ops.email', 'admin@staging.example.test', true);

DO $$
DECLARE
  matches integer;
BEGIN
  IF current_database() <> current_setting('ops.expected_db') THEN
    RAISE EXCEPTION 'Refusing: connected to database "%", expected "%"',
      current_database(), current_setting('ops.expected_db');
  END IF;

  SELECT count(*) INTO matches
    FROM users WHERE lower(email) = lower(current_setting('ops.email'));

  IF matches <> 1 THEN
    RAISE EXCEPTION 'Refusing: % accounts match %', matches, current_setting('ops.email');
  END IF;
END $$;

-- Before
SELECT u.id, u.email, u.platform_role, u.status, u.sessions_valid_from,
       (u.refresh_token_hash IS NOT NULL) AS has_pre_session_token,
       count(s.id) FILTER (
         WHERE s.revoked_at IS NULL AND s.expires_at > now()
           AND (u.sessions_valid_from IS NULL OR s.created_at >= u.sessions_valid_from)
       ) AS live_sessions_before,
       count(s.id) AS session_rows
  FROM users u
  LEFT JOIN auth_sessions s ON s.user_id = u.id
 WHERE lower(u.email) = lower(current_setting('ops.email'))
 GROUP BY u.id;

UPDATE auth_sessions s
   SET revoked_at = now(), revoked_reason = 'ADMIN_REVOKED', grace_token = NULL
  FROM users u
 WHERE s.user_id = u.id
   AND lower(u.email) = lower(current_setting('ops.email'))
   AND s.revoked_at IS NULL;

UPDATE users
   SET refresh_token_hash = NULL, sessions_valid_from = now()
 WHERE lower(email) = lower(current_setting('ops.email'));

-- Verify, or roll everything back.
DO $$
DECLARE
  live integer;
  account record;
BEGIN
  SELECT count(*) INTO live
    FROM auth_sessions s JOIN users u ON u.id = s.user_id
   WHERE lower(u.email) = lower(current_setting('ops.email'))
     AND s.revoked_at IS NULL;

  SELECT * INTO account FROM users WHERE lower(email) = lower(current_setting('ops.email'));

  IF live <> 0 OR account.refresh_token_hash IS NOT NULL
     OR account.sessions_valid_from IS NULL OR account.sessions_valid_from < now() THEN
    RAISE EXCEPTION 'Verification failed: % sessions still open', live;
  END IF;
END $$;

-- After
SELECT u.id, u.email, u.platform_role, u.status, u.sessions_valid_from,
       (u.refresh_token_hash IS NOT NULL) AS has_pre_session_token,
       count(s.id) FILTER (WHERE s.revoked_at IS NULL) AS open_sessions_after,
       count(s.id) FILTER (WHERE s.revoked_reason = 'ADMIN_REVOKED'
                             AND s.revoked_at = now()) AS ended_now
  FROM users u
  LEFT JOIN auth_sessions s ON s.user_id = u.id
 WHERE lower(u.email) = lower(current_setting('ops.email'))
 GROUP BY u.id;

COMMIT;
