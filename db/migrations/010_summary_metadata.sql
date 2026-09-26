-- 010_summary_metadata.sql
--
-- CW-03. The summariser reads at most 16 chunks of 12,000 chars (a 192k ceiling) and
-- dropped anything past it without a trace. The workflow now records coverage on the
-- summary it wrote, so the UI can disclose it next to the AI notice:
--
--   truncated      boolean  -- true when the text exceeded the chunk ceiling
--   chars_total    integer  -- length of the source text
--   chars_covered  integer  -- how much of it the summary actually read
--
-- On the summary rather than on documents.metadata because coverage is a property of
-- one summarisation run: a later run with a higher ceiling must not inherit the flag.
--
-- Idempotent: safe to apply twice.

BEGIN;

ALTER TABLE summaries ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMIT;
