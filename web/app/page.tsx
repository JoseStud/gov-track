import Link from "next/link";
import { ActivityRow } from "@/components/ActivityRow";
import { EmptyState } from "@/components/EmptyState";
import { SourceLink } from "@/components/SourceLink";
import { formatCountdown, formatDate, formatRelative, labelDocType, providerLabel, summaryCoverageNotice } from "@/lib/format";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { getHomeData } from "@/lib/db";

// ISR, not force-dynamic: the archive changes hourly at best (CW-18).
export const revalidate = 60;

export default async function HomePage() {
  const { available, activities, agendas, bills, sources, health } = await getHomeData();
  // `next build` prerenders this page, and a Docker build has no database: getHomeData
  // fails fast (connectionTimeoutMillis) and the build ships the "no disponible" banner,
  // which goes stale after `revalidate` seconds and is regenerated on the next request.
  // At runtime, a failed regeneration must not replace a good cached page with that
  // banner for a minute, so throw: ISR then keeps serving the last successful render
  // and retries on the next request. Dev has no cache, so it still shows the banner.
  if (!available && process.env.NODE_ENV === "production" && process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD) {
    throw new Error("Postgres unavailable while regenerating the homepage");
  }
  const lead = activities[0];
  const briefs = activities.slice(1, 3);

  return (
    <main>
      {!available && (
        <div className="system-banner" role="status">
          Postgres no está disponible. La interfaz está operativa y mostrará actividad cuando el servicio se conecte.
        </div>
      )}

      <section className="briefing-head">
        <div>
          <p className="eyebrow">ARCHIVO LEGISLATIVO ABIERTO · ACTUALIDAD</p>
          <h1>Qué hicieron esta semana.</h1>
        </div>
        <p className="briefing-deck">
          Decisiones, sesiones y movimientos de proyectos en cuatro cuerpos legislativos, con enlace a cada fuente original.
        </p>
      </section>

      <section className="briefing-grid" aria-labelledby="important-title">
        <div className="lead-story">
          <div className="section-label-row">
            <h2 id="important-title" className="section-label">LO MÁS IMPORTANTE</h2>
            <span className="status-badge">ÚLTIMA ACTUALIZACIÓN</span>
          </div>
          {lead ? (
            <>
              <p className="story-meta">{lead.body_short_name} · {formatDate(lead.published_at)} · {labelDocType(lead.doc_type)}</p>
              <h3>{lead.kind === "video" ? <Link href={`/video/${lead.id}`}>{lead.title}</Link> : lead.title}</h3>
              <p className="lead-summary">{lead.tl_dr ?? "Esta fuente está disponible; su resumen todavía está en proceso."}</p>
              {lead.tl_dr && <CoverageNote metadata={lead.summary_metadata} source={lead.kind === "video" ? "de la transcripción" : "del documento"} />}
              <SourceLink href={lead.file_url || lead.source_url}>{lead.kind === "video" ? "Ver video original" : "Abrir documento original"}</SourceLink>
            </>
          ) : (
            <EmptyState title="Todavía no hay actividad procesada">
              Importe y active los workflows de ingestión para poblar el briefing.
            </EmptyState>
          )}
        </div>

        <div className="brief-stack" aria-label="Otros movimientos relevantes">
          <h2 className="section-label">OTROS MOVIMIENTOS</h2>
          {briefs.length ? briefs.map((item) => (
            <article key={item.id} className="brief-item">
              <p className="story-meta">{item.body_short_name} · {formatDate(item.published_at)}</p>
              <h3>{item.kind === "video" ? <Link href={`/video/${item.id}`}>{item.title}</Link> : item.title}</h3>
              <p>{item.tl_dr ?? "Resumen en proceso."}</p>
              {item.tl_dr && <CoverageNote metadata={item.summary_metadata} source={item.kind === "video" ? "de la transcripción" : "del documento"} />}
              <SourceLink href={item.file_url || item.source_url}>Ver fuente</SourceLink>
            </article>
          )) : <p className="muted-copy">Sin movimientos adicionales por ahora.</p>}
        </div>

        <aside className="agenda-panel" aria-labelledby="agenda-title">
          <div className="section-label-row">
            <h2 id="agenda-title" className="section-label agenda-label">PRÓXIMAS AGENDAS</h2>
            <span>{agendas.length}</span>
          </div>
          {agendas.length ? agendas.slice(0, 4).map((agenda) => (
            <article key={agenda.id} className="agenda-item">
              <time dateTime={agenda.session_date}>{formatDate(agenda.session_date)}</time>
              <p>{agenda.body_name}</p>
              <h3>{agenda.title || agenda.corporation}</h3>
              <div className="agenda-links">
                <Link href={`/sesion/${agenda.id}`}>Ver sesión</Link>
                {agenda.source_url && <SourceLink href={agenda.source_url}>PDF</SourceLink>}
              </div>
            </article>
          )) : (
            <EmptyState title="Sin agendas futuras registradas">
              Una agenda aparecerá aquí tan pronto sea publicada y vinculada a una sesión.
            </EmptyState>
          )}
        </aside>
      </section>

      <section className="ledger-section" aria-labelledby="activity-title">
        <div className="section-heading">
          <div>
            <p className="eyebrow">REGISTRO CRONOLÓGICO</p>
            <h2 id="activity-title">Actividad reciente</h2>
          </div>
          <Link href="/buscar" className="text-action">Explorar el archivo →</Link>
        </div>
        <div className="filter-row" aria-label="Atajos por cuerpo">
          <Link href="/">Todos</Link>
          <Link href="/cuerpo/camara">Cámara</Link>
          <Link href="/cuerpo/senado">Senado</Link>
          <Link href="/cuerpo/asamblea-bolivar">Bolívar</Link>
          <Link href="/cuerpo/concejo-cartagena">Cartagena</Link>
        </div>
        <div className="activity-list">
          {activities.length ? activities.map((item) => <ActivityRow key={item.id} item={item} />) : (
            <EmptyState title="El registro está vacío">
              Los documentos aparecerán después de la primera ejecución de ingestión y extracción.
            </EmptyState>
          )}
        </div>
      </section>

      <section className="lower-grid">
        <div className="bill-panel">
          <div className="section-heading compact">
            <div><p className="eyebrow">TRÁMITE</p><h2>Proyectos en movimiento</h2></div>
            <Link href="/buscar?tipo=proyectos" className="text-action">Ver todos →</Link>
          </div>
          {bills.length ? bills.map((bill) => (
            <Link key={bill.id} href={`/proyecto/${bill.id}`} className="bill-row">
              <span className="bill-number">{bill.numero}</span>
              <span className="bill-title">{bill.titulo ?? "Título no publicado"}</span>
              <span className="bill-stage">{bill.estado ?? "Estado por confirmar"}</span>
              <time>{formatDate(bill.last_movement_at)}</time>
            </Link>
          )) : <EmptyState title="Sin proyectos identificados">El workflow de proyectos construirá aquí las líneas de trámite.</EmptyState>}
        </div>

        <aside className="source-panel">
          <div className="section-heading compact"><div><p className="eyebrow">FUENTES</p><h2>Estado de ingestión</h2></div></div>
          {sources.length ? sources.map((source) => (
            <Link href={`/cuerpo/${source.slug}`} className="source-row" key={source.slug}>
              <span><strong>{source.short_name}</strong><small>{formatRelative(source.last_success_at)}</small></span>
              <span className={source.last_error ? "source-error" : "source-count"}>
                {source.last_error ? "REVISAR" : `+${source.new_count} / 24 H`}
              </span>
            </Link>
          )) : <p className="muted-copy">Sin conexión a las fuentes.</p>}
          {available && (health.pending > 0 || health.failed > 0 || health.stuck > 0 || health.cooldown_until) && (
            <div className="pipeline-health">
              <p className="eyebrow">PROCESAMIENTO</p>
              <dl>
                <div><dt>En cola</dt><dd>{health.pending}</dd></div>
                <div className={health.stuck ? "is-warning" : undefined}><dt>Reintentando</dt><dd>{health.stuck}</dd></div>
                <div className={health.failed ? "is-error" : undefined}><dt>Detenidos</dt><dd>{health.failed}</dd></div>
              </dl>
              {health.cooldown_until && (
                <small className="cooldown">{providerLabel(health.cooldown_provider)} en pausa por límite de tasa · reintenta en {formatCountdown(health.cooldown_until)}</small>
              )}
              {health.oldest_pending_at && (
                <small>Más antiguo en cola: {formatRelative(health.oldest_pending_at)}</small>
              )}
            </div>
          )}
        </aside>
      </section>
    </main>
  );
}

function CoverageNote({ metadata, source }: { metadata: unknown; source: string }) {
  const notice = summaryCoverageNotice(metadata, source);
  return notice ? <p className="coverage-note">{notice}</p> : null;
}

