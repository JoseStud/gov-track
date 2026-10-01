-- 005_model_backoff.sql
--
-- A model-provider rate limit is a "come back later" signal about the account, not a
-- defect in the row being processed. The pipeline treated it as the latter: a 429 was
-- retried three times five seconds apart and then consumed one of the row's three
-- attempts, so three unlucky rate-limit events permanently marked a perfectly good
-- document as failed. Observed live -- a burst of classifier calls hit a provider quota
-- and every document in the batch lost a life to it.
--
-- Rate limits are also account-wide, so the useful unit of backoff is the provider, not
-- the row. This table is the shared circuit breaker: while `cooldown_until` is in the
-- future, the claim queries return nothing and the pipeline simply idles instead of
-- hammering a provider that has already said no.
--
-- Idempotent: safe to apply twice.

BEGIN;

CREATE TABLE IF NOT EXISTS model_provider_state (
  provider text PRIMARY KEY,
  cooldown_until timestamptz,
  consecutive_failures integer NOT NULL DEFAULT 0,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO model_provider_state (provider) VALUES ('anthropic')
ON CONFLICT (provider) DO NOTHING;

-- Backoff doubles per consecutive rate-limit event and is capped, so a provider outage
-- costs at most one claim attempt every half hour rather than one every tick.
CREATE OR REPLACE FUNCTION model_rate_limited(p_provider text, p_error text)
RETURNS void AS $$
  INSERT INTO model_provider_state (provider, consecutive_failures, cooldown_until, last_error)
  VALUES (p_provider, 1, now() + interval '1 minute', left(p_error, 2000))
  ON CONFLICT (provider) DO UPDATE SET
    consecutive_failures = model_provider_state.consecutive_failures + 1,
    cooldown_until = now() + LEAST(
      interval '1 minute' * (2 ^ LEAST(model_provider_state.consecutive_failures, 5)),
      interval '30 minutes'),
    last_error = left(p_error, 2000),
    updated_at = now();
$$ LANGUAGE sql;

-- Any successful model call clears the breaker.
CREATE OR REPLACE FUNCTION model_call_succeeded(p_provider text)
RETURNS void AS $$
  UPDATE model_provider_state
  SET consecutive_failures = 0, cooldown_until = NULL, last_error = NULL, updated_at = now()
  WHERE provider = p_provider
    AND (consecutive_failures > 0 OR cooldown_until IS NOT NULL);
$$ LANGUAGE sql;

CREATE OR REPLACE FUNCTION model_cooling_down(p_provider text DEFAULT 'anthropic')
RETURNS boolean AS $$
  SELECT coalesce((SELECT cooldown_until > now() FROM model_provider_state WHERE provider = p_provider), false);
$$ LANGUAGE sql STABLE;

COMMIT;
