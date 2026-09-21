-- 008_classifier_provider_key.sql
--
-- CW-41. The title classifier can now be pointed at a different provider from the
-- summariser (LLM_CLASSIFIER_BASE_URL), because measurement said they want different
-- ones: a local engine classifies correctly in ~2s and is free, but takes 321s on a
-- summariser chunk and still truncates.
--
-- Two providers need two breaker rows. Sharing one would mean a hosted daily cap pausing
-- a local classifier that has no cap at all, and a local engine falling over pausing
-- hosted summarisation -- in both directions, a working half of the pipeline stopped by
-- the broken half.
--
-- The 'llm-classifier' row is only used while LLM_CLASSIFIER_BASE_URL names an endpoint
-- different from LLM_BASE_URL. Otherwise both call sites key on 'llm' as before, and
-- this row simply stays idle.
--
-- Idempotent: safe to apply twice.

BEGIN;

INSERT INTO provider_state (provider) VALUES ('llm-classifier')
ON CONFLICT (provider) DO NOTHING;

COMMIT;
