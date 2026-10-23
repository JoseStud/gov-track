-- Free model tiers: daily quotas, fallback models, one summariser run at a time.
--
-- Measured on Gemini's free tier: every model allows 20 requests a day, counted per model,
-- and answers the 21st with a 429 that says "retry in 40s". The breaker backed off 1-30
-- minutes whatever the error said, so an exhausted day was retried every half hour until
-- Google's reset. It now reads the quota id: a per-day quota holds the breaker until
-- just after midnight Pacific, when Gemini resets, and any "retry in N s" is a floor.
--
-- Because the quota is per model, LLM_FALLBACK_MODELS lists further models on the same
-- endpoint. Each gets its own breaker row, 'llm:<model>', and a claim takes the first
-- model in the list whose breaker is closed. With no fallbacks the single model keeps the
-- 'llm' row it always had, so nothing changes for a one-model setup.
--
-- Idempotent: safe to apply twice.
BEGIN;

CREATE OR REPLACE FUNCTION provider_rate_limited(p_provider text, p_error text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  failures integer;
  hint numeric := substring(p_error FROM '(?i)(?:retry (?:in|after) |retrydelay"?: ?"?)([0-9]+(?:\.[0-9]+)?) ?s')::numeric;
  until timestamptz;
BEGIN
  INSERT INTO provider_state (provider) VALUES (p_provider) ON CONFLICT (provider) DO NOTHING;
  SELECT consecutive_failures INTO failures FROM provider_state WHERE provider = p_provider FOR UPDATE;
  until := now() + LEAST(interval '1 minute' * (2 ^ LEAST(failures, 5)), interval '30 minutes');
  IF hint IS NOT NULL THEN
    until := GREATEST(until, now() + make_interval(secs => LEAST(hint, 3600)));
  END IF;
  -- Gemini: quotaId GenerateRequestsPerDayPerProjectPerModel-FreeTier. Groq: "tokens per day".
  IF p_error ~* 'per ?day' THEN
    until := GREATEST(until, (date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles')
                              + interval '1 day 5 minutes') AT TIME ZONE 'America/Los_Angeles');
  END IF;
  UPDATE provider_state
  SET consecutive_failures = failures + 1, cooldown_until = until,
      last_error = left(p_error, 2000), updated_at = now()
  WHERE provider = p_provider;
END $$;

-- p_models is LLM_MODEL followed by LLM_FALLBACK_MODELS, comma-separated.
CREATE OR REPLACE FUNCTION llm_breaker(p_models text, p_model text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN cardinality(string_to_array(p_models, ',')) > 1 THEN 'llm:' || p_model ELSE 'llm' END;
$$;

-- The first model whose breaker is closed; NULL when every one is paused.
CREATE OR REPLACE FUNCTION llm_pick_model(p_models text)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT m FROM unnest(string_to_array(p_models, ',')) WITH ORDINALITY AS u(m, i)
  WHERE NOT provider_cooling_down(llm_breaker(p_models, m))
  ORDER BY i LIMIT 1;
$$;

-- A paced run can outlast the five-minute schedule, and a second run would double the
-- request rate. A run is still working while it holds a lease that no failure has
-- released: Registrar fallo keeps the lease of an ordinary failure for 30 minutes as a
-- retry delay, but stamps last_failed_at, which is what tells the two apart. A run that
-- dies keeps blocking only until its lease expires.
CREATE OR REPLACE FUNCTION workflow_run_in_progress(p_workflow text, p_lease text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM documents
                 WHERE split_part(locked_by, ':', 1) = p_workflow AND locked_by <> p_lease
                   AND locked_at > now() - interval '30 minutes'
                   AND (last_failed_at IS NULL OR last_failed_at < locked_at))
      OR EXISTS (SELECT 1 FROM videos
                 WHERE split_part(locked_by, ':', 1) = p_workflow AND locked_by <> p_lease
                   AND locked_at > now() - interval '30 minutes'
                   AND (last_failed_at IS NULL OR last_failed_at < locked_at));
$$;

COMMIT;
