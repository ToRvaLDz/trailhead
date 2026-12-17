#!/usr/bin/env node
// Docs test for #445: code review lists the distinct paths the ticket's commits
// changed and flags the ones the PLAN never named (and that carry no reason);
// the executor reports every such file in `deviations:`.
// Run: node unplanned-files-docs.test.js
// With UNPLANNED_FIXTURE_DIR set, the fixture repo is built there and kept.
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
const start = lines.findIndex((l) => l.startsWith('**Files outside the PLAN (every ticket).**'));
const pre = lines.findIndex((l) => l.startsWith('**Pre-existing tests (every ticket).**'));
const section = start >= 0 && pre > start ? lines.slice(start, pre).join('\n') : '';

ok('review: section exists, before Pre-existing tests', start >= 0 && pre > start);
ok('review: axes count unchanged', review.includes('Review on five axes:'));
for (const sub of [
  'on every pass including the lean inline one',
  'same commit set as the **Ticket diff**',
  'distinct paths',
  'files touched',
  'gh issue view <n> --json body,comments',
  // reasons
  'a PLAN step that implies the path (a test, a lockfile, a generated file)',
  'a `deviations:`/`choices:` entry',
  'only when the change is needed to deliver the PLAN',
  'an opportunistic cleanup',
  'a convention pairing',
  'names the path as moving with a path the PLAN names',
  'cited by file and line, never assumed',
  'rooted in a PLAN-named path',
  'two unplanned files cannot justify each other without a chain rooted in a PLAN-named path',
  'only the part of the change that mirrors the paired file',
  // outcomes
  'With a valid reason there is no finding',
  '**Warning**',
  'a Warning does not block',
  '**Critical** when it changes behaviour the ticket did not ask to change',
  'existing Critical gate',
  'no file list',
  'one line of the report',
  'does not lift the **Pre-existing tests** check',
  'Not a new axis',
]) {
  ok(`review: ${sub}`, section.includes(sub));
}

// The executor rule.
const rule = brief.split('\n').find((l) => l.startsWith('**Files outside the PLAN.**')) || '';
const implement = brief.slice(brief.indexOf('## Implement'), brief.indexOf('## New dependencies'));
ok('brief: rule sits under Implement', rule.length > 0 && implement.includes(rule));
for (const sub of ['every file you changed', 'files touched', '`deviations:`', 'one line per file', 'with the reason']) {
  ok(`brief: ${sub}`, rule.includes(sub));
}

// The documented command, and its selection against Ticket diff.
const fenced = (text) => (text.match(/```\n(git -C <repo> [^\n]+)\n```/) || [])[1] || '';
const command = fenced(section);
ok('review: gives the exact command', command.length > 0);
ok('review: the command is a single git command', !command.includes('|'));
for (const flag of ['--no-show-signature', '--remerge-diff', '--no-renames', '--name-only']) {
  ok(`review: the command carries ${flag}`, command.split(' ').includes(flag));
}
const ticketAt = review.indexOf('**Ticket diff:');
const ticketCmd = fenced(review.slice(ticketAt, ticketAt + 3000));
ok('review: Ticket diff command found', ticketCmd.includes('log --no-show-signature'));
const grepPair = (ticketCmd.match(/--basic-regexp --grep='\^Refs: #<n>\$'/) || [])[0] || '';
ok('review: Ticket diff has the grep pair', grepPair.length > 0);
for (const [name, cmd] of [['new', command], ['Ticket diff', ticketCmd]]) {
  ok(`review: ${name} command has log --no-show-signature`, cmd.includes('log --no-show-signature'));
  ok(`review: ${name} command has the Ticket diff selection`, cmd.includes(grepPair));
  ok(`review: ${name} command ends with HEAD`, cmd.endsWith(' HEAD'));
}

// The documented command, run on a real repo.
const keep = process.env.UNPLANNED_FIXTURE_DIR;
const dir = keep ? path.resolve(keep) : fs.mkdtempSync(path.join(os.tmpdir(), 'unplanned-files-'));
const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
try {
  fs.mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env });
  const write = (f, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  };
  const commit = (subject, ticket) => {
    git('add', '-A');
    git('commit', '-q', '-m', subject, '-m', `Refs: #${ticket}`);
  };

  git('init', '-q');
  git('config', 'user.name', 'fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'diff.renames', 'false');
  for (const f of ['src/a.js', 'src/b.js', 'foreign-only.js', 'unrelated.js']) write(f, `// ${f}\n`);
  write('moved.js', Array.from({ length: 12 }, (_, i) => `line ${i}\n`).join(''));
  commit('chore: base', 1);

  write('src/a.js', '// a edited\n');
  commit('feat: edit a', 44);

  write('foreign-only.js', '// another ticket\n');
  commit('chore: another ticket', 440);

  write('unrelated.js', '// unrelated edited\n');
  fs.renameSync(path.join(dir, 'moved.js'), path.join(dir, 'renamed.js'));
  commit('chore: cleanup', 44);

  write('src/b.js', '// b edited\n');
  write('src/b.test.js', '// test for b\n');
  commit('feat: edit b', 45);

  const paths = (n) => {
    const shell = command.replace('<repo>', `'${dir}'`).replace('<n>', String(n));
    const out = execFileSync('sh', ['-c', shell], { encoding: 'utf8', env });
    return [...new Set(out.split('\n').filter(Boolean))].sort();
  };
  const minus = (list, plan) => list.filter((p) => !plan.includes(p));

  const p44 = paths(44);
  assert.deepStrictEqual(p44, ['moved.js', 'renamed.js', 'src/a.js', 'unrelated.js'], 'ticket 44 paths');
  passed++;
  const p45 = paths(45);
  assert.deepStrictEqual(p45, ['src/b.js', 'src/b.test.js'], 'ticket 45 paths');
  passed++;
  assert.deepStrictEqual(minus(p44, ['src/a.js']), ['moved.js', 'renamed.js', 'unrelated.js']);
  passed++;
  assert.deepStrictEqual(minus(p45, ['src/b.js']), ['src/b.test.js']);
  passed++;
} finally {
  if (!keep) fs.rmSync(dir, { recursive: true, force: true });
}

for (const [name, text] of Object.entries({
  'code-review.md': review,
  'executor-brief.md': brief,
  'unplanned-files-docs.test.js': read(__dirname, 'unplanned-files-docs.test.js'),
})) {
  ok(`${name} has no em-dash`, !text.includes(String.fromCharCode(0x2014)));
}

console.log(`unplanned-files-docs.test.js: ${passed} checks passed`);
