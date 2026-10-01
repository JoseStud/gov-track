BEGIN;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS source_revision integer NOT NULL DEFAULT 1;
ALTER TABLE summary_chunks ADD COLUMN IF NOT EXISTS source_revision integer NOT NULL DEFAULT 1;
ALTER TABLE bill_events ADD COLUMN IF NOT EXISTS provisional_title text;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS session_id uuid REFERENCES sessions(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS videos_session_idx ON videos(session_id);
UPDATE videos v SET session_id = s.id FROM sessions s WHERE s.video_id = v.id AND v.session_id IS NULL;
-- Stored once per write, so read models do not hash every transcript per query.
ALTER TABLE videos ADD COLUMN IF NOT EXISTS transcript_sha256 text
 GENERATED ALWAYS AS (encode(public.digest(transcript, 'sha256'), 'hex')) STORED;

CREATE OR REPLACE FUNCTION videos_refresh_search_vector() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.search_vector := setweight(to_tsvector('public.spanish_unaccent', coalesce(NEW.title,'')), 'A') ||
 setweight(to_tsvector('public.spanish_unaccent', coalesce(NEW.transcript,'')), 'B');
 RETURN NEW;
END $$;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS search_vector tsvector;
DROP TRIGGER IF EXISTS videos_search_vector_trg ON videos;
CREATE TRIGGER videos_search_vector_trg BEFORE INSERT OR UPDATE OF title, transcript ON videos
 FOR EACH ROW EXECUTE FUNCTION videos_refresh_search_vector();
UPDATE videos SET search_vector = setweight(to_tsvector('public.spanish_unaccent', coalesce(title,'')), 'A') ||
 setweight(to_tsvector('public.spanish_unaccent', coalesce(transcript,'')), 'B') WHERE search_vector IS NULL;
CREATE INDEX IF NOT EXISTS videos_search_idx ON videos USING gin(search_vector);

CREATE OR REPLACE FUNCTION invalidate_document_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.file_url IS DISTINCT FROM OLD.file_url OR NEW.modified_at > coalesce(OLD.modified_at, '-infinity'::timestamptz) THEN
  NEW.source_revision := OLD.source_revision + 1;
  NEW.status := 'new'; NEW.sha256 := NULL; NEW.raw_text := NULL;
  NEW.doc_type := NULL; NEW.ocr_used := false; NEW.page_count := NULL;
  NEW.attempts := 0; NEW.last_failed_at := NULL; NEW.error_message := NULL;
  NEW.locked_at := NULL; NEW.locked_by := NULL;
  NEW.metadata := NEW.metadata - 'duplicate_of' - 'bill_events_processed';
  -- The invalidation changes raw_text even when the feed's SET list does not name it.
  NEW.search_vector := setweight(to_tsvector('public.spanish_unaccent', coalesce(NEW.title,'')), 'A');
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS documents_source_revision_trg ON documents;
CREATE TRIGGER documents_source_revision_trg BEFORE UPDATE OF file_url, modified_at ON documents
 FOR EACH ROW EXECUTE FUNCTION invalidate_document_source();

CREATE OR REPLACE FUNCTION cleanup_revised_document() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE affected uuid[];
BEGIN
 IF NEW.source_revision = OLD.source_revision THEN RETURN NEW; END IF;
 SELECT array_agg(DISTINCT bill_id) INTO affected FROM bill_events WHERE document_id = NEW.id;
 -- Serialize derived-state changes with bill processing, in a stable lock order.
 PERFORM id FROM bills WHERE id = ANY(affected) ORDER BY id FOR UPDATE;
 DELETE FROM bill_events WHERE document_id = NEW.id;
 UPDATE bills b SET
  titulo = (SELECT e.provisional_title FROM bill_events e WHERE e.bill_id = b.id AND e.provisional_title IS NOT NULL ORDER BY e.event_date, e.created_at, e.id LIMIT 1),
  estado = (SELECT e.stage FROM bill_events e WHERE e.bill_id = b.id ORDER BY e.event_date DESC, e.created_at DESC, e.id DESC LIMIT 1),
  last_movement_at = (SELECT max(e.event_date)::timestamp AT TIME ZONE 'America/Bogota' FROM bill_events e WHERE e.bill_id = b.id)
 WHERE b.id = ANY(affected);
 -- A bill evidenced only by the revised bytes no longer exists in the archive.
 DELETE FROM bills b WHERE b.id = ANY(affected) AND NOT EXISTS (SELECT 1 FROM bill_events e WHERE e.bill_id = b.id);
 UPDATE sessions SET agenda_document_id = CASE WHEN agenda_document_id = NEW.id THEN NULL ELSE agenda_document_id END,
 minutes_document_id = CASE WHEN minutes_document_id = NEW.id THEN NULL ELSE minutes_document_id END
 WHERE agenda_document_id = NEW.id OR minutes_document_id = NEW.id;
 -- A duplicate pointing at the old bytes must be extracted again, too.
 UPDATE documents SET status = 'new', metadata = metadata - 'duplicate_of' - 'bill_events_processed',
 attempts = 0, locked_at = NULL, locked_by = NULL, error_message = NULL
 WHERE status = 'duplicate' AND metadata->>'duplicate_of' = NEW.id::text;
 DELETE FROM summary_chunks WHERE subject_type = 'document' AND subject_id = NEW.id;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS documents_revision_cleanup_trg ON documents;
CREATE TRIGGER documents_revision_cleanup_trg AFTER UPDATE ON documents
 FOR EACH ROW WHEN (OLD.source_revision IS DISTINCT FROM NEW.source_revision) EXECUTE FUNCTION cleanup_revised_document();

-- A row lock keeps a source revision from changing between validation and writes.
CREATE OR REPLACE FUNCTION lock_summary_subject(kind text, subject uuid, hash text, revision integer)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
 IF kind = 'document' THEN
  PERFORM id FROM documents WHERE id = subject AND source_revision = revision AND sha256 = hash AND locked_by = 'wf-summarize' FOR UPDATE;
 ELSE
  PERFORM id FROM videos WHERE id = subject AND encode(digest(transcript,'sha256'),'hex') = hash AND locked_by = 'wf-summarize' FOR UPDATE;
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Stale summary execution'; END IF;
 RETURN true;
END $$;
CREATE OR REPLACE FUNCTION require_complete_chunks(kind text, subject uuid, hash text, mdl text, expected integer, revision integer)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE indices integer[]; totals boolean;
BEGIN
 SELECT array_agg(chunk_index ORDER BY chunk_index), bool_and(chunk_total = expected AND source_revision = revision)
 INTO indices, totals FROM summary_chunks WHERE subject_type = kind AND subject_id = subject AND input_sha256 = hash AND model = mdl;
 IF expected NOT BETWEEN 1 AND 16 OR totals IS DISTINCT FROM true OR indices IS DISTINCT FROM ARRAY(SELECT generate_series(1, expected)) THEN
  RAISE EXCEPTION 'Incomplete or conflicting summary checkpoints (expected %)', expected;
 END IF;
 RETURN true;
END $$;
COMMIT;
