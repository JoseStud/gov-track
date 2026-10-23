// wf-ingest-video discovery: feed config and title -> body attribution (CW-26), and the
// per-feed cursor record with its zero-result alarm (CW-27, CW-29), and the relevance
// filter at discovery (CW-28), checked against fixtures/video-titles.txt. Also the guard
// on the transcription claim (CW-44).
//
// Runs the shipped `jsCode` of `Configurar feeds` and `Interpretar entradas` against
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

// ---- Interpretar entradas ---------------------------------------------------------------
// What the extractor's /channel-videos answers: entries in listing order, each with the
// RSS time when the feed still holds it. Here every entry has one, as RSS used to give.
const answer = titles => ({ channel_id: 'UC', listing_ok: true, rss_ok: true, errors: {},
  entries: titles.map((t, i) => ({ id: `v${i}`, title: t, duration: 3600,
    published_at: `2026-09-${String(10 + (i % 15)).padStart(2, '0')}T15:00:00+00:00` })) });
// The parser reads the clock for its age limit; pin it so the outcome does not depend on
// the day this runs.
const NOW = Date.parse('2026-09-26T12:00:00Z');

// feedsWithTitles: [[feed, [titles] | answer], ...] -> the node's output items
const runParse = (feedsWithTitles, env = {}, now = NOW) => {
  const code = node('Interpretar entradas').parameters.jsCode;
  const items = feedsWithTitles.map(([, titles]) => ({ json: Array.isArray(titles) ? answer(titles) : titles }));
  const $input = { all: () => items };
  const $ = name => {
    if (name !== 'Separar feeds') throw new Error(`unexpected node reference ${name}`);
    return { itemMatching: i => ({ json: { feed: feedsWithTitles[i][0] } }) };
  };
  return new Function('$input', '$', '$now', '$env', code)($input, $, { toMillis: () => now }, env);
};

const feeds = runFeeds({ YOUTUBE_CHANNEL_CONGRESO: CONGRESO, YOUTUBE_CHANNEL_CAMARA: CAMARA_CH,
                         YOUTUBE_CHANNEL_CONCEJO_CARTAGENA: CONCEJO_CH });
const shared = feeds.find(f => f.channel_id === CONGRESO);
const camaraFeed = feeds.find(f => f.channel_id === CAMARA_CH);
const concejoFeed = feeds.find(f => f.channel_id === CONCEJO_CH);

// Accepted videos by title, for one feed.
const attribute = (feed, titles) => {
  const out = runParse([[feed, titles]]);
  return Object.fromEntries(out[0].json.videos.map(v => [v.title, v]));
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
  // "Conjuntas" names both chambers by definition: joint, under the channel's own body.
  check('Cámara channel, joint commission -> Cámara (joint)', a.body_id === BODY.camara && a.metadata.attribution === 'joint');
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

console.log('\nChannel listing and the per-feed record (CW-27)');
{
  const out = runParse([[shared, ['Audiencia "Minería criminal" & PLENARIA DEL SENADO', 'COMISIÓN ORDENAMIENTO TERRITORIAL   - 23 de Septiembre de  2026']],
                        [camaraFeed, ['Plenaria Cámara 1']]]);
  check('one item per feed, not per video', out.length === 2, out.length);
  const [a, b] = out.map(o => o.json);
  check('titles pass through as plain text', a.videos[0].title === 'Audiencia "Minería criminal" & PLENARIA DEL SENADO', a.videos[0].title);
  check('paired back to its own feed', out[0].pairedItem.item === 0 && out[1].pairedItem.item === 1);
  check('watch URL built from the video id', b.videos[0].source_url === 'https://www.youtube.com/watch?v=v0');
  check('cursor source is youtube:<channel>', a.source === `youtube:${CONGRESO}` && b.source === `youtube:${CAMARA_CH}`);
  check('shared channel keeps a cursor per chamber', a.cursors.map(c => c.body_id).sort().join() === [BODY.senado, BODY.camara].sort().join());
  check('own channel keeps a cursor for its own body only', b.cursors.length === 1 && b.cursors[0].body_id === BODY.camara);
  const senadoCursor = a.cursors.find(c => c.body_id === BODY.senado);
  const camaraCursor = a.cursors.find(c => c.body_id === BODY.camara);
  check('cursor advances to the newest video of that body', senadoCursor.last_seen_at === a.videos[0].published_at, senadoCursor.last_seen_at);
  check('a body with no video this run leaves its cursor alone', camaraCursor.last_seen_at === null);
  check('the unattributed item is recorded, not dropped silently',
        a.rejected.length === 1 && a.rejected[0].reason === 'unattributed' && a.rejected[0].external_id === 'v1');
  check('run summary counts entries, accepted and rejections',
        a.run.entries === 2 && a.run.accepted === 1 && a.run.rejected.unattributed === 1, JSON.stringify(a.run));
  check('run summary carries the feed window', a.run.feed_newest_at === '2026-09-11T15:00:00+00:00' && a.run.feed_oldest_at === '2026-09-10T15:00:00+00:00',
        `${a.run.feed_oldest_at} .. ${a.run.feed_newest_at}`);
  check('shared channel run has no body; own channel run has its body', a.run_body_id === null && b.run_body_id === BODY.camara);
  check('a feed with entries is not a zero result', a.zero_results === false && b.zero_results === false);
}
{
  // CW-29: the Asamblea de Bolívar channel, measured: no uploads at all.
  const bolivar = runFeeds({ YOUTUBE_CHANNEL_ASAMBLEA_BOLIVAR: 'UCX3zzBbab5HVCRXhLO1fzQg' })[0];
  const [out] = runParse([[bolivar, []]]);
  check('empty feed still yields its record', Boolean(out));
  check('empty feed raises the zero-result alarm', out.json.zero_results === true);
  check('empty feed still names its cursor row', out.json.cursors.length === 1 && out.json.cursors[0].body_id === BODY.asamblea);
}
{
  // A feed that only returned rejected items is working, not silent.
  const [out] = runParse([[shared, ['FORO VÍA AL LLANO - UNA CONEXIÓN ESTRATÉGICA PARA COLOMBIA - 16 DE SEPTIEMBRE DE 2026']]]);
  check('all-rejected feed is not a zero result', out.json.zero_results === false && out.json.videos.length === 0);
}

console.log('\nListing beyond RSS (audit 2026-10-02)');
{
  // Real entries from /channel-videos on 2026-10-02: Canal Congreso with an RSS time, the
  // Cámara's channel (RSS 404/500, so no times), and a title with no date at all.
  const listed = { channel_id: 'UC', listing_ok: true, rss_ok: false, errors: { rss: 'RSS returned 500' }, entries: [
    { id: 'aPTCTJc73Qw', title: 'PLENARIA  DEL SENADO DE LA REPÚBLICA - 30 DE SEPTIEMBRE DE 2026', published_at: '2026-10-01T12:18:00+00:00' },
    { id: 'QrnlYT-RMVI', title: 'Plenaria Cámara de Representantes: Proyectos de Ley  - 30/09/2026', published_at: null },
    { id: 'rYWVYn8AjrM', title: 'COMISIÓN PRIMERA DE CÁMARA - 01 OCTUBRE DE 2026', published_at: null },
    { id: '1UhFX-zUWQo', title: 'OCT 01 2026 - SESIÓN DIÁLOGOS LEGISLATIVOS DEL SENADO', published_at: null },
    { id: 'nodate0001', title: 'Sesión Plenaria del Senado - Instalación', published_at: null },
    { id: 'future0001', title: 'PLENARIA DEL SENADO - 30 DE OCTUBRE DE 2026', published_at: null },
    { id: 'old0000001', title: 'Plenaria Cámara de Representantes: Proyectos de Ley  - 26/08/2026', published_at: null },
    { id: 'oldrss0001', title: 'PLENARIA DEL SENADO - 20 DE AGOSTO DE 2026', published_at: '2026-08-21T03:00:00+00:00' },
    { id: 'abbrmonth1', title: 'Instalación del 2do período de Sesiones ordinarias del Senado-Jun 1 de 2026', published_at: null },
    { id: 'programme1', title: '#NCR Emisión Jueves 1 de octubre del 2026', published_at: null },
  ] };
  const [out] = runParse([[shared, listed]], {}, Date.parse('2026-10-02T06:00:00Z'));
  const by = Object.fromEntries(out.json.videos.map(v => [v.external_id, v]));
  check('RSS time is used when the feed has one', by.aPTCTJc73Qw.published_at === '2026-10-01T12:18:00+00:00' &&
        by.aPTCTJc73Qw.metadata.published_at_source === 'rss');
  check('otherwise the date the title names (dd/mm/yyyy)', by['QrnlYT-RMVI'].published_at === '2026-09-30T12:00:00-05:00' &&
        by['QrnlYT-RMVI'].metadata.published_at_source === 'title', by['QrnlYT-RMVI'].published_at);
  check('otherwise the date the title names (dd MONTH yyyy without "de")', by.rYWVYn8AjrM.published_at === '2026-10-01T12:00:00-05:00', by.rYWVYn8AjrM.published_at);
  check('otherwise the date the title names (OCT 01 2026)', by['1UhFX-zUWQo'].published_at === '2026-10-01T12:00:00-05:00', by['1UhFX-zUWQo'].published_at);
  check('no date at all: NULL, which the save turns into first-seen time',
        by.nodate0001.published_at === null && by.nodate0001.metadata.published_at_source === 'discovered');
  check('a title dated in the future is not taken as a publication time',
        by.future0001 && by.future0001.published_at === null && by.future0001.metadata.published_at_source === 'discovered');
  const reasons = Object.fromEntries(out.json.rejected.map(r => [r.external_id, r.reason]));
  check('older than YOUTUBE_MAX_AGE_DAYS (30) by its title -> too_old', reasons.old0000001 === 'too_old', reasons.old0000001);
  check('older than the limit by its RSS time -> too_old', reasons.oldrss0001 === 'too_old', reasons.oldrss0001);
  check('abbreviated month glued to the title ("…Cartagena-Jun 1 de 2026") is still a date', reasons.abbrmonth1 === 'too_old', reasons.abbrmonth1);
  check('programmes are still rejected as programmes', reasons.programme1 === 'programme');
  check('every listed id is recorded for the next run\'s gap check', out.json.run.listed_ids.length === listed.entries.length &&
        out.json.run.listed_ids[0] === 'aPTCTJc73Qw');
  check('a broken RSS feed is recorded, not fatal', out.json.run.rss_ok === false && out.json.run.listing_ok === true &&
        out.json.run.errors.rss === 'RSS returned 500' && out.json.zero_results === false);
  const [wide] = runParse([[shared, listed]], { YOUTUBE_MAX_AGE_DAYS: '60' }, Date.parse('2026-10-02T06:00:00Z'));
  check('YOUTUBE_MAX_AGE_DAYS widens the window', wide.json.videos.some(v => v.external_id === 'old0000001'));
  const [empty] = runParse([[shared, { entries: [], listing_ok: true, rss_ok: true, errors: {} }]]);
  check('an empty listing is the zero-result alarm', empty.json.zero_results === true && empty.json.run.listed_ids.length === 0);
}
{
  const list = node('Listar videos del canal').parameters;
  check('listing goes through the extractor, with its key', list.method === 'POST' && /\/channel-videos'/.test(list.url) &&
        list.headerParameters.parameters.some(h => h.name === 'x-api-key'));
  const body = env => JSON.parse(new Function('$json', '$env', `return (${list.body.slice(3, -2)});`)({ feed: { channel_id: CONGRESO } }, env));
  check('asks for 100 entries by default, YOUTUBE_LIST_LIMIT overrides',
        body({}).limit === 100 && body({ YOUTUBE_LIST_LIMIT: '250' }).limit === 250 && body({}).channel_id === CONGRESO);
}

// ---- relevance filter (CW-28) ---------------------------------------------------------
console.log('\nRelevance filter against real titles (fixtures/video-titles.txt)');
const FEED_FOR = { CONGRESO: shared, SENADO_DB: shared, CAMARA: camaraFeed, CONCEJO_CARTAGENA: concejoFeed };
const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'video-titles.txt'), 'utf8')
  .split('\n').filter(l => l && !l.startsWith('#'))
  .map(l => { const [channel, id, expected, ...title] = l.split('|'); return { channel, id, expected, title: title.join('|') }; });
// Outcome for a list of titles on one feed: body name (+joint) or -reason, by title.
const outcomes = (feed, titles) => {
  const [out] = runParse([[feed, titles]]);
  const byId = {};
  for (const v of out.json.videos) byId[v.external_id] = `${NAME[v.body_id]}${v.metadata.attribution === 'joint' ? '+joint' : ''}`;
  for (const r of out.json.rejected) byId[r.external_id] = `-${r.reason}`;
  return titles.map((t, i) => byId[`v${i}`]);
};
const buckets = {};
for (const channel of Object.keys(FEED_FOR)) {
  const rows = fixture.filter(r => r.channel === channel);
  const got = outcomes(FEED_FOR[channel], rows.map(r => r.title));
  let wrong = 0;
  rows.forEach((r, i) => {
    if (got[i] !== r.expected) { wrong++; check(`${channel} ${r.id} ${r.title.slice(0, 50)}`, false, `expected ${r.expected}, got ${got[i]}`); }
    if (channel === 'CONGRESO') buckets[got[i]] = (buckets[got[i]] || 0) + 1;
  });
  check(`${channel}: all ${rows.length} titles give the expected outcome`, wrong === 0, `${wrong} differ`);
}
console.log(`       Canal Congreso /streams buckets: ${JSON.stringify(buckets)}`);
check('Canal Congreso: exactly one live signal', buckets['-live'] === 1);
// These 20 are machine-translated titles of Spanish sessions (yt-dlp without lang=es),
// not dubs; the listing now asks for Spanish. An English title is still not filed.
check('Canal Congreso: every machine-translated title rejected (20 of the 60)', buckets['-english'] === 20, buckets['-english']);
check('Canal Congreso: no English title is ingested',
      fixture.filter(r => r.channel === 'CONGRESO' && /\b(COMMISSION|COMMITTEES|PLENARY|SENATE)\b/.test(r.title)).every(r => r.expected === '-english'));

console.log('\nRelevance filter, spelling variants');
const VARIANTS = [
  // [title, feed, expected]
  ['CANAL CONGRESO COLOMBIA SEÑAL EN VIVO', shared, '-live'],
  ['CANAL CONGRESO COLOMBIA SENAL EN VIVO', shared, '-live'],
  ['Canal Congreso Colombia señal en vivo', shared, '-live'],
  ['CANAL CONGRESO COLOMBIA SEÑAL EN VIVO', shared, '-live'],        // decomposed Ñ
  ['CANAL CONGRESO COLOMBIA SEÑAL  EN  VIVO', shared, '-live'],            // doubled spaces
  ['SENATE PEACE COMMISSION - September 08, 2026.', shared, '-english'],
  ['HOUSE OF REPRESENTATIVES PLENARY SESSION - SEPTEMBER 15, 2026', shared, '-english'],
  ['Before the Plenary Session - September 23, 2026', shared, '-english'],
  ['SESION PLENARIA DEL SENADO - 23 DE SEPTIEMBRE', shared, 'senado'],     // unaccented
  // Sessions of both chambers that name neither (2026-10-02 listings): filed as joint.
  ['CONGRESO PLENO ELECCIÓN CONTRALOR (A) GENERAL DE LA REPÚBLICA  12 de Agosto de 2026', shared, 'senado+joint'],
  ['CONGRESO PLENO ELECCIÓN MAGISTRADOS CONSEJO NACIONAL ELECTORAL  25 de Agosto de 2026', shared, 'senado+joint'],
  ['CONGRESO PLENO - 7 AGOSTO', shared, 'senado+joint'],
  ['Congreso Pleno: Elección Magistrados Consejo Nal. Electoral - 25/08/2026', camaraFeed, 'camara+joint'],
  ['COMISIONES PRIMERAS CONJUNTAS -- Junio 02  de 2026.', shared, 'senado+joint'],
  ['COMISION ACCIDENTAL BICAMERAL DAMNIFICADOS POR EL TERREMOTO 15 de Septiembre de 2026', shared, 'senado+joint'],
  // The Concejo channel carries no national body; "conjuntas" there changes nothing.
  ['Sesiones conjuntas de las comisiones del Concejo de Cartagena', concejoFeed, 'concejo'],
  // Still not sessions, and still nameless.
  ['TRANSMISIÓN 20 DE JULIO 2026 - INSTALACIÓN CONGRESO DE LA REPÚBLICA 2026 - 2030', shared, '-not_session'],
  ['AUDIENCIA PÚBLICA  SIERRA NEVADA DE SANTA MARTA - 01 OCTUBRE DE 2026', shared, '-unattributed'],
  ['Sesión plenaria del Senado - 23 de septiembre', shared, 'senado'],
  ['COMISION PRIMERA DE CAMARA - 24 de Septiembre', shared, 'camara'],
  ['Comisión primera de Cámara - 24 de septiembre', shared, 'camara'],  // NFD accents
  ['Audiencia pública Comisión Quinta del Senado', shared, 'senado'],
  ['ANTES DE LA PLENARIA - Septiembre  23 de 2026', shared, '-programme'],
  ['Comisiones al día I Intensos debates de control político', shared, '-programme'],
  ['Noticiero del senado I JEP en la mira: proponen recorte y desmonte', shared, '-programme'],
  ['FL 25 de sept I PL Seguimiento preventivo', shared, '-programme'],
  // A session whose title merely contains a programme word is not a programme.
  ['PLENARIA DEL SENADO - EN LA MESA EL PRESUPUESTO 2027', shared, 'senado'],
  ['Sesión Plenaria del Concejo Distrital de Cartagena - Agosto 30 de 2026.', concejoFeed, 'concejo'],
  ['Clausura de Sesiones extraordinarias del Concejo Distrital de Cartagena', concejoFeed, 'concejo'],
  ['LUCES, CÁMARA Y REGIÓN Temporada 1 - Capitulo 11', camaraFeed, '-not_session'],
];
for (const [title, feed, expected] of VARIANTS) {
  const [got] = outcomes(feed, [title]);
  check(`${title.slice(0, 58)} -> ${expected}`, got === expected, got);
}
{
  const [out] = runParse([[shared, ['CANAL CONGRESO COLOMBIA SEÑAL EN VIVO', 'SEVENTH COMMISSION SENATE OF THE REPUBLIC - September 23, 2026',
                                    'FORO VÍA AL LLANO', 'COMISIÓN ORDENAMIENTO TERRITORIAL', 'PLENARIA DEL SENADO']]]);
  check('each rejection keeps its id, title and reason',
        out.json.rejected.map(r => `${r.external_id}:${r.reason}`).join() === 'v0:live,v1:english,v2:not_session,v3:unattributed');
  check('rejection counts go into the run summary (source_cursors.metadata / ingestion_runs)',
        JSON.stringify(out.json.run.rejected) === JSON.stringify({ live: 1, english: 1, not_session: 1, unattributed: 1 }), JSON.stringify(out.json.run.rejected));
}

// ---- wiring ----------------------------------------------------------------------------
console.log('\nWiring');
{
  const conns = wf.connections;
  const targets = (from, output = 0) => (conns[from]?.main?.[output] || []).map(c => c.node);
  check('listing success -> parser', targets('Listar videos del canal').join() === 'Interpretar entradas');
  check('listing failure -> Registrar fallo de feed (one dead channel no longer ends the run)',
        node('Listar videos del canal').onError === 'continueErrorOutput' &&
        targets('Listar videos del canal', 1).join() === 'Registrar fallo de feed');
  check('parser -> Guardar videos y cursor', targets('Interpretar entradas').join() === 'Guardar videos y cursor');
  check('n8n no longer reads YouTube RSS itself', !JSON.stringify(wf).includes('feeds/videos.xml'));
  check('save failure -> Registrar fallo de feed', node('Guardar videos y cursor').onError === 'continueErrorOutput' &&
        targets('Guardar videos y cursor', 1).join() === 'Registrar fallo de feed');
  check('the old per-video insert node is gone', !wf.nodes.some(n => n.name === 'Insertar videos nuevos'));
  for (const [from, list] of Object.entries(conns)) {
    check(`connection source exists: ${from}`, wf.nodes.some(n => n.name === from));
    for (const out of list.main) for (const c of out) check(`connection target exists: ${from} -> ${c.node}`, wf.nodes.some(n => n.name === c.node));
  }

  const save = node('Guardar videos y cursor').parameters;
  check('save writes metadata', /INSERT INTO videos \(body_id, platform, external_id, title, source_url, published_at, metadata\)/.test(save.query));
  check('save re-files a video whose body changed, and only then',
        /DO UPDATE SET body_id = EXCLUDED\.body_id/.test(save.query) &&
        /WHERE videos\.body_id IS DISTINCT FROM EXCLUDED\.body_id/.test(save.query));
  check('save upserts source_cursors on its primary key', /INSERT INTO source_cursors[\s\S]*ON CONFLICT \(body_id, source\) DO UPDATE/.test(save.query));
  check('zero result keeps last_success_at and sets last_error',
        /last_success_at = CASE WHEN \$4::boolean THEN sc\.last_success_at ELSE now\(\) END/.test(save.query) &&
        /no devolvió entradas/.test(save.query));
  check('every run is written to ingestion_runs', /INSERT INTO ingestion_runs/.test(save.query));

  // The bound parameters, from a real parser item.
  const [item] = runParse([[shared, ['PLENARIA DEL SENADO DE LA REPÚBLICA - 16 DE SEPTIEMBRE DE 2026', 'COMISIÓN ORDENAMIENTO TERRITORIAL']]]);
  const params = new Function('$json', `return (${save.options.queryReplacement.slice(3, -2)});`)(item.json);
  check('save binds seven parameters', params.length === 7, params.length);
  check('$1 is the accepted videos as JSON', JSON.parse(params[0]).length === 1);
  check('$2 is the cursor source', params[1] === `youtube:${CONGRESO}`);
  check('$3 is the cursor rows as JSON', JSON.parse(params[2]).length === 2);
  check('$4 is the zero-result flag', params[3] === false);
  check('$6 is NULL for the shared channel', params[5] === null);
  check('$7 is the rejected items as JSON', JSON.parse(params[6])[0].reason === 'unattributed');

  const fail = node('Registrar fallo de feed').parameters;
  const bindFail = ($, json) => new Function('$', '$json', `return (${fail.options.queryReplacement.slice(3, -2)});`)($, json);
  const withFeed = bindFail(() => ({ item: { json: { feed: shared } } }), { error: { message: 'getaddrinfo ENOTFOUND www.youtube.com' } });
  check('feed failure marks every cursor row of that feed',
        JSON.parse(withFeed[0]).length === 2 && withFeed[1] === `youtube:${CONGRESO}` && /ENOTFOUND/.test(withFeed[2]));
  const lost = bindFail(() => { throw new Error('Paired item data unavailable'); }, { error: 'boom' });
  check('lost pairing (CW-38) degrades to NULL instead of throwing',
        lost[0] === '[]' && lost[1] === null && lost[2] === 'boom' && lost[3] === null, JSON.stringify(lost));
}

// ---- empty claim guard (CW-44) --------------------------------------------------------
console.log('\nEmpty claim guard (CW-44)');
{
  const guard = node('¿Video reclamado?');
  const cond = guard.parameters.conditions.conditions[0];
  check('guard is an IF testing a boolean true', guard.type === 'n8n-nodes-base.if' &&
        cond.operator.type === 'boolean' && cond.operator.operation === 'true');
  const evalGuard = json => new Function('$json', `return (${cond.leftValue.slice(3, -2)});`)(json);
  check('zero-row claim placeholder {success: true} stops here', evalGuard({ success: true }) === false);
  check('empty item stops here', evalGuard({}) === false);
  check('null / empty id stops here', evalGuard({ id: null }) === false && evalGuard({ id: '' }) === false);
  check('a claimed row passes', evalGuard({ id: 'be72cf8c-cc45-4d73-9be2-05e027993f76', source_url: 'https://www.youtube.com/watch?v=x' }) === true);

  const conns = wf.connections;
  const targets = (from, output = 0) => (conns[from]?.main?.[output] || []).map(c => c.node);
  check('claim -> guard, and nothing else', targets('Reclamar videos pendientes').join() === '¿Video reclamado?');
  check('guard true -> Obtener transcripción', targets('¿Video reclamado?', 0).join() === 'Obtener transcripción');
  check('guard false -> nowhere', targets('¿Video reclamado?', 1).length === 0);
  const into = name => Object.entries(conns).flatMap(([from, v]) => v.main.flatMap((out, o) => out.filter(c => c.node === name).map(() => `${from}#${o}`)));
  check('Obtener transcripción is fed only by the guard', into('Obtener transcripción').join() === '¿Video reclamado?#0', into('Obtener transcripción').join());
  check('failure handler still fed by both fallible steps',
        into('Registrar fallo').sort().join() === ['Guardar transcripción#1', 'Identificar sesión de video#1', 'Obtener transcripción#1',].join());

  // Every node is reachable from the trigger, and nothing dangles.
  const seen = new Set(['Cada hora · videos']);
  const queue = ['Cada hora · videos'];
  while (queue.length) for (const out of conns[queue.shift()]?.main || []) for (const c of out) if (!seen.has(c.node)) { seen.add(c.node); queue.push(c.node); }
  const unreachable = wf.nodes.map(n => n.name).filter(n => !seen.has(n));
  check('every node is reachable from the trigger', unreachable.length === 0, unreachable.join());
  check('node names are unique within the file', new Set(wf.nodes.map(n => n.name)).size === wf.nodes.length);
  check('node ids are unique within the file', new Set(wf.nodes.map(n => n.id)).size === wf.nodes.length);
}

// ---- transcript failures: YouTube versus the extractor (CW-49) --------------------------
console.log('\nTranscript failure routing (CW-49)');
{
  // Parameters: id, message, YouTube limited, lease token, extractor saturated.
  const fail = node('Registrar fallo').parameters;
  const claim = { id: 'be72cf8c-cc45-4d73-9be2-05e027993f76' };
  const bind = (prev, error) => new Function('$', '$json', '$prevNode', '$execution',
    `return (${fail.options.queryReplacement.slice(3, -2)});`)(() => ({ item: { json: claim } }), { error }, { name: prev }, { id: '4711' });
  const outcome = (prev, error) => { const p = bind(prev, error); return p[2] ? 'youtube' : p[4] ? 'saturated' : 'failure'; };
  const T = 'Obtener transcripción';
  check('extractor 429 (slots full) -> saturated, not the YouTube breaker',
        outcome(T, { httpCode: '429', message: '429 - {"detail":"Extractor is saturated (2/2 transcription jobs)"}' }) === 'saturated');
  check('yt-dlp HTTP Error 429, relayed as 422 -> youtube',
        outcome(T, { httpCode: '422', message: 'yt-dlp failed: ERROR: HTTP Error 429: Too Many Requests' }) === 'youtube');
  check('bot check, relayed as 422 -> youtube',
        outcome(T, { httpCode: '422', message: "yt-dlp failed: Sign in to confirm you're not a bot" }) === 'youtube');
  check('too long for Whisper (413) -> failure',
        outcome(T, { httpCode: '413', message: 'Audio is live or longer than 6000 s' }) === 'failure');
  // A plenary is in the feed from the moment it goes live and runs for hours; counting
  // those hours as attempts failed it for good before it ended.
  check('still live (409) -> handed back like saturation, not the YouTube breaker',
        outcome(T, { httpCode: '409', message: '409 - {"detail":"Video is live, scheduled or still processing; retry once it has finished"}' }) === 'saturated');
  check('409 from a later node -> failure',
        outcome('Guardar transcripción', { httpCode: '409', message: 'conflict' }) === 'failure');
  check('rate-limit wording from a later node -> failure',
        outcome('Guardar transcripción', { message: 'rate limit' }) === 'failure' &&
        outcome('Identificar sesión de video', { message: 'Too Many Requests' }) === 'failure');
  check('five parameters, lease token at index 3', bind(T, {}).length === 5 && bind(T, {})[3] === 'wf-ingest-video:4711');
  const q = fail.query;
  check('saturation refunds the attempt and never opens the breaker',
        /attempts = CASE WHEN \$3::boolean OR \$5::boolean THEN GREATEST/.test(q) &&
        /SELECT provider_rate_limited\('youtube', left\(\$2, 2000\)\) WHERE \$3::boolean;/.test(q));
  check('no comment names a parameter by number',
        q.split('\n').filter(l => l.trim().startsWith('--')).every(l => !/\$\d/.test(l)));
  // A first-item failure used to re-run every /transcript call in the batch, finished
  // Whisper jobs included (the CW-46 retry behaviour).
  check('Obtener transcripción does not use n8n retries', node(T).retryOnFail !== true);
}

console.log(fails ? `\n${fails} failing` : '\nall passing');
process.exit(fails ? 1 : 0);
