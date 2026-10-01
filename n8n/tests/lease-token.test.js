// CW-47: a lease names the n8n execution that holds it, not just the workflow.
//
// With locked_by = 'wf-extract' for every run, a run whose lease had expired and been
// reclaimed was indistinguishable from the run that reclaimed it: the stale run's writes
// landed on the new lease and released it, and the new holder's result was the one
// thrown away. Claims now write '<workflow>:<execution id>' and every write matches that
// exact value. The expired-lease sweeps match on the part before the colon.
//
// This walks every Postgres node in the four claim-based workflows and checks each
// mention of the lease against the parameter actually bound to it.
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');

let fails = 0;
const check = (label, cond, detail) => {
  if (!cond) { fails++; console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
};

const EXECUTION = { id: '4711' };
const bind = repl => new Function('$json', '$', '$env', '$prevNode', '$execution',
  `return (${repl.slice(3, -2)});`)({}, () => ({ item: { json: {} } }), {}, { name: 'x' }, EXECUTION);
const code = q => q.replace(/--[^\n]*/g, '');

const CLAIMS = {
  'wf-extract': ['Reclamar documento'],
  'wf-bills': ['Reclamar documento resumido'],
  'wf-summarize': ['Reclamar documento extraído', 'Reclamar video transcrito'],
  'wf-ingest-video': ['Reclamar videos pendientes'],
};

for (const [name, claims] of Object.entries(CLAIMS)) {
  console.log(`== ${name}`);
  const wf = JSON.parse(fs.readFileSync(path.join(WF, `${name}.json`), 'utf8'));
  const token = `${name}:${EXECUTION.id}`;
  const touched = wf.nodes.filter(n => n.type === 'n8n-nodes-base.postgres'
    && /locked_by|lock_summary_subject/.test(code(n.parameters.query || '')));
  for (const node of touched) {
    const q = code(node.parameters.query);
    const label = node.name;
    check(`${label}: no workflow-name literal compared or written`, !/locked_by\s*=\s*'/.test(q),
          (q.match(/locked_by\s*=\s*'[^']*'/g) || []).join(', '));

    const sweep = /split_part\(locked_by, ':', 1\)/.test(q);
    if (sweep) {
      const owners = [...q.matchAll(/split_part\(locked_by, ':', 1\) = '([^']+)'/g)].map(m => m[1]);
      check(`${label}: sweep matches only its own workflow`, owners.length > 0 && owners.every(o => o === name), owners.join(','));
    }

    // Every lease the node compares or writes, by parameter number.
    const refs = [
      ...[...q.matchAll(/locked_by = \$(\d+)/g)].map(m => Number(m[1])),
      ...[...q.matchAll(/lock_summary_subject\([^)]*?\$(\d+)\)/g)].map(m => Number(m[1])),
    ];
    const releases = /locked_by = NULL/.test(q) || /locked_by = CASE/.test(q);
    if (!sweep) {
      check(`${label}: checks or writes the lease through a parameter`, refs.length > 0);
    } else if (releases && refs.length === 0) {
      // A sweep's whole job is releasing expired leases; it must not touch live ones.
      check(`${label}: sweep only releases expired leases`, /locked_at < now\(\) - interval/.test(q));
    }
    if (!refs.length) continue;

    const repl = node.parameters.options?.queryReplacement;
    check(`${label}: binds parameters`, typeof repl === 'string');
    if (typeof repl !== 'string') continue;
    const params = bind(repl);
    const highest = Math.max(...[...q.matchAll(/\$(\d+)/g)].map(m => Number(m[1])));
    check(`${label}: binds exactly the parameters it uses`, params.length === highest, `${params.length} vs $${highest}`);
    for (const ref of new Set(refs)) {
      check(`${label}: $${ref} is this execution's lease`, params[ref - 1] === token, params[ref - 1]);
    }
  }

  for (const claim of claims) {
    const node = wf.nodes.find(n => n.name === claim);
    check(`${claim}: claim stamps the lease token`,
          /SET locked_at = now\(\), locked_by = \$\d+/.test(code(node.parameters.query)));
  }
}

console.log(fails ? `\n${fails} FAILURES` : '\nall lease-token checks passed');
process.exit(fails ? 1 : 0);
