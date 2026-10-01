import { notFound } from "next/navigation";
import { SourceSummary } from "@/components/SourceSummary";
import { formatDate } from "@/lib/format";
import { getSession } from "@/lib/db";
import type { SessionSource } from "@/components/SourceSummary";
export const revalidate = 300;
export async function generateStaticParams() { return []; }
export default async function SessionPage({ params }: { params: Promise<{ id: string }> }) {
 const { id } = await params;
 const session = await getSession(id);
 if (!session) notFound();
 const sources = session.source_summaries as SessionSource[];
 return <main>
  <header className="page-head session-head">
   <p className="eyebrow">{session.body_name} · {session.corporation}</p>
   <h1>{session.title || `Sesión del ${formatDate(session.session_date)}`}</h1>
   <p className="date-display">{formatDate(session.session_date)}</p>
  </header>
  {sources.map(source => <SourceSummary key={`${source.kind}:${source.id}`} source={source} />)}
  {!sources.length && <p>Sin fuentes vinculadas todavía.</p>}
 </main>;
}
