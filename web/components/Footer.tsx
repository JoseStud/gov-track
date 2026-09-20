import Link from "next/link";

export function Footer() {
  return (
    <footer className="footer">
      <div>
        <p className="footer-brand">CONGRESO / WATCH</p>
        <p>Archivo cívico independiente. Los resúmenes no sustituyen las fuentes oficiales.</p>
      </div>
      <div className="footer-links">
        <Link href="/metodologia">Metodología</Link>
        <Link href="/buscar">Buscar</Link>
        <a href="https://github.com" rel="noreferrer">Código fuente ↗</a>
      </div>
      <p className="footer-note">No afiliado a los cuerpos legislativos monitoreados.</p>
    </footer>
  );
}
