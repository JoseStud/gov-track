// CW-20 (workflow half): every calendar date these workflows produce is a Bogotá date.
//
// Postgres runs in UTC and the UI renders America/Bogota, so between 19:00 and midnight
// Bogotá anything that means "today" or "the day this was published" in UTC is a day
// ahead. This file scans the SQL for the UTC spellings and runs wf-bills' date
// derivation across that five-hour window.
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');
const load = file => JSON.parse(fs.readFileSync(path.join(WF, file), 'utf8'));

let fails = 0;
const check = (label, cond, detail) => {
  if (!cond) { fails++; console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
};

// Session-time-zone date expressions. Each of these is UTC's calendar here.
const UTC_DATE = [
  /\bCURRENT_DATE\b/i,
  /\bnow\(\)\s*::\s*date\b/i,
  /\bCURRENT_TIMESTAMP\s*::\s*date\b/i,
  /\bdate_trunc\(\s*'(?:day|week|month|year)'\s*,\s*(?:now\(\)|CURRENT_TIMESTAMP)\s*\)/i,
];
for (const file of ['wf-extract.json', 'wf-summarize.json', 'wf-bills.json', 'wf-digest.json']) {
  for (const n of load(file).nodes) {
    const sql = (n.parameters?.query || '').replace(/--[^\n]*/g, '');
    const hit = UTC_DATE.find(re => re.test(sql));
    if (sql) check(`${file} ${n.name}: no session-time-zone dates`, !hit, hit && sql.match(hit)[0]);
  }
}

const digest = load('wf-digest.json').nodes.find(n => n.name === 'Recopilar actividad diaria').parameters.query;
check("wf-digest: digest_date is Bogotá's today",
      /\(now\(\) AT TIME ZONE 'America\/Bogota'\)::date AS digest_date/.test(digest));

const bills = load('wf-bills.json');
const save = bills.nodes.find(n => n.name === 'Guardar proyectos y sesión').parameters.query;
check('wf-bills: movement dates anchored at Bogotá midnight, not UTC midnight',
      (save.match(/\(item->>'event_date'\)::date::timestamp AT TIME ZONE 'America\/Bogota'/g) || []).length === 2);

const derive = json => new Function('$json', '$env', bills.nodes.find(n => n.name === 'Derivar identidad y etapa').parameters.jsCode)(
  { id: 'doc', body_id: 'body', title: 'Orden del día. Proyecto de Ley 12 de 2026 Cámara', raw_text: '', doc_type: 'agenda', ...json }, {}).json;

const CASES = [
  // [published_at as n8n hands it over, expected Bogotá date]
  ['2026-09-15T17:00:00.000Z', '2026-09-15'],   // 12:00 Bogotá
  ['2026-09-16T00:30:00.000Z', '2026-09-15'],   // 19:30 Bogotá -- UTC already says the 16th
  ['2026-09-16T04:59:59.000Z', '2026-09-15'],   // 23:59:59 Bogotá
  ['2026-09-16T05:00:00.000Z', '2026-09-16'],   // midnight Bogotá
  ['2026-09-16 00:30:00+00', '2026-09-15'],     // Postgres text form
  ['2026-09-15', '2026-09-15'],                 // already a date: left alone, not shifted back
];
for (const [published_at, want] of CASES) {
  const out = derive({ published_at });
  check(`event_date for ${published_at}`, out.bills[0]?.event_date === want, out.bills[0]?.event_date);
  check(`upload timestamp does not identify session ${published_at}`, out.session_date === null, out.session_date);
}
{
  const out = derive({ published_at: null });
  check('no published_at: event_date is a date, session_date stays null',
        /^\d{4}-\d{2}-\d{2}$/.test(out.bills[0]?.event_date) && out.session_date === null, JSON.stringify([out.bills[0]?.event_date, out.session_date]));
}
{
  // A date in the title still wins over published_at.
  const out = derive({ title: 'Orden del día plenaria martes 15 de septiembre de 2026', published_at: '2026-09-17T01:00:00.000Z' });
  check('title date takes precedence', out.session_date === '2026-09-15', out.session_date);
}

console.log(fails ? `\n${fails} FAILURES` : '\nall timezone checks passed');
process.exit(fails ? 1 : 0);
