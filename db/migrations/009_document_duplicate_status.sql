-- 009_document_duplicate_status.sql
--
-- CW-04. The extract dedupe branch marked byte-identical re-publications as
-- 'summarized' with raw_text NULL and no summary row, so each one sat in the activity
-- feed forever as "Resumen en proceso." A duplicate is a redirect, not a document: it
-- gets its own status, which the listing filters (status IN ('extracted','summarized'))
-- already exclude.
--
-- ALTER TYPE ... ADD VALUE may run inside a transaction, but the new value cannot be
-- used until that transaction commits. So the ADD VALUE runs on its own, in psql's
-- autocommit mode (which is how both scripts/migrate.sh and the docker initdb runner
-- execute this file), and the backfill runs in a second transaction after it.
--
-- Idempotent: safe to apply twice.

ALTER TYPE document_status ADD VALUE IF NOT EXISTS 'duplicate';

BEGIN;

-- Existing ghost rows: exactly the shape the old dedupe branch wrote.
UPDATE documents
SET status = 'duplicate'
WHERE status = 'summarized'
  AND metadata ? 'duplicate_of'
  AND raw_text IS NULL;

COMMIT;
