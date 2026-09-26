import { notFound } from "next/navigation";
import { SourceLink } from "@/components/SourceLink";
import { formatDate } from "@/lib/format";
import { getBill } from "@/lib/db";

// ISR (CW-18); see cuerpo/[slug] for why the empty generateStaticParams is needed.
export const revalidate = 300;

export async function generateStaticParams() {
  return [];
}

type BillEvent = { id: string; event_date: string; stage: string; description?: string; document_title?: string; document_url?: string };

export default async function BillPage({ params }: { params: Promise<{ numero: string }> }) {
  // Next already decodes params. Decoding again threw URIError on any numero with a
  // literal '%', which the old catch turned into a 404 and would now be a 500.
  const { numero } = await params;
  const bill = await getBill(numero);
  if (!bill) notFound();
  const events = (Array.isArray(bill.events) ? bill.events : []) as BillEvent[];
  return (
    <main>
      <header className="page-head project-head">
        <p className="eyebrow">{bill.body_name} · PROYECTO</p>
        <h1>{bill.numero}</h1>
        <p>{bill.titulo || "Título no publicado"}</p>
        <span className="current-stage">ETAPA ACTUAL · {bill.estado || "POR CONFIRMAR"}</span>
      </header>
      <section className="timeline-section">
        <div className="section-heading"><h2>Línea de trámite</h2><span>{events.length} movimientos</span></div>
        <ol className="timeline">
          {events.map((event, index) => (
            <li key={event.id} className={index === 0 ? "current" : ""}>
              <time>{formatDate(event.event_date)}</time>
              <div><h3>{event.stage}</h3><p>{event.description || event.document_title || "Movimiento registrado desde documento oficial."}</p></div>
              {event.document_url && <SourceLink href={event.document_url}>Documento soporte</SourceLink>}
            </li>
          ))}
          {!events.length && <li><div><h3>Sin movimientos</h3><p>Los eventos aparecerán cuando el workflow identifique documentos de trámite.</p></div></li>}
        </ol>
      </section>
    </main>
  );
}

