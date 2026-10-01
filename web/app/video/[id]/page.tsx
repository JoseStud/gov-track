import { notFound } from "next/navigation";
import { SourceSummary } from "@/components/SourceSummary";
import { formatDate } from "@/lib/format";
import { getVideo } from "@/lib/db";
export const revalidate = 300;
export async function generateStaticParams() { return []; }
export default async function VideoPage({ params }: { params: Promise<{ id: string }> }) {
 const { id } = await params;
 const video = await getVideo(id);
 if (!video) notFound();
 return <main>
  <header className="page-head"><p className="eyebrow">{video.body_name} · VIDEO</p><h1>{video.title}</h1><p>{formatDate(video.published_at)}</p></header>
  <SourceSummary source={video} />
 </main>;
}
