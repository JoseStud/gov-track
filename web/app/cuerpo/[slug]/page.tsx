import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ActivityRow } from "@/components/ActivityRow";
import { EmptyState } from "@/components/EmptyState";
import { getBody } from "@/lib/db";

// ISR (CW-18). The empty generateStaticParams is what makes a dynamic segment
// cacheable: nothing is prerendered at build (there is no database there), and each
// slug is rendered on its first request, then cached and revalidated.
export const revalidate = 60;

export async function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  return { title: slug.replaceAll("-", " ") };
}

export default async function BodyPage({ params }: Props) {
  const { slug } = await params;
  const body = await getBody(slug);
  if (!body) notFound();
  return (
    <main>
      <header className="page-head">
        <p className="eyebrow">{body.level} · FUENTE {body.ingest_kind.toUpperCase()}</p>
        <h1>{body.name}</h1>
        <p>Documentos y actividad publicados por este cuerpo, preservando el vínculo a la fuente oficial.</p>
        <a className="source-link" href={body.base_url} target="_blank" rel="noreferrer">Visitar sitio oficial ↗</a>
      </header>
      <section className="ledger-section">
        <div className="section-heading"><h2>Archivo reciente</h2><span>{body.documents.length} registros</span></div>
        <div className="activity-list">
          {body.documents.length ? body.documents.map((item) => <ActivityRow key={item.id} item={item} />) : (
            <EmptyState title="Sin documentos procesados">La primera ingestión de este cuerpo todavía no ha terminado.</EmptyState>
          )}
        </div>
      </section>
    </main>
  );
}

