#!/usr/bin/env node
// Offline archive repair. Uses the exported discovery parser and its SQL writer.
const fs = require('node:fs');
const path = require('node:path');
const workflow = JSON.parse(fs.readFileSync(path.join(__dirname, '../n8n/workflows/wf-ingest-video.json'), 'utf8'));
const code = name => workflow.nodes.find(n => n.name === name).parameters.jsCode;
const configure = env => new Function('$env', code('Configurar feeds'))(env)[0].json.feeds;
function archivedPayload(row, feeds, now = Date.now()) {
  const feed = feeds.find(f => f.channel_id === row.metadata?.channel_id);
  if (!feed) return {reason: 'unknown_channel'};
  // Preserve known exact RSS evidence; title/discovery estimates are recalculated by
  // the same parser. The SQL writer prevents precision downgrades and legacy rewrites.
  const entry = {id: row.external_id, title: row.title,
    published_at: row.metadata.published_at_source === 'rss' ? row.published_at : null};
  const result = new Function('$input', '$', '$env', '$now', code('Interpretar entradas'))(
    {all: () => [{json: {entries: [entry]}}]}, () => ({itemMatching: () => ({json: {feed}})}),
    {YOUTUBE_MAX_AGE_DAYS: '1000000'}, {toMillis: () => now})[0].json;
  const payload = result.videos[0];
  if (!payload) return {reason: result.rejected[0]?.reason || 'unattributed'};
  return {payload, ambiguous_session: !payload.session_date || !payload.corporation};
}
async function recover(client, env, apply = false, report = console.log) {
  const feeds = configure(env);
  if (!feeds.length) throw new Error('Configure the same YOUTUBE_CHANNEL_* variables as ingestion.');
  // Keyset pagination bounds memory while allowing a transaction per record.
  let after = '00000000-0000-0000-0000-000000000000';
  const totals = {mode: apply ? 'apply' : 'preview', scanned: 0, changed: 0, skipped: 0, ambiguous: 0};
  for (;;) {
    const {rows} = await client.query("SELECT id, body_id, external_id, title, source_url, published_at, metadata, locked_at, locked_by FROM videos WHERE platform='youtube' AND id > $1 ORDER BY id LIMIT 200", [after]);
    if (!rows.length) break;
    for (const row of rows) {
      after = row.id; totals.scanned++;
      if (row.locked_at || row.locked_by) {
        totals.skipped++; report({id: row.id, reason: 'leased'}); continue;
      }
      const result = archivedPayload(row, feeds);
      if (!result.payload) {
        totals.skipped++; totals.ambiguous++; report({id: row.id, reason: result.reason}); continue;
      }
      if (result.ambiguous_session) totals.ambiguous++;
      await client.query('BEGIN');
      try {
        // Match ingestion's advisory-lock then row-lock order.
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('video-discovery:' || $1::text, 0))", [row.external_id]);
        // Check the entire stored evidence again after locking. Rediscovery or a
        // transcript finishing after the initial read makes this snapshot stale.
        const {rows: [current]} = await client.query('SELECT id FROM videos WHERE id=$1 FOR UPDATE', [row.id]);
        // pg renders dates/timestamps differently from to_jsonb: compare in Postgres.
        const {rows: [same]} = await client.query(`SELECT
          body_id=$2::uuid AND title IS NOT DISTINCT FROM $3::text
          AND source_url IS NOT DISTINCT FROM $4::text AND metadata=$5::jsonb
          AND published_at IS NOT DISTINCT FROM $6::timestamptz AS ok
          FROM videos WHERE id=$1`, [row.id, row.body_id, row.title, row.source_url, JSON.stringify(row.metadata), row.published_at]);
        if (!current || !same?.ok) {
          totals.skipped++; report({id: row.id, reason: 'changed_since_read'});
        } else {
          const {rows: [change]} = await client.query('SELECT * FROM refresh_video_discovery($1::jsonb, true)', [JSON.stringify(result.payload)]);
          if (change.skipped) totals.skipped++;
          if (change.body_changed || change.metadata_updated || change.session_changed) totals.changed++;
          if (change.skipped || change.body_changed || change.metadata_updated || change.session_changed || result.ambiguous_session)
            report({id: row.id, ...change, ambiguous_session: result.ambiguous_session});
        }
        await client.query(apply ? 'COMMIT' : 'ROLLBACK');
      } catch (error) { await client.query('ROLLBACK'); throw error; }
    }
  }
  report(totals);
  return totals;
}
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--apply')) {
    console.error('Usage: node --env-file=.env scripts/recover-video-metadata.js [--apply]'); process.exitCode = 1;
  } else {
    const {Client} = require('../web/node_modules/pg');
    const client = new Client({connectionString: process.env.DATABASE_URL});
    (async () => {
      if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required (archive writer connection).');
      try { await client.connect(); await recover(client, process.env, args.includes('--apply'), x => console.log(JSON.stringify(x))); }
      finally { await client.end(); }
    })().catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}
module.exports = {configure, archivedPayload, recover};
