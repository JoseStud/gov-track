BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS unaccent;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_ts_config c
    JOIN pg_namespace n ON n.oid = c.cfgnamespace
    WHERE n.nspname = 'public' AND c.cfgname = 'spanish_unaccent'
  ) THEN
    CREATE TEXT SEARCH CONFIGURATION public.spanish_unaccent (COPY = pg_catalog.spanish);
  END IF;
END $$;

ALTER TEXT SEARCH CONFIGURATION public.spanish_unaccent
  ALTER MAPPING FOR hword, hword_part, word
  WITH unaccent, spanish_stem;

DO $$ BEGIN
  CREATE TYPE body_level AS ENUM ('nacional', 'departamental', 'municipal');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE ingest_kind AS ENUM ('wp', 'joomla');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE document_status AS ENUM ('new', 'extracted', 'summarized', 'failed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE transcript_source AS ENUM ('captions', 'whisper');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS bodies (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  short_name text NOT NULL,
  level body_level NOT NULL,
  ingest_kind ingest_kind NOT NULL,
  base_url text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO bodies (id, slug, name, short_name, level, ingest_kind, base_url) VALUES
  ('2e3f84bb-5dcc-47fa-af76-e90ad9e96ef1', 'camara', 'Cámara de Representantes', 'Cámara', 'nacional', 'wp', 'https://www.camara.gov.co'),
  ('4b8ea427-3af9-4989-8ae5-36e688871955', 'senado', 'Senado de la República', 'Senado', 'nacional', 'joomla', 'https://www.secretariasenado.gov.co'),
  ('74f1b0dc-d3f6-47eb-8617-5f957c63d45d', 'asamblea-bolivar', 'Asamblea Departamental de Bolívar', 'Asamblea de Bolívar', 'departamental', 'wp', 'https://asambleadebolivar.gov.co'),
  ('60f1f280-0d6e-4bd8-bc82-5098c27c65ad', 'concejo-cartagena', 'Concejo Distrital de Cartagena', 'Concejo de Cartagena', 'municipal', 'wp', 'https://concejodistritaldecartagena.gov.co')
ON CONFLICT (id) DO UPDATE SET
  slug = EXCLUDED.slug,
  name = EXCLUDED.name,
  short_name = EXCLUDED.short_name,
  level = EXCLUDED.level,
  ingest_kind = EXCLUDED.ingest_kind,
  base_url = EXCLUDED.base_url,
  updated_at = now();

CREATE TABLE IF NOT EXISTS source_cursors (
  body_id uuid NOT NULL REFERENCES bodies(id) ON DELETE CASCADE,
  source text NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT '1970-01-01T00:00:00Z',
  last_seen_id bigint,
  last_success_at timestamptz,
  last_error text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (body_id, source)
);

CREATE TABLE IF NOT EXISTS documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  body_id uuid NOT NULL REFERENCES bodies(id) ON DELETE CASCADE,
  source text NOT NULL,
  source_id text NOT NULL,
  source_url text NOT NULL,
  file_url text NOT NULL,
  title text NOT NULL,
  published_at timestamptz,
  modified_at timestamptz,
  doc_type text,
  sha256 text,
  raw_text text,
  ocr_used boolean NOT NULL DEFAULT false,
  page_count integer,
  status document_status NOT NULL DEFAULT 'new',
  error_message text,
  locked_at timestamptz,
  locked_by text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  search_vector tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('public.spanish_unaccent', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('public.spanish_unaccent', coalesce(raw_text, '')), 'B')
  ) STORED,
  CONSTRAINT documents_source_unique UNIQUE (body_id, source, source_id),
  CONSTRAINT documents_sha256_unique UNIQUE (sha256)
);

-- Rebuilds a stale *generated* search_vector only. Since 011 the column is plain and
-- trigger-maintained; attgenerated = '' then, no row matches, and this is a no-op.
DO $$
DECLARE generated_expression text;
BEGIN
  SELECT pg_get_expr(def.adbin, def.adrelid)
  INTO generated_expression
  FROM pg_attrdef def
  JOIN pg_attribute attribute ON attribute.attrelid = def.adrelid AND attribute.attnum = def.adnum
  WHERE def.adrelid = 'documents'::regclass AND attribute.attname = 'search_vector'
    AND attribute.attgenerated = 's';

  IF generated_expression NOT LIKE '%spanish_unaccent%' THEN
    DROP INDEX IF EXISTS documents_search_idx;
    ALTER TABLE documents DROP COLUMN search_vector;
    ALTER TABLE documents ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
      setweight(to_tsvector('public.spanish_unaccent', coalesce(title, '')), 'A') ||
      setweight(to_tsvector('public.spanish_unaccent', coalesce(raw_text, '')), 'B')
    ) STORED;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS documents_status_idx ON documents (status, published_at DESC);
CREATE INDEX IF NOT EXISTS documents_body_date_idx ON documents (body_id, published_at DESC);
CREATE INDEX IF NOT EXISTS documents_doc_type_idx ON documents (doc_type, published_at DESC);
CREATE INDEX IF NOT EXISTS documents_search_idx ON documents USING gin (search_vector);

CREATE TABLE IF NOT EXISTS videos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  body_id uuid NOT NULL REFERENCES bodies(id) ON DELETE CASCADE,
  platform text NOT NULL,
  external_id text NOT NULL,
  title text NOT NULL,
  source_url text NOT NULL,
  published_at timestamptz,
  transcript text,
  transcript_source transcript_source,
  status document_status NOT NULL DEFAULT 'new',
  error_message text,
  locked_at timestamptz,
  locked_by text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, external_id)
);

CREATE INDEX IF NOT EXISTS videos_body_date_idx ON videos (body_id, published_at DESC);

CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  body_id uuid NOT NULL REFERENCES bodies(id) ON DELETE CASCADE,
  session_date date NOT NULL,
  corporation text NOT NULL DEFAULT 'plenaria',
  title text,
  agenda_document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  minutes_document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  video_id uuid REFERENCES videos(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (body_id, session_date, corporation)
);

CREATE TABLE IF NOT EXISTS bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  body_id uuid NOT NULL REFERENCES bodies(id) ON DELETE CASCADE,
  numero text NOT NULL,
  titulo text,
  autor text,
  estado text,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_movement_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (body_id, numero)
);

CREATE TABLE IF NOT EXISTS bill_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id uuid NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  event_date date NOT NULL,
  stage text NOT NULL,
  document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bill_id, event_date, stage, document_id)
);

CREATE INDEX IF NOT EXISTS bill_events_bill_date_idx ON bill_events (bill_id, event_date DESC);

CREATE TABLE IF NOT EXISTS summaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type text NOT NULL CHECK (subject_type IN ('document', 'video', 'session', 'digest')),
  subject_id uuid NOT NULL,
  input_sha256 text NOT NULL,
  model text NOT NULL,
  tl_dr text NOT NULL,
  bullets jsonb NOT NULL DEFAULT '[]'::jsonb,
  entities jsonb NOT NULL DEFAULT '{}'::jsonb,
  token_count integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subject_type, subject_id, model, input_sha256)
);

CREATE INDEX IF NOT EXISTS summaries_subject_idx ON summaries (subject_type, subject_id);

CREATE TABLE IF NOT EXISTS digests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  body_id uuid REFERENCES bodies(id) ON DELETE CASCADE,
  digest_date date NOT NULL,
  title text NOT NULL,
  tl_dr text NOT NULL,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (body_id, digest_date)
);

CREATE TABLE IF NOT EXISTS ingestion_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow text NOT NULL,
  body_id uuid REFERENCES bodies(id) ON DELETE SET NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL DEFAULT 'running',
  discovered_count integer NOT NULL DEFAULT 0,
  inserted_count integer NOT NULL DEFAULT 0,
  error_message text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['bodies', 'source_cursors', 'documents', 'videos', 'sessions', 'bills', 'summaries', 'digests'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS set_%I_updated_at ON %I', table_name, table_name);
    EXECUTE format('CREATE TRIGGER set_%I_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', table_name, table_name);
  END LOOP;
END $$;

COMMIT;
