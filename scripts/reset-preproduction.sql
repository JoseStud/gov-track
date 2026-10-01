-- Run only after the corrected workflows are installed and all seven are paused,
-- with no active executions. This affects the archive database exclusively.
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'congreso_watch' THEN
  RAISE EXCEPTION 'Reset must target the congreso_watch archive database';
 END IF;
 IF (SELECT array_agg(slug ORDER BY slug) FROM bodies) IS DISTINCT FROM
 ARRAY['asamblea-bolivar','camara','concejo-cartagena','senado']::text[] THEN
  RAISE EXCEPTION 'Expected the four seeded bodies';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version='013_source_revisions_and_video_sessions') THEN
  RAISE EXCEPTION 'Corrected migration must be installed before reset';
 END IF;
 -- A retryable failure keeps its lease until a sweep that the paused workflows never run;
 -- it is recorded after the claim (last_failed_at >= locked_at), so only newer leases count.
 IF EXISTS (SELECT 1 FROM documents WHERE locked_at IS NOT NULL AND (last_failed_at IS NULL OR last_failed_at < locked_at))
 OR EXISTS (SELECT 1 FROM videos WHERE locked_at IS NOT NULL AND (last_failed_at IS NULL OR last_failed_at < locked_at)) THEN
  RAISE EXCEPTION 'Processing leases remain; finish executions before reset';
 END IF;
END $$;
-- Explicit tables, without CASCADE: additional dependencies must be reviewed.
TRUNCATE documents, videos, summaries, summary_chunks, bills, bill_events,
 sessions, digests, source_cursors, ingestion_runs;
UPDATE provider_state SET cooldown_until=NULL, consecutive_failures=0, last_error=NULL, updated_at=now();
COMMIT;
