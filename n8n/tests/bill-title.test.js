// CW-16: wf-bills derives a provisional bill title from the clause after the number.
//
// Runs the real `Derivar identidad y etapa` code against realistic Colombian titles and
// opening text, and checks that `Guardar proyectos y sesión` writes the title without
// ever replacing one already stored.
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');
const wf = JSON.parse(fs.readFileSync(path.join(WF, 'wf-bills.json'), 'utf8'));
const node = name => wf.nodes.find(n => n.name === name);

let fails = 0;
const check = (label, cond, detail) => {
  if (!cond) { fails++; console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
};

const derive = json => new Function('$json', '$env', node('Derivar identidad y etapa').parameters.jsCode)(
  { id: 'doc', body_id: 'body', doc_type: 'bill', published_at: '2025-08-12T15:00:00.000Z', ...json }, {}).json;
const titles = out => Object.fromEntries(out.bills.map(b => [b.numero, b.titulo]));

const CASES = [
  {
    label: 'Cámara, quoted with guillemets',
    json: { title: 'Proyecto de Ley 123 de 2025 Cámara «por medio del cual se establecen medidas para la protección de los páramos»' },
    want: { 'PL-123-2025': 'Por medio del cual se establecen medidas para la protección de los páramos' },
  },
  {
    label: 'short form with chamber suffix, unquoted',
    json: { title: 'PL 045/2024C Por la cual se modifica la Ley 1801 de 2016 y se dictan otras disposiciones' },
    want: { 'PL-045-2024': 'Por la cual se modifica la Ley 1801 de 2016 y se dictan otras disposiciones' },
  },
  {
    label: 'title only in the text, wrapped across lines, curly quotes, accents kept',
    json: {
      title: 'Ponencia para primer debate',
      raw_text: 'PONENCIA PARA PRIMER DEBATE\nPROYECTO DE LEY No. 312 DE 2025 CÁMARA – 045 DE 2024 SENADO\n' +
                '“POR MEDIO DE LA CUAL SE CREA EL\nPROGRAMA NACIONAL DE ALIMENTACIÓN ESCOLAR Y SE DICTAN\nOTRAS DISPOSICIONES”\n\n' +
                'Honorable Representante:\nEn cumplimiento del encargo...',
    },
    want: { 'PL-312-2025': 'POR MEDIO DE LA CUAL SE CREA EL PROGRAMA NACIONAL DE ALIMENTACIÓN ESCOLAR Y SE DICTAN OTRAS DISPOSICIONES' },
  },
  {
    label: 'chamber abbreviated with a period',
    json: { title: 'Proyecto de Ley N° 78 de 2025 C. “Por el cual se reglamenta el ejercicio de la profesión de archivista”' },
    want: { 'PL-078-2025': 'Por el cual se reglamenta el ejercicio de la profesión de archivista' },
  },
  {
    label: 'Asamblea ordenanza, straight quotes',
    json: { title: 'Proyecto de Ordenanza No. 012 de 2025 "Por medio de la cual se adopta el Plan de Desarrollo Departamental 2024-2027"' },
    want: { 'ORD-012-2025': 'Por medio de la cual se adopta el Plan de Desarrollo Departamental 2024-2027' },
  },
  {
    label: 'Concejo P.A.',
    json: { title: 'P.A. 045 de 2025 "Por medio del cual se adopta el estatuto tributario del Distrito de Cartagena de Indias"' },
    want: { 'PA-045-2025': 'Por medio del cual se adopta el estatuto tributario del Distrito de Cartagena de Indias' },
  },
  {
    label: 'no title formula -> null, bill still found',
    json: { title: 'Proyecto de Ley 200 de 2025 Senado' },
    want: { 'PL-200-2025': null },
  },
  {
    label: 'formula after a sentence break belongs to something else',
    json: { title: 'Acta 15', raw_text: 'Se aprobó el Proyecto de Ley 99 de 2025. Por la cual se cita a debate de control al Ministro de Hacienda.' },
    want: { 'PL-099-2025': null },
  },
  {
    label: 'bare title line, full title later in the text',
    json: { title: 'Proyecto de Ley 123 de 2025 Cámara',
            raw_text: 'Radicado el proyecto de ley 123 de 2025 Cámara, "por el cual se reglamenta el uso del espacio público en zonas costeras".' },
    want: { 'PL-123-2025': 'Por el cual se reglamenta el uso del espacio público en zonas costeras' },
  },
  {
    label: 'title line does not bleed into the text below it',
    json: { title: 'PL 045/2024C Por la cual se modifica el Código Nacional de Tránsito',
            raw_text: 'Bogotá D.C., 3 de marzo de 2025\nDoctor\nJaime Luis Lacouture' },
    want: { 'PL-045-2024': 'Por la cual se modifica el Código Nacional de Tránsito' },
  },
  {
    // Verbatim from a Cámara agenda in the archive: 250 is the Gaceta number.
    label: 'a Gaceta citation is not a bill',
    json: { title: 'ORDEN DEL DIA 22 DE SEPTIEMBRE 2026', doc_type: 'agenda',
            raw_text: 'Ponentes: HRs. Hernando González (Coordinador)\nPublicación:Gacetas: PL 250/2026, PPDS 355/2026, PSDS 459/2026, TDAS 751/2026.' },
    want: {},
  },
  {
    label: 'dotted P.L. with chamber suffix',
    json: { title: 'Ponencia Primer Debate P.L. 013-2026C. pdf' },
    want: { 'PL-013-2026': null },
  },
  {
    label: '"plenaria" is not a PL',
    json: { title: 'Sesión plenaria 12 de marzo de 2025', doc_type: 'acta' },
    want: {},
  },
];

for (const c of CASES) {
  let got;
  try { got = titles(derive(c.json)); } catch (err) { got = `threw ${err.message}`; }
  check(c.label, JSON.stringify(got) === JSON.stringify(c.want), JSON.stringify(got));
}

{
  const long = 'Por medio de la cual ' + 'se dictan disposiciones sobre la materia '.repeat(20);
  const out = titles(derive({ title: `Proyecto de Ley 5 de 2025 «${long}»` }))['PL-005-2025'];
  check('long titles capped at a word boundary', out.length <= 301 && out.endsWith('…') && !/\s…$/.test(out), out && out.length);
}

{
  const out = derive({ title: 'PL 045/2024C Por la cual se modifica la Ley 1801 de 2016 y se dictan otras disposiciones' });
  check('stage and event_date still carried alongside titulo',
        out.bills.length === 1 && out.bills[0].stage && out.bills[0].event_date && 'titulo' in out.bills[0], JSON.stringify(out.bills));
}

{
  const q = node('Guardar proyectos y sesión').parameters.query;
  check('save: inserts titulo', /INSERT INTO bills \([^)]*\btitulo\b/.test(q));
  check('save: never overwrites a stored title', /titulo = coalesce\(bills\.titulo, EXCLUDED\.titulo\)/.test(q));
  // CW-17 rides on the same statement: estado may only move when the date does.
  check('save: estado gated on last_movement_at (CW-17)',
        /estado = CASE WHEN EXCLUDED\.last_movement_at >= coalesce\(bills\.last_movement_at, '-infinity'::timestamptz\)\s+THEN EXCLUDED\.estado ELSE bills\.estado END/.test(q));
  check('save: no unconditional estado assignment left', !/estado = EXCLUDED\.estado\s*,/.test(q));
}

console.log(fails ? `\n${fails} FAILURES` : '\nall bill-title checks passed');
process.exit(fails ? 1 : 0);
