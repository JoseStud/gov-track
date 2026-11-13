const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {configure, archivedPayload} = require('../../scripts/recover-video-metadata');
const node = (file, name) => JSON.parse(fs.readFileSync(path.join(__dirname, '../workflows', file + '.json'))).nodes.find(n => n.name === name).parameters;
const normalize = (pages, cursor) => new Function('$', '$input', node('wf-ingest-wp', 'Normalizar lote').jsCode)(
  () => ({first: () => ({json: cursor})}), {all: () => pages.map(body => ({json: {body}}))})[0].json;
const cursor = {body_id: 'body', source: 'wp-media', last_seen_at: '2026-09-01T00:00:00Z', last_seen_id: 1};
const media = (id, date, excluded = true) => ({id, modified: date, source_url: `https://source/${id}.zip`, mime_type: excluded ? 'application/zip' : 'application/pdf'});
const pages = Array.from({length: 10}, (_, page) => Array.from({length: 100}, (_, offset) => media(2 + page * 100 + offset, new Date(Date.UTC(2026, 8, 2, 0, page, offset)).toISOString())));
const first = normalize(pages, cursor);
assert.equal(first.documents.length, 0);
assert.equal(first.last_seen_at, pages.at(-1).at(-1).modified);
const valid = media(2000, '2026-09-03T00:00:00Z', false);
// Simulate the source's modified_after window on the following capped request.
const next = normalize([[...pages.flat(), valid].filter(m => new Date(m.modified) > new Date(first.last_seen_at))], first);
assert.deepEqual(next.documents.map(d => d.source_id), ['2000']);
assert.equal(next.last_seen_at, valid.modified);
const mixed = normalize([[valid, media(2001, '2026-09-04T00:00:00Z')]], cursor);
assert.equal(mixed.documents.length, 1);
assert.equal(mixed.last_seen_at, '2026-09-04T00:00:00Z');
for (const batch of [[], [media(3, null)], [media(3, 'invalid')], [media(3, '2026-08-01T00:00:00Z', false)]]) {
  assert.equal(normalize([batch], {...cursor, reconcile: true}).last_seen_at, cursor.last_seen_at);
}
const placeholder = {...valid, id: 3000, modified: '2026-09-05T00:00:00Z', source_url: 'https://source/EN-PROCESO.pdf'};
assert.equal(normalize([[placeholder]], cursor).last_seen_at, placeholder.modified);
assert.equal(normalize([[placeholder]], cursor).documents.length, 0);

assert(node('wf-ingest-video', 'Interpretar entradas').jsCode.includes(fs.readFileSync(path.join(__dirname, '../code/session-identity.js'), 'utf8')));
const extract = node('wf-extract', 'Guardar extracción');
const summary = node('wf-summarize', 'Reclamar documento extraído');
const bind = (p, env) => new Function('$json', '$env', '$execution', `return (${p.options.queryReplacement.slice(3,-2)});`)({}, env, {id: 'test'});
for (const env of [
  {LLM_BASE_URL: 'http://mock', LLM_MODEL: ' A ', LLM_FALLBACK_MODELS: ' B, , C '},
  {ANTHROPIC_MODEL: ' A ', LLM_FALLBACK_MODELS: ' B, , C '},
  {LLM_BASE_URL: 'http://mock', LLM_MODEL: 'A'}, {},
]) assert.equal(bind(extract, env)[9], bind(summary, env)[0]);
assert.equal(bind(extract, {LLM_BASE_URL: 'mock', LLM_MODEL: ' A ', LLM_FALLBACK_MODELS: ' B, , C '})[9], 'A,B,C');

const feeds = configure({YOUTUBE_CHANNEL_CONGRESO: 'shared'});
const archived = (title, metadata = {}) => archivedPayload({external_id: 'archive', title,
  published_at: '2026-01-01T10:00:00Z', metadata: {channel_id: 'shared', ...metadata}}, feeds);
const joint = archived('CONGRESO PLENO - 20 DE JULIO DE 2026');
assert.equal(joint.payload.metadata.joint_body_ids.length, 2);
assert.equal(joint.payload.session_date, '2026-07-20');
assert.equal(joint.payload.corporation, 'congreso pleno');
const single = archived('Plenaria del Senado 24 de septiembre de 2026');
assert.equal(single.payload.metadata.joint_body_ids, undefined);
assert.equal(single.payload.session_date, '2026-09-24');
assert.equal(archived('Plenaria del Senado 24/09/2026 y 25/09/2026').ambiguous_session, true);
assert.equal(archived('Plenaria sin cuerpo 24/09/2026').reason, 'unattributed');
assert.equal(archivedPayload({metadata: {channel_id: 'unknown'}}, feeds).reason, 'unknown_channel');
assert.equal(archived('Plenaria Senado', {published_at_source: 'rss'}).payload.published_at, '2026-01-01T10:00:00Z');
console.log('review recovery: capped excluded cursor, model parity, archived attribution and identities passed');
