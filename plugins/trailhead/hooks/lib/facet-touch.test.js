#!/usr/bin/env node
// Tests for templates/trailhead-facet-touch.js. Run: node facet-touch.test.js
// No framework: plain asserts, same style as audit-walk.test.js.
//
// Layers:
//   1. check against a synthetic git repo built in os.tmpdir() and a fake tracker
//      behind an injected `gh` (the only mocked boundary).
//   2. check with --before / --comment-file (the dispositions a change proves).
//   3. restamp against the same fake tracker (refusals, concurrent edit, the write).
const assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const mod = require(path.resolve(__dirname, '..', '..', 'templates', 'trailhead-facet-touch.js'));

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };
const eq = (name, actual, expected) => {
  assert.deepStrictEqual(actual, expected, `${name}: got ${JSON.stringify(actual)}`);
  passed++;
};

// --- synthetic repo ------------------------------------------------------------
const GIT_ENV = { ...process.env, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' };
const GIT_FLAGS = [
  '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
  '-c', 'user.name=Facet Test', '-c', 'user.email=facet@example.com',
];
const tmpDirs = [];
let clock = 0;
// Set only while a signed fixture is built: mkrepo() then configures SSH signing and the
// commands put `-c commit.gpgsign=true` after GIT_FLAGS so it overrides the `false` there.
let signing = null;
const signFlags = () => (signing ? ['-c', 'commit.gpgsign=true'] : []);

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...GIT_FLAGS, ...signFlags(), ...args], { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
}

function commit(dir, files, subject, refs) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    if (content === null) fs.rmSync(abs, { force: true });
    else { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, content); }
  }
  git(dir, ['add', '-A']);
  clock += 60;
  const date = new Date(Date.UTC(2021, 0, 1) + clock * 1000).toISOString();
  // a number is this repo's own ticket, a string a fully qualified reference
  const msg = refs ? `${subject}\n\nRefs: ${typeof refs === 'number' ? '#' : ''}${refs}` : subject;
  execFileSync('git', ['-C', dir, ...GIT_FLAGS, ...signFlags(), 'commit', '-q', '--allow-empty', '-m', msg], {
    env: { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return git(dir, ['rev-parse', 'HEAD']).trim();
}

function mkrepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trailhead-facet-touch-test-'));
  tmpDirs.push(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  if (signing) {
    for (const [k, v] of [
      ['gpg.format', 'ssh'], ['gpg.ssh.program', 'ssh-keygen'], ['user.signingkey', signing.key],
      ['gpg.ssh.allowedSignersFile', signing.allowed], ['log.showSignature', 'true'],
    ]) git(dir, ['config', '--local', k, v]);
  }
  const s = {};
  s.dir = dir;
  s.c0 = commit(dir, { 'src/a.js': 'a0\n', 'src/b.js': 'b0\n', 'src/old.js': 'old\n', 'src/gone.js': 'gone\n', 'src/keep.js': 'keep\n' }, 'base');
  s.c1 = commit(dir, { 'src/a.js': 'a1\n' }, 'touch a', 395);
  s.c2 = commit(dir, { 'src/b.js': 'b1\n' }, 'other ticket', 3950);
  s.c3 = commit(dir, { 'src/old.js': null, 'src/new.js': 'old\n', 'src/gone.js': null }, 'rename and delete', 395);
  s.c4 = commit(dir, { 'NOTES.md': 'notes\n' }, 'floor commit');
  return s;
}

// --- fake tracker ----------------------------------------------------------------
function makeTracker(body) {
  const t = { body, updatedAt: 'T1', edits: 0, views: 0, writes: [], onView: null, tmpSeen: [] };
  t.set = (b) => { t.body = b; t.updatedAt = 'T' + (Number(t.updatedAt.slice(1)) + 1); };
  t.gh = (args) => {
    const sub = args.slice(0, 2).join(' ');
    if (sub === 'issue view') {
      t.views += 1;
      if (t.onView) t.onView(t, t.views);
      return { status: 0, stdout: JSON.stringify({ body: t.body, updatedAt: t.updatedAt }), stderr: '' };
    }
    if (sub === 'issue edit') {
      const file = args[args.indexOf('--body-file') + 1];
      t.tmpSeen.push(file);
      const text = fs.readFileSync(file, 'utf8');
      t.writes.push(text);
      t.body = text;
      t.edits += 1;
      t.updatedAt = 'T' + (Number(t.updatedAt.slice(1)) + 1);
      return { status: 0, stdout: '', stderr: '' };
    }
    if (sub === 'api graphql') {
      return { status: 0, stdout: JSON.stringify({ data: { repository: { issue: { userContentEdits: { totalCount: t.edits } } } } }), stderr: '' };
    }
    if (sub === 'repo view') return { status: 0, stdout: 'o/r\n', stderr: '' };
    return { status: 1, stdout: '', stderr: 'unexpected: ' + args.join(' ') };
  };
  return t;
}

function facet(name, stamp, cites, text = 'Describes the module.') {
  const cl = cites ? `Cites: ${cites.map((c) => '`' + c + '`').join(', ')}\n\n` : '';
  return `## ${name}\n\n${stamp ? `_as of ${stamp}_\n\n` : ''}${text}\n\n${cl}`;
}
const bodyOf = (...facets) => '# Codebase\n\nIntro line for the map of the codebase.\n\n' + facets.join('');

const fakeGuard = { scan: () => null };

function run(argv, t, extra = {}) {
  const chunks = [];
  const code = mod.main(argv, { gh: t.gh, stdout: { write: (s) => chunks.push(s) }, guard: fakeGuard, ...extra });
  const out = chunks.join('');
  return { code, out, json: JSON.parse(out.trim().split('\n').pop()) };
}

const base = (s, extra = []) => ['check', '--repo', s.dir, '--ticket', '395', '--issue', '5', '--gh-repo', 'o/r', '--floor', s.c4, ...extra];
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'trailhead-facet-touch-files-'));
tmpDirs.push(scratch);
let fileSeq = 0;
function save(text) { const f = path.join(scratch, `f${fileSeq++}.txt`); fs.writeFileSync(f, text); return f; }
const names = (list) => list.map((x) => x.name).sort();

// --- #460: fixtures of the reason rule --------------------------------------------------
function emptyRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trailhead-facet-touch-test-'));
  tmpDirs.push(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  return { dir, c0: commit(dir, files, 'base') };
}
// A merge of a side branch holding `side` files into main after `main` files; `extra` is
// written into the merge commit itself (a change neither parent made).
function mergeSide(dir, branch, { side, main, extra = {}, refs }) {
  git(dir, ['checkout', '-q', '-b', branch]);
  commit(dir, side, `side ${branch}`, 7);
  git(dir, ['checkout', '-q', 'main']);
  commit(dir, main, `main ${branch}`);
  git(dir, ['merge', '-q', '--no-ff', '--no-commit', branch]);
  return commit(dir, extra, `merge ${branch}`, refs);
}
const argsOf = (s, floor, extra = []) => ['check', '--repo', s.dir, '--ticket', '395', '--issue', '5', '--floor', floor, ...extra];
const reasonsOf = (json, name) => (json.reasons || []).find((r) => r.name === name);

const S = mkrepo();

// --- check / restamp: fully qualified trailers (the code is in another repo) ----------
{
  const mk = (remotes) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trailhead-facet-touch-test-'));
    tmpDirs.push(dir);
    git(dir, ['init', '-q', '-b', 'main']);
    for (const [name, url] of remotes) git(dir, ['remote', 'add', name, url]);
    const s = { dir };
    s.c0 = commit(dir, { 'src/a.js': 'a0\n' }, 'base');
    s.full = commit(dir, { 'src/a.js': 'a1\n' }, 'qualified', 'o/r.x#395');
    s.bare = commit(dir, { 'src/b.js': 'b1\n' }, 'bare', 395);
    commit(dir, { 'src/c.js': 'c1\n' }, 'the dot is literal', 'o/rAx#395');
    commit(dir, { 'src/c.js': 'c2\n' }, 'another owner', 'xo/r.x#395');
    commit(dir, { 'src/c.js': 'c3\n' }, 'longer number', 'o/r.x#3950');
    s.tip = commit(dir, { 'NOTES.md': 'notes\n' }, 'floor commit');
    return s;
  };
  const args = (s, ticket, ghRepo) => ['check', '--repo', s.dir, '--ticket', ticket, '--issue', '5', '--floor', s.tip, ...(ghRepo ? ['--gh-repo', ghRepo] : [])];
  const commitsFor = (s, ghRepo) => run(args(s, '395', ghRepo), makeTracker(bodyOf(facet('Alpha', s.c0, ['src/a.js'])))).json.commits;

  const sub = mk([['origin', 'git@github.com:o/module.git']]);
  eq('another repo: the qualified and the bare trailer both count', commitsFor(sub, 'o/r.x'), [sub.full, sub.bare]);
  eq('without --gh-repo only the bare trailer counts', commitsFor(sub), [sub.bare]);

  const t = makeTracker(bodyOf(facet('Alpha', sub.c0, ['src/a.js'])));
  const none = run(args(sub, '7', 'o/r.x'), t);
  ok('an empty set names both forms searched', none.code === 2 && none.json.error.includes('"Refs: #7" or "Refs: o/r.x#7"'));
  const bad = run(args(sub, '395', 'o/r\n.*'), t);
  ok('a malformed --gh-repo is a usage error', bad.code === 2 && /--gh-repo must be owner\/name/.test(bad.json.error));
  const r = run(['restamp', '--repo', sub.dir, '--ticket', '395', '--issue', '5', '--gh-repo', 'o/r.x', '--facet', 'Alpha', '--stamp', sub.tip.slice(0, 12), '--reason', 'src/a.js: same shape'], t);
  eq('restamp accepts the qualified trailer too', [r.code, r.json.status], [0, 'restamped']);
}

// --- check: touched set, flagged vs uncheckable --------------------------------------
{
  const t = makeTracker(bodyOf(
    facet('Alpha', S.c0, ['src/a.js']),
    facet('Beta', S.c0, ['src/b.js']),
    facet('Gamma', null, ['src/a.js']),
    facet('Delta', S.c0, ['nowhere/x.js']),
    facet('Legacy', S.c0, null, 'Reads `src/new.js` and `src/a.js:3-9`.'),
    facet('Renamed', S.c0, ['src/old.js']),
    facet('Deleted', S.c0, ['src/gone.js']),
  ));
  const r = run(base(S), t);
  eq('check: exit 0', r.code, 0);
  eq('check: one JSON line', r.out.trim().split('\n').length, 1);
  eq('check: commits are the anchored Refs set (#3950 excluded)', r.json.commits, [S.c1, S.c3]);
  eq('check: touched covers rename (both sides) and deletion', r.json.touched, ['src/a.js', 'src/gone.js', 'src/new.js', 'src/old.js']);
  eq('check: flagged facets', names(r.json.flagged), ['Alpha', 'Deleted', 'Legacy', 'Renamed']);
  const legacy = r.json.flagged.find((f) => f.name === 'Legacy');
  eq('check: legacy facet falls back to backticked tokens, line suffix stripped', legacy.cites, ['src/a.js', 'src/new.js']);
  eq('check: unstamped and no-paths are uncheckable, not flagged', r.json.uncheckable.map((u) => `${u.name}:${u.reason}`).sort(), ['Delta:no-paths', 'Gamma:unstamped']);
  eq('check: an untouched facet (Beta) is neither flagged nor uncheckable', names(r.json.flagged).includes('Beta') || names(r.json.uncheckable).includes('Beta'), false);
  eq('check: all flagged are pending below the floor', names(r.json.pending), ['Alpha', 'Deleted', 'Legacy', 'Renamed']);
  ok('check: audit line points to the audit verb', /audit verb/.test(r.json.audit) && /Gamma/.test(r.json.audit) && /Delta/.test(r.json.audit));
  ok('check: bodyHash is a sha256', /^[0-9a-f]{64}$/.test(r.json.bodyHash));
}

// --- check: coverage by floor ancestry ----------------------------------------------
{
  const t = makeTracker(bodyOf(facet('Alpha', S.c4, ['src/a.js']), facet('Late', S.c3, ['src/a.js'])));
  const r = run(base(S), t);
  eq('check: stamp at the floor is covered', r.json.flagged.find((f) => f.name === 'Alpha').covered, true);
  eq('check: stamp before the floor is not covered', r.json.flagged.find((f) => f.name === 'Late').covered, false);
  eq('check: pending lists only the uncovered', names(r.json.pending), ['Late']);
  eq('check: no uncheckable gives a null audit', r.json.audit, null);
  const pr = run(base(S).map((a) => (a === S.c4 ? S.c1 : a)), t);
  eq('check: a fork-point floor clears a stamp at the fork point', names(pr.json.pending), []);
}

// --- check: live read, usage errors, duplicates, bad stamps ---------------------------
{
  const t = makeTracker(bodyOf(facet('Alpha', S.c0, ['src/a.js'])));
  eq('live: first run pending', names(run(base(S), t).json.pending), ['Alpha']);
  t.set(bodyOf(facet('Alpha', S.c4, ['src/a.js'])));
  eq('live: the body changed between calls is seen', names(run(base(S), t).json.pending), []);
  const noFloor = run(['check', '--repo', S.dir, '--ticket', '395', '--issue', '5'], t);
  eq('usage: no --floor is exit 2', noFloor.code, 2);
  eq('usage: --floor error is JSON', typeof noFloor.json.error, 'string');
  const none = run(['check', '--repo', S.dir, '--ticket', '77', '--issue', '5', '--floor', S.c4], t);
  eq('check: an empty commit set is exit 2 status error', [none.code, none.json.status], [2, 'error']);
  const badFloor = run(['check', '--repo', S.dir, '--ticket', '395', '--issue', '5', '--floor', 'nonsense'], t);
  eq('check: an unresolvable floor is exit 2', badFloor.code, 2);
  t.set(bodyOf(facet('Dup', S.c4, ['src/a.js']), facet('Dup', S.c4, ['src/b.js'])));
  const dup = run(base(S), t);
  ok('check: duplicate facet names fail closed', dup.code === 2 && dup.json.status === 'error' && /Dup/.test(dup.json.error));
  t.set(bodyOf(facet('Unknown', 'deadbee', ['src/a.js'])));
  eq('check: an unknown stamp is never covered', run(base(S), t).json.flagged[0].covered, false);
  const same = bodyOf(facet('Alpha', S.c0, ['src/a.js']));
  t.set(same);
  const h1 = run(base(S), t).json.bodyHash;
  t.set(same + 'extra line\n');
  ok('check: bodyHash changes with the body', run(base(S), t).json.bodyHash !== h1);
  t.set('');
  const empty = run(base(S), t);
  eq('check: a failed or empty read is exit 2', empty.code, 2);
}

// --- check: text hash ignores the stamp line ------------------------------------------
{
  const t = makeTracker(bodyOf(facet('Alpha', S.c0, ['src/a.js'])));
  const h0 = run(base(S), t).json.flagged[0].textHash;
  t.set(bodyOf(facet('Alpha', S.c4, ['src/a.js'])));
  eq('hash: a stamp-only move keeps the text hash', run(base(S), t).json.flagged[0].textHash, h0);
  t.set(bodyOf(facet('Alpha', S.c4, ['src/a.js'], 'Other words.')));
  ok('hash: a text change changes it', run(base(S), t).json.flagged[0].textHash !== h0);
}

// --- check: comment lines and --before ---------------------------------------------
const PATCHED = (n) => `Codebase: ${n} patched`;
const RESTAMPED = (n, f = 'src/a.js') => `Codebase: ${n} restamped, no change (${f}: only a comment changed)`;
const withComment = (lines, before) => ['--comment-file', save(lines.join('\n') + '\n'), ...(before ? ['--before', before] : [])];
const snapshot = (t) => save(JSON.stringify(run(base(S), t).json));
const problems = (r, name) => (r.json.pending.find((p) => p.name === name) || { problems: [] }).problems;

{
  // Without --before: exactly one well-formed line per flagged facet.
  const t = makeTracker(bodyOf(facet('Alpha', S.c4, ['src/a.js'])));
  eq('lines: a patched line passes', names(run(base(S, withComment([PATCHED('Alpha')])), t).json.pending), []);
  eq('lines: a restamped line with a touched file and reason passes', names(run(base(S, withComment([RESTAMPED('Alpha')])), t).json.pending), []);
  eq('lines: a missing line is pending', names(run(base(S, withComment(['nothing here'])), t).json.pending), ['Alpha']);
  eq('lines: a duplicate line is pending', names(run(base(S, withComment([PATCHED('Alpha'), PATCHED('Alpha')])), t).json.pending), ['Alpha']);
  eq('lines: a restamp for a file the facet does not cite is pending', names(run(base(S, withComment([RESTAMPED('Alpha', 'src/b.js')])), t).json.pending), ['Alpha']);
  eq('lines: a restamp without a reason is pending', names(run(base(S, withComment(['Codebase: Alpha restamped, no change (src/a.js: )'])), t).json.pending), ['Alpha']);
  ok('lines: lineProblems is reported', run(base(S, withComment(['x'])), t).json.lineProblems.length === 1);
}

{
  // An already-covered facet with an invented patched line stays pending.
  const t = makeTracker(bodyOf(facet('Alpha', S.c4, ['src/a.js'])));
  const before = snapshot(t);
  eq('before: invented patched line on unchanged text is pending', names(run(base(S, withComment([PATCHED('Alpha')], before)), t).json.pending), ['Alpha']);
  eq('before: the same facet with a reasoned restamp passes', names(run(base(S, withComment([RESTAMPED('Alpha')], before)), t).json.pending), []);
}

{
  // A stamp-only move: patched is refused, restamped passes.
  const t = makeTracker(bodyOf(facet('Alpha', S.c0, ['src/a.js'])));
  const before = snapshot(t);
  t.set(bodyOf(facet('Alpha', S.c4, ['src/a.js'])));
  eq('before: a stamp-only move with a patched line is pending', names(run(base(S, withComment([PATCHED('Alpha')], before)), t).json.pending), ['Alpha']);
  eq('before: a stamp-only move with a restamped line passes', names(run(base(S, withComment([RESTAMPED('Alpha')], before)), t).json.pending), []);
  // A text patch plus the stamp move: patched passes, restamped is refused.
  t.set(bodyOf(facet('Alpha', S.c4, ['src/a.js'], 'New words about a.')));
  eq('before: changed text with a patched line passes', names(run(base(S, withComment([PATCHED('Alpha')], before)), t).json.pending), []);
  eq('before: changed text with a restamped line is pending', names(run(base(S, withComment([RESTAMPED('Alpha')], before)), t).json.pending), ['Alpha']);
  // Changed text below the floor is not covered.
  t.set(bodyOf(facet('Alpha', S.c3, ['src/a.js'], 'New words about a.')));
  eq('before: patched text but stamp below the floor is pending', names(run(base(S, withComment([PATCHED('Alpha')], before)), t).json.pending), ['Alpha']);
}

{
  // An unchanged facet below the floor with a restamped line stays pending.
  const t = makeTracker(bodyOf(facet('Alpha', S.c0, ['src/a.js'])));
  const before = snapshot(t);
  eq('before: unchanged below the floor, restamped line, is pending', names(run(base(S, withComment([RESTAMPED('Alpha')], before)), t).json.pending), ['Alpha']);
}

{
  // The cite was dropped after the first run: still judged, needs a patched line.
  const t = makeTracker(bodyOf(facet('Alpha', S.c0, ['src/a.js'])));
  const before = snapshot(t);
  t.set(bodyOf(facet('Alpha', S.c4, ['src/keep.js'], 'Now about keep.')));
  eq('before: a dropped cite is still judged', names(run(base(S, withComment(['none'], before)), t).json.pending), ['Alpha']);
  eq('before: a dropped cite needs, and takes, a patched line', names(run(base(S, withComment([PATCHED('Alpha')], before)), t).json.pending), []);
}

{
  // Removed facet: a patched line, no coverage required; a rename needs both names.
  const t = makeTracker(bodyOf(facet('Alpha', S.c0, ['src/a.js']), facet('Other', S.c4, ['src/keep.js'])));
  const before = snapshot(t);
  t.set(bodyOf(facet('Other', S.c4, ['src/keep.js'])));
  eq('before: a removed facet without a line is pending', names(run(base(S, withComment(['none'], before)), t).json.pending), ['Alpha']);
  eq('before: a removed facet with a patched line passes', names(run(base(S, withComment([PATCHED('Alpha')], before)), t).json.pending), []);
  eq('before: a removed facet does not accept a restamp', names(run(base(S, withComment([RESTAMPED('Alpha')], before)), t).json.pending), ['Alpha']);
  t.set(bodyOf(facet('Alpha Two', S.c4, ['src/a.js']), facet('Other', S.c4, ['src/keep.js'])));
  eq('before: a rename with only the old name is pending', names(run(base(S, withComment([PATCHED('Alpha')], before)), t).json.pending), ['Alpha Two']);
  eq('before: a rename needs a patched line for both names', names(run(base(S, withComment([PATCHED('Alpha'), PATCHED('Alpha Two')], before)), t).json.pending), []);
}

{
  // The baseline does not depend on the floor or the commits: the snapshot stays valid and
  // the rest is judged live. Refused only when it is not this ticket's, or has no baseline.
  const t = makeTracker(bodyOf(facet('Alpha', S.c0, ['src/a.js'])));
  const before = snapshot(t);
  const otherFloor = run(base(S, ['--before', before]).map((a) => (a === S.c4 ? S.c3 : a)), t);
  eq('before: another floor is accepted and judged on the live floor', [otherFloor.code, otherFloor.json.floor, names(otherFloor.json.pending)], [0, S.c3, ['Alpha']]);
  const stale = JSON.parse(fs.readFileSync(before, 'utf8'));
  const f = save(JSON.stringify({ ...stale, commits: [S.c1] }));
  const otherSet = run(base(S, ['--before', f]), t);
  eq('before: another commit set is accepted, the live commits are used', [otherSet.code, otherSet.json.commits], [0, [S.c1, S.c3]]);
  const refused = (label, snap) => eq(`before: ${label} is exit 2`, run(base(S, ['--before', save(snap)]), t).code, 2);
  refused('another ticket', JSON.stringify({ ...stale, ticket: 1 }));
  refused('another codebase issue', JSON.stringify({ ...stale, issue: 6 }));
  refused('a file with no baseline', JSON.stringify({ ...stale, baseline: undefined }));
  refused('a broken baseline entry', JSON.stringify({ ...stale, baseline: [null] }));
  refused('a malformed snapshot', '{nope');

  // The old stamps survive the patch, also through a later JSON reused as --before.
  t.set(bodyOf(facet('Alpha', S.c4, ['src/a.js'])));
  const second = run(base(S, ['--before', before]), t).json;
  eq('before: the output carries the original baseline', second.baseline, stale.baseline);
  const third = run(base(S, ['--before', save(JSON.stringify(second))]), t).json;
  eq('before: a later JSON reused as --before keeps it', third.baseline, stale.baseline);
}

// --- restamp ------------------------------------------------------------------------
const rbase = (extra) => ['restamp', '--repo', S.dir, '--ticket', '395', '--issue', '5', '--gh-repo', 'o/r', '--facet', 'Alpha', '--stamp', S.c4.slice(0, 12), ...extra];
const REASON = ['--reason', 'src/a.js: only a comment changed'];
const BODY0 = bodyOf(facet('Alpha', S.c0, ['src/a.js', 'src/keep.js'], 'Alpha text line.'), facet('Other', S.c0, ['src/b.js']));

{
  for (const [label, extra] of [
    ['no reason', []],
    ['empty reason', ['--reason', '']],
    ['no colon', ['--reason', 'src/a.js only']],
    ['empty why', ['--reason', 'src/a.js:   ']],
    ['not a touched cite', ['--reason', 'src/keep.js: untouched file']],
    ['a file the facet does not cite', ['--reason', 'src/b.js: cited elsewhere']],
  ]) {
    const t = makeTracker(BODY0);
    const r = run(rbase(extra), t);
    ok(`restamp: ${label} is refused, exit 2, nothing written`, r.code === 2 && t.writes.length === 0 && t.body === BODY0);
  }
  const t = makeTracker(BODY0);
  const unknown = run(rbase(REASON).map((a) => (a === 'Alpha' ? 'Nope' : a)), t);
  ok('restamp: an unknown facet is refused', unknown.code === 2 && t.writes.length === 0);
  const badStamp = run(rbase(REASON).map((a) => (a === S.c4.slice(0, 12) ? 'zzzz' : a)), t);
  ok('restamp: a bad stamp is refused', badStamp.code === 2 && t.writes.length === 0);
}

{
  // The cite was dropped between the first read and the write: refused on the fresh body.
  const t = makeTracker(BODY0);
  t.onView = (tr, n) => {
    if (n === 2) tr.set(bodyOf(facet('Alpha', S.c0, ['src/keep.js'], 'Alpha text line.'), facet('Other', S.c0, ['src/b.js'])));
  };
  const r = run(rbase(REASON), t);
  ok('restamp: a concurrent edit dropping the cite is refused on the fresh body', r.code === 2 && r.json.status === 'refused' && t.writes.length === 0);
}

{
  const t = makeTracker(BODY0);
  const r = run(rbase(REASON), t);
  eq('restamp: ok exit 0', r.code, 0);
  eq('restamp: prints the Codebase line', r.json, { status: 'restamped', line: 'Codebase: Alpha restamped, no change (src/a.js: only a comment changed)' });
  eq('restamp: one write', t.writes.length, 1);
  const facets = require(path.resolve(__dirname, '..', '..', 'templates', 'trailhead-issue-body.js')).facetsOf;
  const old = facets(BODY0);
  const now = facets(t.writes[0]);
  eq('restamp: the stamp moved (resolved short sha kept as given)', now.find((f) => f.name === 'Alpha').sha, S.c4.slice(0, 12));
  const strip = (txt) => txt.replace(/_as of [0-9a-f]+_/, '').replace(/\s+/g, ' ').trim();
  eq('restamp: the text is unchanged apart from the stamp', strip(now.find((f) => f.name === 'Alpha').text), strip(old.find((f) => f.name === 'Alpha').text));
  eq('restamp: other facets untouched', now.find((f) => f.name === 'Other'), old.find((f) => f.name === 'Other'));
  eq('restamp: the preamble is untouched', t.writes[0].split('## ')[0], BODY0.split('## ')[0]);
  const after = run(base(S, withComment([r.json.line])), t);
  ok('restamp: check then clears the facet', names(after.json.pending).length === 0 && after.json.flagged[0].covered === true);
}

// --- restamp: a reason for every changed cited file ---------------------------------------
const restampArgs = (s, facetName, stamp, reasons) => ['restamp', '--repo', s.dir, '--ticket', '395', '--issue', '5', '--facet', facetName, '--stamp', stamp, ...reasons.flatMap((r) => ['--reason', r])];
{
  // a cite with a space is dropped by the sanitiser: a spaced path comes from a cited directory
  const spaced = 'dir/my notes (v2).md';
  const s = emptyRepo({ 'x.js': '0\n', 'y.js': '0\n', 'z.js': '0\n', 'q.js': '0\n', [spaced]: '0\n' });
  commit(s.dir, { 'x.js': '1\n', [spaced]: '1\n' }, 'own', 395);
  const tip = commit(s.dir, { 'y.js': '1\n' }, 'outside');
  const body = bodyOf(facet('Alpha', s.c0, ['x.js', 'y.js', 'q.js', 'dir']), facet('Unflagged', s.c0, ['y.js']), facet('Still', s.c0, ['z.js']));
  const refused = (label, reasons, pattern, name = 'Alpha') => {
    const t = makeTracker(body);
    const r = run(restampArgs(s, name, tip, reasons), t);
    ok(`restamp: ${label} is refused and writes nothing: ${r.json.error}`, r.code === 2 && r.json.status === 'refused' && t.writes.length === 0 && pattern.test(r.json.error));
  };
  const all = [`${spaced}: reflowed`, 'x.js: renamed a local: same shape, (mostly); no more', 'y.js: version bump only'];
  refused('one reason for three changed files', all.slice(0, 1), /no reason for x\.js, y\.js/);
  refused('an unknown file', [...all, 'nope.js: x'], /nope\.js/);
  refused('the same file twice', [...all, 'x.js: again'], /twice/);
  refused('an empty reason among several', [...all.slice(0, 2), 'y.js:  '], /non-empty/);
  refused('a line break in a reason', [...all.slice(0, 2), 'y.js: one\ntwo'], /line break/);
  refused('a reason that reads back as two entries', ['x.js: a; q.js: b', all[0], all[2]], /read back/);
  refused('only an unchanged cite', ['z.js: same'], /changed or touched/, 'Still');
  const t = makeTracker(body);
  const r = run(restampArgs(s, 'Alpha', tip, [...all, 'q.js: an extra reason on a cited file']), t);
  eq('restamp: several reasons make one line', r.json, { status: 'restamped', line: `Codebase: Alpha restamped, no change (${[...all, 'q.js: an extra reason on a cited file'].join('; ')})` });
  const u = run(restampArgs(s, 'Unflagged', tip, ['y.js: version bump only']), makeTracker(body));
  eq('restamp: an unflagged facet with a changed cite is accepted', [u.code, u.json.status], [0, 'restamped']);
}

{
  const s = emptyRepo({ 'x.js': '0\n', 'y.js': '0\n' });
  const fork = commit(s.dir, { 'n.js': 'n\n' }, 'fork point');
  git(s.dir, ['checkout', '-q', '-b', 'ticket']);
  commit(s.dir, { 'x.js': '1\n' }, 'own x', 395);
  commit(s.dir, { 'y.js': '1\n' }, 'own y', 395);
  for (const [label, stamp] of [['behind the fork point', s.c0], ['at the fork point, not moving', fork]]) {
    const t = makeTracker(bodyOf(facet('Alpha', stamp, ['x.js', 'y.js'])));
    const one = run(restampArgs(s, 'Alpha', fork, ['x.js: same']), t);
    ok(`restamp: fork point, stamp ${label}: one reason of two is refused`, one.code === 2 && /no reason for y\.js/.test(one.json.error) && t.writes.length === 0);
    eq(`restamp: fork point, stamp ${label}: both reasons pass`, run(restampArgs(s, 'Alpha', fork, ['x.js: same', 'y.js: same']), t).code, 0);
  }
}

// --- final check: a reason for every changed cited file, and who moved the stamp ----------
{
  const s = emptyRepo({ 'x.js': '0\n', 'y.js': '0\n', 'z.js': '0\n' });
  const own = commit(s.dir, { 'x.js': '1\n' }, 'own', 395);
  const tip = commit(s.dir, { 'y.js': '1\n' }, 'outside', 7);
  const alpha = (stamp, text, cites = ['x.js', 'y.js']) => facet('Alpha', stamp, cites, text);
  const wye = (stamp, text) => facet('Wye', stamp, ['y.js'], text);
  const zed = (stamp) => facet('Zed', stamp, ['z.js']);
  const start = bodyOf(alpha(s.c0), wye(s.c0), zed(s.c0));
  const t = makeTracker(start);
  const before = save(JSON.stringify(run(argsOf(s, tip), t).json));
  const final = (body, lines, extra = ['--before', before]) => {
    t.set(body);
    return run(argsOf(s, tip, [...extra, '--comment-file', save(lines.join('\n') + '\n')]), t);
  };
  const pendingOf = (body, lines) => names(final(body, lines).json.pending);
  const YES = 'Codebase: Alpha patched (y.js: version bump only)';
  const patched = bodyOf(alpha(tip, 'New words.'), wye(s.c0), zed(s.c0));
  const restamped = bodyOf(alpha(tip), wye(s.c0), zed(s.c0));
  eq('reason: a patch without it stays pending', pendingOf(patched, ['Codebase: Alpha patched']), ['Alpha']);
  ok('reason: the problem names the file', /no reason for y\.js/.test(problems(final(patched, ['Codebase: Alpha patched']), 'Alpha').join()));
  eq('reason: a patch with it clears', pendingOf(patched, [YES]), []);
  eq('reason: a restamp with one of two stays pending', pendingOf(restamped, ['Codebase: Alpha restamped, no change (x.js: same)']), ['Alpha']);
  eq('reason: a restamp with both clears', pendingOf(restamped, ['Codebase: Alpha restamped, no change (x.js: same; y.js: same)']), []);
  // the union of the old and the new cites
  eq('cites: a dropped cite still needs its reason', pendingOf(bodyOf(alpha(tip, 'New.', ['x.js']), wye(s.c0), zed(s.c0)), ['Codebase: Alpha patched']), ['Alpha']);
  eq('cites: a dropped cite takes its reason', pendingOf(bodyOf(alpha(tip, 'New.', ['x.js']), wye(s.c0), zed(s.c0)), [YES]), []);
  // moved, not flagged
  const wMoved = bodyOf(alpha(tip, 'New.'), wye(tip), zed(s.c0));
  eq('moved: no line is pending', pendingOf(wMoved, [YES]), ['Wye']);
  ok('moved: asks for an own line or a `moved by` line', /moved by #<n>/.test(problems(final(wMoved, [YES]), 'Wye').join()));
  eq('moved: a line naming another ticket clears, no reason asked', pendingOf(wMoved, [YES, 'Codebase: Wye moved by #7']), []);
  eq('moved: a qualified reference too', pendingOf(wMoved, [YES, 'Codebase: Wye moved by own/repo#7']), []);
  eq('moved: a line naming this ticket is pending', pendingOf(wMoved, [YES, 'Codebase: Wye moved by #395']), ['Wye']);
  eq('moved: a malformed line is pending', pendingOf(wMoved, [YES, 'Codebase: Wye moved by someone']), ['Wye']);
  eq('moved: an own restamp is judged, reason included', pendingOf(wMoved, [YES, 'Codebase: Wye restamped, no change (y.js: same)']), []);
  eq('moved: an own line of the wrong kind is pending', pendingOf(wMoved, [YES, 'Codebase: Wye patched (y.js: same)']), ['Wye']);
  const wPatched = bodyOf(alpha(tip, 'New.'), wye(tip, 'Other.'), zed(s.c0));
  eq('moved: an own patch needs its reason', pendingOf(wPatched, [YES, 'Codebase: Wye patched']), ['Wye']);
  eq('moved: an own patch with its reason clears', pendingOf(wPatched, [YES, 'Codebase: Wye patched (y.js: handled in #7)']), []);
  const zMoved = bodyOf(alpha(tip, 'New.'), wye(s.c0), zed(tip));
  eq('moved: nothing changed, a restamp on a cited file is accepted', pendingOf(zMoved, [YES, 'Codebase: Zed restamped, no change (z.js: same)']), []);
  eq('moved: a flagged facet with only `moved by` is pending', pendingOf(patched, ['Codebase: Alpha moved by #7']), ['Alpha']);
  eq('moved: by both, the own line decides and either kind is accepted', pendingOf(patched, ['Codebase: Alpha restamped, no change (x.js: same; y.js: handled in #7)', 'Codebase: Alpha moved by #7']), []);
  eq('moved: by both, the reasons are still asked', pendingOf(patched, ['Codebase: Alpha patched', 'Codebase: Alpha moved by #7']), ['Alpha']);
  eq('moved: a longer form of the same sha is no move', pendingOf(bodyOf(alpha(tip, 'New.'), wye(s.c0.slice(0, 9)), zed(s.c0)), [YES]), []);
  // renamed or removed
  const renamed = bodyOf(facet('Beta', tip, ['x.js', 'y.js']), wye(s.c0), zed(s.c0));
  eq('renamed: the old name needs the reason', pendingOf(renamed, ['Codebase: Alpha patched', 'Codebase: Beta patched']), ['Alpha']);
  eq('renamed: asked once, under the old name', pendingOf(renamed, [YES, 'Codebase: Beta patched']), []);
  eq('removed: a flagged facet is not excused by `moved by`', pendingOf(bodyOf(wye(s.c0), zed(s.c0)), ['Codebase: Alpha moved by #7']), ['Alpha']);
  const noWye = bodyOf(alpha(tip, 'New.'), zed(s.c0));
  eq('removed: unflagged, stamp behind the floor, is pending', pendingOf(noWye, [YES]), ['Wye']);
  eq('removed: it needs the reason', pendingOf(noWye, [YES, 'Codebase: Wye patched']), ['Wye']);
  eq('removed: a patched line with the reason clears', pendingOf(noWye, [YES, 'Codebase: Wye patched (y.js: dropped with the module)']), []);
  eq('removed: a `moved by` line clears', pendingOf(noWye, [YES, 'Codebase: Wye moved by #5']), []);
  t.set(bodyOf(wye(tip)));
  const covered = save(JSON.stringify(run(argsOf(s, tip), t).json));
  eq('removed: unflagged, stamp covering the floor, asks nothing', names(final(bodyOf(zed(s.c0)), ['none'], ['--before', covered]).json.pending), []);
  // the posted comment plus a supplemental one
  const posted = save(`Codebase: Alpha patched\n`);
  const supplement = (lines) => final(patched, lines, ['--before', before, '--comment-file', posted]);
  eq('supplement: a later line replaces the earlier one', names(supplement([YES]).json.pending), []);
  eq('supplement: a facet it does not restate keeps the posted line', names(supplement(['nothing']).json.pending), ['Alpha']);
  eq('supplement: two lines in one file stay an error', names(supplement([YES, YES]).json.pending), ['Alpha']);
  const moved = save(`${YES}\nCodebase: Wye moved by #7\n`);
  eq('supplement: a `moved by` line of the posted comment survives', names(final(wMoved, ['nothing'], ['--before', before, '--comment-file', moved]).json.pending), []);
  // without --before the lines are still judged, and the output says what was not checked
  final(wMoved, ['none']); // Alpha and Wye are recorded as pending; a run without --before judges Alpha only
  const bare = final(patched, ['Codebase: Alpha patched'], []);
  eq('no --before: judged on the lines alone', [names(bare.json.pending), bare.json.warnings.length], [[], 1]);
  ok('no --before: warns that earlier changes were not checked', /--before/.test(bare.json.warnings[0]));
  ok('no --before: names the facets the record drops', /no longer recorded as pending: Wye$/.test(bare.json.warnings[0]));
  ok('with --before: no warning', !('warnings' in final(patched, [YES]).json));
  eq('plain check: no warning', 'warnings' in run(argsOf(s, tip), t).json, false);
  fs.rmSync(path.join(s.dir, '.trailhead'), { recursive: true });
  fs.writeFileSync(path.join(s.dir, '.trailhead'), 'not a directory');
  const both = final(patched, [YES], []).json.warnings;
  ok('no --before: the warning survives next to a failed record', both.length === 2 && /--before/.test(both[0]) && /facet-check\.json/.test(both[1]));
}

// --- final check: a stamp that was not there, a cite added, a legacy facet, fork point ----
{
  const s = emptyRepo({ 'x.js': '0\n', 'y.js': '0\n', 'w.js': '0\n' });
  git(s.dir, ['checkout', '-q', '-b', 'side']);
  const side = commit(s.dir, { 'side.js': 's\n' }, 'side only');
  git(s.dir, ['checkout', '-q', 'main']);
  const own = commit(s.dir, { 'x.js': '1\n' }, 'own', 395);
  const tip = commit(s.dir, { 'y.js': '1\n', 'w.js': '1\n' }, 'outside', 7);
  const make = (stamps, legacyText) => bodyOf(
    facet('None', stamps.none, ['x.js'], stamps.none === tip ? 'Another ticket\'s words.' : 'Words.'), facet('Unknown', stamps.unknown, ['x.js', 'y.js'], stamps.unknown === tip ? 'Another ticket\'s words.' : 'Words.'), facet('Side', stamps.side, ['x.js', 'y.js']),
    facet('Added', stamps.added, stamps.added === tip ? ['x.js', 'w.js'] : ['x.js'], 'Words.'), facet('Legacy', stamps.legacy, null, legacyText),
  );
  const old = { none: null, unknown: 'deadbee', side, added: s.c0, legacy: s.c0 };
  const t = makeTracker(make(old, 'Reads `x.js`.'));
  const before = save(JSON.stringify(run(argsOf(s, tip), t).json));
  t.set(make({ none: tip, unknown: tip, side: tip, added: tip, legacy: tip }, 'Reads `x.js` and `y.js`.'));
  // restamps: Side's text is unchanged; None's and Unknown's was changed by the ticket their `moved by` names
  const lines = [...['None', 'Unknown', 'Side'].map((n) => `Codebase: ${n} restamped, no change (x.js: same)`), ...['Added', 'Legacy'].map((n) => `Codebase: ${n} patched`)];
  const r = run(argsOf(s, tip, ['--before', before, '--comment-file', save([...lines, 'Codebase: Side moved by #7', 'Codebase: Unknown moved by #7', 'Codebase: None moved by #7'].join('\n'))]), t).json;
  eq('added cite and legacy facet: the change shows up at the final check', names(r.pending), ['Added', 'Legacy']);
  eq('uncomparable stamps: reported, nothing pending because of them', r.uncompared.map((u) => `${u.name}:${u.reason}`), ['None:unstamped', 'Unknown:unknown', 'Side:not-ancestor']);
}

{
  const s = emptyRepo({ 'x.js': '0\n', 'y.js': '0\n' });
  const fork = commit(s.dir, { 'n.js': 'n\n' }, 'fork point');
  git(s.dir, ['checkout', '-q', '-b', 'ticket']);
  commit(s.dir, { 'x.js': '1\n' }, 'own x', 395);
  commit(s.dir, { 'y.js': '1\n' }, 'own y', 395);
  const t = makeTracker(bodyOf(facet('Alpha', fork, ['x.js', 'y.js'])));
  const before = save(JSON.stringify(run(argsOf(s, fork), t).json));
  const pendingOf = (line) => names(run(argsOf(s, fork, ['--before', before, '--comment-file', save(line + '\n')]), t).json.pending);
  eq('fork point, stamp not moving: one reason of two is pending', pendingOf('Codebase: Alpha restamped, no change (x.js: same)'), ['Alpha']);
  eq('fork point, stamp not moving: both clear', pendingOf('Codebase: Alpha restamped, no change (x.js: same; y.js: same)'), []);
  const claimed = 'Codebase: Alpha patched\nCodebase: Alpha moved by #999';
  eq('fork point, stamp not moving: `moved by` does not lift the kind check', pendingOf(claimed), ['Alpha']);
  t.set(bodyOf(facet('Alpha', fork, ['x.js', 'y.js'], 'Patched again at the same commit.')));
  const both = 'Codebase: Alpha restamped, no change (x.js: same; y.js: same)';
  eq('same commit, text changed: a restamp needs the `moved by` line', [pendingOf(both), pendingOf(`${both}\nCodebase: Alpha moved by #999`)], [['Alpha'], []]);
  eq('no baseline: no kind to lift, the same lines pass', names(run(argsOf(s, fork, ['--comment-file', save(claimed + '\n')]), t).json.pending), []);
}
// --- the line grammar, at the check -------------------------------------------------------
{
  const spaced = 'dir/my notes (v2).md';
  const s = emptyRepo({ 'x.js': '0\n', [spaced]: '0\n', 'dir/a': '0\n', 'dir/a: b': '0\n' });
  const tip = commit(s.dir, { 'x.js': '1\n', [spaced]: '1\n', 'dir/a': '1\n', 'dir/a: b': '1\n' }, 'own', 395);
  const t = makeTracker(bodyOf(facet('Alpha', tip, ['x.js', 'dir'])));
  const pendingOf = (rest) => names(run(argsOf(s, tip, ['--comment-file', save(`Codebase: Alpha ${rest}\n`)]), t).json.pending);
  const full = `(${spaced}: a: b, c; d (e) f); x.js: same)`;
  for (const rest of [`restamped, no change ${full}`, `patched ${full}`, 'patched', 'restamped, no change (x.js: one reason)']) {
    eq(`grammar: accepted: ${rest}`, pendingOf(rest), []);
  }
  eq('grammar: two known files at one position are refused', pendingOf('patched (dir/a: b: z)'), ['Alpha']);
  for (const rest of ['restamped, no change (nope.js: x)', 'restamped, no change (x.js: )', 'patched (x.js: a; x.js: b)', 'patched ()', 'patched (x.js: a', 'restamped, no change']) {
    eq(`grammar: refused: ${rest}`, pendingOf(rest), ['Alpha']);
  }
}

// --- select: the facets citing files the change will touch -----------------------------
const sel = (extra) => ['select', '--repo', S.dir, '--issue', '5', '--gh-repo', 'o/r', ...extra];
{
  const t = makeTracker(bodyOf(
    facet('Alpha', S.c0, ['src/a.js']),
    facet('Fresh', S.c4, ['src/a.js']),
    facet('Beta', S.c4, ['src/b.js']),
    facet('Dir', S.c0, ['src']),
    facet('Unst', null, ['src/a.js']),
    facet('Legacy', S.c4, null, 'Reads `src/a.js`.'),
    facet('Comma', S.c4, ['docs/a,b.md']),
  ));
  const r = run(sel(['--file', 'src/a.js']), t);
  eq('select: exit 0, one JSON line', [r.code, r.out.trim().split('\n').length], [0, 1]);
  eq('select: status ok and head', [r.json.status, r.json.head], ['ok', S.c4]);
  eq('select: only the facets citing a candidate (a directory cite matches files under it)', names(r.json.selected), ['Alpha', 'Dir', 'Fresh', 'Legacy', 'Unst']);
  const by = (n) => r.json.selected.find((x) => x.name === n);
  eq('select: statuses', ['Alpha', 'Fresh', 'Unst', 'Dir'].map((n) => by(n).status), ['stale', 'current', 'unstamped', 'stale']);
  eq('select: cites are the matched candidates', by('Alpha').cites, ['src/a.js']);
  eq('select: changed files of a stale facet', by('Alpha').changed, ['src/a.js']);
  ok('select: facet text is carried', /Describes the module/.test(by('Alpha').text) && by('Alpha').stamp === S.c0);
  eq('select: one warning per stale facet, none for a current one', r.json.warnings, [
    `Alpha stale since ${S.c0}: src/a.js`,
    `Dir stale since ${S.c0}: src/a.js, src/b.js, src/gone.js, src/new.js, src/old.js`,
  ]);
  ok('select: unstamped facet gives the audit pointer, not a warning', /audit verb/.test(r.json.audit) && /Unst/.test(r.json.audit) && !r.json.warnings.some((w) => w.startsWith('Unst')));
  eq('select: candidates echoed', r.json.candidates, ['src/a.js']);
  eq('select: never writes to the tracker', [t.writes.length, t.edits], [0, 0]);
  const none = run(sel([]), t);
  eq('select: no candidates is an empty selection, exit 0', [none.code, none.json.selected, none.json.warnings], [0, [], []]);
  const other = run(sel(['--file', 'NOTES.md']), t);
  eq('select: no matching facet is an empty selection', [other.code, other.json.selected], [0, []]);
  const comma = run(sel(['--file', 'docs/a,b.md', '--file', 'src/b.js']), t);
  eq('select: repeatable --file keeps a comma path whole', [names(comma.json.selected), comma.json.candidates], [['Beta', 'Comma', 'Dir'], ['docs/a,b.md', 'src/b.js']]);
  const text = run(sel(['--text-file', save('Change `src/b.js` and `not a path` here.\n')]), t);
  eq('select: backticked paths of the text file are candidates', [names(text.json.selected), text.json.candidates], [['Beta', 'Dir'], ['src/b.js']]);
  const bad = run(['select', '--repo', S.dir, '--gh-repo', 'o/r', '--file', 'x'], t);
  eq('select: a missing --issue is exit 2', [bad.code, bad.json.status], [2, 'error']);
  const nofile = run(sel(['--text-file', path.join(scratch, 'nope.txt')]), t);
  eq('select: an unreadable --text-file is exit 2', [nofile.code, nofile.json.status], [2, 'error']);
  t.set('');
  eq('select: a failed read is exit 2', run(sel(['--file', 'src/a.js']), t).code, 2);
  const tc = makeTracker(bodyOf(facet('Dup', S.c4, ['src/a.js']), facet('Dup', S.c4, ['src/b.js'])));
  eq('select: duplicate facet names fail closed', run(sel(['--file', 'src/a.js']), tc).code, 2);
}

// --- log.showSignature=true: signature checks must not leak into parsed output ---
// Same history as S, but SSH-signed in a repo whose local config turns the setting on. The
// key is generated here, so nothing of the developer's own git config or keys is used.
function makeSigning() {
  const kd = fs.mkdtempSync(path.join(os.tmpdir(), 'trailhead-facet-touch-key-'));
  tmpDirs.push(kd);
  const key = path.join(kd, 'id');
  const gen = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'facet-test', '-f', key], { stdio: 'ignore' });
  if (gen.error || gen.status !== 0) return null;
  const allowed = path.join(kd, 'allowed_signers');
  fs.writeFileSync(allowed, `facet@example.com ${fs.readFileSync(key + '.pub', 'utf8').trim()}\n`);
  return { key, allowed };
}
const signingKit = makeSigning();
if (!signingKit) {
  console.log('SKIP facet-touch: log.showSignature cases (ssh-keygen is missing or failed)');
} else {
  signing = signingKit;
  const G = mkrepo();
  signing = null;
  // The setting must really change plain `git log` / `git show` output, or this proves nothing.
  ok('signed fixture: plain git log prints a signature line', /signature/i.test(git(G.dir, ['log', '--format=%H', '-n', '1'])));
  ok('signed fixture: plain git show prints a signature line', /signature/i.test(git(G.dir, ['show', '--format=', '--name-only', G.c3])));
  ok('unsigned fixture: plain git log prints none', !/signature/i.test(git(S.dir, ['log', '--format=%H', '-n', '1'])));
  const body = bodyOf(facet('Alpha', G.c0, ['src/a.js']), facet('Renamed', G.c0, ['src/old.js']), facet('Beta', G.c0, ['src/b.js']));
  const onRun = run(base(G), makeTracker(body));
  const offRun = run(base(S), makeTracker(body.split(G.c0).join(S.c0)));
  eq('signed check: exit 0', onRun.code, 0);
  eq('signed check: commits are the bare shas of the Refs set', onRun.json.commits, [G.c1, G.c3]);
  eq('signed check: same touched set as with the setting off', onRun.json.touched, offRun.json.touched);
  eq('signed check: same flagged facets as with the setting off', names(onRun.json.flagged), names(offRun.json.flagged));
  eq('signed check: same reasons as with the setting off', onRun.json.reasons, offRun.json.reasons);
  eq('signed check: flagged are Alpha and Renamed', names(onRun.json.flagged), ['Alpha', 'Renamed']);
}

// --- #459: a successful check leaves a record the facet guard reads --------------------
{
  const R = mkrepo();
  const file = path.join(R.dir, '.trailhead', 'facet-check.json');
  const records = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const t = makeTracker(bodyOf(facet('Alpha', R.c0, ['src/a.js']), facet('Beta', R.c0, ['src/b.js'])));
  const r = run(base(R), t);
  eq('record: commits and pending facet names of the run', [records()['395'].commits, records()['395'].pending], [r.json.commits, ['Alpha']]);
  ok('record: the time is an ISO timestamp', !Number.isNaN(Date.parse(records()['395'].checkedAt)));
  ok('record: a successful write adds no warnings', !('warnings' in r.json));
  eq('record: the runtime dir stays out of git', git(R.dir, ['status', '--porcelain']), '');
  t.set(bodyOf(facet('Alpha', R.c4, ['src/a.js'])));
  run(base(R), t);
  eq('record: a plain check never removes a pending name', records()['395'].pending, ['Alpha']);
  commit(R.dir, { 'NOTES.md': 'more\n' }, 'another own commit', 395);
  run(base(R), t);
  eq('record: nor after a new commit', records()['395'].pending, ['Alpha']);
  run(base(R, withComment(['Codebase: Alpha patched'])), t);
  eq('record: written also when nothing is pending', records()['395'].pending, []);
  t.set(bodyOf(facet('Alpha', R.c0, ['src/a.js']), facet('Beta', R.c0, ['src/b.js'])));
  const first = save(JSON.stringify(run(base(R), t).json));
  t.set(bodyOf(facet('Alpha', R.c4, ['src/a.js'], 'New.'), facet('Beta', R.c0, ['src/b.js'])));
  commit(R.dir, { 'src/a.js': 'a2\n' }, 'outside');
  const tipNow = git(R.dir, ['rev-parse', 'HEAD']).trim();
  t.set(bodyOf(facet('Alpha', tipNow, ['src/a.js'], 'New.'), facet('Beta', R.c0, ['src/b.js'])));
  const final = (lines) => run(base(R, withComment(lines, first)), t);
  final(['Codebase: Alpha patched']);
  eq('record: a missing reason is recorded as pending', records()['395'].pending, ['Alpha']);
  run(base(R, ['--before', first]), t);
  eq('record: a plain check with --before keeps it', records()['395'].pending, ['Alpha']);
  final(['Codebase: Alpha patched (src/a.js: version bump only)']);
  eq('record: a run with the comment and --before clears it', records()['395'].pending, []);

  const old = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [
    String(1000 + i), { commits: [], pending: [], checkedAt: new Date(Date.UTC(2020, 0, 1 + i)).toISOString() },
  ]));
  fs.writeFileSync(file, JSON.stringify(old));
  run(base(R), t);
  eq('record: only the latest 20 tickets are kept', Object.keys(records()).length, 20);
  ok('record: the oldest ticket is the one dropped', records()['395'] && !records()['1000'] && records()['1001']);
  fs.writeFileSync(file, '{not json');
  eq('record: a corrupt file is replaced', [run(base(R), t).code, Object.keys(records())], [0, ['395']]);

  fs.writeFileSync(file, JSON.stringify({ 395: { commits: [], pending: 'Alpha' } }));
  eq('record: a malformed entry is replaced', [run(base(R), t).json.warnings, Array.isArray(records()['395'].pending)], [undefined, true]);
  fs.rmSync(file);
  run(['check', '--repo', R.dir, '--ticket', '77', '--issue', '5', '--floor', R.c4], t);
  ok('record: a failed check records nothing', !fs.existsSync(file));
  run(['select', '--repo', R.dir, '--issue', '5', '--gh-repo', 'o/r', '--file', 'src/a.js'], t);
  run(['restamp', '--repo', R.dir, '--ticket', '395', '--issue', '5', '--gh-repo', 'o/r', '--facet', 'Alpha', '--stamp', R.c4.slice(0, 12), '--reason', 'src/a.js: same'], t);
  ok('record: restamp and select record nothing', !fs.existsSync(file));

  const wt = path.join(scratch, 'linked-wt');
  git(R.dir, ['worktree', 'add', '-q', '--detach', wt, R.c4]);
  eq('record: check from a linked worktree succeeds', run(base({ ...R, dir: wt }), t).code, 0);
  ok('record: a linked worktree records in the main checkout', records()['395'] && !fs.existsSync(path.join(wt, '.trailhead')));

  fs.rmSync(path.join(R.dir, '.trailhead'), { recursive: true });
  const clean = run(base(R), t).json;
  fs.rmSync(path.join(R.dir, '.trailhead'), { recursive: true });
  fs.writeFileSync(path.join(R.dir, '.trailhead'), 'not a directory');
  const failed = run(base(R), t);
  const { warnings, ...rest } = failed.json;
  eq('record: a failed write keeps the exit code', failed.code, 0);
  eq('record: a failed write keeps the result', rest, clean);
  ok('record: a failed write adds a warnings entry', warnings.length === 1 && /facet-check\.json/.test(warnings[0]));
}

// --- check: own and outside changes are told apart by commit ----------------------------
{
  const s = emptyRepo(Object.fromEntries(['src/a.js', 'src/both.js', 'dir/x.js', 'dir/y.js', 'lib/mv.js', 'lib/del.js', 'two.js', 'plain.js', 'evil-own.js', 'evil-out.js'].map((f) => [f, `${f}\n0\n`])));
  commit(s.dir, { 'src/a.js': 'a1\n', 'src/both.js': 'own\n' }, 'own work', 395);
  commit(s.dir, {}, 'an empty commit');
  commit(s.dir, { 'src/both.js': 'outside\n' }, 'outside, same file');
  commit(s.dir, { 'dir/x.js': 'x1\n' }, 'under a cited directory', 7);
  commit(s.dir, { 'lib/mv.js': null, 'lib/moved.js': 'lib/mv.js\n0\n', 'lib/del.js': null }, 'rename and delete', 7);
  commit(s.dir, { 'two.js': '2\n' }, 'two trailers', '#12\nRefs: #395');
  commit(s.dir, { 'plain.js': 'p1\n' }, 'no trailer, one line for two tickets', '#395, #12');
  mergeSide(s.dir, 'clean', { side: { 'side.js': 's\n' }, main: { 'other.js': 'o\n' }, refs: 395 });
  mergeSide(s.dir, 'own', { side: { 'o1.js': '1\n' }, main: { 'o2.js': '2\n' }, extra: { 'evil-own.js': 'resolved\n' }, refs: 395 });
  const tip = mergeSide(s.dir, 'out', { side: { 'o3.js': '3\n' }, main: { 'o4.js': '4\n' }, extra: { 'evil-out.js': 'resolved\n' } });
  const cites = ['src/a.js', 'src/both.js', 'dir', 'lib/mv.js', 'lib/moved.js', 'lib/del.js', 'two.js', 'plain.js', 'side.js', 'other.js', 'evil-own.js', 'evil-out.js'];
  const t = makeTracker(bodyOf(facet('All', s.c0, cites), facet('Quiet', s.c0, ['dir/y.js']), facet('NoStamp', null, ['two.js'])));
  const r = run(argsOf(s, tip), t);
  eq('baseline: every facet with its stamp and cited paths', r.json.baseline.map((b) => [b.name, b.stamp, b.citedPaths]), [['All', s.c0, cites], ['Quiet', s.c0, ['dir/y.js']], ['NoStamp', null, ['two.js']]]);
  ok('baseline: carries the text hash', r.json.baseline[0].textHash === r.json.flagged[0].textHash);
  const outside = ['dir/x.js', 'evil-out.js', 'lib/del.js', 'lib/moved.js', 'lib/mv.js', 'other.js', 'plain.js', 'side.js', 'src/both.js'];
  eq('split: a patch is asked the files of commits outside the ticket', reasonsOf(r.json, 'All').onPatch, outside);
  eq('split: a restamp is asked every changed file', reasonsOf(r.json, 'All').onRestamp, [...outside, 'evil-own.js', 'src/a.js', 'two.js'].sort());
  eq('reasons: says whether the facet is flagged, skips a facet with nothing to say', [reasonsOf(r.json, 'All').flagged, reasonsOf(r.json, 'Quiet')], [true, undefined]);
  eq('uncompared: an unstamped facet', r.json.uncompared, [{ name: 'NoStamp', reason: 'unstamped' }]);
  eq('audit: names an unstamped facet once', r.json.audit.split('NoStamp').length - 1, 1);
  eq('first check: nothing is written to the tracker', [t.writes.length, t.edits], [0, 0]);
}
// --- check: a fork-point floor, the ticket's commits not merged yet ----------------------
{
  const s = emptyRepo({ 'x.js': 'x0\n', 'y.js': 'y0\n' });
  const fork = commit(s.dir, { 'n.js': 'n\n' }, 'fork point');
  git(s.dir, ['checkout', '-q', '-b', 'ticket']);
  commit(s.dir, { 'x.js': 'x1\n' }, 'own x', 395);
  commit(s.dir, { 'y.js': 'y1\n' }, 'own y', 395);
  for (const [label, stamp] of [['behind the fork point', s.c0], ['at the fork point', fork]]) {
    const r = run(argsOf(s, fork), makeTracker(bodyOf(facet('Alpha', stamp, ['x.js', 'y.js']))));
    eq(`fork point, stamp ${label}: the first check forecasts both files`, reasonsOf(r.json, 'Alpha'), { name: 'Alpha', flagged: true, onPatch: [], onRestamp: ['x.js', 'y.js'] });
  }
}

// --- check: an old stamp that cannot be compared never blocks ----------------------------
{
  const s = emptyRepo({ 'x.js': 'x0\n' });
  git(s.dir, ['checkout', '-q', '-b', 'side']);
  const side = commit(s.dir, { 'side.js': 's\n' }, 'side only');
  git(s.dir, ['checkout', '-q', 'main']);
  const tip = commit(s.dir, { 'x.js': 'x1\n' }, 'own', 395);
  const t = makeTracker(bodyOf(facet('None', null, ['x.js']), facet('Unknown', 'deadbee', ['x.js']), facet('Side', side, ['x.js']), facet('Paths', 'deadbee', ['nowhere/x.js'])));
  const r = run(argsOf(s, tip), t);
  eq('uncompared: missing, unknown, not an ancestor', r.json.uncompared.map((u) => `${u.name}:${u.reason}`), ['None:unstamped', 'Unknown:unknown', 'Side:not-ancestor', 'Paths:unknown']);
  eq('uncompared: no file is asked for', r.json.reasons, []);
  ok('uncompared: the audit line names them', /cannot be compared/.test(r.json.audit) && /Side: not-ancestor/.test(r.json.audit) && /Paths: unknown/.test(r.json.audit));
}

for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
console.log(`✓ facet-touch: ${passed} assertions passed`);
