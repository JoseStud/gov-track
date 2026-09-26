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
      query<Activity>(`
        SELECT d.id, b.slug AS body_slug, b.name AS body_name, b.short_name AS body_short_name,
               d.title, d.published_at, d.doc_type, d.source_url, d.file_url, d.ocr_used,
               s.tl_dr, s.bullets, s.entities, s.metadata AS summary_metadata
        FROM documents d
        JOIN bodies b ON b.id = d.body_id
        LEFT JOIN LATERAL (
          SELECT tl_dr, bullets, entities, metadata
          FROM summaries
          WHERE subject_type = 'document' AND subject_id = d.id
          ORDER BY created_at DESC LIMIT 1
        ) s ON true
        -- Excludes 'duplicate' along with the unprocessed states.
        WHERE d.status IN ('extracted', 'summarized') AND d.doc_type IS DISTINCT FROM 'irrelevant'
        ORDER BY d.published_at DESC NULLS LAST, d.created_at DESC
        LIMIT 16
      `),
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
        SELECT b.slug, b.short_name,
               max(c.last_success_at) AS last_success_at,
               max(c.last_seen_at) AS last_seen_at,
               max(c.last_error) FILTER (WHERE c.last_error IS NOT NULL) AS last_error,
               count(d.id) FILTER (WHERE d.created_at >= now() - interval '24 hours'
                                    AND d.status <> 'duplicate')::int AS new_count
        FROM bodies b
        LEFT JOIN source_cursors c ON c.body_id = b.id
        LEFT JOIN documents d ON d.body_id = b.id
        GROUP BY b.id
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
  const documents = await query<Activity>(`
    SELECT d.id, b.slug AS body_slug, b.name AS body_name, b.short_name AS body_short_name,
           d.title, d.published_at, d.doc_type, d.source_url, d.file_url, d.ocr_used,
           s.tl_dr, s.bullets, s.entities, s.metadata AS summary_metadata
    FROM documents d JOIN bodies b ON b.id = d.body_id
    LEFT JOIN LATERAL (
      SELECT tl_dr, bullets, entities, metadata FROM summaries
      WHERE subject_type = 'document' AND subject_id = d.id ORDER BY created_at DESC LIMIT 1
    ) s ON true
    WHERE b.slug = $1 AND d.doc_type IS DISTINCT FROM 'irrelevant' AND d.status <> 'duplicate'
    ORDER BY d.published_at DESC NULLS LAST LIMIT 100
  `, [slug]);
  return { ...bodies[0], documents };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getSession(id: string) {
  // A non-UUID path segment cannot name a session. Answer that without a round trip,
  // rather than letting the `::uuid` cast raise and be mistaken for a missing row.
  if (!UUID.test(id)) return null;
  const rows = await query(`
    SELECT s.*, b.slug AS body_slug, b.name AS body_name,
           ad.title AS agenda_title, ad.file_url AS agenda_url,
           md.title AS minutes_title, md.file_url AS minutes_url,
           v.title AS video_title, v.source_url AS video_url,
           sm.tl_dr, sm.bullets, sm.entities, sm.metadata AS summary_metadata
    FROM sessions s JOIN bodies b ON b.id = s.body_id
    ${canonicalDocument("ad", "s.agenda_document_id")}
    ${canonicalDocument("md", "s.minutes_document_id")}
    LEFT JOIN videos v ON v.id = s.video_id
    LEFT JOIN LATERAL (
      SELECT tl_dr, bullets, entities, metadata FROM summaries
      WHERE subject_type = 'session' AND subject_id = s.id ORDER BY created_at DESC LIMIT 1
    ) sm ON true
    WHERE s.id = $1::uuid
  `, [id]);
  return rows[0] ?? null;
}

export async function getBill(numero: string) {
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
    WHERE lower(p.numero) = lower($1)
    GROUP BY p.id, b.slug, b.name
    LIMIT 1
  `, [numero]);
  return rows[0] ?? null;
}

export async function searchDocuments(term: string): Promise<Activity[]> {
  if (!term.trim()) return [];
  return query<Activity>(`
    SELECT d.id, b.slug AS body_slug, b.name AS body_name, b.short_name AS body_short_name,
           d.title, d.published_at, d.doc_type, d.source_url, d.file_url, d.ocr_used,
           s.tl_dr, s.bullets, s.entities, s.metadata AS summary_metadata
    FROM documents d JOIN bodies b ON b.id = d.body_id
    LEFT JOIN LATERAL (
      SELECT tl_dr, bullets, entities, metadata FROM summaries
      WHERE subject_type = 'document' AND subject_id = d.id ORDER BY created_at DESC LIMIT 1
    ) s ON true
    WHERE d.search_vector @@ websearch_to_tsquery('public.spanish_unaccent', $1)
      AND d.status <> 'duplicate'
    ORDER BY ts_rank_cd(d.search_vector, websearch_to_tsquery('public.spanish_unaccent', $1)) DESC,
             d.published_at DESC NULLS LAST
    LIMIT 100
  `, [term]);
}
