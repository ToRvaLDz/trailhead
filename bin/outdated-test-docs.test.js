#!/usr/bin/env node
// Docs test for #447: the executor reports an outdated pre-existing test, and the
// orchestrator settles it before Verify.
// Run: node outdated-test-docs.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { readDoc } = require('./lib/split-blocks.js');

const root = path.join(__dirname, '..');
const plugin = path.join(root, 'plugins', 'trailhead');
const references = path.join(plugin, 'skills', 'trailhead-work', 'references');
const read = (...p) => readDoc(path.join(...p));

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

const brief = read(references, 'executor-brief.md');
const engines = read(references, 'ticket-engines.md');

// Text from a `## ` heading starting with `heading` up to the next one.
const sectionOf = (text, heading) => {
  const start = text.indexOf(`\n${heading}`);
  if (start < 0) return '';
  const end = text.indexOf('\n## ', start + 1);
  return text.slice(start, end < 0 ? text.length : end);
};

// The executor rule.
const rule = sectionOf(brief, '## Implement').split('\n').find((l) => l.startsWith('**Outdated tests.**')) || '';
ok('brief: rule sits under Implement', rule.length > 0);
for (const sub of [
  'already at the base SHA',
  'does not settle that test',
  'never this ticket\'s own commits or choices',
  'stop and report',
  '"Looks out of date" is not enough',
  'Never undo an earlier commit',
  'already red at the base SHA',
  'unless the PLAN (or the DIAGNOSIS) asks for it',
  'when nothing else would fix a test your change turned red, stop and report',
]) {
  ok(`brief: ${sub}`, rule.includes(sub));
}
ok('brief: Report names each outdated test', sectionOf(brief, '## Report').includes('each outdated test, or one only an undo would fix,'));

// The orchestrator move, in each engine on its own.
for (const [engine, heading, record] of [
  ['build', '## `build`', 'new `PLAN` comment'],
  ['bug', '## `bug`', 'new `DIAGNOSIS` comment'],
]) {
  const lines = sectionOf(engines, heading).split('\n');
  const at = (label) => lines.findIndex((l) => l.trimStart().startsWith(`- **${label} (orchestrator).**`));
  const bullet = at('Outdated test');
  const report = at('Report');
  ok(`${engine}: the bullet comes before Report`, bullet >= 0 && report > bullet);
  for (const sub of ['before Verify', 'update it', 'fix the code', 're-spawn', 'autonomous run', record,
    'Verify\'s full run', 'If the evidence does not hold', 'parks the ticket needs-you',
    'or if fixing the code would undo an earlier commit', 'already red at the base SHA',
    'red at the base, and the user decides']) {
    ok(`${engine}: ${sub}`, lines[bullet].includes(sub));
  }
  ok(`${engine}: Report names the outdated test`, lines[report].includes('outdated test'));
}

// The autonomous run parks what the bullet leaves to the human.
const auto = read(references, 'auto.md');
ok('auto.md: points at the bullet', auto.includes('**Outdated test** bullet'));

// The blockers line of the agent block, source and generated.
for (const file of [
  path.join(root, 'scripts', 'agent-blocks.md'),
  path.join(plugin, 'agents', 'trailhead-executor.md'),
  path.join(plugin, 'agents', 'trailhead-fix.md'),
]) {
  const line = read(file).split('\n').find((l) => l.startsWith('- `blockers:` `none`')) || '';
  ok(`${path.basename(file)}: blockers name each outdated test`, line.includes('each outdated test, or one only an undo would fix,'));
}

for (const [name, text] of Object.entries({
  'executor-brief.md': brief,
  'ticket-engines.md': engines,
  'auto.md': auto,
  'agent-blocks.md': read(root, 'scripts', 'agent-blocks.md'),
  'trailhead-executor.md': read(plugin, 'agents', 'trailhead-executor.md'),
  'trailhead-fix.md': read(plugin, 'agents', 'trailhead-fix.md'),
  'outdated-test-docs.test.js': read(__dirname, 'outdated-test-docs.test.js'),
})) {
  ok(`${name} has no em-dash`, !text.includes(String.fromCharCode(0x2014)));
}

console.log(`outdated-test-docs.test.js: ${passed} checks passed`);
