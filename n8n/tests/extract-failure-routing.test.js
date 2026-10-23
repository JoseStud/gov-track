// CW-45 / CW-46 / CW-48: wf-extract's Registrar fallo receives the error output of five
// nodes, and what an error means depends on which node raised it.
//
//   CW-45: a 429/503 used to open the LLM provider pause whichever node produced it, so a
//   government site answering 503 to the PDF download, or the extractor's own "saturated"
//   429, stalled extraction, summaries and the digest. Only the classifier's HTTP call
//   speaks for the LLM provider now.
//
//   CW-46: the extractor refuses OCR beyond EXTRACTOR_MAX_CONCURRENT_JOBS with a 429, and
//   n8n sends every item of a batch at once (the node's "batching" option only staggers
//   start times; it does not wait for responses). That refusal is now its own outcome:
//   the row is deferred without being charged an attempt.
//
//   CW-48: n8n no longer downloads the PDF at all. The extractor fetches it once, with its
//   host allowlist, redirect checks and size cap, and decides on OCR itself.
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
const OCR = 'Extraer texto en sidecar';
const http = (code, message = 'Request failed') => ({ httpCode: String(code), message });

console.log('== every node that feeds Registrar fallo');
const feeders = sources('Registrar fallo');
check('five nodes feed it', feeders.length === 5, feeders.map(f => f.from).join(', '));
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
check('source 503, proxied by the extractor as 502 -> failure',
      outcome(OCR, http(502, 'Source returned 503 for https://www.camara.gov.co/a.pdf')) === 'failure');
check('source error body mentioning a rate limit -> failure',
      outcome(OCR, http(422, 'Source returned 403: rate limit exceeded for this IP')) === 'failure');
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
  check('eight parameters', p.length === 8, p.length);
  check('lease token seventh', p[6] === 'wf-extract:4711', p[6]);
  check('whole error last, for the breaker', typeof p[7] === 'string' && p[7].startsWith('{'), p[7]);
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
  check('uses all eight parameters', [1, 2, 3, 4, 5, 6, 7, 8].every(i => used.has(i)), [...used].sort().join(','));
  check('only the rate-limited flag opens the pause',
        /SELECT provider_rate_limited\(\$4, \$8\) WHERE \$3::boolean;/.test(q));
}

console.log('\n== the extractor call does not use n8n retries');
{
  // n8n 2.38.7 retries a node only when the FIRST item of its main output is an error,
  // and then re-runs the whole node: every OCR job in the batch, including ones that
  // already finished. Failures go to Registrar fallo instead, which defers or charges them.
  const ocr = nodeIn(OCR);
  check('retryOnFail is off', ocr.retryOnFail !== true, ocr.retryOnFail);
  check('errors still go to the error output', ocr.onError === 'continueErrorOutput', ocr.onError);
}

console.log('\n== n8n never downloads the document itself (CW-48)');
{
  const http = wf.nodes.filter(n => n.type === 'n8n-nodes-base.httpRequest');
  const sidecar = nodeIn(OCR);
  check('exactly two HTTP nodes: the extractor and the classifier',
        http.map(n => n.name).sort().join() === [CLASSIFIER, OCR].sort().join(), http.map(n => n.name).join());
  check('the extractor call goes to EXTRACTOR_URL', /\$env\.EXTRACTOR_URL \+ '\/pdf-text'/.test(sidecar.parameters.url));
  check('and passes the claimed file_url to it, not a download of it',
        /url: \$json\.file_url/.test(sidecar.parameters.body) && !/file_url/.test(sidecar.parameters.url));
  check('no HTTP node fetches file_url directly', http.every(n => !/file_url/.test(n.parameters.url)));
  check('no binary handling left in n8n',
        !wf.nodes.some(n => n.type === 'n8n-nodes-base.extractFromFile' || /getBinaryDataBuffer|require\(/.test(n.parameters.jsCode || '')));
  // Evaluar texto y título now takes text, hash and OCR flag from the extractor's answer.
  const assess = new Function('$json', '$', nodeIn('Evaluar texto y título').parameters.jsCode);
  const claimRow = { id: CLAIM.id, source_revision: 3, title: 'Acta 12 de 2026', file_url: 'https://www.camara.gov.co/a.pdf' };
  const out = assess({ text: '  Texto del acta  ', sha256: 'f'.repeat(64), ocr_used: true, page_count: 7, bytes_downloaded: 10 },
                     () => ({ item: { json: claimRow } })).json;
  check('assess: hash, OCR flag and pages come from the extractor',
        out.sha256 === 'f'.repeat(64) && out.ocr_used === true && out.page_count === 7, JSON.stringify(out));
  check('assess: identity and revision come from the claim', out.id === CLAIM.id && out.source_revision === 3);
  check('assess: title still typed by regex', out.doc_type === 'acta' && out.needs_classification === false);
  check('assess: text trimmed', out.text === 'Texto del acta', out.text);
  check('the claim feeds the extractor through the guard only',
        JSON.stringify(sources(OCR)) === JSON.stringify([{ from: '¿Hay documento reclamado?', output: 0 }]), JSON.stringify(sources(OCR)));
}

console.log(fails ? `\n${fails} FAILURES` : '\nall failure-routing checks passed');
process.exit(fails ? 1 : 0);
