// Document discovery in wf-ingest-wp and wf-ingest-senado, from the 2026-10-02 audit that
// re-crawled every source independently and compared it with the archive.
//
// Runs the shipped `jsCode` of `Normalizar lote` and `Normalizar enlaces Senado` against
// media and links copied from the live sites, and binds the parameters of the cursor and
// save queries. The SQL itself runs against Postgres in scripts/test-database.js.
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');

let fails = 0;
const check = (label, cond, detail) => {
  if (!cond) { fails++; console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
};
// Node names are not unique across workflow files; look up by file and name.
const load = file => JSON.parse(fs.readFileSync(path.join(WF, file), 'utf8'));
const nodeIn = (wf, file) => name => {
  const found = wf.nodes.find(n => n.name === name);
  if (!found) throw new Error(`${file}: no node named ${name}`);
  return found;
};
const bindParams = (expr, json, env = {}) =>
  new Function('$json', '$env', `return (${expr.slice(3, -2)});`)(json, env);

// ---- wf-ingest-wp ------------------------------------------------------------------------
const wp = load('wf-ingest-wp.json');
const wpNode = nodeIn(wp, 'wf-ingest-wp.json');
const CURSOR = {
  body_id: '2e3f84bb-5dcc-47fa-af76-e90ad9e96ef1', source: 'wp-media', base_url: 'https://www.camara.gov.co',
  last_seen_at: '2026-09-20T15:37:39.000Z', last_seen_id: 242942,
  reconcile: true, modified_after: '2026-09-02T05:00:00.000Z',
};
const media = (id, title, file, modified = '2026-09-24T14:54:02') => ({
  id, slug: `m-${id}`, link: `https://www.camara.gov.co/?attachment_id=${id}`, media_type: 'file', mime_type: 'application/pdf',
  title: { rendered: title }, source_url: `https://www.camara.gov.co/wp-content/uploads/${file}`,
  date_gmt: modified, modified_gmt: modified,
});
const normalize = (pages, cursor = CURSOR) => new Function('$', '$input',
  wpNode('Normalizar lote').parameters.jsCode)(() => ({ first: () => ({ json: cursor }) }), { all: () => pages.map(body => ({ json: { body } })) })[0].json;

console.log('wf-ingest-wp · Normalizar lote');
{
  const out = normalize([[
    // Verbatim title.rendered values from camara.gov.co and asambleadebolivar.gov.co.
    media(242890, 'Septiembre 24 de 2026 &#8211; Orden del dia. AP', '2026/09/Septiembre-24-de-2026-Orden-del-dia.-AP.pdf'),
    media(9001, 'PROYECTO DE ORDENANZA  &#8220;BOLÍVAR ME ENAMORA&#8221; 2024-2027', '2026/09/po.pdf'),
    media(9002, 'Informe de gesti&oacute;n &#038; anexos &#x2014; I', '2026/09/ig.pdf'),
    media(9003, 'Literal &#99999999; &nope; stays', '2026/09/lit.pdf'),
    media(242989, 'EN PROCESO', '2026/09/actas/241992/EN-PROCESO.pdf'),
    media(242999, 'EN PROCESO', '2026/09/actas/241993/EN-PROCESO-1.pdf'),
    media(243000, 'Anexos en proceso de firma', '2026/09/actas/241993/ANEXOS-EN-PROCESO-DE-FIRMA.pdf'),
  ]]);
  const titles = Object.fromEntries(out.documents.map(d => [d.source_id, d.title]));
  check('numeric entity decoded (&#8211; -> en dash)', titles['242890'] === 'Septiembre 24 de 2026 – Orden del dia. AP', titles['242890']);
  check('curly quotes decoded and doubled spaces collapsed', titles['9001'] === 'PROYECTO DE ORDENANZA “BOLÍVAR ME ENAMORA” 2024-2027', titles['9001']);
  check('named, &#038; and hex entities decoded', titles['9002'] === 'Informe de gestión & anexos — I', titles['9002']);
  check('out-of-range and unknown entities left as written', titles['9003'] === 'Literal &#99999999; &nope; stays', titles['9003']);
  check('EN-PROCESO placeholders dropped, with or without a -N suffix', !('242989' in titles) && !('242999' in titles));
  check('a real file merely named "en proceso" is kept', '243000' in titles);
  check('PDF items carry their mime type', out.documents.every(d => d.metadata.mime_type === 'application/pdf'));
  check('reconcile flag and window carried to the save', out.reconcile === true && out.reconcile_from === CURSOR.modified_after);
  check('previous cursor carried, so the save can count what was behind it', out.previous_last_seen_at === CURSOR.last_seen_at);
}
{
  // Every ZIP the Cámara uploaded 2026-09-09..23, by file name: only attendance and votes.
  const zip = (id, file) => ({ ...media(id, file.replace(/\.zip$/, ''), `2026/09/actas/241824/${file}`), mime_type: 'application/zip' });
  const out = normalize([[
    zip(1, 'Asistencias-y-votaciones-Congreso-Pleno-07-08-2026.zip'),
    zip(2, 'Asistencias-y-votaciones-25-08-2026.zip'),
    zip(3, 'Informe-de-asistencia-Congreso-Plenao-12-08-2026.zip'),
    zip(4, 'Anexos-18-08-2026.zip'),
    zip(5, 'Citacion-a-Plenaria-08-09-2026.zip'),
    zip(6, 'LIBRO-DE-CONFLICTOS-HR-2026-2030.zip'),
    zip(7, 'WhatsApp-Unknown-2026-09-11-at-9.43.37-AM.zip'),
    zip(8, 'ASISTENCIAS-Y-VOTACIÓN-%C3%BAltima.zip'),
  ]]);
  const kept = out.documents.map(d => d.source_id).join();
  check('attendance and vote ZIPs are kept, other ZIPs dropped', kept === '1,2,3,8', kept);
  check('a kept ZIP records its mime type', out.documents[0].metadata.mime_type === 'application/zip');
}
{
  const out = normalize([[]], { ...CURSOR, reconcile: false });
  check('an ordinary run reports no reconcile window', out.reconcile === false && out.reconcile_from === null);
  check('an empty page keeps the cursor where it was', out.last_seen_at === CURSOR.last_seen_at && out.last_seen_id === CURSOR.last_seen_id);
}

console.log('\nwf-ingest-wp · cursor, request and save');
{
  const read = wpNode('Leer cursor').parameters;
  const params = env => bindParams(read.options.queryReplacement, { body_id: 'b', source: 'wp-media', base_url: 'u' }, env);
  check('reconcile window defaults to 30 days', params({})[3] === 30, params({})[3]);
  check('WP_RECONCILE_DAYS=0 turns it off, blank keeps the default',
        params({ WP_RECONCILE_DAYS: '0' })[3] === 0 && params({ WP_RECONCILE_DAYS: '' })[3] === 30);
  check('the sweep is daily and reaches back from the cursor or the window, whichever is older',
        /interval '23 hours'/.test(read.query) && /LEAST\(last_seen_at, now\(\) - make_interval\(days => \$4::int\)\)/.test(read.query));

  const fetch = wpNode('Descargar feed incremental').parameters.queryParameters.parameters;
  const after = fetch.find(p => p.name === 'modified_after').value;
  check('the request starts at modified_after, not at the cursor', /\$json\.modified_after/.test(after) && !/last_seen_at/.test(after), after);
  check('feed asks for PDFs and ZIPs, ordered by modified', fetch.some(p => p.name === 'mime_type' && p.value === 'application/pdf,application/zip') &&
        fetch.some(p => p.name === 'orderby' && p.value === 'modified'));

  const save = wpNode('Guardar documentos y cursor').parameters;
  const bound = bindParams(save.options.queryReplacement, { body_id: 'b', source: 's', documents: [], last_seen_at: 'x', last_seen_id: 1, reconcile: true, reconcile_from: 'f', previous_last_seen_at: 'p' });
  check('save takes eight parameters', bound.length === 8, bound.length);
  check('save without the new fields degrades to no reconcile',
        (() => { const b = bindParams(save.options.queryReplacement, { body_id: 'b', source: 's', documents: [] }); return b[5] === false && b[6] === null && b[7] === null; })());
  for (const [name, q] of [['Leer cursor', read.query], ['Guardar documentos y cursor', save.query]]) {
    const comments = q.split('\n').filter(l => l.trim().startsWith('--')).join('\n');
    check(`${name}: no comment names a parameter by number`, !/\$\d/.test(comments));
  }
}

// ---- wf-extract document type ------------------------------------------------------------
console.log('\nwf-extract · document type from the title');
{
  const extract = load('wf-extract.json');
  const code = nodeIn(extract, 'wf-extract.json')('Evaluar texto y título').parameters.jsCode;
  const typeOf = title => new Function('$', '$json', code)(() => ({ item: { json: { id: 'd', source_revision: 1, title, file_url: 'u' } } }), { text: 'x', sha256: 'h' }).json.doc_type;
  for (const [title, expected] of [
    ['Asistencias-y-votaciones-25-08-2026', 'votacion'],
    ['Asistencias-y-votaciones-Congreso-Pleno-07-08-2026', 'votacion'],
    ['Informe-de-asistencia-Congreso-Plenao-12-08-2026', 'votacion'],
    ['Registro asistencia y votación electrónica 19-08-2026', 'votacion'],
    // Real Cámara titles that must not become votes.
    ['Orden del día (2026.09.25.) MIÉRCOLES 9 de septiembre de 2026 ELECCION COMISION RECTORA REGALIAS y vot p 013 de 2026', 'agenda'],
    ['ORDEN DEL DIA - VOTACION PROYECTO DE LEY 013 DE 2026', 'agenda'],
    ['ACTA No. 2 DEL 18 DE AGOSTO DE 2026', 'acta'],
    ['Documentación – Unidad Asistencia Técnica Legislativa', null],
  ]) check(`${title.slice(0, 60)} -> ${expected}`, typeOf(title) === expected, typeOf(title));
}

// ---- wf-ingest-senado --------------------------------------------------------------------
const senado = load('wf-ingest-senado.json');
const senadoNode = nodeIn(senado, 'wf-ingest-senado.json');
// The first page of http://www.secretariasenado.gov.co/index.php/orden-del-dia-senado,
// 2026-10-02, as `Extraer enlaces PDF` returns it (each link appears twice on the page).
const LINKS = [
  '/orden-del-dia-senado/18218-orden-del-di-a-09-de-septiembre-2026/file',
  '/orden-del-dia-senado/18218-orden-del-di-a-09-de-septiembre-2026/file',
  '/orden-del-dia-senado/18162-orden-del-di-a-26-de-agosto-2026/file',
  '/orden-del-dia-senado/18161-comunicado-sesio-n-plenaria-25-de-agosto-2026/file',
  '/orden-del-dia-senado/18106-orden-del-di-a-19-de-agosto-2026/file',
  '/orden-del-dia-senado/17985-orden-del-di-a-22-de-julio-2026/file',
];
const runSenado = (cursor, env = {}) => new Function('$', '$input', '$env', senadoNode('Normalizar enlaces Senado').parameters.jsCode)(
  () => ({ first: () => ({ json: cursor }) }), { all: () => [{ json: { links: LINKS } }] }, env)[0].json;
const SENADO_CURSOR = { body_id: '4b8ea427-3af9-4989-8ae5-36e688871955', source: 'joomla-agendas' };

console.log('\nwf-ingest-senado');
{
  const listingUrl = senadoNode('Descargar listado Joomla').parameters.url;
  check('listing defaults to plain HTTP (the site refuses 443)', /'http:\/\/www\.secretariasenado\.gov\.co\/index\.php\/orden-del-dia-senado'/.test(listingUrl), listingUrl);
  const code = senadoNode('Normalizar enlaces Senado').parameters.jsCode;
  check('normalizer resolves links against the same default', code.includes("'http://www.secretariasenado.gov.co/index.php/orden-del-dia-senado'"));

  const cold = runSenado({ ...SENADO_CURSOR, last_seen_at: '2026-08-22T00:40:19Z', last_seen_id: null });
  check('first run keeps only the bounded window (004), not the whole first page',
        cold.documents.map(d => d.source_id).join() === '18161,18162,18218', cold.documents.map(d => d.source_id).join());
  check('links keep the listing scheme', cold.documents.every(d => d.file_url.startsWith('http://www.secretariasenado.gov.co/orden-del-dia-senado/')));
  check('cursor moves to the newest id kept', cold.last_seen_id === 18218);

  const warm = runSenado({ ...SENADO_CURSOR, last_seen_at: '2026-08-26T12:00:00-05:00', last_seen_id: 18162 });
  check('after the first run, the id cursor alone decides', warm.documents.map(d => d.source_id).join() === '18218');

  const https = runSenado({ ...SENADO_CURSOR, last_seen_at: '2026-08-22T00:40:19Z', last_seen_id: null },
    { SENADO_AGENDA_URL: 'https://www.secretariasenado.gov.co/index.php/orden-del-dia-senado' });
  check('an https listing URL yields https links (the exception lapses with TLS)', https.documents.every(d => d.file_url.startsWith('https://')));
}

console.log(fails ? `\n${fails} failing` : '\nall passing');
process.exit(fails ? 1 : 0);
