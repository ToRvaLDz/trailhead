#!/usr/bin/env node
// Tests for trailhead-facet-guard.js. Run: node trailhead-facet-guard.test.js
// No framework: plain asserts. Real git repos in os.tmpdir(); the tracker is an injected
// `lookup` / `gh`, or a fake `gh` first on PATH for the hook process. Never the real gh.
const assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { evaluate, findScript } = require('./trailhead-facet-guard.js');
const touch = require('../templates/trailhead-facet-touch.js');

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'trailhead-facet-guard-test-'));
const HOME = path.join(SCRATCH, 'home');
fs.mkdirSync(HOME);
const ENV = { ...process.env, HOME, GIT_CONFIG_NOSYSTEM: '1' };
const git = (dir, args) => execFileSync('git', ['-C', dir,
  '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args,
], { encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let seq = 0;
function mkrepo(refs = 'Refs: #12') {
  const dir = path.join(SCRATCH, `repo${seq++}`);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['remote', 'add', 'origin', 'git@github.com:own/repo.git']);
  fs.writeFileSync(path.join(dir, 'src/a.js'), 'a0\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(dir, 'src/a.js'), 'a1\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', `fix: touch a\n\n${refs}`]);
  return { dir, base, head: git(dir, ['rev-parse', 'HEAD']) };
}

function seed(r, pending = [], commits = [r.head], ticket = 12) {
  const file = touch.recordPath(r.dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ [ticket]: { commits, pending, checkedAt: new Date().toISOString() } }));
}

const BUILD = { labels: ['trailhead:build'], codebase: 7 };
let calls = [];
const tracker = (answer = BUILD) => (n, repo) => { calls.push([n, repo]); return answer; };
const ev = (cmd, r, extra = {}) => {
  calls = [];
  return evaluate(cmd, { cwd: r.dir, env: ENV, lookup: tracker(), ...extra });
};
const code = (v) => (v && v.kind === 'block' ? v.payload.code : v);
const reason = (v) => v.payload.reason;

// --- the three real closing commands, shortened ---------------------------------------
// A push, a comment and a close in one call, with no check anywhere.
const NO_CHECK = (n) => `R=/work/repo; T=/opt/trailhead/templates; G=own/repo; S=/tmp/s
set -e
node $T/trailhead-claim-lock.js check --ticket ${n} --repo $G | tee $S/lock.json; grep -q '"mine"' $S/lock.json
git -C $R push origin main
cat > $S/resolve.md <<'DOC'
**Resolution**

**Cause:** the installer read every failure as an empty file, then ran \`gh issue close 99\`.
DOC
gh issue comment ${n} -R $G --body-file $S/resolve.md
gh issue close ${n} -R $G
node $T/trailhead-unblock.js --issue ${n} --repo $G`;

// The final checks before and after the comment, then the close.
const FINAL_CHECK = (n) => `T=/opt/trailhead/templates; R=/work/repo; G=own/repo; D=/tmp/d; set -e
F=$(git -C $R rev-parse abc1234)
cat > $D/res.md <<'EOF'
Codebase: Architecture patched
EOF
node $T/trailhead-facet-touch.js check --repo $R --ticket ${n} --issue 7 --floor $F --before $D/facet.json --comment-file $D/res.md | tee $D/f2.json | node -e 'process.exit(0)'
gh issue comment ${n} --repo $G --body-file $D/res.md
node "$T/trailhead-facet-touch.js" check --repo $R --ticket ${n} --issue 7 --floor $F > $D/f3.json
gh issue close ${n} --repo $G
node $T/trailhead-unblock.js --issue ${n} --repo $G`;

// Comment, check and close chained with backslash-newline `&&`.
const CHAINED = (n) => `T=/opt/trailhead/templates; R=/work/repo; X=/tmp/x; G=own/repo
F=$(git -C $R rev-parse HEAD)
node $T/trailhead-facet-touch.js check --repo $R --ticket ${n} --issue 7 --floor $F --before $X/facet.json | grep -o '"pending":\\[[^]]*\\]'
gh issue comment ${n} --repo own/repo --body-file $X/resolve.md \\
&& node $T/trailhead-facet-touch.js check --repo $R --ticket ${n} --issue 7 --floor $F | grep -oE '"bodyHash":"[^"]*"' \\
&& gh issue close ${n} --repo $G --reason completed
node $T/trailhead-claim-lock.js release --ticket ${n} --repo $G`;

{
  const r = mkrepo();
  const v = ev(NO_CHECK(12), r);
  ok('push+comment+close with no record -> block', code(v) === 'FACET_CHECK_MISSING' && calls.length === 1 && calls[0][0] === 12);
  ok('the block says it never ran and gives the command', /never ran/.test(reason(v))
    && reason(v).includes(`node ${findScript()} check --repo ${r.dir} --ticket 12 --issue 7 --floor ${r.head.slice(0, 7)}`)
    && reason(v).includes('--gh-repo own/repo'));
  ok('the block says which checkout and repo to check', /read from this checkout/.test(reason(v)) && /--repo <submodule>/.test(reason(v)));
  ok('the block tells how to drop a ticket', /superseded or out-of-scope/.test(reason(v)) && /label first, in a separate command/.test(reason(v)));
  for (const [name, cmd] of [['final check', FINAL_CHECK], ['chained', CHAINED]]) {
    ok(`${name}: blocks with no record`, code(ev(cmd(12), r)) === 'FACET_CHECK_MISSING');
    seed(r);
    ok(`${name}: passes with a clean record, no lookup`, ev(cmd(12), r) === null && calls.length === 0);
    seed(r, ['Architecture']);
    // CHAINED runs only plain checks, which clear nothing
    if (name === 'chained') ok(`${name}: pending record blocks, plain checks clear nothing`, code(ev(cmd(12), r)) === 'FACET_CHECK_PENDING');
    else ok(`${name}: pending record passes through the check in the same command`, ev(cmd(12), r) === null && calls.length === 0);
    fs.rmSync(touch.recordPath(r.dir));
  }
  seed(r);
  ok('after a clean check the no-check command passes', ev(NO_CHECK(12), r) === null);
}

// --- the record ------------------------------------------------------------------------
{
  const r = mkrepo();
  seed(r, ['Architecture', 'Stack']);
  const v = ev('gh issue close 12', r);
  ok('pending facets -> block naming them', code(v) === 'FACET_CHECK_PENDING' && /Architecture, Stack/.test(reason(v)));
  for (const cmd of [
    'gh issue close 12 && node t/trailhead-facet-touch.js check --ticket 12',
    'echo "node t/trailhead-facet-touch.js check"; gh issue close 12',
    'cat <<EOF\nnode t/trailhead-facet-touch.js check\nEOF\ngh issue close 12',
    'node t/trailhead-facet-touch.js restamp --ticket 12; gh issue close 12',
  ]) ok(`not a check before the close: ${cmd}`, code(ev(cmd, r)) === 'FACET_CHECK_PENDING');
  ok('the block says which flags clear a pending record', /plain check no longer clears it/.test(reason(v))
    && reason(v).includes('--comment-file <resolution comment>') && reason(v).includes("--before <first check's JSON>"));
  ok('a check inside $(...) counts', ev('out=$(node t/trailhead-facet-touch.js check --ticket 12 --comment-file r.md); gh issue close 12', r) === null);
  ok('a plain check inside $(...) does not', code(ev('out=$(node t/trailhead-facet-touch.js check --ticket 12); gh issue close 12', r)) === 'FACET_CHECK_PENDING');
  ok('a plain check before the close blocks', code(ev('node t/trailhead-facet-touch.js check --ticket 12 && gh issue close 12', r)) === 'FACET_CHECK_PENDING');
  // the boundary: the guard sees that the final check runs, not what it finds
  for (const cmd of [
    'node t/trailhead-facet-touch.js check --ticket 12 --comment-file r.md; gh issue close 12',
    'node t/trailhead-facet-touch.js check --ticket 12 --comment-file r.md | tee f.json; gh issue close 12',
    'node t/trailhead-facet-touch.js check --ticket 12 \\\n  --before b.json \\\n  --comment-file r.md && gh issue close 12',
  ]) ok(`a check of the comment passes, whatever its result: ${cmd}`, ev(cmd, r) === null);
  seed(r);
  ok('a clean record passes with no lookup', ev('gh issue close 12', r) === null && calls.length === 0);
  seed(r, ['Architecture', 'Stack']);
  seed(r, [], [r.base]);
  const stale = ev('gh issue close 12', r);
  ok('a record missing a commit -> block as older', code(stale) === 'FACET_CHECK_STALE' && /older than/.test(reason(stale)));
  ok('a stale record is not rescued by a check in the command', code(ev(FINAL_CHECK(12), r)) === 'FACET_CHECK_STALE');
}

// --- a record written by the real check is the one the guard reads ----------------------
{
  const r = mkrepo();
  const body = `# Codebase\n\n## Architecture\n\n_as of ${r.head}_\n\nThe module.\n\nCites: \`src/a.js\`\n`;
  const gh = () => ({ status: 0, stdout: JSON.stringify({ body, updatedAt: 'T1' }), stderr: '' });
  const rc = touch.main(['check', '--repo', r.dir, '--ticket', '12', '--issue', '7', '--floor', r.head],
    { gh, stdout: { write: () => {} } });
  ok('real check succeeds', rc === 0);
  ok('and the close passes', ev('gh issue close 12', r) === null && calls.length === 0);
}

// --- allow with no lookup --------------------------------------------------------------
{
  const r = mkrepo();
  const free = (name, cmd, extra) => ok(`allow without lookup: ${name}`, ev(cmd, r, extra) === null && calls.length === 0);
  free('not a close', 'gh issue comment 12 --body "gh issue close 12"');
  free('close text in a heredoc', 'cat <<EOF\ngh issue close 12\nEOF');
  free('pr close', 'gh pr close 12');
  free('help', 'gh issue close 12 --help');
  free('not planned', 'gh issue close 12 --reason "not planned"');
  free('not planned, glued', 'gh issue close 12 --reason="not planned"');
  free('not planned, short', "gh issue close -r 'not planned' 12");
  free('duplicate reason', 'gh issue close 12 -r duplicate');
  free('duplicate-of', 'gh issue close 12 --duplicate-of 3');
  free('foreign repo', 'gh issue close 12 -R other/thing');
  free('foreign repo, glued', 'gh issue close 12 --repo=other/thing');
  free('foreign repo, before the subcommand', 'gh -R other/thing issue close 12');
  free('foreign URL', 'gh issue close https://github.com/other/thing/issues/12');
  free('no commit for the ticket', 'gh issue close 13');
  free('a number in the comment is not the ticket', 'gh issue close 13 --comment "see 12"');
  free('script not installed', 'gh issue close 12', { script: null });
  free('variable without a marker', 'gh issue close $N');
}

// --- ticket forms ----------------------------------------------------------------------
{
  const r = mkrepo('Refs: own/repo#12');
  for (const cmd of [
    'gh issue close 12',
    'gh issue close "#12"',
    'gh issue close https://github.com/own/repo/issues/12',
    'gh issue close 12 -R https://github.com/OWN/REPO',
    'gh issue close -c "done 99" 12 -R github.com/own/repo',
    'GH_DEBUG=1 timeout 30 gh issue close 12',
    "bash -c 'gh issue close 12'",
  ]) ok(`blocks, qualified trailer: ${cmd}`, code(ev(cmd, r)) === 'FACET_CHECK_MISSING' && calls[0][0] === 12);
  ev('gh issue close 12 -R own/repo', r);
  ok('a literal -R reaches the lookup', calls[0][1] === 'own/repo');
  ev('gh issue close 12 -R $G', r);
  ok('a variable -R does not', calls[0][1] === null);
  fs.mkdirSync(path.join(r.dir, '.trailhead'), { recursive: true });
  fs.writeFileSync(path.join(r.dir, '.trailhead', 'session-ticket'), '#12 Some ticket\n');
  ok('a variable ticket is the session ticket', code(ev('gh issue close "$N"', r)) === 'FACET_CHECK_MISSING' && calls[0][0] === 12);
  fs.writeFileSync(path.join(r.dir, '.trailhead', 'session-ticket'), 'garbage\n');
  ok('a malformed marker allows', ev('gh issue close $N', r) === null && calls.length === 0);
}

// --- the tracker decides ---------------------------------------------------------------
{
  const r = mkrepo();
  const answered = (answer) => ev('gh issue close 12', r, { lookup: tracker(answer) });
  ok('a bug ticket blocks', code(answered({ labels: ['trailhead:bug'], codebase: 7 })) === 'FACET_CHECK_MISSING');
  ok('label objects are read too', code(answered({ labels: [{ name: 'trailhead:build' }], codebase: 7 })) === 'FACET_CHECK_MISSING');
  for (const [name, answer] of [
    ['a task ticket', { labels: ['trailhead:task'], codebase: 7 }],
    ['superseded', { labels: ['trailhead:build', 'trailhead:superseded'], codebase: 7 }],
    ['out of scope', { labels: ['trailhead:bug', 'trailhead:out-of-scope'], codebase: 7 }],
    ['no codebase issue', { labels: ['trailhead:build'], codebase: null }],
  ]) ok(`allow: ${name}`, answered(answer) === null);
  for (const [name, lookup] of [
    ['error', () => ({ error: 'HTTP 401' })],
    ['throw', () => { throw new Error('HTTP 401'); }],
  ]) {
    const v = ev('gh issue close 12', r, { lookup });
    ok(`failed lookup (${name}) is an advisory`, v.kind === 'advise' && /HTTP 401/.test(v.stderr)
      && /never ran/.test(v.payload.hookSpecificOutput.additionalContext)
      && v.payload.hookSpecificOutput.hookEventName === 'PreToolUse');
  }
  ok('an internal error allows', evaluate('gh issue close 12', { cwd: r.dir, env: ENV, script: path.join(SCRATCH, 'missing.js') }) === null);
  ok('outside a git repo allows', evaluate('gh issue close 12', { cwd: SCRATCH, env: ENV, lookup: tracker() }) === null);
}

// --- the hook process and the merged runner, with a fake gh on PATH ---------------------
if (process.platform !== 'win32') {
  const r = mkrepo();
  const bin = path.join(SCRATCH, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
case "$*" in
  "issue view 12 --json labels,url") echo '{"labels":[{"name":"trailhead:bug"}]}' ;;
  "issue list --label trailhead:codebase --state open --json number") echo '[{"number":7}]' ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  const hook = (file, args, cmd) => spawnSync(process.execPath, [path.resolve(__dirname, file), ...args], {
    input: JSON.stringify({ tool_input: { command: cmd }, cwd: r.dir }),
    encoding: 'utf8',
    env: { ...ENV, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
  });
  for (const [file, args] of [
    ['trailhead-facet-guard.js', []],
    [process.env.TRAILHEAD_GUARD_HOOK || 'trailhead-bash-guards.js', ['--guards=facet']],
  ]) {
    const x = hook(file, args, 'gh issue close 12');
    ok(`${file}: blocks with exit 2`, x.status === 2 && JSON.parse(x.stdout).code === 'FACET_CHECK_MISSING' && /--issue 7/.test(x.stdout));
    ok(`${file}: allows silently`, hook(file, args, 'gh issue view 12').status === 0);
    const y = hook(file, args, 'gh issue close 12 -R own/repo');
    ok(`${file}: an advisory exits 0 with the context`, y.status === 0 && /could not/.test(y.stderr)
      && /additionalContext/.test(y.stdout));
  }
}

// --- a fork clone: gh's default repository is upstream, not origin (#459) --------------
if (process.platform !== 'win32') {
  const bin = path.join(SCRATCH, 'fork-bin');
  fs.mkdirSync(bin);
  const bodyFile = path.join(SCRATCH, 'fork-codebase.json');
  // Repo-sensitive: with no -R gh answers as upstream o/r; the fork me/r has no such issues.
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
case "$*" in
  *"-R me/r"*) echo "GraphQL: Could not resolve to an issue" >&2; exit 1 ;;
  "issue view 4 --json labels"*) echo '{"labels":[{"name":"trailhead:bug"}],"url":"https://github.com/'"\${URL_REPO:-o/r}"'/issues/4"}' ;;
  "issue list --label trailhead:codebase --state open --json number"*) echo '[{"number":7}]' ;;
  "issue view 7 --json body,updatedAt -R "[oO]/[rR]) cat '${bodyFile}' ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  const env = { ...ENV, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const close = (r, cmd, vars = env) => spawnSync(process.execPath, [path.resolve(__dirname, 'trailhead-facet-guard.js')], {
    input: JSON.stringify({ tool_input: { command: cmd }, cwd: r.dir }), encoding: 'utf8', env: vars,
  });
  // origin = the fork me/r, upstream = o/r; one commit per trailer.
  const mkfork = (...trailers) => {
    const r = mkrepo(trailers[0]);
    git(r.dir, ['remote', 'set-url', 'origin', 'git@github.com:me/r.git']);
    git(r.dir, ['remote', 'add', 'upstream', 'https://github.com/o/r.git']);
    trailers.slice(1).forEach((t, i) => {
      fs.writeFileSync(path.join(r.dir, 'src/a.js'), `more ${i}\n`);
      git(r.dir, ['commit', '-q', '-m', 'fix: touch a again', '-m', t, '--', 'src/a.js']);
    });
    const head = git(r.dir, ['rev-parse', 'HEAD']);
    const body = `# Codebase\n\n## Architecture\n\n_as of ${head}_\n\nThe module.\n\nCites: \`src/a.js\`\n`;
    fs.writeFileSync(bodyFile, JSON.stringify({ body, updatedAt: 'T1' }));
    return { ...r, head };
  };
  // Blocked, then the printed command run for real, then the same close again.
  const cycle = (r, cmd, vars = env) => {
    const first = close(r, cmd, vars);
    if (first.status !== 2) return `first close not held (exit ${first.status})`;
    const printed = /^Run: (.*)$/m.exec(JSON.parse(first.stdout).reason)[1];
    if (!printed.endsWith(' --gh-repo o/r')) return `printed ...${printed.slice(printed.indexOf(' --floor'))}`;
    const run = spawnSync('sh', ['-c', printed], { encoding: 'utf8', env: vars });
    if (run.status !== 0) return `printed command failed: ${run.stdout.trim()}`;
    const again = close(r, cmd, vars);
    return again.status === 0 && !again.stdout ? null : `still held after the check: ${again.stdout}`;
  };
  const failures = [];
  const expect = (name, result) => { if (result) failures.push(`${name}: ${result}`); };
  expect('bare trailers', cycle(mkfork('Refs: #4'), 'gh issue close 4'));
  expect('o/r trailers', cycle(mkfork('Refs: o/r#4'), 'gh issue close 4'));
  expect('mix with the fork\'s own #4', cycle(mkfork('Refs: o/r#4', 'Refs: me/r#4'), 'gh issue close 4'));
  expect('literal -R with the mix', cycle(mkfork('Refs: o/r#4', 'Refs: me/r#4'), 'gh issue close 4 -R o/r'));
  expect('-R in another case', cycle(mkfork('Refs: o/r#4'), 'gh issue close 4 -R O/R'));
  // GitHub's spelling of the repository differs in case from the remote and the trailers.
  expect('URL in another case', cycle(mkfork('Refs: o/r#4'), 'gh issue close 4', { ...env, URL_REPO: 'O/R' }));
  const own = close(mkfork('Refs: me/r#4'), 'gh issue close 4');
  expect('only the fork\'s own #4', own.status === 0 && !own.stdout ? null : `held: ${own.stdout}`);
  ok(`fork clone:\n${failures.join('\n')}`, failures.length === 0);
}

fs.rmSync(SCRATCH, { recursive: true, force: true });
console.log(`✓ facet-guard: ${passed} assertions passed`);
