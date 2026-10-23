// CW-41: the classifier can run on its own provider. This checks the two properties that
// makes it depend on -- the classifier follows LLM_CLASSIFIER_BASE_URL while the
// summariser and digest keep following LLM_BASE_URL, and the circuit-breaker key follows
// the endpoint so neither half can pause the other.
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');

const ITEM = { title: 'Convocatoria a rueda de prensa', chunk: 'T', chunk_index: 1,
               chunk_total: 2, partials: [], body_name: 'Cámara', items: [],
               id: 'doc-1', sha256: 'abc', text: 't', needs_classification: true,
               error: { httpCode: '429', message: 'rate limit' } };

function evalExpr(expr, env) {
  // $prevNode: Registrar fallo decides by source node (CW-45). The key is the same either way.
  return new Function('$env', '$json', '$', '$prevNode', '$execution', `return (${expr.slice(3, -2)});`)(
    env, ITEM, () => ({ item: { json: ITEM } }), { name: 'Clasificar título económico' }, { id: '4711' });
}

// Key by file as well as name: "Registrar fallo" exists in all three workflows, and a
// name-only index silently resolves to whichever file was read last.
const nodes = {};
for (const f of ['wf-extract.json', 'wf-summarize.json', 'wf-digest.json']) {
  for (const n of JSON.parse(fs.readFileSync(path.join(WF, f), 'utf8')).nodes) {
    nodes[`${f}::${n.name}`] = n;
  }
}
const EXTRACT = 'wf-extract.json::';

let fails = 0;
const check = (label, cond, detail) => {
  if (!cond) { fails++; console.log(`  FAIL ${label}${detail ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
};

const req = (name, env) => {
  const p = nodes[name].parameters;
  return { url: evalExpr(p.url, env),
           headers: JSON.parse(evalExpr(p.jsonHeaders, env)),
           body: JSON.parse(evalExpr(p.body, env)) };
};
// The provider key is the LAST bound parameter on each of these nodes.
const key = (name, env) => {
  const repl = nodes[name].parameters.options.queryReplacement;
  const values = evalExpr(repl, env);
  const index = name.endsWith('Guardar extracción') ? 7 : name.endsWith('Registrar fallo') ? 3 : 0;
  return values[index];
};

const LOCAL = 'http://host.docker.internal:5001/v1';
const SPLIT = { LLM_CLASSIFIER_BASE_URL: LOCAL, LLM_CLASSIFIER_MODEL: 'gemma-local',
                LLM_BASE_URL: 'https://api.groq.com/openai/v1', LLM_API_KEY: 'gsk-TEST',
                LLM_MODEL: 'llama-3.3-70b-versatile' };

console.log('== split: classifier local, summariser hosted');
{
  const c = req(EXTRACT + 'Clasificar título económico', SPLIT);
  check('classifier hits the local endpoint', c.url === LOCAL + '/chat/completions', c.url);
  check('classifier uses its own model', c.body.model === 'gemma-local', c.body.model);
  check('classifier does NOT borrow LLM_API_KEY',
        c.headers.authorization === 'Bearer none', c.headers.authorization);

  for (const n of ['wf-summarize.json::Resumir fragmento',
                 'wf-summarize.json::Consolidar resumen',
                 'wf-digest.json::Redactar digest']) {
    const s = req(n, SPLIT);
    check(`${n.split('::')[1]} still hits the hosted endpoint`,
          s.url === 'https://api.groq.com/openai/v1/chat/completions', s.url);
    check(`${n.split('::')[1]} still uses LLM_MODEL`, s.body.model === 'llama-3.3-70b-versatile', s.body.model);
  }
}

console.log('\n== split: classifier local, summariser on Anthropic');
{
  const env = { LLM_CLASSIFIER_BASE_URL: LOCAL, LLM_CLASSIFIER_MODEL: 'gemma-local',
                ANTHROPIC_API_KEY: 'sk-ant-TEST', ANTHROPIC_MODEL: 'claude-sonnet-4-5' };
  const c = req(EXTRACT + 'Clasificar título económico', env);
  check('classifier is OpenAI-shaped', c.body.messages[0].role === 'system');
  check('classifier sends no anthropic headers', c.headers['x-api-key'] === undefined);
  const s = req('wf-summarize.json::Resumir fragmento', env);
  check('summariser stays on Anthropic', s.url === 'https://api.anthropic.com/v1/messages', s.url);
  check('summariser keeps top-level system', typeof s.body.system === 'string');
}

console.log('\n== classifier model is required once it has its own endpoint');
{
  let threw = null;
  try { req(EXTRACT + 'Clasificar título económico', { LLM_CLASSIFIER_BASE_URL: LOCAL, LLM_MODEL: 'llama-3.3-70b-versatile' }); }
  catch (e) { threw = e.message; }
  check('does not silently borrow LLM_MODEL', /falta LLM_CLASSIFIER_MODEL/.test(threw || ''), threw);
}

console.log('\n== breaker key follows the endpoint');
{
  const SITES = [EXTRACT + 'Reclamar documento', EXTRACT + 'Guardar extracción',
                 EXTRACT + 'Registrar fallo'];
  for (const n of SITES) {
    const label = n.replace(EXTRACT, '');
    check(`${label}: split -> llm-classifier`, key(n, SPLIT) === 'llm-classifier', key(n, SPLIT));
    check(`${label}: no classifier override -> llm`,
          key(n, { LLM_BASE_URL: 'https://api.groq.com/openai/v1' }) === 'llm');
    check(`${label}: anthropic -> llm`, key(n, {}) === 'llm');
    check(`${label}: same URL twice -> llm`,
          key(n, { LLM_BASE_URL: LOCAL, LLM_CLASSIFIER_BASE_URL: LOCAL }) === 'llm');
  }
}

console.log('\n== the other half keeps its own key');
{
  const q = Object.values(nodes).filter(n => n.type === 'n8n-nodes-base.postgres')
    .map(n => n.parameters.query).join('\n');
  check('no workflow still hardcodes the pre-split key', !/provider_\w+\('anthropic'/.test(q));
  const summarize = JSON.parse(fs.readFileSync(path.join(WF, 'wf-summarize.json'), 'utf8'));
  const sql = summarize.nodes.filter(n => n.type === 'n8n-nodes-base.postgres')
    .map(n => n.parameters.query).join('\n');
  // The summariser's rows come from llm_breaker(): 'llm' for one model, 'llm:<model>' per
  // model once LLM_FALLBACK_MODELS is set (015). Never the classifier's row.
  check('wf-summarize claims through llm_pick_model', (sql.match(/llm_pick_model\(\$1\) IS NOT NULL/g) || []).length === 2);
  check('wf-summarize keys its breaker on llm_breaker', /provider_rate_limited\(llm_breaker\(/.test(sql)
        && /provider_call_succeeded\(llm_breaker\(/.test(sql));
  check('wf-summarize never touches llm-classifier', !sql.includes('llm-classifier'));
}

console.log(fails ? `\n${fails} FAILURES` : '\nall split checks passed');
process.exit(fails ? 1 : 0);
