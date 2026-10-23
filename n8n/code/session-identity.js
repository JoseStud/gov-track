// Explicit source identity only: upload timestamps never identify a session.
const sessionIdentity = (title, header = '') => {
 const normalized = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
 const months = {ENERO:1,FEBRERO:2,MARZO:3,ABRIL:4,MAYO:5,JUNIO:6,JULIO:7,AGOSTO:8,SEPTIEMBRE:9,SETIEMBRE:9,SEPT:9,OCTUBRE:10,NOVIEMBRE:11,DICIEMBRE:12};
 const dates = text => {
  const out = new Set();
  const add = (y,m,d) => {
   y = Number(y); if (y < 100) y += 2000;
   const iso = `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
   const date = new Date(iso + 'T12:00:00Z');
   if (!Number.isNaN(date.getTime()) && date.toISOString().slice(0,10) === iso) out.add(iso);
  };
  for (const m of text.matchAll(/\b(\d{1,2})\s+DE\s+([A-Z]+)\.?\s+(?:DE\s+)?(20\d{2})\b/g)) if (months[m[2]]) add(m[3],months[m[2]],m[1]);
  for (const m of text.matchAll(/\b([A-Z]+)\s+(\d{1,2})\s+DE\s+(20\d{2})\b/g)) if (months[m[1]]) add(m[3],months[m[1]],m[2]);
  for (const m of text.matchAll(/\b(\d{1,2})[\/-](\d{1,2})[\/-](20\d{2}|\d{2})\b/g)) add(m[3],Number(m[2]),m[1]);
  for (const m of text.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/g)) add(m[1],Number(m[2]),m[3]);
  return [...out];
 };
 const t = normalized(title);
 // Only the source header, before agenda entries, may supply omitted identity.
 const h = normalized(header).split(/\n\s*(?:[IVX]+[.)]|\d+[.)])\s/)[0].slice(0,1500);
 const source = `${t}\n${h}`;
 const corporations = new Set();
 if (/\bPLENARIA\b/.test(source)) corporations.add('plenaria');
 // Both chambers sitting together, chaired by the Senado's president; not a plenaria of either.
 if (/\bCONGRESO\s+PLENO\b/.test(source)) corporations.add('congreso pleno');
 const ordinals = {PRIMERA:1,SEGUNDA:2,TERCERA:3,CUARTA:4,QUINTA:5,SEXTA:6,SEPTIMA:7,PRIMERO:1,SEGUNDO:2,I:1,II:2,III:3,IV:4,V:5,VI:6,VII:7};
 for (const m of source.matchAll(/\bCOMISION\s+(?:CONSTITUCIONAL\s+)?(PRIMER[AO]|SEGUND[AO]|TERCERA|CUARTA|QUINTA|SEXTA|SEPTIMA|VII|VI|IV|III|II|V|I|[1-7])(?:[ªº°])?\b/g)) corporations.add(`comisión ${ordinals[m[1]] || Number(m[1])}`);
 if (/COMISIONES\s+ECONOMICAS\s+CONJUNTAS/.test(source)) corporations.add('comisiones económicas conjuntas');
 if (/COMISION\s+(?:DE\s+)?ORDENAMIENTO\s+TERRITORIAL/.test(source)) corporations.add('comisión ordenamiento territorial');
 const explicitDates = dates(t).length ? dates(t) : dates(h);
 return { session_date: explicitDates.length === 1 && corporations.size === 1 ? explicitDates[0] : null,
 corporation: corporations.size === 1 ? [...corporations][0] : null };
};
