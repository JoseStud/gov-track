// CW-45 / CW-46: wf-extract's Registrar fallo receives the error output of nine nodes, and
// what an error means depends on which node raised it.
//
//   CW-45: a 429/503 used to open the LLM provider pause whichever node produced it, so a
//   government site answering 503 to Descargar PDF, or the extractor's own "saturated"
//   429, stalled extraction, summaries and the digest. Only the classifier's HTTP call
//   speaks for the LLM provider now.
//
//   CW-46: the extractor refuses OCR beyond EXTRACTOR_MAX_CONCURRENT_JOBS with a 429, and
//   n8n sends every item of a batch at once (the node's "batching" option only staggers
//   start times; it does not wait for responses). That refusal is now its own outcome:
//   the row is deferred without being charged an attempt.
//
// Registrar fallo tells the sources apart by $prevNode.name, which in n8n 2.38.7 is the
// node whose output started this run (executeData.source.main[0].previousNode).
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');

let fails = 0;
const check = (label, cond, detail) => {
  if (!cond) { fails++; console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
};

const wf = JSON.parse(fs.readFileSync(path.join(WF, 'wf-extract.json'), 'utf8'));
const nodeIn = name => wf.nodes.find(n => n.name === name);
const sources = name => Object.entries(wf.connections)
  .flatMap(([from, c]) => (c.main || []).flatMap((out, i) => (out || [])
    .filter(t => t.node === name).map(() => ({ from, output: i }))));

const fail = nodeIn('Registrar fallo');
const CLAIM = { id: '6f1c2c1e-0000-4000-8000-000000000045', source_revision: 1 };
// Bound parameters, in order: id, message, rate limited, provider key, revision, saturated,
// lease token (CW-47).
const bind = (prev, error, env = {}) => new Function('$json', '$', '$env', '$prevNode', '$execution',
  `return (${fail.parameters.options.queryReplacement.slice(3, -2)});`)(
  { error }, () => ({ item: { json: CLAIM } }), env, { name: prev }, { id: '4711' });
const outcome = (prev, error) => {
  const p = bind(prev, error);
  return p[2] ? 'rate-limited' : p[5] ? 'saturated' : 'failure';
};

const CLASSIFIER = 'Clasificar título económico';
const OCR = 'OCR sidecar';
const http = (code, message = 'Request failed') => ({ httpCode: String(code), message });

console.log('== every node that feeds Registrar fallo');
const feeders = sources('Registrar fallo');
check('nine nodes feed it', feeders.length === 9, feeders.map(f => f.from).join(', '));
check('each through its error output (index 1)', feeders.every(f => f.output === 1),
      JSON.stringify(feeders.filter(f => f.output !== 1)));
for (const { from } of feeders) {
  for (const code of [429, 503, 529]) {
    const got = outcome(from, http(code, 'Too Many Requests'));
    const want = from === CLASSIFIER ? 'rate-limited' : from === OCR && code === 429 ? 'saturated' : 'failure';
    check(`${from} ${code} -> ${want}`, got === want, got);
  }
}

console.log('\n== classifier: what still counts as a provider rate limit');
check('429 -> rate-limited', outcome(CLASSIFIER, http(429)) === 'rate-limited');
check('quota wording without a status -> rate-limited',
      outcome(CLASSIFIER, { message: 'You exceeded your current quota' }) === 'rate-limited');
check('500 -> failure', outcome(CLASSIFIER, http(500, 'Internal Server Error')) === 'failure');
check('400 -> failure', outcome(CLASSIFIER, http(400, 'Bad Request')) === 'failure');

console.log('\n== rate-limit wording elsewhere does not pause the LLM');
check('Descargar PDF body mentioning a rate limit -> failure',
      outcome('Descargar PDF', http(403, 'rate limit exceeded for this IP')) === 'failure');
check('Aplicar clasificación error quoting "quota" -> failure',
      outcome('Aplicar clasificación', { message: 'Clasificador devolvio 0 etiquetas validas: "quota"' }) === 'failure');
check('Guardar extracción error -> failure',
      outcome('Guardar extracción', { message: 'deadlock detected' }) === 'failure');

console.log('\n== extractor saturation');
check('OCR 429 -> saturated', outcome(OCR, http(429, 'Extractor is saturated (2/2 ocr jobs)')) === 'saturated');
check('OCR 422 (unreadable PDF) -> failure', outcome(OCR, http(422, 'PDF produced no text')) === 'failure');
check('OCR timeout -> failure', outcome(OCR, { message: 'timeout of 900000ms exceeded', code: 'ECONNABORTED' }) === 'failure');

console.log('\n== the other bound parameters are unchanged');
{
  const p = bind(CLASSIFIER, http(429, 'slow down'));
  check('seven parameters', p.length === 7, p.length);
  check('lease token last', p[6] === 'wf-extract:4711', p[6]);
  check('id from the claim', p[0] === CLAIM.id, p[0]);
  check('message carried', p[1] === 'slow down', p[1]);
  check('provider key stays at index 3', p[3] === 'llm', p[3]);
  check('revision from the claim', p[4] === 1, p[4]);
  check('split classifier key still follows the endpoint',
        bind(CLASSIFIER, http(429), { LLM_CLASSIFIER_BASE_URL: 'http://local/v1' })[3] === 'llm-classifier');
}

console.log('\n== the query');
{
  const q = fail.parameters.query;
  const comments = q.split('\n').filter(l => l.trim().startsWith('--'));
  // The Postgres node substitutes $n textually, comments included. A comment naming the
  // error message parameter would receive a literal that can contain a newline, and the
  // rest of that literal would run as SQL.
  check('no comment names a parameter by number', comments.every(l => !/\$\d/.test(l)),
        comments.filter(l => /\$\d/.test(l)).join(' | '));
  const used = new Set([...q.replace(/--[^\n]*/g, '').matchAll(/\$(\d+)/g)].map(m => Number(m[1])));
  check('uses all seven parameters', [1, 2, 3, 4, 5, 6, 7].every(i => used.has(i)), [...used].sort().join(','));
  check('only the rate-limited flag opens the pause',
        /SELECT provider_rate_limited\(\$4, left\(\$2, 2000\)\) WHERE \$3::boolean;/.test(q));
}

console.log('\n== OCR sidecar does not use n8n retries');
{
  // n8n 2.38.7 retries a node only when the FIRST item of its main output is an error,
  // and then re-runs the whole node: every OCR job in the batch, including ones that
  // already finished. Failures go to Registrar fallo instead, which defers or charges them.
  const ocr = nodeIn(OCR);
  check('retryOnFail is off', ocr.retryOnFail !== true, ocr.retryOnFail);
  check('errors still go to the error output', ocr.onError === 'continueErrorOutput', ocr.onError);
}

console.log(fails ? `\n${fails} FAILURES` : '\nall failure-routing checks passed');
process.exit(fails ? 1 : 0);
