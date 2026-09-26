import { notFound } from "next/navigation";
import { SourceLink } from "@/components/SourceLink";
import { formatDate, summaryCoverageNotice } from "@/lib/format";
import { getSession } from "@/lib/db";

// ISR (CW-18); see cuerpo/[slug] for why the empty generateStaticParams is needed.
export const revalidate = 300;

export async function generateStaticParams() {
  return [];
}

export default async function SessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession(id);
  if (!session) notFound();
  const bullets = Array.isArray(session.bullets) ? session.bullets : [];
  const coverage = session.tl_dr ? summaryCoverageNotice(session.summary_metadata, "de la fuente") : null;
  return (
    <main>
      <header className="page-head session-head">
        <p className="eyebrow">{session.body_name} · {session.corporation}</p>
        <h1>{session.title || `Sesión del ${formatDate(session.session_date)}`}</h1>
        <p className="date-display">{formatDate(session.session_date)}</p>
      </header>
      <div className="detail-grid">
        <article className="summary-article">
          <p className="eyebrow">RESUMEN GENERADO CON IA · VERIFIQUE LAS FUENTES</p>
          {coverage && <p className="coverage-note">{coverage}</p>}
          <h2>En pocas palabras</h2>
          <p className="summary-lead">{session.tl_dr || "Esta sesión todavía no tiene resumen."}</p>
          {bullets.length > 0 && <ul>{bullets.map((bullet: unknown, index: number) => <li key={index}>{String(bullet)}</li>)}</ul>}
        </article>
        <aside className="evidence-panel">
          <h2>Fuentes de la sesión</h2>
          {session.agenda_url && <SourceLink href={session.agenda_url}>Orden del día</SourceLink>}
          {session.minutes_url && <SourceLink href={session.minutes_url}>Acta original</SourceLink>}
          {session.video_url && <SourceLink href={session.video_url}>Video original</SourceLink>}
          {!session.agenda_url && !session.minutes_url && !session.video_url && <p>Sin fuentes vinculadas todavía.</p>}
        </aside>
      </div>
    </main>
  );
}

