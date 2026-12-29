#!/usr/bin/env node
// Docs test for #448: the approaches dropped during a ticket travel from the executor's
// report to the EXECUTE and PAUSED comments, and back to the resumed spawn.
// Run: node tried-dropped-docs.test.js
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
has('brief report', sectionOf(brief, '## Report'), ['`choices:`, `tried and dropped:`, `blockers:`']);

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
    'starts from the `<approach>: <evidence>` lines (only those, never the `last spawn:` line)',
    'of the latest `PAUSED` whose list is not `unknown`, in its order', 'latest `EXECUTE` section', 'compared verbatim',
    'On the inline route', 'as it drops it',
  ]);
}

// --- pause and resume --------------------------------------------------------------------
const skills = path.join(plugin, 'skills');
const teamwork = sectionOf(read(skills, '_shared', 'teamwork.md'), '## Pausing & resuming');
const from = teamwork.indexOf('- **Tried and dropped.**');
const to = teamwork.indexOf('- **Checkpoint base.**');
ok('teamwork: the rule sits between Resume and Checkpoint base',
  from > teamwork.indexOf('- **Resume**') && to > from);
const rule = teamwork.slice(from, to);
const record = rule.slice(rule.indexOf('**Record (pause)**'), rule.indexOf('**Read (resume)**'));
const readBack = rule.slice(rule.indexOf('**Read (resume)**'));
has('teamwork record', record, [
  '`Tried and dropped:`', '`<approach>: <evidence>`', '`Tried and dropped: none`',
  'tried during execution', '`Ruled out:`', 'the whole ticket', 'since the last `EXECUTE` comment',
  'the latest earlier `PAUSED` whose list is not `unknown`, carried forward', 'linked once', 'one line linking its comment', 'never a copy of its findings',
  '`last spawn: returned no report, its dropped approaches are not known`', 'never `none`',
  'reconstructed after a crash writes `Tried and dropped: unknown`',
  'the bare word `unknown` is reserved for the next case',
]);
has('teamwork read', readBack, [
  'after the **Checkpoint base** comparison and before any edit', 'the `VERIFY` comments it links',
  'latest `EXECUTE` comment', 'On `unknown`', 'the list of the latest earlier `PAUSED` that is not `unknown`', 'red `VERIFY` comments',
  'Do not retry a listed approach unless', 'no longer holds', 'say it in one line',
  'to the executor spawn', 'without the list resumes as today',
]);
has('teamwork pause', lineStarting(teamwork, '- **Pause**'), ['**Tried and dropped**']);
has('teamwork resume', lineStarting(teamwork, '- **Resume**'), ['**Tried and dropped**']);

const work = read(skills, 'trailhead-work', 'SKILL.md');
const claim = work.split('\n').find((l) => l.includes('working it is resuming it')) || '';
has('work claim', claim.slice(claim.indexOf('working it is resuming it')), ['**Tried and dropped**']);
has('quick claim', lineStarting(work, '- **Same isolation setup as `work`.**'), ['**Tried and dropped**']);

const auto = read(references, 'auto.md');
has('auto reconstruction', lineStarting(auto, '2. **Resume an interrupted ticket first.**'),
  ['`Tried and dropped: unknown`']);
const budget = auto.split('\n').find((l) => l.includes('**failure budget**')) || '';
has('auto budget', budget, ['**Tried and dropped** list', 'a link to each red `VERIFY` round']);

// --- the site ------------------------------------------------------------------------------
const docs = path.join(root, 'site', 'src', 'content', 'docs', 'docs');
const site = read(docs, 'commands', 'work.md');
const between = (a, b) => site.slice(site.indexOf(a), site.indexOf(b));
has('site pause', between('### /trailhead:pause', '### /trailhead:resume'), [
  'approaches tried and dropped', '`Tried and dropped: unknown`',
]);
has('site resume', between('### /trailhead:resume', '### /trailhead:split'), [
  'tried and dropped', 'unless the reason it failed no longer holds',
]);
has('site workflow', lineStarting(read(docs, 'workflow.md'), '2. **Work the frontier'), [
  'approaches tried and dropped',
]);

console.log(`tried-dropped-docs.test.js: ${passed} checks passed`);
