import Link from "next/link";

export function Header() {
  return (
    <header className="masthead">
      <Link href="/" className="wordmark" aria-label="Congreso Watch, inicio">
        <span className="flag-mark" aria-hidden="true"><i /><i /><i /></span>
        <span>CONGRESO / WATCH</span>
      </Link>
      <nav aria-label="Navegación principal">
        <Link href="/">Actividad</Link>
        <Link href="/cuerpo/camara">Cuerpos</Link>
        <Link href="/buscar?tipo=proyectos">Proyectos</Link>
      </nav>
      <Link href="/buscar" className="search-action">
        <span aria-hidden="true">⌕</span> Buscar en el archivo
      </Link>
    </header>
  );
}
