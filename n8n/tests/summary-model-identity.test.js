// CW-43: the model recorded on a summary must be the model that actually produced it.
//
// summary_chunks is unique on (subject_type, subject_id, input_sha256, model, chunk_index)
// and the claim queries skip documents that already have a summary for `model`. If that
// value is hardcoded to the Anthropic model while a different provider is doing the work,
// the checkpoint from CW-34 will hand one model's partial chunks to another model's
// consolidation step, and the archive will attribute the result to a model that never
// saw the document.
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');

const wf = JSON.parse(fs.readFileSync(path.join(WF, 'wf-summarize.json'), 'utf8'));

const ITEM = { subject_type: 'document', subject_id: 'id', input_sha256: 'sha',
               title: 'T', content: 'C', chunk_index: 1, chunk_total: 1, partial: {},
               token_count: 1, tl_dr: 'x', bullets: [], entities: {} };

const bind = (node, env) =>
  new Function('$env', '$json', '$execution', `return (${node.parameters.options.queryReplacement.slice(3, -2)});`)(env, ITEM, { id: '4711' });

let fails = 0;
const check = (label, cond, detail) => {
  if (!cond) { fails++; console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
};

// Every Postgres node that binds a model identity, and where in its parameter list.
const SITES = [
  ['Reclamar documento extraído', 0],
  ['Reclamar video transcrito', 0],
  ['Cargar fragmentos previos', 3],
];

const ANTHROPIC = { ANTHROPIC_MODEL: 'claude-sonnet-4-5' };
const GROQ = { LLM_BASE_URL: 'https://api.groq.com/openai/v1', LLM_MODEL: 'llama-3.3-70b-versatile' };
const DEFAULTED = {};   // nothing configured at all

for (const [name, idx] of SITES) {
  const node = wf.nodes.find(n => n.name === name);
  check(`${name}: exists`, Boolean(node));
  if (!node) continue;
  check(`${name}: anthropic -> its own model`,
        bind(node, ANTHROPIC)[idx] === 'claude-sonnet-4-5', bind(node, ANTHROPIC)[idx]);
  check(`${name}: unset -> documented default`,
        bind(node, DEFAULTED)[idx] === 'claude-sonnet-4-5', bind(node, DEFAULTED)[idx]);
  check(`${name}: openai provider -> LLM_MODEL, not the Anthropic name`,
        bind(node, GROQ)[idx] === 'llama-3.3-70b-versatile', bind(node, GROQ)[idx]);
}

// The chunk checkpoint and the final save carry the value forward from the load step
// rather than re-deriving it; make sure that stays true, since a second derivation is
// exactly how the two could drift apart.
for (const name of ['Guardar fragmento', 'Reunir fragmentos', 'Guardar resumen idempotente']) {
  const node = wf.nodes.find(n => n.name === name);
  const repl = node.parameters.options.queryReplacement;
  check(`${name}: reuses $json.model`, repl.includes('$json.model'));
  check(`${name}: does not re-derive from $env`, !repl.includes('ANTHROPIC_MODEL'));
}

console.log(fails ? `\n${fails} FAILURES` : '\nall model-identity checks passed');
process.exit(fails ? 1 : 0);
