// Run the four parser jsCode bodies straight out of the repo against both response
// shapes, plus the degenerate ones (truncation, wedged local engine).
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');


function parser(file, name) {
  const wf = JSON.parse(fs.readFileSync(path.join(WF, file), 'utf8'));
  const node = wf.nodes.find(n => n.name === name);
  if (!node) throw new Error(`no node ${name} in ${file}`);
  return node.parameters.jsCode;
}

// $('X').item.json -- whatever the parser reaches back for.
const BASE = { chunk_index: 1, chunk_total: 2, chunk_count: 2, title: 'T', token_count: 5,
               subject_type: 'document', subject_id: 'id' };
function run(js, $json) {
  const $ = () => ({ item: { json: BASE } });
  return new Function('$json', '$', `${js}`)($json, $);
}

const GOOD_JSON = JSON.stringify({ tl_dr: 'resumen', temas: ['a'], decisiones: [], votaciones: [],
  proyectos_mencionados: [], citaciones: [], personas: [], title: 'T', highlights: [] });

const anth = (text, stop = 'end_turn', usage = { input_tokens: 10, output_tokens: 20 }) =>
  ({ content: [{ text }], stop_reason: stop, usage });
const oai = (content, finish = 'stop', usage = { prompt_tokens: 10, completion_tokens: 20 }) =>
  ({ choices: [{ message: { content }, finish_reason: finish }], usage });

let fails = 0;
const t = (label, fn, expect) => {
  let got;
  try { got = { ok: fn() }; } catch (e) { got = { err: e.message }; }
  const pass = expect(got);
  if (!pass) { fails++; console.log(`  FAIL ${label}: ${JSON.stringify(got).slice(0, 180)}`); }
  else console.log(`  ok   ${label}`);
};
const ok = f => g => g.ok !== undefined && f(g.ok);
const threw = re => g => g.err !== undefined && re.test(g.err);

console.log('== wf-extract :: Aplicar clasificación');
{
  const js = parser('wf-extract.json', 'Aplicar clasificación');
  t('anthropic shape -> label', () => run(js, anth('agenda')), ok(r => r.json.doc_type === 'agenda'));
  t('openai shape -> label',    () => run(js, oai('agenda')),  ok(r => r.json.doc_type === 'agenda'));
  t('accented openai answer',   () => run(js, oai('resolución')), ok(r => r.json.doc_type === 'resolucion'));
  t('anthropic max_tokens',     () => run(js, anth('age', 'max_tokens')), threw(/truncado/));
  t('openai length',            () => run(js, oai('age', 'length')),      threw(/truncado/));
  t('wedged local engine',      () => run(js, oai('', 'error')),          threw(/motor caido/));
  t('empty answer still throws',() => run(js, oai('', 'stop')),           threw(/0 etiquetas/));
  t('two labels still throws',  () => run(js, oai('agenda o acta')),      threw(/2 etiquetas/));
}

console.log('\n== wf-summarize :: Validar resumen parcial');
{
  const js = parser('wf-summarize.json', 'Validar resumen parcial');
  t('anthropic shape', () => run(js, anth(GOOD_JSON)),
    ok(r => r.json.partial.tl_dr === 'resumen' && r.json.token_count === 30));
  t('openai shape + usage names', () => run(js, oai(GOOD_JSON)),
    ok(r => r.json.partial.tl_dr === 'resumen' && r.json.token_count === 30));
  t('openai length -> truncation error', () => run(js, oai('{"tl_dr":"a', 'length')), threw(/truncado/));
  t('wedged local engine', () => run(js, oai('', 'error')), threw(/motor caido/));
  t('bad json names no vendor', () => run(js, oai('no es json')), threw(/El modelo devolvio JSON invalido/));
}

console.log('\n== wf-summarize :: Preparar guardado');
{
  const js = parser('wf-summarize.json', 'Preparar guardado');
  t('anthropic shape', () => run(js, anth(GOOD_JSON)), ok(r => r.json.tl_dr === 'resumen'));
  t('openai shape', () => run(js, oai(GOOD_JSON)), ok(r => r.json.tl_dr === 'resumen'));
  t('carries prior token_count', () => run(js, oai(GOOD_JSON)), ok(r => r.json.token_count === 35));
  t('openai length', () => run(js, oai('{', 'length')), threw(/truncada/));
  t('wedged local engine', () => run(js, oai('', 'error')), threw(/motor caido/));
}

console.log('\n== wf-digest :: Validar digest');
{
  const js = parser('wf-digest.json', 'Validar digest');
  t('anthropic shape', () => run(js, anth(GOOD_JSON)), ok(r => r.json.tl_dr === 'resumen'));
  t('openai shape', () => run(js, oai(GOOD_JSON)), ok(r => r.json.tl_dr === 'resumen'));
  t('markdown fence stripped', () => run(js, oai('```json\n' + GOOD_JSON + '\n```')),
    ok(r => r.json.tl_dr === 'resumen'));
  t('openai length', () => run(js, oai('{', 'length')), threw(/truncado/));
  t('wedged local engine', () => run(js, oai('', 'error')), threw(/motor caido/));
}

console.log(fails ? `\n${fails} FAILURES` : '\nall parser checks passed');
process.exit(fails ? 1 : 0);
