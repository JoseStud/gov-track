-- WordPress titles were stored as HTML.
--
-- wf-ingest-wp took `title.rendered`, stripped tags and kept the entities, so the archive
-- shows "Plenaria &#8211; Orden del Dia" where the site shows an en dash. WordPress
-- texturizes dashes and quotes into numeric entities and writes & as &#038;. The workflow
-- now decodes them on the way in; this decodes the titles already stored. Only titles is
-- touched: the source-revision trigger watches file_url and modified_at, so nothing is
-- re-extracted, and the search-vector trigger refreshes the index for the new text.
--
-- Idempotent: a second run finds nothing left to decode.
BEGIN;

CREATE FUNCTION pg_temp.decode_entities(t text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  m text[];
  point integer;
  out text := '';
  rest text := t;
  named constant jsonb := '{"amp":"&","lt":"<","gt":">","quot":"\"","apos":"''","nbsp":" ",
    "ndash":"–","mdash":"—","hellip":"…","laquo":"«","raquo":"»","lsquo":"‘","rsquo":"’",
    "ldquo":"“","rdquo":"”","aacute":"á","eacute":"é","iacute":"í","oacute":"ó","uacute":"ú",
    "ntilde":"ñ","Aacute":"Á","Eacute":"É","Iacute":"Í","Oacute":"Ó","Uacute":"Ú","Ntilde":"Ñ",
    "uuml":"ü","Uuml":"Ü","iexcl":"¡","iquest":"¿","deg":"°","ordm":"º","ordf":"ª"}';
BEGIN
  LOOP
    m := regexp_match(rest, '^(.*?)&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]+);(.*)$', 's');
    EXIT WHEN m IS NULL;
    out := out || m[1];
    IF left(m[2], 1) = '#' THEN
      point := CASE WHEN lower(substr(m[2], 2, 1)) = 'x'
                    THEN ('x' || lpad(substr(m[2], 3), 8, '0'))::bit(32)::integer
                    ELSE substr(m[2], 2)::integer END;
      out := out || CASE WHEN point BETWEEN 1 AND 1114111 THEN chr(point) ELSE '&' || m[2] || ';' END;
    ELSE
      out := out || coalesce(named->>m[2], '&' || m[2] || ';');
    END IF;
    rest := m[3];
  END LOOP;
  RETURN regexp_replace(trim(out || rest), '\s+', ' ', 'g');
END $$;

UPDATE documents
SET title = pg_temp.decode_entities(title)
WHERE source = 'wp-media'
  AND title ~ '&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]+);'
  AND pg_temp.decode_entities(title) IS DISTINCT FROM title;

COMMIT;
