import { SourceLink } from "./SourceLink";
import { labelDocType, summaryCoverageNotice } from "@/lib/format";
export type SessionSource = { id: string; kind: string; title: string; source_url: string; tl_dr: string | null; bullets: unknown; summary_metadata: unknown };
export function SourceSummary({ source }: { source: SessionSource }) {
 const coverage = source.tl_dr ? summaryCoverageNotice(source.summary_metadata, source.kind === "video" ? "de la transcripción" : "del documento") : null;
 const bullets = Array.isArray(source.bullets) ? source.bullets : [];
 return <article className="summary-article">
  <p className="eyebrow">{labelDocType(source.kind)} · RESUMEN GENERADO CON IA · VERIFIQUE LA FUENTE</p>
  <h2>{source.title}</h2>
  {coverage && <p className="coverage-note">{coverage}</p>}
  <p className="summary-lead">{source.tl_dr || "Resumen en proceso. Consulte la fuente original."}</p>
  {bullets.length > 0 && <ul>{bullets.map((bullet: unknown, index: number) => <li key={index}>{String(bullet)}</li>)}</ul>}
  <SourceLink href={source.source_url}>{source.kind === "video" ? "Ver video original en YouTube" : "Abrir documento original"}</SourceLink>
 </article>;
}
