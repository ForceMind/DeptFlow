-- The all-zero digest is reserved for the aggregate source account and the
-- unattributed source. An aggregate account is used only with a known source.
CREATE TABLE auth_login_source_limits (
  account_key char(64) NOT NULL,
  source_key char(64) NOT NULL,
  attempts integer NOT NULL CHECK (attempts >= 0),
  window_id uuid NOT NULL DEFAULT gen_random_uuid(),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_key, source_key)
);

-- Carry only active legacy windows into the no-source bucket. Keep the old
-- table available to the previous application during a staged upgrade.
INSERT INTO auth_login_source_limits(account_key, source_key, attempts, window_started_at)
SELECT key, repeat('0',64), LEAST(attempts,10), window_started_at
FROM auth_login_limits
WHERE window_started_at > now()-interval '10 minutes';
