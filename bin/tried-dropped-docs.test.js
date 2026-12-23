#!/usr/bin/env node
// Docs test for #448: the approaches dropped during a ticket travel from the executor's
// report to the EXECUTE and PAUSED comments, and back to the resumed spawn.
// Run: node tried-dropped-docs.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const plugin = path.join(root, 'plugins', 'trailhead');
const references = path.join(plugin, 'skills', 'trailhead-work', 'references');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };
const has = (name, text, needles) => needles.forEach((n) => ok(`${name}: ${n}`, text.includes(n)));

// Text from a `## ` heading starting with `heading` up to the next one.
const sectionOf = (text, heading) => {
  const start = text.indexOf(`\n${heading}`);
  if (start < 0) return '';
  const end = text.indexOf('\n## ', start + 1);
  return text.slice(start, end < 0 ? text.length : end);
};
const lineStarting = (text, prefix) => text.split('\n').find((l) => l.trimStart().startsWith(prefix)) || '';

const brief = read(references, 'executor-brief.md');
const engines = read(references, 'ticket-engines.md');

// --- the report field ------------------------------------------------------------------
for (const [label, file] of [
  ['agent-blocks.md', path.join(root, 'scripts', 'agent-blocks.md')],
  ['trailhead-executor.md', path.join(plugin, 'agents', 'trailhead-executor.md')],
  ['trailhead-fix.md', path.join(plugin, 'agents', 'trailhead-fix.md')],
]) {
  has(label, lineStarting(read(file), '- `tried and dropped:`'), [
    'actually tried and abandoned in this spawn', '`<approach>: <evidence>`', '`none`', '`Ruled out:`',
  ]);
}

// --- the executor brief ----------------------------------------------------------------
has('brief inputs', sectionOf(brief, '## Inputs'), [
  'the approaches already tried and dropped for this ticket (none on a first spawn)', 'red `VERIFY` findings',
]);
has('brief rule', lineStarting(brief, '**Dropped approaches.**'), [
  'when you drop it', 'Do not retry a listed approach', 'even when the PLAN', 'no longer holds',
  '`choices:` line', 'do not repeat',
]);
has('brief report', sectionOf(brief, '## Report'), ['`blockers:`, `tried and dropped:`']);

// --- the orchestrator, in each engine on its own ----------------------------------------
for (const [engine, heading] of [['build', '## `build`'], ['bug', '## `bug`']]) {
  const section = sectionOf(engines, heading);
  has(`${engine} dispatch`, lineStarting(section, '- **Dispatch.**'), [
    'the approaches already tried and dropped for this ticket',
  ]);
  const report = lineStarting(section, '- **Report (orchestrator).**');
  has(`${engine} report`, report, ['three separate sections', '**Dropped approaches.**']);
  has(`${engine} dropped`, report.slice(report.indexOf('**Dropped approaches.**')), [
    "`fields['tried and dropped']` of every spawn", 'append-only', 'third section', 'after `deviations:`',
    "`none` adds no entry", 'an empty list reads `none`', 'Every re-spawn gets the list',
    'starts from the `PAUSED` list, in its order', 'latest `EXECUTE` section', 'compared verbatim',
    'On the inline route', 'as it drops it',
  ]);
}

console.log(`tried-dropped-docs.test.js: ${passed} checks passed`);
