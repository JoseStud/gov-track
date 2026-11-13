-- Metadata repair shares the ingestion path, without touching processing state.
CREATE OR REPLACE FUNCTION refresh_video_discovery(p jsonb, recovery boolean DEFAULT false)
RETURNS TABLE(was_inserted boolean, body_changed boolean, metadata_updated boolean,
              session_changed boolean, skipped boolean)
LANGUAGE plpgsql AS $$
DECLARE
 old videos%ROWTYPE;
 next_body uuid := (p->>'body_id')::uuid;
 next_metadata jsonb;
 next_published timestamptz;
 next_session uuid;
 incoming_source text := p->'metadata'->>'published_at_source';
 old_source text;
 improve_time boolean;
BEGIN
 was_inserted := false; body_changed := false; metadata_updated := false;
 session_changed := false; skipped := false;
 -- Serialize discovery writers, including the initially absent row. Transcription
 -- uses a row lock too, so comparison and link updates see one metadata version.
 PERFORM pg_advisory_xact_lock(hashtextextended('video-discovery:' || (p->>'external_id'), 0));
 SELECT * INTO old FROM videos WHERE platform = 'youtube' AND external_id = p->>'external_id' FOR UPDATE;
 IF NOT FOUND THEN
  IF recovery THEN skipped := true; RETURN NEXT; RETURN; END IF;
  INSERT INTO videos(body_id, platform, external_id, title, source_url, published_at, metadata)
  VALUES(next_body, 'youtube', p->>'external_id', p->>'title', p->>'source_url',
    coalesce((p->>'published_at')::timestamptz, now()), coalesce(p->'metadata', '{}'::jsonb));
  was_inserted := true; RETURN NEXT; RETURN;
 END IF;
 -- Recovery never races any lease, including an expired lease awaiting its owner sweep.
 -- Its stored evidence must still match the snapshot read by the command.
 IF recovery AND (old.locked_at IS NOT NULL OR old.locked_by IS NOT NULL
   OR old.title IS DISTINCT FROM p->>'title'
   OR old.metadata->>'channel_id' IS DISTINCT FROM p->'metadata'->>'channel_id') THEN
  skipped := true; RETURN NEXT; RETURN;
 END IF;
 old_source := old.metadata->>'published_at_source';
 improve_time := p->>'published_at' IS NOT NULL AND (
   incoming_source = 'rss' OR
   (incoming_source = 'title' AND old_source IN ('title', 'discovered')));
 next_published := CASE WHEN improve_time THEN (p->>'published_at')::timestamptz ELSE old.published_at END;
 -- Discovery owns these keys; absence of joint_body_ids must remove obsolete membership.
 next_metadata := (old.metadata - ARRAY['channel_id','attribution','joint_body_ids'])
   || (coalesce(p->'metadata', '{}'::jsonb) - 'published_at_source');
 IF improve_time THEN
  next_metadata := next_metadata || jsonb_build_object('published_at_source', incoming_source);
 END IF;
 next_session := old.session_id;
 -- Always reconcile a transcribed row: metadata may have changed during transcription,
 -- with that save intentionally leaving reconciliation for this pass.
 IF old.transcript IS NOT NULL THEN
  next_session := NULL;
  IF p->>'session_date' IS NOT NULL AND p->>'corporation' IS NOT NULL THEN
   INSERT INTO sessions(body_id, session_date, corporation, title)
   VALUES(next_body, (p->>'session_date')::date, p->>'corporation', p->>'title')
   ON CONFLICT(body_id, session_date, corporation) DO NOTHING;
   SELECT id INTO next_session FROM sessions
   WHERE body_id = next_body AND session_date = (p->>'session_date')::date AND corporation = p->>'corporation';
  END IF;
 END IF;
 body_changed := old.body_id IS DISTINCT FROM next_body;
 metadata_updated := old.title IS DISTINCT FROM p->>'title'
   OR old.source_url IS DISTINCT FROM p->>'source_url'
   OR old.published_at IS DISTINCT FROM next_published
   OR old.metadata IS DISTINCT FROM next_metadata;
 session_changed := old.session_id IS DISTINCT FROM next_session;
 IF body_changed OR metadata_updated OR session_changed THEN
  UPDATE videos SET body_id = next_body, title = p->>'title', source_url = p->>'source_url',
    published_at = next_published, metadata = next_metadata, session_id = next_session, updated_at = now()
  WHERE id = old.id;
 END IF;
 RETURN NEXT;
END;
$$;
