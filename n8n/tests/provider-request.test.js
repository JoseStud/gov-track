// Evaluate the url / jsonHeaders / body expressions straight out of the repo files,
// under both provider settings. The OpenAI branch was just proven end to end against
// koboldcpp; this is how the Anthropic branch gets checked without an API key.
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');


const files = ['wf-extract.json', 'wf-summarize.json', 'wf-digest.json'];
const ENVS = {
  anthropic: { ANTHROPIC_API_KEY: 'sk-ant-TEST', ANTHROPIC_MODEL: 'claude-sonnet-4-5',
               ANTHROPIC_CLASSIFIER_MODEL: 'claude-haiku-4-5' },
  groq: { LLM_BASE_URL: 'https://api.groq.com/openai/v1/', LLM_API_KEY: 'gsk-TEST',
          LLM_MODEL: 'llama-3.3-70b-versatile' },
  misconfigured: { LLM_BASE_URL: 'https://api.groq.com/openai/v1' },  // LLM_MODEL missing
};

const ITEM = {
  title: 'Convocatoria a rueda de prensa', chunk: 'TEXTO', chunk_index: 1, chunk_total: 2,
  partials: [{ tl_dr: 'x' }], body_name: 'Cámara', items: [{ title: 't' }],
};

function evalExpr(expr, env) {
  const src = expr.slice(3, -2);            // strip "={{" and "}}"
  const fn = new Function('$env', '$json', `return (${src});`);
  return fn(env, ITEM);
}

let failures = 0;
function check(label, cond, detail) {
  if (!cond) { failures++; console.log(`  FAIL ${label}${detail ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
}

for (const f of files) {
  const wf = JSON.parse(fs.readFileSync(path.join(WF, f), 'utf8'));
  for (const node of wf.nodes) {
    const p = node.parameters || {};
    if (typeof p.url !== 'string' || !p.url.includes('LLM_BASE_URL')) continue;
    console.log(`\n== ${f} :: ${node.name}`);

    for (const [name, env] of Object.entries(ENVS)) {
      let url, headers, body;
      try {
        url = evalExpr(p.url, env);
        headers = JSON.parse(evalExpr(p.jsonHeaders, env));
        body = JSON.parse(evalExpr(p.body, env));
      } catch (e) {
        if (name === 'misconfigured') {
          check(`${name}: throws a named error`, /falta LLM_MODEL/.test(e.message), e.message);
          continue;
        }
        failures++; console.log(`  FAIL ${name}: threw ${e.message}`); continue;
      }
      if (name === 'misconfigured') { failures++; console.log('  FAIL misconfigured: did not throw'); continue; }

      if (name === 'anthropic') {
        check('anthropic: url unchanged', url === 'https://api.anthropic.com/v1/messages', url);
        check('anthropic: x-api-key sent', headers['x-api-key'] === 'sk-ant-TEST');
        check('anthropic: version header', headers['anthropic-version'] === '2023-06-01');
        check('anthropic: no bearer', headers.authorization === undefined);
        check('anthropic: top-level system', typeof body.system === 'string' && body.system.length > 0);
        check('anthropic: one user message',
              body.messages.length === 1 && body.messages[0].role === 'user');
        check('anthropic: model', /^claude-/.test(body.model), body.model);
      } else {
        check('groq: url joined once', url === 'https://api.groq.com/openai/v1/chat/completions', url);
        check('groq: bearer sent', headers.authorization === 'Bearer gsk-TEST');
        check('groq: no anthropic headers',
              headers['x-api-key'] === undefined && headers['anthropic-version'] === undefined);
        check('groq: no top-level system', body.system === undefined);
        check('groq: system is messages[0]',
              body.messages[0].role === 'system' && body.messages[0].content.length > 0);
        check('groq: user is messages[1]', body.messages[1].role === 'user');
        check('groq: model', body.model === 'llama-3.3-70b-versatile', body.model);
      }
      // Identical prompt text on both paths, or the switch changes the output.
      const sys = name === 'anthropic' ? body.system : body.messages[0].content;
      const usr = name === 'anthropic' ? body.messages[0].content : body.messages[1].content;
      node._seen = node._seen || {};
      node._seen[name] = { sys, usr, max: body.max_tokens, temp: body.temperature };
    }
    const a = node._seen.anthropic, g = node._seen.groq;
    check('same system prompt on both providers', a.sys === g.sys);
    check('same user prompt on both providers', a.usr === g.usr);
    check('same max_tokens and temperature', a.max === g.max && a.temp === g.temp,
          `${a.max}/${a.temp} vs ${g.max}/${g.temp}`);

    // LLM_REASONING_EFFORT reaches OpenAI-path bodies only. Gemini 3 thinks by default and its
    // thinking counts against max_tokens; Anthropic has no such field and would reject it.
    const effortOf = (env) => JSON.parse(evalExpr(p.body, { ...env, LLM_REASONING_EFFORT: 'low' })).reasoning_effort;
    check('effort: sent on the OpenAI path', effortOf(ENVS.groq) === 'low');
    check('effort: absent on the Anthropic path', effortOf(ENVS.anthropic) === undefined);
    check('effort: absent when unset', JSON.parse(evalExpr(p.body, ENVS.groq)).reasoning_effort === undefined);
    if (node.name === 'Clasificar título económico')
      check('effort: not sent to a separate classifier endpoint', effortOf({ ...ENVS.groq,
        LLM_CLASSIFIER_BASE_URL: 'http://host.docker.internal:5001/v1', LLM_CLASSIFIER_MODEL: 'k' }) === undefined);
  }
}
console.log(failures ? `\n${failures} FAILURES` : '\nall checks passed');
process.exit(failures ? 1 : 0);
