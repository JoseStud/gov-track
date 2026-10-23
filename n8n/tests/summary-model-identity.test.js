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

const ITEM = { subject_type: 'document', subject_id: 'id', input_sha256: 'sha', model: 'claimed-model',
               title: 'T', content: 'C', chunk_index: 1, chunk_total: 1, partial: {},
               token_count: 1, tl_dr: 'x', bullets: [], entities: {} };

const bind = (node, env) =>
  new Function('$env', '$json', '$execution', `return (${node.parameters.options.queryReplacement.slice(3, -2)});`)(env, ITEM, { id: '4711' });

let fails = 0;
const check = (label, cond, detail) => {
  if (!cond) { fails++; console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
};

// The claims bind the model list (LLM_MODEL, then LLM_FALLBACK_MODELS) and return the model
// they picked; with no fallbacks the list is the one model.
const SITES = [
  ['Reclamar documento extraído', 0],
  ['Reclamar video transcrito', 0],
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

for (const name of ['Reclamar documento extraído', 'Reclamar video transcrito']) {
  const node = wf.nodes.find(n => n.name === name);
  check(`${name}: returns the model it picked`, /llm_pick_model\(\$1\) AS model;\s*$/.test(node.parameters.query));
  check(`${name}: fallbacks extend the list`,
        bind(node, { ...GROQ, LLM_FALLBACK_MODELS: ' a, ,b ' })[0] === 'llama-3.3-70b-versatile,a,b',
        bind(node, { ...GROQ, LLM_FALLBACK_MODELS: ' a, ,b ' })[0]);
}

// Every later step carries the claimed model forward rather than re-deriving it from the
// environment; a second derivation is exactly how a fallback run would get recorded under
// the primary model's name. The final save also binds the model list, for the breaker.
for (const [name, idx] of [['Cargar fragmentos previos', 3], ['Guardar fragmento', 3],
                           ['Reunir fragmentos', 3], ['Guardar resumen idempotente', 3]]) {
  const node = wf.nodes.find(n => n.name === name);
  check(`${name}: binds the claimed model`, bind(node, GROQ)[idx] === 'claimed-model', bind(node, GROQ)[idx]);
}

console.log(fails ? `\n${fails} FAILURES` : '\nall model-identity checks passed');
process.exit(fails ? 1 : 0);
