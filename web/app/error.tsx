"use client";

import Link from "next/link";
import { useEffect } from "react";

// Infrastructure failures land here, not in not-found.tsx: a reader told a real record
// does not exist will not come back, and a 404 hides the outage from anyone watching
// for 5xx. CW-22.
export default function ErrorPage({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="not-found">
      <p className="eyebrow">ERROR DEL SERVIDOR</p>
      <h1>No pudimos cargar este registro</h1>
      <p>El archivo no está disponible en este momento. El registro puede existir: intente de nuevo en unos minutos.</p>
      {error.digest && <p className="eyebrow">REFERENCIA · {error.digest}</p>}
      <p>
        <button type="button" className="text-action error-retry" onClick={() => retry()}>Reintentar</button>
        {" · "}
        <Link href="/">Volver a la actividad</Link>
      </p>
    </main>
  );
}
