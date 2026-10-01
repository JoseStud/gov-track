-- 004_bounded_cold_start.sql
--
-- CW-35. `source_cursors.last_seen_at` defaulted to the epoch, so the first run against
-- a fresh database asked each source for its entire history. Measured against
-- camara.gov.co that is 8,673 PDFs across 87 pages; the site returns a WordPress fatal
-- error around page 39, the execution dies, nothing is committed, the cursor never
-- moves, and the next hourly run repeats the same doomed crawl. A fresh deployment
-- ingests nothing, forever, and reports no error.
--
-- A bounded first window makes the cold start cheap. History is a separate, deliberate
-- backfill: set a cursor back by hand and let the per-run page cap in `wf-ingest-wp`
-- walk it forward a slice at a time, which is the "isolate historical backfills from
-- live polling" the architecture already calls for.
--
-- Idempotent: safe to apply twice.

BEGIN;

ALTER TABLE source_cursors
  ALTER COLUMN last_seen_at SET DEFAULT (now() - interval '30 days');

-- Existing rows still parked at the epoch would each trigger one full-archive crawl on
-- their next run. Anything that has never succeeded is moved into the same bounded
-- window; cursors that have genuinely made progress are left alone.
UPDATE source_cursors
SET last_seen_at = now() - interval '30 days',
    updated_at = now()
WHERE last_seen_at <= timestamptz '1970-01-02'
  AND last_success_at IS NULL;

COMMIT;
