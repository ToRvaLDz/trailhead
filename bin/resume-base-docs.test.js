#!/usr/bin/env node
// Docs test for #446: a pause records the commits the work stood on, and a resume compares
// the trunk with them before any edit. The rules are pinned line by line, and the git
// commands are taken from teamwork.md's own backticks and run on fixture repos.
// Plain asserts, no framework. Run: node bin/resume-base-docs.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { readDoc } = require('./lib/split-blocks.js');

const root = path.resolve(__dirname, '..');
const plugin = path.join(root, 'plugins', 'trailhead');
const { gitEnv } = require(path.join(plugin, 'templates', 'trailhead-git-env.js'));
const read = (rel) => readDoc(path.join(root, rel));
const readSkill = (rel) => read(path.join('plugins', 'trailhead', 'skills', rel));
let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };
const EM = String.fromCharCode(0x2014);

// The one line of `text` that contains `needle` (exactly one must exist).
function lineWith(text, needle, name) {
  const hits = text.split('\n').filter((l) => l.includes(needle));
  assert.strictEqual(hits.length, 1, `${name}: expected one line containing ${needle}, found ${hits.length}`);
  return hits[0];
}
// The text of `s` between two markers.
function between(s, from, to, name) {
  const a = s.indexOf(from);
  const b = s.indexOf(to, a + 1);
  assert.ok(a >= 0 && b > a, `${name}: markers not found`);
  return s.slice(a, b);
}

const teamwork = readSkill('_shared/teamwork.md');
const section = between(teamwork, '## Pausing & resuming', '## Parking & switching', 'teamwork');
const base = between(section, '- **Checkpoint base.**', '- One ticket per session', 'checkpoint base');
const record = between(base, '**Record (pause)**', '**Compare (resume)**', 'record');
const compare = base.slice(base.indexOf('**Compare (resume)**'));

// --- rules ----------------------------------------------------------------------
const pause = lineWith(section, '- **Pause**', 'pause');
const resume = lineWith(section, '- **Resume**', 'resume');
ok('pause points at the checkpoint base', /`Base:` line \(\*\*Checkpoint base\*\*/.test(pause));
ok('resume points at the comparison, before the edit and the work-state set', /Before any edit and before that work-state set[^.]*\*\*Checkpoint base\*\*/.test(resume));

const intro = lineWith(base, '- **Checkpoint base.**', 'intro');
ok('trunk: integration branch, else the remote default branch', /integration branch when its Notes name one, else the remote default branch/.test(intro));
ok('no origin: the local trunk stands in, record and compare alike', /With no `origin`, skip the fetch and let the local `<trunk>` stand in for `origin\/<trunk>` in every command/.test(intro));
ok('record: after the work in progress is committed', /after the work in progress is committed/.test(lineWith(record, '**Record (pause)**', 'record')));
ok('record: exactly one Base line', /exactly one line `Base: head <full sha> · trunk <trunk> <full sha>`/.test(lineWith(record, 'exactly one line', 'record')));
ok('record: one line per submodule', /one line per submodule, `Base \(<path>\): \.\.\.`/.test(lineWith(record, 'per submodule', 'record')));
ok('record: a reconstructed checkpoint carries no Base line', /reconstructed at resume time after a crash carries no `Base:` line/.test(lineWith(record, 'reconstructed', 'record')));

ok('compare: after claim and workspace, before edit and work state', /after the claim and after re-entering the recorded workspace, before any edit and before the work state is set/.test(lineWith(compare, '**Compare (resume)**', 'compare')));
ok('compare: a failed fetch is said and local refs are used', /failed fetch is said in one line[^.]*local refs/.test(lineWith(compare, 'failed fetch', 'compare')));
ok('compare: only full lowercase hex from the comment', /only when they are full lowercase hex \(40 or 64 characters\)/.test(lineWith(compare, 'hex', 'compare')));
ok('compare: existence alone proves nothing', /existence alone proves nothing/.test(lineWith(compare, '--is-ancestor', 'compare')));
ok('compare: unusable base skips, says so, goes on', /No `Base:` line, a malformed one, or a commit gone or rewritten: skip the comparison, say so in one line, go on/.test(lineWith(compare, 'malformed', 'compare')));
ok('compare: the local trunk is added when it exists', /local `<trunk>` exists, add it to the revisions/.test(lineWith(compare, 'unpushed', 'compare')));
ok('outcome: nothing relevant is one line', /one line with the count of unrelated commits/.test(lineWith(compare, 'Nothing relevant', 'compare')));
const touched = lineWith(compare, 'Something touched', 'compare');
ok('outcome: say what changed before any edit', /before any edit say what is already done, which commits changed what \(read their diffs\), and whether the next step still holds/.test(touched));
ok('outcome: a stale step goes back to Plan with a new PLAN', /`--step plan`[^.]*return to Plan[^.]*new `PLAN` comment/.test(touched));
ok('outcome: no question, auto included', /No question is asked, `auto` included/.test(touched));

const work = readSkill('trailhead-work/SKILL.md');
ok('work: claiming a paused ticket runs the comparison', /working it is resuming it, so the \*\*Checkpoint base\*\* comparison[^\n]{0,120}before any edit/.test(lineWith(work, 'working it is resuming it', 'work')));
ok('quick: claiming a paused ticket runs the comparison', /Checkpoint base/.test(lineWith(work, '**Same isolation setup as `work`.**', 'quick')));
const auto = readSkill('trailhead-work/references/auto.md');
ok('auto: the reconstructed checkpoint carries no Base line', /carries no `Base:` line/.test(lineWith(auto, '**Reconstruct the missing checkpoint first.**', 'auto')));
const site = read('site/src/content/docs/docs/commands/work.md');
const sitePause = between(site, '### /trailhead:pause', '### /trailhead:resume', 'site pause');
const siteResume = between(site, '### /trailhead:resume', '### /trailhead:split', 'site resume');
ok('site: pause records the commits', /commit the work stands on/.test(lineWith(sitePause, 'Posts a `PAUSED` checkpoint', 'site pause')));
ok('site: resume reports what landed before editing', /before editing anything/.test(lineWith(siteResume, 'landed since the pause', 'site resume')));
ok('no em-dash in the new bullet', !base.includes(EM));

// --- commands, as the document writes them --------------------------------------
const commands = (text) => [...text.matchAll(/`(git -C <working-root> [^`]+)`/g)].map((m) => m[1]);
function pick(text, needle, name) {
  const hits = commands(text).filter((c) => c.includes(needle));
  assert.strictEqual(hits.length, 1, `${name}: expected one command with ${needle}, found ${hits.length}`);
  return hits[0];
}
const cmd = {
  recordFetch: pick(record, ' fetch ', 'record'),
  head: pick(record, ' rev-parse ', 'record'),
  trunk: pick(record, ' merge-base ', 'record'),
  fetch: pick(compare, ' fetch ', 'compare'),
  exists: pick(compare, ' cat-file ', 'compare'),
  ancestor: pick(compare, ' merge-base ', 'compare'),
  count: pick(compare, ' rev-list ', 'compare'),
  narrowed: pick(compare, "'<file>'", 'compare'),
  recent: pick(compare, ' -n 20 ', 'compare'),
};
ok('log commands disable signature output', [cmd.narrowed, cmd.recent].every((c) => c.includes(' log --no-show-signature ')));
ok('the narrowed log takes literal pathspecs', cmd.narrowed.includes(' --literal-pathspecs '));

// Splits like a shell would for these commands (quotes only), so no shell is needed.
const argv = (command) => command.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g).map((t) => t.replace(/"([^"]*)"|'([^']*)'/g, '$1$2'));

function spawnGit(args) {
  const r = spawnSync('git', args, { encoding: 'utf8', env: gitEnv(process.env, { GIT_TERMINAL_PROMPT: '0' }) });
  if (r.error) throw r.error;
  return { status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
// Runs a documented command: tokens first, then placeholders, so paths need no quoting.
function run(command, { dir, head, files = [], localTrunk = false, trunkRef }) {
  let file = 0;
  let args = argv(command).slice(1).map((t) => (t === '<file>' ? files[file++] : t
    .replace('<working-root>', dir)
    .replace('<head>', head)
    .replace(/origin\/<trunk>/g, trunkRef || 'origin/main')
    .replace(/<trunk>/g, 'main')));
  if (localTrunk) args = args.flatMap((a) => (a === '--not' ? ['main', a] : [a]));
  return spawnGit(args);
}
function must(r, name) {
  assert.strictEqual(r.status, 0, `${name}: git failed: ${r.err}`);
  return r.out;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trailhead-resume-base-'));
try {
  const PLANNED = ['src/planned file.txt', 'src/other.txt'];
  const git = (dir, ...args) => must(spawnGit(['-C', dir, ...args]), args.join(' '));
  const clone = (origin, name) => {
    const dir = path.join(tmp, name);
    must(spawnGit(['clone', '-q', origin, dir]), 'clone');
    git(dir, 'config', 'user.name', name);
    git(dir, 'config', 'user.email', `${name}@example.invalid`);
    git(dir, 'config', 'commit.gpgsign', 'false');
    return dir;
  };
  const commit = (dir, file, subject) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.appendFileSync(path.join(dir, file), `${subject}\n`);
    git(dir, 'add', '--', file);
    git(dir, 'commit', '-q', '-m', subject);
    return git(dir, 'rev-parse', 'HEAD');
  };
  // A paused ticket: `mine` holds one unpushed ticket commit, and the base is recorded.
  const fixture = (name) => {
    const origin = path.join(tmp, `${name}.git`);
    must(spawnGit(['init', '-q', '--bare', origin]), 'init');
    git(origin, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    const other = clone(origin, `${name}-other`);
    git(other, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    commit(other, PLANNED[0], 'chore: seed');
    git(other, 'push', '-q', 'origin', 'main');
    const mine = clone(origin, `${name}-mine`);
    commit(mine, PLANNED[1], 'feat: ticket work');
    must(run(cmd.recordFetch, { dir: mine }), 'record fetch');
    const head = must(run(cmd.head, { dir: mine }), 'record head');
    const trunk = must(run(cmd.trunk, { dir: mine }), 'record trunk');
    ok(`${name}: the recorded shas are full lowercase hex`, [head, trunk].every((s) => /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(s)));
    return { origin, other, mine, head, trunk };
  };
  // Someone else pushes a commit to the trunk, and the resume fetches it.
  const land = (f, file, subject) => {
    commit(f.other, file, subject);
    git(f.other, 'push', '-q', 'origin', 'main');
    must(run(cmd.fetch, { dir: f.mine }), 'compare fetch');
  };
  const at = (f, extra) => ({ dir: f.mine, head: f.head, files: PLANNED, ...extra });

  {
    const f = fixture('changed');
    land(f, PLANNED[0], 'fix: planned file');
    must(run(cmd.exists, at(f)), 'exists');
    must(run(cmd.ancestor, at(f)), 'ancestor');
    ok('changed: one commit landed', must(run(cmd.count, at(f)), 'count') === '1');
    ok('changed: the narrowed log names the commit and its author', /^[0-9a-f]+ changed-other fix: planned file$/.test(must(run(cmd.narrowed, at(f)), 'log')));
    ok('changed: the unnarrowed log lists it too', /fix: planned file/.test(must(run(cmd.recent, at(f)), 'recent')));
  }
  {
    const f = fixture('unrelated');
    land(f, 'docs/unrelated.txt', 'docs: unrelated');
    ok('unrelated: the count is above zero', must(run(cmd.count, at(f)), 'count') === '1');
    ok('unrelated: the narrowed log is empty', must(run(cmd.narrowed, at(f)), 'log') === '');
  }
  {
    const f = fixture('own');
    git(f.mine, 'push', '-q', 'origin', 'HEAD:main');
    must(run(cmd.fetch, { dir: f.mine }), 'compare fetch');
    ok("own: the ticket's pushed commits are not counted", must(run(cmd.count, at(f, { localTrunk: true })), 'count') === '0');
    ok('own: nor listed', must(run(cmd.narrowed, at(f, { localTrunk: true })), 'log') === '');
    ok('own: a range from the trunk commit would report them', /feat: ticket work/.test(must(run(cmd.narrowed, at(f, { head: f.trunk })), 'log')));
  }
  {
    const f = fixture('local');
    // Another session's commit on the local trunk, never pushed, while the ticket sits on its branch.
    git(f.mine, 'switch', '-q', '-c', 'ticket');
    git(f.mine, 'switch', '-q', 'main');
    commit(f.mine, PLANNED[0], 'fix: unpushed');
    git(f.mine, 'switch', '-q', 'ticket');
    ok('local: the unpushed commit is missed without the local trunk', must(run(cmd.narrowed, at(f)), 'log') === '');
    ok('local: and counted with it', must(run(cmd.count, at(f, { localTrunk: true })), 'count') === '1');
    ok('local: and listed with it', /fix: unpushed/.test(must(run(cmd.narrowed, at(f, { localTrunk: true })), 'log')));
    ok('no origin: the local trunk stands in', /fix: unpushed/.test(must(run(cmd.narrowed, at(f, { trunkRef: 'main' })), 'log')));
  }
  {
    const f = fixture('rewritten');
    land(f, 'docs/unrelated.txt', 'docs: unrelated');
    git(f.mine, 'rebase', '-q', 'origin/main');
    ok('rewritten: the old object still exists', run(cmd.exists, at(f)).status === 0);
    ok('rewritten: is-ancestor fails', run(cmd.ancestor, at(f)).status === 1);
    const elsewhere = clone(f.origin, 'gone');
    ok('gone: cat-file fails on a commit this clone never had', run(cmd.exists, at(f, { dir: elsewhere })).status !== 0);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`resume-base-docs: ${passed} checks passed`);
