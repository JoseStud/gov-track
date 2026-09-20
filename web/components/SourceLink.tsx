export function SourceLink({ href, children = "Abrir fuente original" }: { href: string; children?: React.ReactNode }) {
  return <a className="source-link" href={href} target="_blank" rel="noopener noreferrer">{children} ↗</a>;
}

