-- 003_summary_chunks.sql
--
-- Checkpoints the map step of wf-summarize. Without this table the per-chunk summaries
-- exist only in n8n execution memory: a failure at the reduce step discards every paid
-- map call in that execution, and the retry pays for all of them again.
--
-- Keyed on (input_sha256, model) like `summaries`, so a content change or a model
-- change correctly invalidates the checkpoint instead of resuming from stale partials.
--
-- Idempotent: safe to apply twice.

BEGIN;

CREATE TABLE IF NOT EXISTS summary_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type text NOT NULL CHECK (subject_type IN ('document', 'video')),
  subject_id uuid NOT NULL,
  input_sha256 text NOT NULL,
  model text NOT NULL,
  chunk_index integer NOT NULL,
  chunk_total integer NOT NULL,
  partial jsonb NOT NULL,
  token_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT summary_chunks_unique
    UNIQUE (subject_type, subject_id, input_sha256, model, chunk_index)
);

-- The claim path reads every stored chunk for one subject at once.
CREATE INDEX IF NOT EXISTS summary_chunks_subject_idx
  ON summary_chunks (subject_type, subject_id, input_sha256, model, chunk_index);

COMMIT;
