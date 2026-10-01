-- 011_search_vector_trigger.sql
--
-- CW-07. documents.search_vector was a STORED generated column. PostgreSQL 16
-- recomputes those on every UPDATE of the row, whether or not the inputs changed, so
-- each lease stamp (UPDATE ... SET locked_at = now()) re-tokenised the document's full
-- OCR text and rewrote its GIN entry -- several times per document, for a timestamp.
--
-- It becomes a plain column kept current by a trigger that fires only on INSERT and on
-- UPDATEs whose SET list names title or raw_text. Same expression, same index name, so
-- queries in web/lib/db.ts are unchanged.
--
-- 001_init.sql still creates the generated column on a fresh volume; this file converts
-- it straight after. 001's own rebuild block only touches a *generated* search_vector,
-- so re-running 001 later leaves the trigger-maintained column alone.
--
-- videos has no generated columns; documents.search_vector was the only one.
--
-- Idempotent: safe to apply twice.

BEGIN;

CREATE OR REPLACE FUNCTION documents_refresh_search_vector() RETURNS trigger AS $$
BEGIN
  NEW.search_vector :=
    setweight(to_tsvector('public.spanish_unaccent', coalesce(NEW.title, '')), 'A') ||
    setweight(to_tsvector('public.spanish_unaccent', coalesce(NEW.raw_text, '')), 'B');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Dropping the column drops documents_search_idx with it.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'documents'::regclass AND attname = 'search_vector'
      AND attgenerated = 's' AND NOT attisdropped
  ) THEN
    ALTER TABLE documents DROP COLUMN search_vector;
  END IF;
END $$;

ALTER TABLE documents ADD COLUMN IF NOT EXISTS search_vector tsvector;

DROP TRIGGER IF EXISTS documents_search_vector_trg ON documents;
CREATE TRIGGER documents_search_vector_trg
  BEFORE INSERT OR UPDATE OF title, raw_text ON documents
  FOR EACH ROW EXECUTE FUNCTION documents_refresh_search_vector();

-- Backfill. The trigger does not fire here (the SET list names neither input), and the
-- updated_at trigger is held off so the conversion does not restamp every document.
ALTER TABLE documents DISABLE TRIGGER set_documents_updated_at;

UPDATE documents SET search_vector =
  setweight(to_tsvector('public.spanish_unaccent', coalesce(title, '')), 'A') ||
  setweight(to_tsvector('public.spanish_unaccent', coalesce(raw_text, '')), 'B')
WHERE search_vector IS NULL;

ALTER TABLE documents ENABLE TRIGGER set_documents_updated_at;

CREATE INDEX IF NOT EXISTS documents_search_idx ON documents USING gin (search_vector);

COMMIT;
