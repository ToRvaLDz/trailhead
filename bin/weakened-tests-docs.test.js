#!/usr/bin/env node
// Docs test for #443: code review lists the pre-existing tests the ticket's own
// commits changed and reports a weakening with no reason in the ticket or PLAN,
// and the executor reports every such test it changed.
// Run: node weakened-tests-docs.test.js
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const skills = path.join(root, 'plugins', 'trailhead', 'skills');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

const review = read(skills, '_shared', 'techniques', 'code-review.md');
const brief = read(skills, 'trailhead-work', 'references', 'executor-brief.md');

// The review check.
const lines = review.split('\n');
const start = lines.findIndex((l) => l.startsWith('**Pre-existing tests (every ticket).**'));
const classify = lines.findIndex((l) => l.startsWith('Classify each finding'));
const section = start >= 0 ? lines.slice(start, classify).join('\n') : '';

ok('review: section exists, before the classification', start >= 0 && classify > start);
ok('review: axes count unchanged', review.includes('Review on five axes:'));
for (const sub of [
  'on every pass including the lean inline one',
  'same commit set as the **Ticket diff**',
  'whose first entry in the output is `A`',
  'snapshot or golden file',
  'a dropped or looser assertion',
  'a new skip or only marker',
  'a deleted case',
  'an expected value changed to match new output',
  'Judge the net result',
  'gh issue view <n> --json body,comments',
  "The executor's own `deviations:` entry is not a reason",
  'or that the test itself was wrong',
  'When the reason covers the whole weakening there is no finding',
  '**Critical** when the test covered behaviour the ticket did not ask to change',
  '**Warning** when the behaviour was meant to change but the test now checks less',
  'Not a new axis',
]) {
  ok(`review: ${sub}`, section.includes(sub));
}

// The executor rule.
const rule = brief.split('\n').find((l) => l.startsWith('**Pre-existing tests.**')) || '';
const implement = brief.slice(brief.indexOf('## Implement'), brief.indexOf('## New dependencies'));
ok('brief: rule sits under Implement', rule.length > 0 && implement.includes(rule));
for (const sub of [
  'fix the code, never the test',
  'modified, renamed, skipped or deleted',
  'the PLAN (or the DIAGNOSIS) did not call for',
  '`deviations:`',
  'with the reason',
]) {
  ok(`brief: ${sub}`, rule.includes(sub));
}

// The documented command, run on a real repo.
const command = (section.match(/```\n(git -C <repo> [^\n]+)\n```/) || [])[1] || '';
ok('review: gives the exact command', command.length > 0);
ok('review: the command ignores log.showSignature', command.includes('--no-show-signature'));

// The documented reading: keep a path unless its first entry is `A`; a rename
// carries the history of its old path.
function preExisting(output) {
  const addedByTicket = new Map();
  const touched = new Set();
  for (const line of output.split('\n')) {
    const [status, from, to] = line.split('\t');
    if (!from) continue;
    const target = to || from;
    const origin = addedByTicket.has(from) ? addedByTicket.get(from) : status === 'A';
    addedByTicket.set(from, origin);
    addedByTicket.set(target, origin);
    if (!origin) touched.add(target);
  }
  return [...touched].sort();
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weakened-tests-'));
try {
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  const write = (f, text) => fs.writeFileSync(path.join(dir, f), text);
  const commit = (subject, ticket) => {
    git('add', '-A');
    git('commit', '-q', '-m', subject, '-m', `Refs: #${ticket}`);
  };
  const body = (name) => Array.from({ length: 12 }, (_, i) => `assert.equal(${name}(${i}), ${i});\n`).join('');

  git('init', '-q');
  git('config', 'user.name', 'fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'diff.renames', 'false');
  for (const name of ['edited', 'moved', 'deleted', 'readded', 'untouched', 'foreign']) {
    write(`${name}.test.js`, body(name));
  }
  commit('test: base', 1);

  write('edited.test.js', body('edited').replace('assert.equal(edited(3), 3);', 'assert.ok(edited(3));'));
  write('own.test.js', body('own'));
  fs.rmSync(path.join(dir, 'readded.test.js'));
  commit('feat: first step', 44);

  write('foreign.test.js', `${body('foreign')}// another ticket\n`);
  write('interleaved.test.js', body('interleaved'));
  commit('test: another ticket', 440);

  write('own.test.js', `${body('own')}// edited again\n`);
  write('readded.test.js', '// empty\n');
  write('interleaved.test.js', `${body('interleaved')}// edited\n`);
  fs.renameSync(path.join(dir, 'moved.test.js'), path.join(dir, 'renamed.test.js'));
  fs.rmSync(path.join(dir, 'deleted.test.js'));
  commit('feat: second step', 44);

  const shell = command.replace('<repo>', `'${dir}'`).replace('<n>', '44');
  const out = execFileSync('sh', ['-c', shell], { encoding: 'utf8' });
  assert.deepStrictEqual(
    preExisting(out),
    ['deleted.test.js', 'edited.test.js', 'interleaved.test.js', 'readded.test.js', 'renamed.test.js'],
    'the command finds exactly the pre-existing tests the ticket changed',
  );
  passed++;
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

for (const [name, text] of Object.entries({
  'code-review.md': review,
  'executor-brief.md': brief,
  'weakened-tests-docs.test.js': read(__dirname, 'weakened-tests-docs.test.js'),
})) {
  ok(`${name} has no em-dash`, !text.includes(String.fromCharCode(0x2014)));
}

console.log(`weakened-tests-docs.test.js: ${passed} checks passed`);
