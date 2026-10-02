// CW-03: a summary must record how much of its source it actually covered.
//
// `Crear fragmentos` stops at 16 overlapping 12,000-character chunks. That ceiling is
// deliberately unchanged; what this file checks is that exceeding it is no longer silent:
// `truncated`, `chars_total` and `chars_covered` are computed there and arrive intact in
// the `metadata` parameter of `Guardar resumen idempotente` -- on the cold path, on a
// partial resume, and on a full resume that skips the map stage and reads its partials
// back from summary_chunks.
//
// Nothing between those two nodes can be skipped over in a test, because two of the hops
// are SQL: `Guardar fragmento` and `Reunir fragmentos` rebuild the item from their own
// SELECT lists, so any field not selected there is dropped. The SELECTs are simulated
// here from their `$n::type AS alias` columns and the node's real queryReplacement.
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');
const wf = JSON.parse(fs.readFileSync(path.join(WF, 'wf-summarize.json'), 'utf8'));
const node = name => {
  const n = wf.nodes.find(x => x.name === name);
  if (!n) throw new Error(`wf-summarize has no node ${name}`);
  return n;
};

let fails = 0;
const check = (label, cond, detail) => {
  if (!cond) { fails++; console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
};

// ---- harness ---------------------------------------------------------------------------

const runCode = async (name, { input = [], json, refs = {} }) => {
  const $ = ref => {
    if (!(ref in refs)) throw new Error(`${name} read $('${ref}') which this test did not provide`);
    return { item: { json: refs[ref] } };
  };
  const $input = { all: () => input, first: () => input[0] };
  const fn = new Function('$input', '$json', '$', '$env',
    `return (async () => {\n${node(name).parameters.jsCode}\n})();`);
  return fn($input, json, $, {});
};

const params = (name, json) =>
  new Function('$json', '$env', '$execution', `return (${node(name).parameters.options.queryReplacement.slice(3, -2)});`)(json, {}, { id: '4711' });

const CAST = {
  int: v => (v === null || v === undefined ? null : Number(v)),
  boolean: v => (v === null || v === undefined ? null : Boolean(v)),
  text: v => (v === null || v === undefined ? null : String(v)),
  uuid: v => (v === null || v === undefined ? null : String(v)),
};
// The row a trailing `SELECT $1::text AS a, $2::int AS b, ...` would return.
const selectRow = (name, json, extra = {}) => {
  const stmts = node(name).parameters.query.replace(/--[^\n]*/g, '').split(';').map(s => s.trim()).filter(Boolean);
  const select = stmts[stmts.length - 1];
  const values = params(name, json);
  const row = {};
  for (const m of select.matchAll(/\$(\d+)::(\w+)\s+AS\s+(\w+)/g)) row[m[3]] = CAST[m[2]](values[Number(m[1]) - 1]);
  return { ...row, ...extra };
};

// A model answer in Anthropic shape; the parsers accept either.
const answer = obj => ({ content: [{ type: 'text', text: JSON.stringify(obj) }], stop_reason: 'end_turn',
                         usage: { input_tokens: 10, output_tokens: 5 } });
const PARTIAL = { tl_dr: 'p', temas: ['t'], decisiones: [], votaciones: [], proyectos_mencionados: [], citaciones: [], personas: [] };

// The whole path from checkpoint load to the save parameters, as n8n would route it.
async function pipeline(content, doneChunks) {
  const loaded = { subject_type: 'document', subject_id: '6f1c2c1e-0000-4000-8000-00000000c003',
                   input_sha256: 'abc', model: 'm', title: 'Acta 400 páginas', content, done_chunks: doneChunks };
  const chunks = await runCode('Crear fragmentos', { input: [{ json: loaded }] });
  const mapped = [];
  for (const c of chunks) {
    if (c.json.skip_map === true) { mapped.push(c); continue; }  // ¿Fragmento pendiente? false branch
    const parsed = await runCode('Validar resumen parcial', { json: answer(PARTIAL), refs: { 'Crear fragmentos': c.json } });
    mapped.push({ json: selectRow('Guardar fragmento', parsed.json) });
  }
  const grouped = await runCode('Agrupar fragmentos', { input: mapped });
  const gathered = selectRow('Reunir fragmentos', grouped[0].json,
    { partials: [PARTIAL], token_count: 15, chunk_count: chunks[0].json.chunk_total });
  const prepared = await runCode('Preparar guardado', { json: answer(PARTIAL), refs: { 'Reunir fragmentos': gathered } });
  const saveParams = params('Guardar resumen idempotente', prepared.json);
  return { chunks, grouped, saveParams, metadata: JSON.parse(saveParams[8]) };
}

// ---- the save statement takes metadata as its ninth parameter ----------------------------

{
  const q = node('Guardar resumen idempotente').parameters.query;
  const m = q.match(/INSERT INTO summaries \(([^)]*)\)\s*VALUES \(([^)]*)\)/);
  const cols = m[1].split(',').map(s => s.trim());
  const vals = m[2].split(',').map(s => s.trim());
  check('Guardar resumen: writes summaries.metadata', cols.includes('metadata'));
  check('Guardar resumen: metadata bound to $9::jsonb', vals[cols.indexOf('metadata')] === '$9::jsonb', vals[cols.indexOf('metadata')]);
}

// ---- coverage arithmetic and end-to-end carry -------------------------------------------

const STEP = 12000 - 600;
const CEILING = 15 * STEP + 12000;   // where chunk 16 ends: 183,000
const text = n => 'x'.repeat(n);

(async () => {
  const cases = [
    { label: 'short document', len: 5000, truncated: false, covered: 5000, total: 1 },
    { label: 'exactly at the ceiling', len: CEILING, truncated: false, covered: CEILING, total: 16 },
    { label: 'one character over', len: CEILING + 1, truncated: true, covered: CEILING, total: 16 },
    { label: '400-page acta (250k chars)', len: 250000, truncated: true, covered: CEILING, total: 16 },
  ];
  check('ceiling is 183,000, not the naive 192,000', CEILING === 183000, CEILING);

  for (const c of cases) {
    console.log(c.label);
    const expected = { truncated: c.truncated, chars_total: c.len, chars_covered: c.covered };
    const cold = await pipeline(text(c.len), []);
    check('chunk count unchanged', cold.chunks[0].json.chunk_total === c.total, cold.chunks[0].json.chunk_total);
    check('every chunk item carries coverage', cold.chunks.every(i =>
      i.json.truncated === c.truncated && i.json.chars_total === c.len && i.json.chars_covered === c.covered));
    check('cold run: metadata written', JSON.stringify(cold.metadata) === JSON.stringify(expected), JSON.stringify(cold.metadata));

    const all = Array.from({ length: c.total }, (_, i) => i + 1);
    const full = await pipeline(text(c.len), all);
    check('full resume: map stage skipped', full.chunks.length === 1 && full.chunks[0].json.skip_map === true);
    check('full resume: metadata written', JSON.stringify(full.metadata) === JSON.stringify(expected), JSON.stringify(full.metadata));

    if (c.total > 1) {
      const partial = await pipeline(text(c.len), all.slice(0, Math.ceil(c.total / 2)));
      check('partial resume: only pending chunks mapped', partial.chunks.length === c.total - Math.ceil(c.total / 2));
      check('partial resume: metadata written', JSON.stringify(partial.metadata) === JSON.stringify(expected), JSON.stringify(partial.metadata));
    }
  }

  // The covered prefix is what the chunks really contain, not an estimate.
  {
    const body = Array.from({ length: 250000 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');
    const out = await runCode('Crear fragmentos', { input: [{ json: { content: body, done_chunks: [] } }] });
    const last = out[out.length - 1].json;
    check('chars_covered = end of the last chunk', body.slice(0, last.chars_covered).endsWith(last.chunk) && last.chars_covered === 15 * STEP + last.chunk.length);
  }

  // Whitespace is trimmed before chunking; chars_total measures what was chunked.
  {
    const out = await runCode('Crear fragmentos', { input: [{ json: { content: `  \n${text(100)}\n  `, done_chunks: [] } }] });
    check('chars_total counts the trimmed text', out[0].json.chars_total === 100 && out[0].json.truncated === false);
  }

  // Missing upstream coverage records null, never a reassuring false.
  {
    const prepared = await runCode('Preparar guardado', { json: answer(PARTIAL),
      refs: { 'Reunir fragmentos': { subject_type: 'document', subject_id: 'x', input_sha256: 'a', model: 'm', title: 't', token_count: 0, chunk_count: 1 } } });
    const md = JSON.parse(params('Guardar resumen idempotente', prepared.json)[8]);
    check('unknown coverage -> nulls', md.truncated === null && md.chars_total === null && md.chars_covered === null, JSON.stringify(md));
  }

  console.log(fails ? `\n${fails} FAILURES` : '\nall coverage checks passed');
  process.exit(fails ? 1 : 0);
})().catch(err => { console.error(err); process.exit(1); });
