-- 007_llm_provider_key.sql
--
-- The breaker row for the language model was keyed 'anthropic'. That was accurate when
-- Anthropic was the only thing the pipeline could call; it is a lie now that
-- LLM_BASE_URL can point the same four request nodes at Groq, Cerebras or a local
-- koboldcpp. A row named after one vendor would have had to be renamed on every switch,
-- and the cooldown from the old vendor would have been silently inherited by the new one.
--
-- Keys the row by the ROLE instead ('llm'), which is what the breaker actually protects.
-- 'youtube' stays as it is: that one really is a specific service.
--
-- The web UI needs no change -- it already renders any non-'youtube' key as "Modelo".
--
-- Idempotent: safe to apply twice.

BEGIN;

-- Carry the live cooldown across rather than dropping it. Re-pointing the breaker must
-- not hand out a free pass to a provider that is still being throttled.
INSERT INTO provider_state (provider, cooldown_until, consecutive_failures, last_error, updated_at)
SELECT 'llm', cooldown_until, consecutive_failures, last_error, updated_at
FROM provider_state WHERE provider = 'anthropic'
ON CONFLICT (provider) DO UPDATE SET
  -- NULLIF puts a genuine "no cooldown" back to NULL instead of leaving the 'epoch'
  -- sentinel COALESCE needed to make GREATEST ignore nulls.
  cooldown_until = NULLIF(GREATEST(
    COALESCE(provider_state.cooldown_until, 'epoch'::timestamptz),
    COALESCE(EXCLUDED.cooldown_until, 'epoch'::timestamptz)), 'epoch'::timestamptz),
  consecutive_failures = GREATEST(provider_state.consecutive_failures, EXCLUDED.consecutive_failures),
  last_error = COALESCE(EXCLUDED.last_error, provider_state.last_error),
  updated_at = now();

DELETE FROM provider_state WHERE provider = 'anthropic';

INSERT INTO provider_state (provider) VALUES ('llm') ON CONFLICT (provider) DO NOTHING;

COMMIT;
