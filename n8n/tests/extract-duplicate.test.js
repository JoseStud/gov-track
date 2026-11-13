// CW-04: a byte-identical document becomes a 'duplicate' redirect, not a blank
// 'summarized' ghost, and two extracts of the same bytes cannot fail a batch on
// documents_sha256_unique.
//
// The race itself can only be shown against a real Postgres (see ../README.md, where the
// run is recorded). This file pins the shape that run depended on, so an edit cannot
// quietly undo it: the lock comes first, the status is 'duplicate', and no claim query
// can pick a duplicate up.
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');
const load = file => JSON.parse(fs.readFileSync(path.join(WF, file), 'utf8'));

let fails = 0;
const check = (label, cond, detail) => {
  if (!cond) { fails++; console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
};
const statements = sql => sql.replace(/--[^\n]*/g, '').split(';').map(s => s.trim()).filter(Boolean);

const extract = load('wf-extract.json');
const save = extract.nodes.find(n => n.name === 'Guardar extracción').parameters.query;
const stmts = statements(save);

check('save: advisory lock is the first statement', /^SELECT pg_advisory_xact_lock\(/.test(stmts[0]), stmts[0]);
check('save: transaction-scoped lock, not session-scoped',
      !/pg_advisory_lock\(/.test(save) && /pg_advisory_xact_lock\(/.test(save));
check('save: one fixed lock key (no per-hash keys to deadlock on)',
      (save.match(/pg_advisory_xact_lock\(/g) || []).length === 1 && !/pg_advisory_xact_lock\([^)]*\$\d/.test(stmts[0]), stmts[0]);
check('save: duplicate check is a later statement than the lock',
      stmts.findIndex(s => /WITH duplicate AS/.test(s)) > 0);
check("save: duplicates get status 'duplicate'", /THEN 'duplicate'::document_status/.test(save));
check("save: summarized requires an existing matching model/hash summary", /input_sha256 = \$2 AND model = ANY\(string_to_array\(\$10, ','\)\)/.test(save));
check('save: duplicate_of is still recorded', /'\{duplicate_of\}'/.test(save));

// Every claim names the statuses it takes. A duplicate must match none of them.
const CLAIMS = [
  ['wf-extract.json', 'Reclamar documento'],
  ['wf-summarize.json', 'Reclamar documento extraído'],
  ['wf-bills.json', 'Reclamar documento resumido'],
];
for (const [file, name] of CLAIMS) {
  const q = load(file).nodes.find(n => n.name === name).parameters.query;
  const wanted = [...q.matchAll(/status\s*=\s*'(\w+)'/g)].map(m => m[1]);
  check(`${file} ${name}: claims by explicit status`, wanted.length > 0 && !/status\s*(<>|!=|NOT IN)/i.test(q), wanted.join(','));
  check(`${file} ${name}: never claims 'duplicate'`, !wanted.includes('duplicate'), wanted.join(','));
}

console.log(fails ? `\n${fails} FAILURES` : '\nall duplicate checks passed');
process.exit(fails ? 1 : 0);
