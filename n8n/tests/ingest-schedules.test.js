// CW-19: the hourly ingest schedules must not share a minute, and none may sit on :00.
//
// Five executions used to start together at the top of the hour, hitting four government
// servers and YouTube at once. wiki/Quality-Attributes.md treats politeness toward those
// servers as a correctness property, so the stagger is asserted rather than trusted.
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', 'workflows');

let fails = 0;
const check = (label, cond, detail) => {
  if (!cond) { fails++; console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + detail : ''}`); }
  else console.log(`  ok   ${label}`);
};

const FILES = ['wf-ingest-wp.json', 'wf-ingest-senado.json', 'wf-ingest-video.json'];
const schedules = [];
for (const file of FILES) {
  const wf = JSON.parse(fs.readFileSync(path.join(WF, file), 'utf8'));
  for (const node of wf.nodes.filter(n => n.type === 'n8n-nodes-base.scheduleTrigger')) {
    for (const rule of node.parameters.rule.interval) {
      schedules.push({ where: `${file} · ${node.name}`, expression: rule.expression });
    }
  }
}

check('five ingest triggers (3 WordPress, Senado, video)', schedules.length === 5, schedules.length);
const minutes = [];
for (const { where, expression } of schedules) {
  const match = /^(\d{1,2}) \* \* \* \*$/.exec(expression || '');
  check(`${where}: hourly cron at a fixed minute`, Boolean(match), expression);
  if (!match) continue;
  const minute = Number(match[1]);
  minutes.push(minute);
  check(`${where}: not on :00`, minute !== 0, expression);
  check(`${where}: not on a round :x0 / :x5 minute`, minute % 5 !== 0, expression);
}
check('no two ingest triggers share a minute', new Set(minutes).size === minutes.length, minutes.join(','));
const sorted = [...minutes].sort((a, b) => a - b);
const gaps = sorted.map((m, i) => ((sorted[(i + 1) % sorted.length] - m) + 60) % 60 || 60);
check('every pair of consecutive starts is at least 8 minutes apart', Math.min(...gaps) >= 8, gaps.join(','));

console.log(fails ? `\n${fails} failing` : '\nall passing');
process.exit(fails ? 1 : 0);
