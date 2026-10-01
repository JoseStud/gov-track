export type Body = {
  id: string;
  slug: string;
  name: string;
  short_name: string;
  level: "nacional" | "departamental" | "municipal";
  ingest_kind: "wp" | "joomla";
  base_url: string;
};

export type Activity = {
  kind: "document" | "video";
  id: string;
  body_slug: string;
  body_name: string;
  body_short_name: string;
  title: string;
  published_at: string | null;
  doc_type: string | null;
  source_url: string;
  file_url: string | null;
  ocr_used: boolean;
  tl_dr: string | null;
  bullets: unknown;
  entities: unknown;
  /** summaries.metadata of the summary shown; see summaryCoverageNotice. */
  summary_metadata: unknown;
};

export type Agenda = {
  id: string;
  session_date: string;
  corporation: string;
  title: string | null;
  body_slug: string;
  body_name: string;
  source_url: string | null;
};

export type BillMovement = {
  id: string;
  numero: string;
  titulo: string | null;
  estado: string | null;
  last_movement_at: string | null;
  body_slug: string;
  body_short_name: string;
};

export type SourceStatus = {
  slug: string;
  short_name: string;
  last_success_at: string | null;
  last_seen_at: string | null;
  last_error: string | null;
  new_count: number;
};

export type PipelineHealth = {
  pending: number;
  failed: number;
  stuck: number;
  oldest_pending_at: string | null;
  cooldown_until: string | null;
  cooldown_provider: string | null;
};
