import { ActivityRow } from "@/components/ActivityRow";
import { EmptyState } from "@/components/EmptyState";
import { searchDocuments } from "@/lib/db";

// The one dynamic page: the query string is unbounded, so there is nothing to cache (CW-18).
export const dynamic = "force-dynamic";

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  const { q: raw } = await searchParams;
  const q = (Array.isArray(raw) ? raw[0] : raw) ?? "";
  // No catch: a database failure is not "no matches" (CW-22).
  const results = q ? await searchDocuments(q) : [];
  return (
    <main>
      <header className="page-head search-page-head">
        <p className="eyebrow">ARCHIVO COMPLETO</p>
        <h1>Buscar documentos</h1>
        <p>Consulte títulos y texto extraído de PDFs. Aquí la búsqueda sí es la tarea principal.</p>
        <form action="/buscar" method="get" className="search-form">
          <label htmlFor="q">Proyecto, persona, tema o texto del documento</label>
          <div><input id="q" name="q" defaultValue={q} autoFocus placeholder="Ej. presupuesto de Cartagena" /><button type="submit">Buscar</button></div>
        </form>
      </header>
      <section className="ledger-section">
        <div className="section-heading"><h2>{q ? `Resultados para “${q}”` : "Resultados"}</h2><span>{results.length}</span></div>
        <div className="activity-list">
          {results.map((item) => <ActivityRow key={item.id} item={item} />)}
          {!q && <EmptyState title="Escriba una consulta">La búsqueda usa la configuración lingüística de español de Postgres.</EmptyState>}
          {q && !results.length && <EmptyState title="No encontramos coincidencias">Pruebe un número de proyecto, apellido, institución o término más general.</EmptyState>}
        </div>
      </section>
    </main>
  );
}

