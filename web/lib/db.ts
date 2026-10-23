import { Pool, types, type QueryResultRow } from "pg";
import type { Activity, Agenda, BillMovement, Body, PipelineHealth, SourceStatus } from "./types";

// A Postgres `date` is a calendar day, not an instant. node-postgres turns it into a
// Date at local midnight of the Node process -- UTC in the container -- which the
// America/Bogota formatter then renders as the previous evening, one day early
// (CW-20). Keep it as the 'YYYY-MM-DD' string; formatDate reads that as a Bogotá day.
types.setTypeParser(types.builtins.DATE, (value: string) => value);

declare global {
  var congresoPool: Pool | undefined;
}

function pool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not configured");
  if (!global.congresoPool) {
    global.congresoPool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
  }
  return global.congresoPool;
}

async function query<T extends QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
  const result = await pool().query<T>(text, values);
  return result.rows;
}

// Duplicates (CW-04). The extractor marks a byte-identical re-publication
// status = 'duplicate' with metadata.duplicate_of = the canonical document's id; it has
// no text and no summary of its own. It is a redirect, not a document:
//  - every listing excludes it (a feed row that says "Resumen en proceso." forever);
//  - every reference to a document by id -- a session's agenda/acta, a bill event --
//    goes through canonicalDocument() and so lands on the canonical row.
// There is no per-document route, so nothing else can link to a duplicate.
function canonicalDocument(alias: string, idColumn: string): string {
  return `
    LEFT JOIN documents ${alias}_ref ON ${alias}_ref.id = ${idColumn}
    LEFT JOIN documents ${alias} ON ${alias}.id = coalesce(
      CASE WHEN ${alias}_ref.status = 'duplicate' THEN (${alias}_ref.metadata->>'duplicate_of')::uuid END,
      ${alias}_ref.id)`;
}

// Both feeds and search use the current bytes/transcript when selecting a summary.
const activitySQL = `
 SELECT a.id, a.kind, b.slug AS body_slug, b.name AS body_name, b.short_name AS body_short_name,
        a.title, a.published_at, a.doc_type, a.source_url, a.file_url, a.ocr_used,
        sm.tl_dr, sm.bullets, sm.entities, sm.metadata AS summary_metadata
 FROM (
   SELECT id, 'document' AS kind, body_id, title, published_at, created_at, doc_type,
          source_url, file_url, ocr_used, status, sha256 AS hash, search_vector,
          NULL::jsonb AS joint_body_ids FROM documents
   UNION ALL
   SELECT id, 'video', body_id, title, published_at, created_at, 'video', source_url,
          NULL::text, false, status, transcript_sha256, search_vector,
          metadata->'joint_body_ids' FROM videos
 ) a JOIN bodies b ON b.id = a.body_id
 LEFT JOIN LATERAL (SELECT tl_dr, bullets, entities, metadata FROM summaries
   WHERE subject_type = a.kind AND subject_id = a.id AND input_sha256 = a.hash
   ORDER BY created_at DESC LIMIT 1) sm ON true
`;

// What a public listing shows: rows with text (extracted or summarized) that the
// classifier did not mark irrelevant. One definition for the home feed, body pages and
// search, which used to disagree: search returned irrelevant documents, and body pages
// listed rows still 'new' or already 'failed' (no text, nothing to read).
const listed = `a.status IN ('extracted','summarized') AND a.doc_type IS DISTINCT FROM 'irrelevant'`;

export async function getHomeData(): Promise<{
  available: boolean;
  activities: Activity[];
  agendas: Agenda[];
  bills: BillMovement[];
  sources: SourceStatus[];
  health: PipelineHealth;
}> {
  try {
    const [activities, agendas, bills, sources, health] = await Promise.all([
      query<Activity>(`${activitySQL} WHERE ${listed}
        ORDER BY a.published_at DESC NULLS LAST, a.created_at DESC LIMIT 16`),
      query<Agenda>(`
        SELECT s.id, s.session_date, s.corporation, s.title,
               b.slug AS body_slug, b.name AS body_name, d.file_url AS source_url
        FROM sessions s
        JOIN bodies b ON b.id = s.body_id
        ${canonicalDocument("d", "s.agenda_document_id")}
        -- Not CURRENT_DATE: that follows the server timezone (UTC), which is already
        -- tomorrow from 19:00 Bogotá and drops today's sessions a day early (CW-20).
        WHERE s.session_date >= (now() AT TIME ZONE 'America/Bogota')::date
        ORDER BY s.session_date ASC
        LIMIT 6
      `),
      query<BillMovement>(`
        SELECT p.id, p.numero, p.titulo, p.estado, p.last_movement_at,
               b.slug AS body_slug, b.short_name AS body_short_name
        FROM bills p JOIN bodies b ON b.id = p.body_id
        ORDER BY p.last_movement_at DESC NULLS LAST
        LIMIT 6
      `),
      query<SourceStatus>(`
        WITH cursors AS (
          SELECT body_id, max(last_success_at) AS last_success_at, max(last_seen_at) AS last_seen_at,
                 max(last_error) FILTER (WHERE last_error IS NOT NULL) AS last_error
          FROM source_cursors GROUP BY body_id
        ), counts AS (
          SELECT body_id, count(*)::int AS new_count FROM documents
          WHERE created_at >= now() - interval '24 hours' AND status <> 'duplicate' GROUP BY body_id
        )
        SELECT b.slug, b.short_name, c.last_success_at, c.last_seen_at, c.last_error,
               coalesce(d.new_count,0)::int AS new_count
        FROM bodies b LEFT JOIN cursors c ON c.body_id = b.id LEFT JOIN counts d ON d.body_id = b.id
        ORDER BY CASE b.slug WHEN 'camara' THEN 1 WHEN 'senado' THEN 2 WHEN 'asamblea-bolivar' THEN 3 ELSE 4 END
      `),
      // Pipeline health. A backlog that grows without bound and a row that has gone
      // terminal are both invisible otherwise: neither appears anywhere in the site.
      query<PipelineHealth>(`
        WITH work AS (
          SELECT status, attempts, published_at FROM documents
          UNION ALL
          SELECT status, attempts, published_at FROM videos
        )
        SELECT
          count(*) FILTER (WHERE status IN ('new', 'extracted'))::int AS pending,
          count(*) FILTER (WHERE status = 'failed')::int AS failed,
          count(*) FILTER (WHERE status NOT IN ('failed', 'duplicate') AND attempts >= 2)::int AS stuck,
          min(published_at) FILTER (WHERE status IN ('new', 'extracted')) AS oldest_pending_at,
          (SELECT cooldown_until FROM provider_state
            WHERE cooldown_until > now() ORDER BY cooldown_until DESC LIMIT 1) AS cooldown_until,
          (SELECT provider FROM provider_state
            WHERE cooldown_until > now() ORDER BY cooldown_until DESC LIMIT 1) AS cooldown_provider
        FROM work
      `),
    ]);
    return {
      available: true, activities, agendas, bills, sources,
      health: health[0] ?? { pending: 0, failed: 0, stuck: 0, oldest_pending_at: null, cooldown_until: null, cooldown_provider: null },
    };
  } catch (error) {
    console.error("Unable to load homepage data", error);
    return {
      available: false, activities: [], agendas: [], bills: [], sources: [],
      health: { pending: 0, failed: 0, stuck: 0, oldest_pending_at: null, cooldown_until: null, cooldown_provider: null },
    };
  }
}

// The detail lookups below return null only when the record genuinely does not exist,
// and let infrastructure failures (connection refused, timeout) throw, so the page can
// tell "not found" (404) apart from "database down" (error boundary, 500). CW-22.

export async function getBody(slug: string): Promise<(Body & { documents: Activity[] }) | null> {
  const bodies = await query<Body>(`SELECT * FROM bodies WHERE slug = $1`, [slug]);
  if (!bodies[0]) return null;
  // A joint session (Congreso pleno, joint or bicameral commissions) is filed under one
  // chamber and listed under every chamber in its joint_body_ids.
  const documents = await query<Activity>(`${activitySQL}
    WHERE (b.slug = $1 OR coalesce(a.joint_body_ids ? $2, false)) AND ${listed}
    ORDER BY a.published_at DESC NULLS LAST, a.created_at DESC LIMIT 100`, [slug, bodies[0].id]);
  return { ...bodies[0], documents };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getSession(id: string) {
  if (!UUID.test(id)) return null;
  const rows = await query(`
    SELECT s.*, b.slug AS body_slug, b.name AS body_name,
           coalesce(sources.items, '[]'::jsonb) AS source_summaries
    FROM sessions s JOIN bodies b ON b.id = s.body_id
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'title', x.title,
        'source_url', x.source_url, 'tl_dr', sm.tl_dr, 'bullets', sm.bullets,
        'summary_metadata', sm.metadata) ORDER BY x.position, x.published_at, x.id) AS items
      FROM (
        SELECT ad.id, 'agenda' AS kind, 'document' AS subject_type, ad.title,
               ad.file_url AS source_url, ad.sha256 AS hash, ad.published_at, 1 AS position
        FROM sessions ref ${canonicalDocument("ad", "ref.agenda_document_id")}
        WHERE ref.id = s.id AND ad.id IS NOT NULL
        UNION ALL
        SELECT md.id, 'acta', 'document', md.title, md.file_url, md.sha256, md.published_at, 2
        FROM sessions ref ${canonicalDocument("md", "ref.minutes_document_id")}
        WHERE ref.id = s.id AND md.id IS NOT NULL
        UNION ALL
        SELECT v.id, 'video', 'video', v.title, v.source_url,
               v.transcript_sha256, v.published_at, 3
        FROM videos v WHERE v.session_id = s.id
      ) x
      LEFT JOIN LATERAL (SELECT tl_dr, bullets, metadata FROM summaries
        WHERE subject_type = x.subject_type AND subject_id = x.id AND input_sha256 = x.hash
        ORDER BY created_at DESC LIMIT 1) sm ON true
    ) sources ON true
    WHERE s.id = $1::uuid
  `, [id]);
  return rows[0] ?? null;
}

export async function getVideo(id: string): Promise<Activity | null> {
  if (!UUID.test(id)) return null;
  const rows = await query<Activity>(`${activitySQL} WHERE a.kind = 'video' AND a.id = $1::uuid`, [id]);
  return rows[0] ?? null;
}

export async function getBill(id: string) {
  if (!UUID.test(id)) return null;
  const rows = await query(`
    SELECT p.*, b.slug AS body_slug, b.name AS body_name,
      coalesce(jsonb_agg(jsonb_build_object(
        'id', e.id, 'event_date', e.event_date, 'stage', e.stage,
        'description', e.description, 'document_id', d.id,
        'document_title', d.title, 'document_url', d.file_url
      ) ORDER BY e.event_date DESC) FILTER (WHERE e.id IS NOT NULL), '[]'::jsonb) AS events
    FROM bills p JOIN bodies b ON b.id = p.body_id
    LEFT JOIN bill_events e ON e.bill_id = p.id
    ${canonicalDocument("d", "e.document_id")}
    WHERE p.id = $1::uuid
    GROUP BY p.id, b.slug, b.name
    LIMIT 1
  `, [id]);
  return rows[0] ?? null;
}

export async function searchDocuments(term: string): Promise<Activity[]> {
  if (!term.trim()) return [];
  return query<Activity>(`${activitySQL}
    WHERE a.search_vector @@ websearch_to_tsquery('public.spanish_unaccent', $1) AND ${listed}
    ORDER BY ts_rank_cd(a.search_vector, websearch_to_tsquery('public.spanish_unaccent', $1)) DESC,
             a.published_at DESC NULLS LAST LIMIT 100`, [term]);
}
