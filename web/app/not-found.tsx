import Link from "next/link";

export default function NotFound() {
  return <main className="not-found"><p className="eyebrow">404</p><h1>Registro no encontrado</h1><p>Puede que todavía no haya sido procesado o que el enlace sea incorrecto.</p><Link href="/">Volver a la actividad</Link></main>;
}
