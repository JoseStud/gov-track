// CW-44: an empty claim must end the run cleanly, not produce an error item.
//
// n8n's Postgres node (v2.3+) answers a zero-row statement with no items only when every
// statement is a SELECT. The claims are `WITH ... UPDATE ... RETURNING`, so an idle run
// yields one placeholder item, {"success": true}, and that placeholder used to flow into
// the first work node and fail there. Each claim now feeds an IF that passes only items
// carrying a real identifier. This file checks the wiring, not just that the IF exists:
// a guard that some other connection bypasses is no guard at all.
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');

let fails = 0;
const check = (label, cond, detail) => {
  if (!cond) { fails++; console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
};

const load = file => JSON.parse(fs.readFileSync(path.join(WF, file), 'utf8'));
// Node names repeat across files (Registrar fallo, Recuperar leases vencidos), so every
// lookup below goes through the workflow it belongs to.
const nodeIn = (wf, name) => wf.nodes.find(n => n.name === name);
const targets = (wf, name, output = 0) =>
  ((wf.connections[name]?.main || [])[output] || []).map(c => c.node);
const sources = (wf, name) => Object.entries(wf.connections)
  .flatMap(([from, c]) => (c.main || []).flatMap((out, i) => (out || [])
    .filter(t => t.node === name).map(() => `${from}#${i}`)));

// The guard's condition, evaluated the way n8n would: `={{ expr }}` against $json.
const guardPasses = (guard, json) => {
  const cond = guard.parameters.conditions.conditions;
  return cond.every(c => {
    const value = new Function('$json', `return (${c.leftValue.slice(3, -2)});`)(json);
    if (c.operator.type === 'boolean' && c.operator.operation === 'true') return value === true;
    throw new Error(`unexpected operator ${JSON.stringify(c.operator)}`);
  });
};

const PLACEHOLDER = { success: true };

const CASES = [
  { file: 'wf-extract.json', claims: ['Reclamar documento'], work: 'Extraer texto en sidecar',
    row: { id: '6f1c2c1e-0000-4000-8000-000000000001', title: 'Acta 12', file_url: 'https://x/a.pdf' } },
  { file: 'wf-bills.json', claims: ['Reclamar documento resumido'], work: 'Derivar identidad y etapa',
    row: { id: '6f1c2c1e-0000-4000-8000-000000000002', title: 'Proyecto de Ley 1 de 2025' } },
  { file: 'wf-summarize.json', claims: ['Reclamar documento extraído', 'Reclamar video transcrito'],
    work: 'Cargar fragmentos previos',
    row: { subject_id: '6f1c2c1e-0000-4000-8000-000000000003', subject_type: 'document' } },
];

for (const { file, claims, work, row } of CASES) {
  console.log(file);
  const wf = load(file);
  const guards = new Set();
  for (const claim of claims) {
    const out = targets(wf, claim);
    check(`${claim}: feeds exactly one node`, out.length === 1, JSON.stringify(out));
    check(`${claim}: has no second output`, (wf.connections[claim]?.main || []).length === 1);
    const guard = nodeIn(wf, out[0]);
    check(`${claim}: feeds an IF`, guard && guard.type === 'n8n-nodes-base.if', guard && guard.type);
    if (guard) guards.add(guard.name);
  }
  check('all claims share one guard', guards.size === 1, [...guards].join(', '));
  const guard = nodeIn(wf, [...guards][0]);
  if (!guard) continue;
  check('guard uses the IF version already in use here', guard.typeVersion === 2.2, guard.typeVersion);
  check('guard true branch -> first work node', JSON.stringify(targets(wf, guard.name, 0)) === JSON.stringify([work]),
        JSON.stringify(targets(wf, guard.name, 0)));
  check('guard false branch goes nowhere', targets(wf, guard.name, 1).length === 0);
  check(`${work}: reachable only through the guard`,
        JSON.stringify(sources(wf, work)) === JSON.stringify([`${guard.name}#0`]), JSON.stringify(sources(wf, work)));
  check('guard rejects the empty-claim placeholder', guardPasses(guard, PLACEHOLDER) === false);
  check('guard rejects a null identifier', guardPasses(guard, { id: null, subject_id: null }) === false);
  check('guard passes a claimed row', guardPasses(guard, row) === true);
}

// Structural sanity for every workflow touched: connection endpoints exist, ids unique.
for (const file of ['wf-extract.json', 'wf-summarize.json', 'wf-bills.json', 'wf-digest.json']) {
  const wf = load(file);
  const names = new Set(wf.nodes.map(n => n.name));
  const ids = wf.nodes.map(n => n.id);
  check(`${file}: node ids unique`, new Set(ids).size === ids.length);
  check(`${file}: node names unique`, names.size === wf.nodes.length);
  const dangling = Object.entries(wf.connections).flatMap(([from, c]) =>
    [from, ...(c.main || []).flat().filter(Boolean).map(t => t.node)]).filter(n => !names.has(n));
  check(`${file}: every connection names a real node`, dangling.length === 0, dangling.join(', '));
}

// wf-digest has no claim: its collector is a plain SELECT, which n8n answers with zero
// items when there is nothing to digest. It needs no guard only while that stays true.
{
  // n8n 2.38.7's own rule (isSelectQuery in nodes/Postgres/v2/helpers/utils.js): a
  // statement's command is its first SELECT/INSERT/UPDATE/DELETE/MERGE keyword outside
  // parentheses, so `WITH x AS (...) SELECT` is a SELECT and `WITH ... UPDATE` is not.
  const topLevel = statement => {
    let depth = 0;
    for (const token of statement.match(/\(|\)|[A-Za-z_][A-Za-z0-9_]*/g) || []) {
      if (token === '(') depth++;
      else if (token === ')') depth = Math.max(0, depth - 1);
      else if (depth === 0 && /^(SELECT|INSERT|UPDATE|DELETE|MERGE)$/i.test(token)) return token.toUpperCase();
    }
    return null;
  };
  check('the rule reads a claim as an UPDATE', topLevel("WITH c AS (SELECT id FROM t) UPDATE t SET x = 1") === 'UPDATE');
  const wf = load('wf-digest.json');
  const q = nodeIn(wf, 'Recopilar actividad diaria').parameters.query
    .replace(/--[^\n]*/g, '').replace(/'(?:[^']|'')*'/g, "''").split(';').map(s => s.trim()).filter(Boolean);
  check('wf-digest: collector is SELECT-only (empty result -> no items)',
        q.every(s => topLevel(s) === 'SELECT'), q.map(s => `${topLevel(s)}: ${s.slice(0, 20)}`).join(' | '));
}

console.log(fails ? `\n${fails} FAILURES` : '\nall claim-guard checks passed');
process.exit(fails ? 1 : 0);
