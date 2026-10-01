-- CW-47: a lease names the execution that holds it, not just the workflow.
--
-- locked_by used to be the workflow's name ('wf-extract'), so a run whose lease had
-- expired and been taken over looked exactly like the run that took it over. Its late
-- writes landed on the new holder's lease and released it, and the new holder's own
-- result was then the one rejected. Claims now write '<workflow>:<n8n execution id>',
-- every write matches that exact value, and the expired-lease sweeps match on the part
-- before the colon (which also covers leases written in the old form).
--
-- The summary checkpoint guard is the only lease check that lives in the database, so it
-- takes the lease as an argument. The old four-argument form is dropped rather than kept
-- alongside: a workflow still calling it would otherwise fail on every write with no
-- hint as to why.
BEGIN;
DROP FUNCTION IF EXISTS lock_summary_subject(text, uuid, text, integer);

-- A row lock keeps a source revision from changing between validation and writes.
CREATE OR REPLACE FUNCTION lock_summary_subject(kind text, subject uuid, hash text, revision integer, lease text)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
 IF kind = 'document' THEN
  PERFORM id FROM documents WHERE id = subject AND source_revision = revision AND sha256 = hash AND locked_by = lease FOR UPDATE;
 ELSE
  PERFORM id FROM videos WHERE id = subject AND encode(digest(transcript,'sha256'),'hex') = hash AND locked_by = lease FOR UPDATE;
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Stale summary execution'; END IF;
 RETURN true;
END $$;
COMMIT;
