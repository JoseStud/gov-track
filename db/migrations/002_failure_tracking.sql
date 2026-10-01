-- 002_failure_tracking.sql
--
-- Gives the pipeline a terminal failure state. Before this migration a row that
-- reliably breaks extraction, OCR or summarization is reclaimed every time its lease
-- expires and retried forever, re-billing the model API on each pass, with no operator
-- visibility. `document_status` already declared 'failed' and the tables already had
-- `error_message`; nothing ever wrote either.
--
-- Idempotent: safe to apply twice.

BEGIN;

ALTER TABLE documents ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE videos    ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;

ALTER TABLE documents ADD COLUMN IF NOT EXISTS last_failed_at timestamptz;
ALTER TABLE videos    ADD COLUMN IF NOT EXISTS last_failed_at timestamptz;

-- Claim queries filter on `attempts` as well as `status`; keep them index-only as the
-- failed set accumulates. Partial, because failed rows are never claimed again.
CREATE INDEX IF NOT EXISTS documents_claimable_idx
  ON documents (status, attempts, published_at DESC)
  WHERE status <> 'failed';

CREATE INDEX IF NOT EXISTS videos_claimable_idx
  ON videos (status, attempts, published_at DESC)
  WHERE status <> 'failed';

-- Operator view: everything stuck or close to it, and why.
-- `attempts >= 2` catches rows on their last life before they go terminal.
CREATE OR REPLACE VIEW pipeline_failures AS
  SELECT 'document' AS kind, d.id, b.short_name AS body, d.title,
         d.status::text AS status, d.attempts, d.last_failed_at, d.error_message
  FROM documents d JOIN bodies b ON b.id = d.body_id
  WHERE d.status = 'failed' OR d.attempts >= 2
  UNION ALL
  SELECT 'video', v.id, b.short_name, v.title,
         v.status::text, v.attempts, v.last_failed_at, v.error_message
  FROM videos v JOIN bodies b ON b.id = v.body_id
  WHERE v.status = 'failed' OR v.attempts >= 2;

COMMIT;
