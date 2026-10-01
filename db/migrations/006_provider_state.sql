-- 006_provider_state.sql
--
-- CW-39. The circuit breaker added in 005 is not specific to model providers: YouTube
-- rate-limits the transcript path in exactly the same way, and wants exactly the same
-- response. Measured, a single run over 45 videos was enough to earn an IP-wide
-- "Sign in to confirm you're not a bot" plus HTTP 429 on every subsequent request.
--
-- Renames the table and functions so the schema stops claiming this is about models,
-- and seeds the youtube row.
--
-- Idempotent: safe to apply twice.

BEGIN;

-- Replaying 005 after this file has run (scripts/migrate.sh replays everything on a
-- database that predates schema_migrations) recreates model_provider_state next to
-- provider_state, and a bare RENAME then fails. Fold that copy in and drop it instead.
DO $$
BEGIN
  IF to_regclass('model_provider_state') IS NOT NULL THEN
    IF to_regclass('provider_state') IS NULL THEN
      ALTER TABLE model_provider_state RENAME TO provider_state;
    ELSE
      INSERT INTO provider_state (provider, cooldown_until, consecutive_failures, last_error, updated_at)
      SELECT provider, cooldown_until, consecutive_failures, last_error, updated_at
      FROM model_provider_state
      ON CONFLICT (provider) DO NOTHING;
      DROP TABLE model_provider_state;
    END IF;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS provider_state (
  provider text PRIMARY KEY,
  cooldown_until timestamptz,
  consecutive_failures integer NOT NULL DEFAULT 0,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP FUNCTION IF EXISTS model_rate_limited(text, text);
DROP FUNCTION IF EXISTS model_call_succeeded(text);
DROP FUNCTION IF EXISTS model_cooling_down(text);

CREATE OR REPLACE FUNCTION provider_rate_limited(p_provider text, p_error text)
RETURNS void AS $$
  INSERT INTO provider_state (provider, consecutive_failures, cooldown_until, last_error)
  VALUES (p_provider, 1, now() + interval '1 minute', left(p_error, 2000))
  ON CONFLICT (provider) DO UPDATE SET
    consecutive_failures = provider_state.consecutive_failures + 1,
    cooldown_until = now() + LEAST(
      interval '1 minute' * (2 ^ LEAST(provider_state.consecutive_failures, 5)),
      interval '30 minutes'),
    last_error = left(p_error, 2000),
    updated_at = now();
$$ LANGUAGE sql;

CREATE OR REPLACE FUNCTION provider_call_succeeded(p_provider text)
RETURNS void AS $$
  UPDATE provider_state
  SET consecutive_failures = 0, cooldown_until = NULL, last_error = NULL, updated_at = now()
  WHERE provider = p_provider
    AND (consecutive_failures > 0 OR cooldown_until IS NOT NULL);
$$ LANGUAGE sql;

CREATE OR REPLACE FUNCTION provider_cooling_down(p_provider text)
RETURNS boolean AS $$
  SELECT coalesce((SELECT cooldown_until > now() FROM provider_state WHERE provider = p_provider), false);
$$ LANGUAGE sql STABLE;

INSERT INTO provider_state (provider) VALUES ('anthropic'), ('youtube')
ON CONFLICT (provider) DO NOTHING;

COMMIT;
