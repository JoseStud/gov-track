const dateFormatter = new Intl.DateTimeFormat("es-CO", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "America/Bogota",
});

// Date-only values ('2026-09-22', from `date` columns and jsonb) name a Bogotá calendar
// day. `new Date("2026-09-22")` parses as UTC midnight, which is the previous evening in
// Bogotá, so anchor them to Bogotá noon instead (CW-20).
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function formatDate(value: string | Date | null): string {
  if (!value) return "Sin fecha";
  const instant = typeof value === "string" && DATE_ONLY.test(value) ? new Date(`${value}T12:00:00-05:00`) : new Date(value);
  return dateFormatter.format(instant).replaceAll(".", "");
}

export function formatRelative(value: string | null): string {
  if (!value) return "Sin ingestión registrada";
  const difference = Date.now() - new Date(value).getTime();
  const minutes = Math.max(0, Math.round(difference / 60_000));
  if (minutes < 60) return `Hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Hace ${hours} h`;
  return formatDate(value);
}

/** Remaining time until a future instant. formatRelative only reads backwards, so it
 *  renders a cooldown that has not expired yet as "Hace 0 min" -- ago. */
export function formatCountdown(value: string | null): string {
  if (!value) return "";
  const minutes = Math.max(0, Math.round((new Date(value).getTime() - Date.now()) / 60_000));
  if (minutes < 1) return "menos de 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return `${hours} h`;
}

// Breaker keys from provider_state. 'llm-classifier' only appears when the classifier
// runs on its own provider (CW-41); naming it separately is the point of that split --
// "Modelo en pausa" would hide which half of the pipeline is actually stopped.
export function providerLabel(value: string | null): string {
  const labels: Record<string, string> = {
    youtube: "YouTube",
    llm: "El modelo",
    "llm-classifier": "El clasificador",
  };
  return value ? labels[value] ?? "El modelo" : "El modelo";
}

export function labelDocType(value: string | null): string {
  const labels: Record<string, string> = {
    agenda: "Orden del día",
    acta: "Acta",
    bill: "Proyecto",
    ponencia: "Ponencia",
    acuerdo: "Acuerdo",
    ordenanza: "Ordenanza",
    resolucion: "Resolución",
    irrelevant: "Otro",
  };
  return value ? labels[value] ?? value : "Documento";
}

export function abbreviateBody(slug: string): string {
  return {
    camara: "CAM",
    senado: "SEN",
    "asamblea-bolivar": "ADB",
    "concejo-cartagena": "CDC",
  }[slug] ?? slug.slice(0, 3).toUpperCase();
}

