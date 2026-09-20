import Link from "next/link";
import { abbreviateBody, formatDate, labelDocType } from "@/lib/format";
import type { Activity } from "@/lib/types";
import { SourceLink } from "./SourceLink";

export function ActivityRow({ item }: { item: Activity }) {
  return (
    <article className="activity-row">
      <time>{formatDate(item.published_at)}</time>
      <div className="body-cell">
        <span className="body-code">{abbreviateBody(item.body_slug)}</span>
        <span>{labelDocType(item.doc_type)}</span>
      </div>
      <div className="activity-copy">
        <Link href={`/cuerpo/${item.body_slug}`} className="activity-title">{item.title}</Link>
        <p>{item.tl_dr ?? "Resumen en proceso. Consulte el documento original para el contenido completo."}</p>
        <div className="tags">
          {item.ocr_used && <span>OCR</span>}
          {item.tl_dr && <span>Resumen IA</span>}
        </div>
      </div>
      <SourceLink href={item.file_url || item.source_url}>Abrir PDF original</SourceLink>
    </article>
  );
}
