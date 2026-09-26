// wf-ingest-video discovery: feed config and title -> body attribution (CW-26).
//
// Runs the shipped `jsCode` of `Configurar feeds` and `Interpretar entradas RSS` against
// real titles. The titles below are copied verbatim from Canal Congreso Colombia
// (UCJfKMFp7dtO8mpHT56X0kJQ, /streams tab and RSS, 2026-09-26), from CW-26 in
// open-issues.md, and from the Cámara and Concejo channels as already stored in `videos`.
// Double spaces are theirs, not typos.
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');

const FILE = 'wf-ingest-video.json';
const wf = JSON.parse(fs.readFileSync(path.join(WF, FILE), 'utf8'));
// Node names are not unique across workflow files; everything here is looked up in FILE.
const node = name => {
  const found = wf.nodes.find(n => n.name === name);
  if (!found) throw new Error(`${FILE}: no node named ${name}`);
  return found;
};

let fails = 0;
const check = (label, cond, detail) => {
  if (!cond) { fails++; console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
};

const BODY = {
  camara: '2e3f84bb-5dcc-47fa-af76-e90ad9e96ef1',
  senado: '4b8ea427-3af9-4989-8ae5-36e688871955',
  asamblea: '74f1b0dc-d3f6-47eb-8617-5f957c63d45d',
  concejo: '60f1f280-0d6e-4bd8-bc82-5098c27c65ad',
};
const NAME = Object.fromEntries(Object.entries(BODY).map(([k, v]) => [v, k]));
const CONGRESO = 'UCJfKMFp7dtO8mpHT56X0kJQ';
const CAMARA_CH = 'UC-camara-own-channel';
const CONCEJO_CH = 'UC-concejo-own-channel';

// ---- Configurar feeds ------------------------------------------------------------------
const runFeeds = env => {
  const code = node('Configurar feeds').parameters.jsCode;
  return new Function('$env', code)(env)[0].json.feeds;
};

console.log('Configurar feeds');
{
  const feeds = runFeeds({});
  check('nothing configured -> no feeds', feeds.length === 0, JSON.stringify(feeds));
}
{
  const feeds = runFeeds({ YOUTUBE_CHANNEL_CONGRESO: CONGRESO, YOUTUBE_CHANNEL_ASAMBLEA_BOLIVAR: '  ' });
  check('shared channel alone -> one feed; blank Asamblea skipped', feeds.length === 1, feeds.length);
  check('shared channel has no fallback body', feeds[0].fallback_body_id === null);
  check('shared channel can attribute to Senado and Cámara',
        feeds[0].title_bodies.map(b => b.body_id).sort().join() === [BODY.senado, BODY.camara].sort().join());
}
{
  const feeds = runFeeds({ YOUTUBE_CHANNEL_CONGRESO: CONGRESO, YOUTUBE_CHANNEL_CAMARA: CAMARA_CH,
                           YOUTUBE_CHANNEL_CONCEJO_CARTAGENA: CONCEJO_CH });
  check('shared + two own channels -> three feeds', feeds.length === 3, feeds.length);
  const camara = feeds.find(f => f.channel_id === CAMARA_CH);
  const concejo = feeds.find(f => f.channel_id === CONCEJO_CH);
  check('Cámara channel falls back to Cámara', camara.fallback_body_id === BODY.camara);
  check('Concejo channel falls back to Concejo', concejo.fallback_body_id === BODY.concejo);
  check('local channel never attributes by title', concejo.title_bodies.length === 0);
}
{
  // The deployment as measured: YOUTUBE_CHANNEL_SENADO holds Canal Congreso.
  const feeds = runFeeds({ YOUTUBE_CHANNEL_CONGRESO: CONGRESO, YOUTUBE_CHANNEL_SENADO: ` ${CONGRESO} ` });
  check('same channel under two variables -> one feed', feeds.length === 1, feeds.length);
  check('merged channel is treated as shared (no fallback)', feeds[0].fallback_body_id === null);
}
{
  const feeds = runFeeds({ YOUTUBE_CHANNEL_SENADO: CONGRESO });
  check('Canal Congreso under SENADO only -> Senado fallback, titles still attribute',
        feeds[0].fallback_body_id === BODY.senado && feeds[0].title_bodies.length === 2);
}

// ---- Interpretar entradas RSS ----------------------------------------------------------
const xmlEscape = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rss = titles => `<?xml version="1.0"?><feed><title>Canal</title>${titles.map((t, i) =>
  `<entry><id>yt:video:v${i}</id><yt:videoId>v${i}</yt:videoId><title>${xmlEscape(t)}</title>` +
  `<published>2026-09-${String(10 + (i % 15)).padStart(2, '0')}T15:00:00+00:00</published></entry>`).join('')}</feed>`;

// feedsWithTitles: [[feed, [titles]], ...] -> the node's output items
const runParse = feedsWithTitles => {
  const code = node('Interpretar entradas RSS').parameters.jsCode;
  const items = feedsWithTitles.map(([, titles]) => ({ json: { rss: rss(titles) } }));
  const $input = { all: () => items };
  const $ = name => {
    if (name !== 'Separar feeds') throw new Error(`unexpected node reference ${name}`);
    return { itemMatching: i => ({ json: { feed: feedsWithTitles[i][0] } }) };
  };
  return new Function('$input', '$', code)($input, $);
};

const feeds = runFeeds({ YOUTUBE_CHANNEL_CONGRESO: CONGRESO, YOUTUBE_CHANNEL_CAMARA: CAMARA_CH,
                         YOUTUBE_CHANNEL_CONCEJO_CARTAGENA: CONCEJO_CH });
const shared = feeds.find(f => f.channel_id === CONGRESO);
const camaraFeed = feeds.find(f => f.channel_id === CAMARA_CH);
const concejoFeed = feeds.find(f => f.channel_id === CONCEJO_CH);

// Accepted videos by title, for one feed.
const attribute = (feed, titles) => {
  const out = runParse([[feed, titles]]);
  return Object.fromEntries(out.map(i => [i.json.title, i.json]));
};

console.log('\nTitle -> body, shared channel (Canal Congreso)');
const SHARED_CASES = [
  ['PLENARIA DEL SENADO DE LA REPÚBLICA - 16 DE SEPTIEMBRE DE 2026', 'senado', 'title'],
  ['PLENARIA DE LA CÁMARA DE REPRESENTANTES - 16 DE SEPTIEMBRE DE 2026', 'camara', 'title'],
  ['COMISIÓN PRIMERA DE LA CÁMARA DE REPRESENTANTES - 16 de Septiembre de 2026', 'camara', 'title'],
  ['PLENARIA  DEL SENADO DE LA REPÚBLICA - 23 DE SEPTIEMBRE DE 2026', 'senado', 'title'],
  ['COMISIÓN SÉPTIMA  SENADO DE LA REPÚBLICA   - 24 de Septiembre de  2026', 'senado', 'title'],
  ['COMISIÓN PRIMERA DE CÁMARA   - AUDIENCIA PÚBLICA PROYECTO DE LEY 029  -  24 de Septiembre de  2026', 'camara', 'title'],
  ['COMISIÓN SEXTA DE SENADO - Septiembre 08 de 2026.', 'senado', 'title'],
  // Unaccented, lower-case and pre-decomposed (NFD) spellings of the same thing.
  ['PLENARIA DE LA CAMARA DE REPRESENTANTES - 16 DE SEPTIEMBRE DE 2026', 'camara', 'title'],
  ['Plenaria de la cámara de representantes - 16 de septiembre de 2026', 'camara', 'title'],
  ['PLENARIA DE LA CÁMARA - 16 DE SEPTIEMBRE DE 2026', 'camara', 'title'],
  ['Comisión primera del senado - 16 de septiembre', 'senado', 'title'],
  // Joint session: both named; filed once, under the first national body, and marked.
  ['COMISIONES ECONÓMICAS CONJUNTAS  SENADO Y CÁMARA DE REPRESENTANTES   23 de Septiembre de  2026', 'senado', 'joint'],
];
const sharedOut = attribute(shared, SHARED_CASES.map(c => c[0]));
for (const [title, body, how] of SHARED_CASES) {
  const got = sharedOut[title];
  check(`${title.slice(0, 60)} -> ${body} (${how})`, got && got.body_id === BODY[body] && got.metadata.attribution === how,
        got ? `${NAME[got.body_id]} ${got.metadata.attribution}` : 'dropped');
}
const joint = sharedOut[SHARED_CASES.at(-1)[0]];
check('joint session records both bodies', joint.metadata.joint_body_ids.slice().sort().join() === [BODY.senado, BODY.camara].sort().join());
check('attribution records the channel', joint.metadata.channel_id === CONGRESO);

// A shared-channel title that names no body is not filed under either.
for (const title of ['COMISIÓN ORDENAMIENTO TERRITORIAL   - 23 de Septiembre de  2026',
                     'Entrevista con el senador Pérez - Plenaria',   // SENADOR is not SENADO
                     'AUDIENCIA PÚBLICA PRESUPUESTO GENERAL DE LA NACIÓN 2027 - H.R. JUAN LORETO GÓMEZ 17 DE SEPT DE 2026']) {
  check(`shared, no body named -> not filed: ${title.slice(0, 50)}`, !attribute(shared, [title])[title]);
}

console.log('\nTitle -> body, single-body channels');
{
  const out = attribute(camaraFeed, [
    'Comisiones Económicas Conjuntas: Monto Presupuesto Gral. de la Nación 2027 - 14/09/2026',
    'Plenaria Cámara de Representantes: Moción de Censura MinVivienda  - 15/09/2026',
    'COMISIONES ECONÓMICAS CONJUNTAS  SENADO Y CÁMARA DE REPRESENTANTES  14 de Septiembre de  2026',
  ]);
  const [a, b, c] = Object.values(out);
  check('Cámara channel, no body named -> Cámara (channel fallback)', a.body_id === BODY.camara && a.metadata.attribution === 'channel');
  check('Cámara channel, Cámara named -> Cámara (title)', b.body_id === BODY.camara && b.metadata.attribution === 'title');
  check('Cámara channel, joint title -> the channel\'s own body', c.body_id === BODY.camara && c.metadata.attribution === 'joint');
}
{
  const out = attribute(concejoFeed, [
    'Sesión Plenaria del Concejo Distrital de Cartagena - Agosto 30 de 2026.',
    'Sesión Plenaria del Concejo: invitada la Cámara de Comercio de Cartagena',
  ]);
  const vals = Object.values(out);
  check('Concejo channel -> Concejo', vals.length === 2 && vals.every(v => v.body_id === BODY.concejo),
        vals.map(v => NAME[v.body_id]).join());
}

console.log('\nRSS handling');
{
  const out = runParse([[shared, ['Audiencia "Minería criminal" & PLENARIA DEL SENADO']], [camaraFeed, ['Plenaria Cámara 1']]]);
  check('entities decoded', out[0].json.title === 'Audiencia "Minería criminal" & PLENARIA DEL SENADO', out[0].json.title);
  check('paired back to its own feed', out[0].pairedItem.item === 0 && out[1].pairedItem.item === 1);
  check('watch URL built from the video id', out[1].json.source_url === 'https://www.youtube.com/watch?v=v0');
}

// ---- wiring ----------------------------------------------------------------------------
console.log('\nWiring');
{
  const insert = node('Insertar videos nuevos').parameters;
  check('insert writes metadata', /metadata\) VALUES/.test(insert.query) && /\$7::jsonb/.test(insert.query));
  check('insert re-files a video whose body changed, and only then',
        /DO UPDATE SET body_id = EXCLUDED\.body_id/.test(insert.query) &&
        /WHERE videos\.body_id IS DISTINCT FROM EXCLUDED\.body_id/.test(insert.query));
  check('insert binds seven parameters', /JSON\.stringify\(\$json\.metadata/.test(insert.options.queryReplacement));
}

console.log(fails ? `\n${fails} failing` : '\nall passing');
process.exit(fails ? 1 : 0);
