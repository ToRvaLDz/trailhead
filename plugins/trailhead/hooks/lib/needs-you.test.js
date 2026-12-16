#!/usr/bin/env node
// Tests for templates/trailhead-needs-you.js. Run: node needs-you.test.js
// No framework: plain asserts, same style as uat-followup.test.js.
//
// Layers covered:
//   1. main() (park, clear) against a fake tracker behind an injected `gh` and guard.
//   2. End-to-end: the script itself with a fake `gh` on PATH.
const assert = require('assert');
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const scriptPath = path.resolve(__dirname, '..', '..', 'templates', 'trailhead-needs-you.js');
const { main, defaultGh } = require(scriptPath);

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

const REPO = 'o/r';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const ME = 'claude:sess-a'; // the session the tests run as, injected through `env`
const OTHER = 'claude:sess-b';
const ENV = { CLAUDE_CODE_SESSION_ID: 'sess-a' };

const fakeGuard = { scan: (text) => (/ghp_[A-Za-z0-9]{20,}/.test(text) ? 'github token' : null) };

// --- fake tracker ------------------------------------------------------------
// One issue: labels [names], assignees [logins], comments [bodies]. failOn names the
// gh step that fails: ensure | view | comment | unassign | label | remove | lock.
// The claim lock of ticket 7 is `locks`: one entry per read of the ref (the last one
// repeats), each null (free), { sha, holder } or { sha, holder: null } (unreadable).
// The shapes are the live API ones (identities anonymised).
function makeTracker(init = {}) {
  const t = { labels: init.labels || [], assignees: init.assignees || [], comments: init.comments || [], failOn: init.failOn || null, badJson: !!init.badJson, calls: [], ensured: false, state: init.state || 'OPEN', locks: init.locks || [null], reads: 0, released: 0 };
  const res = (stdout, status = 0) => ({ status, stdout, stderr: status ? 'forced failure' : '' });
  const step = (name, fn) => (t.failOn === name ? res('', 1) : fn());
  const http = (code, message) => res(JSON.stringify({ message, documentation_url: 'https://docs.github.com/rest', status: String(code) }), 1, `gh: ${message} (HTTP ${code})`);
  const lockNow = () => t.locks[Math.min(t.reads - 1, t.locks.length - 1)];
  const api = (args) => {
    const url = args.find((x) => /^repos\//.test(x)) || '';
    if (/\/git\/ref\/trailhead\/claims\/7$/.test(url)) {
      t.reads++;
      if (t.failOn === 'lock') return http(500, 'Server Error');
      const l = lockNow();
      if (!l) return http(404, 'Not Found');
      return res(JSON.stringify({ ref: 'refs/trailhead/claims/7', node_id: 'REF_x', object: { sha: l.sha, type: 'commit' } }));
    }
    const m = /\/git\/commits\/([0-9a-f]{40})$/.exec(url);
    if (m) {
      const l = t.locks.find((x) => x && x.sha === m[1]);
      if (!l || l.holder === null) return http(404, 'Not Found');
      return res(JSON.stringify({ sha: m[1], message: `claim lock: ticket 7\n\nsession ${l.holder}\nnonce n`, author: { name: 'Jane Doe', date: '2026-12-15T18:37:21Z' }, committer: { name: 'Jane Doe', date: '2026-12-15T18:37:21Z' } }));
    }
    if (url === `repos/${REPO}`) return res('R_kgDOTEST\n');
    if (args[1] === 'graphql') { t.released++; t.locks = [null]; t.reads = 1; return res(JSON.stringify({ data: { updateRefs: { clientMutationId: null } } })); }
    return res('', 1, 'unexpected api call');
  };
  t.gh = (args) => {
    t.calls.push(args.join(' '));
    const [a, b] = args;
    if (a === 'api') return api(args);
    if (a === 'label' && b === 'create') return step('ensure', () => { t.ensured = true; return res(''); });
    if (a === 'issue' && b === 'view') {
      if (t.onView) t.onView(t);
      return step('view', () => (t.badJson ? res('not json') : res(JSON.stringify({
        labels: t.labels.map((name) => ({ name })),
        assignees: t.assignees.map((login) => ({ login })),
        comments: t.comments.map((body) => ({ body })),
        state: t.state,
      }))));
    }
    if (a === 'issue' && b === 'comment') return step('comment', () => { t.comments.push(args[args.indexOf('--body') + 1]); return res(''); });
    if (a === 'issue' && b === 'edit') {
      if (args.includes('--remove-assignee')) return step('unassign', () => { t.assignees = []; return res(''); });
      if (args.includes('--add-label')) return step('label', () => { t.labels.push(args[args.indexOf('--add-label') + 1]); return res(''); });
      if (args.includes('--remove-label')) return step('remove', () => { const l = args[args.indexOf('--remove-label') + 1]; t.labels = t.labels.filter((x) => x !== l); return res(''); });
    }
    return res('', 1);
  };
  return t;
}

function run(t, argv, extra = {}) {
  let out = '';
  let errOut = '';
  const code = main(argv, { gh: t.gh, guard: fakeGuard, env: ENV, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { errOut += s; } }, ...extra });
  let json = null;
  try { json = JSON.parse(out.trim()); } catch { /* not json */ }
  return { code, out, json, errOut };
}

const park = (reason = 'Decide between A and B') => ['park', '--issue', '7', '--reason', reason, '--repo', 'o/r'];
const clear = ['clear', '--issue', '7', '--repo', 'o/r'];
const idx = (t, re) => t.calls.findIndex((c) => re.test(c));

// --- park: order and output ----------------------------------------------------
{
  const t = makeTracker({ assignees: ['me'], labels: ['trailhead:ticket'] });
  const r = run(t, park());
  ok('park ok, one JSON line', r.code === 0 && r.json.status === 'ok' && r.out.trim().split('\n').length === 1);
  ok('park output fields', r.json.issue === 7 && r.json.commented === true && r.json.unassigned === true && r.json.labelled === true);
  ok('comment body is NEEDS YOU, a blank line, then the reason', t.comments[0] === 'NEEDS YOU\n\nDecide between A and B');
  const iE = idx(t, /^label create trailhead:needs-you .*--force/);
  const iV = idx(t, /^issue view 7 --json labels,assignees,comments/);
  const iC = idx(t, /^issue comment 7/);
  const iU = idx(t, /--remove-assignee @me/);
  const iL = idx(t, /--add-label trailhead:needs-you/);
  ok('call order: view, ensure, comment, unassign, label', iV >= 0 && iV < iE && iE < iC && iC < iU && iU < iL);
  ok('label ensured with the color and description', t.calls[iE].includes('--color D93F0B') && t.calls[iE].includes('--description'));
  ok('-R passed on every gh issue and label call', t.calls.filter((c) => !/^api /.test(c)).every((c) => c.includes('-R o/r')));
  ok('final state: unassigned and labelled', t.assignees.length === 0 && t.labels.includes('trailhead:needs-you'));
}

// --- park: idempotence ---------------------------------------------------------
{
  const t = makeTracker({ assignees: ['me'] });
  run(t, park());
  const before = t.comments.length;
  const r = run(t, park('  Decide   between A\nand B '));
  ok('same reason (whitespace-normalised) posts no second comment', t.comments.length === before && r.json.commented === false);
  ok('re-park on an already-labelled unassigned ticket is ok', r.code === 0 && r.json.unassigned === false && r.json.labelled === false && t.labels.filter((l) => l === 'trailhead:needs-you').length === 1);
  const r2 = run(t, park('A different reason'));
  ok('a different reason posts a new comment', r2.json.commented === true && t.comments.length === before + 1);
  const r3 = run(t, park('Decide between A and B'));
  ok('only the latest NEEDS YOU comment is compared', r3.json.commented === true);
  const t2 = makeTracker({ comments: ['NEEDS YOUR attention\n\nx', 'unrelated'] });
  ok('a non NEEDS YOU comment does not dedup', run(t2, park('x')).json.commented === true);
}

// --- park --keep-claim (#439) ---------------------------------------------------
{
  const keep = (reason = 'Duplicate revisit') => [...park(reason), '--keep-claim'];
  const t = makeTracker({ assignees: ['me'] });
  const r = run(t, keep());
  ok('keep-claim on an open ticket comments and labels', r.code === 0 && r.json.status === 'ok' && r.json.commented === true && r.json.labelled === true);
  ok('keep-claim leaves the assignee alone', r.json.unassigned === false && t.assignees.length === 1 && !t.calls.some((c) => /--remove-assignee/.test(c)));
  ok('keep-claim reads the state', /^issue view 7 --json labels,assignees,comments,state/.test(t.calls[idx(t, /^issue view/)]));
  ok('keep-claim reads the state before any write', idx(t, /^issue view/) < idx(t, /^(label|issue comment|issue edit)/));
  const before = t.comments.length;
  const r2 = run(t, keep());
  ok('keep-claim repeat posts no second comment', r2.code === 0 && r2.json.commented === false && t.comments.length === before && r2.json.labelled === false);
  const tc = makeTracker({ assignees: ['me'], state: 'CLOSED' });
  const rc = run(tc, keep());
  ok('keep-claim on a closed ticket says so, exit 0', rc.code === 0 && rc.json.status === 'closed' && rc.json.issue === 7);
  ok('keep-claim on a closed ticket writes nothing', tc.calls.length === 1 && /^issue view/.test(tc.calls[0]) && tc.comments.length === 0 && tc.labels.length === 0);
  const tf = makeTracker({ failOn: 'view' });
  ok('keep-claim with a failed read writes nothing', run(tf, keep()).code === 1 && tf.calls.length === 1);
  const tp = makeTracker({ assignees: ['me'], state: 'CLOSED' });
  ok('plain park does not read the state', (run(tp, park()), !tp.calls.some((c) => /state/.test(c))));
  ok('keep-claim never touches the claim lock', t.calls.every((c) => !/^api /.test(c)));
  ok('--keep-claim is for park only', run(makeTracker(), [...clear, '--keep-claim']).code === 2);
}

// --- park: guards and failures --------------------------------------------------
{
  const t = makeTracker({ assignees: ['me'] });
  const r = run(t, park('token ghp_abcdefghijklmnopqrstuvwxyz0123'));
  ok('a secret in the reason writes nothing', r.code === 1 && r.json.status === 'error' && /secret/.test(r.json.reason) && t.calls.length === 0);
  const t2 = makeTracker();
  const r2 = run(t2, park(), { guard: null });
  ok('a missing guard fails closed', r2.code === 1 && r2.json.status === 'error' && t2.calls.length === 0);
}
for (const [failOn, later] of [['view', ['ensure', 'comment', 'unassign', 'label']], ['ensure', ['comment', 'unassign', 'label']], ['comment', ['unassign', 'label']], ['unassign', ['label']], ['label', []]]) {
  const t = makeTracker({ assignees: ['me'], failOn });
  const r = run(t, park());
  ok(`failing ${failOn} is status error, exit 1`, r.code === 1 && r.json.status === 'error' && r.json.reason.length > 0);
  ok(`after ${failOn} fails, later steps do not run`, later.every((s) => !t.calls.some((c) => ({ view: /issue view/, ensure: /label create/, comment: /issue comment/, unassign: /--remove-assignee/, label: /--add-label/ })[s].test(c))));
}
{
  const t = makeTracker({ assignees: ['me'], failOn: 'unassign' });
  run(t, park());
  ok('a failed unassign leaves no label', !t.labels.includes('trailhead:needs-you'));
  const tb = makeTracker({ badJson: true });
  const r = run(tb, park());
  ok('unparseable view JSON is an error, nothing written', r.code === 1 && r.json.status === 'error' && tb.comments.length === 0);
}

// --- clear ----------------------------------------------------------------------
{
  const t = makeTracker({ labels: ['trailhead:ticket', 'trailhead:needs-you'] });
  const r = run(t, clear);
  ok('clear removes the label when present', r.code === 0 && r.json.status === 'ok' && r.json.issue === 7 && r.json.cleared === true && !t.labels.includes('trailhead:needs-you'));
  const r2 = run(t, clear);
  ok('clear is a no-op when absent', r2.code === 0 && r2.json.cleared === false && t.calls.filter((c) => /--remove-label/.test(c)).length === 1);
  const tf = makeTracker({ labels: ['trailhead:needs-you'], failOn: 'remove' });
  ok('clear errors on a failed removal', run(tf, clear).code === 1);
  const tv = makeTracker({ failOn: 'view' });
  const rv = run(tv, clear);
  ok('clear errors on a failed read', rv.code === 1 && rv.json.status === 'error');
  ok('clear errors on unparseable JSON', run(makeTracker({ badJson: true }), clear).code === 1);
}

// --- sweep ----------------------------------------------------------------------
// Tracker con più issue: closed [numeri chiusi con la label], failList, failRemove [numeri].
function makeSweepTracker(init = {}) {
  const t = { closed: [...(init.closed || [])], failList: !!init.failList, badJson: !!init.badJson, failRemove: init.failRemove || [], calls: [] };
  const res = (stdout, status = 0) => ({ status, stdout, stderr: status ? 'forced failure' : '' });
  t.gh = (args) => {
    t.calls.push(args.join(' '));
    const [a, b] = args;
    if (a === 'issue' && b === 'list') {
      if (t.failList) return res('', 1);
      return t.badJson ? res('not json') : res(JSON.stringify(t.closed.map((number) => ({ number }))));
    }
    if (a === 'issue' && b === 'edit' && args.includes('--remove-label')) {
      const n = Number(args[2]);
      if (t.failRemove.includes(n)) return res('', 1);
      t.closed = t.closed.filter((x) => x !== n);
      return res('');
    }
    return res('', 1);
  };
  return t;
}
const sweep = ['sweep', '--repo', 'o/r'];
{
  const t = makeSweepTracker({ closed: [85, 12] });
  const r = run(t, sweep);
  ok('sweep ok, one JSON line', r.code === 0 && r.json.status === 'ok' && r.out.trim().split('\n').length === 1);
  ok('sweep clears every closed labelled ticket', JSON.stringify(r.json.cleared) === '[12,85]' && t.closed.length === 0);
  ok('sweep lists only closed tickets with the label', /^issue list --state closed --label trailhead:needs-you --json number --limit \d+ -R o\/r$/.test(t.calls[0]));
  ok('sweep passes -R on every call', t.calls.filter((c) => !/^api /.test(c)).every((c) => c.includes('-R o/r')));
  const r2 = run(t, sweep);
  ok('sweep is a no-op when nothing is left', r2.code === 0 && r2.json.cleared.length === 0 && t.calls.filter((c) => /--remove-label/.test(c)).length === 2);
}
{
  const t = makeSweepTracker({ failList: true });
  const r = run(t, sweep);
  ok('sweep errors on a failed list, writes nothing', r.code === 1 && r.json.status === 'error' && !t.calls.some((c) => /issue edit/.test(c)));
  ok('sweep errors on unparseable JSON', run(makeSweepTracker({ badJson: true }), sweep).code === 1);
  const tp = makeSweepTracker({ closed: [3, 4, 5], failRemove: [4] });
  const rp = run(tp, sweep);
  ok('a failed removal is an error naming it, the others still cleared', rp.code === 1 && rp.json.status === 'error' && /#4/.test(rp.json.reason) && JSON.stringify(rp.json.cleared) === '[3,5]');
}

// --- park and the claim lock (#441) ------------------------------------------------
{
  const t = makeTracker({ assignees: ['me'] });
  const r = run(t, park());
  ok('a free lock parks as before', r.code === 0 && r.json.status === 'ok' && r.json.unassigned === true && t.released === 0);
  ok('the lock is checked before any write', idx(t, /^api repos\/o\/r\/git\/ref\/trailhead\/claims\/7/) >= 0 && idx(t, /^api repos\/o\/r\/git\/ref\//) < idx(t, /^label create/));
}
{
  const t = makeTracker({ assignees: ['me'], locks: [{ sha: SHA_A, holder: OTHER }] });
  const r = run(t, park());
  ok('a lock held by another session answers held, exit 0', r.code === 0 && JSON.stringify(r.json) === JSON.stringify({ status: 'held', issue: 7, lock: SHA_A, holder: OTHER, since: '2026-12-15T18:37:21Z' }));
  ok('held writes nothing: no label, comment, unassign or delete (the issue read is not a write)', t.calls.every((c) => /^(api repos\/o\/r\/git\/(ref|commits)\/|issue view )/.test(c)));
  ok('held leaves the assignee and the labels', t.assignees.length === 1 && t.labels.length === 0 && t.comments.length === 0);
}
{
  const t = makeTracker({ assignees: ['me'], locks: [{ sha: SHA_A, holder: null }] });
  const r = run(t, park());
  ok('an unreadable holder is held with holder null, nothing written', r.code === 0 && r.json.status === 'held' && r.json.holder === null && t.comments.length === 0 && t.assignees.length === 1);
}
{
  const t = makeTracker({ assignees: ['me'], locks: [{ sha: SHA_A, holder: ME }] });
  const r = run(t, park());
  ok('our own lock is released while parking', r.code === 0 && r.json.status === 'ok' && t.released === 1 && r.json.unassigned === true);
  const iC = idx(t, /^issue comment 7/);
  const iR = idx(t, /^api graphql/);
  const iU = idx(t, /--remove-assignee @me/);
  const iL = idx(t, /--add-label trailhead:needs-you/);
  ok('the release comes just before the unassign, the label last', iC < iR && iR < iU && iU < iL);
  ok('release never uses DELETE or push', t.calls.every((c) => !/DELETE/.test(c) && !/push/.test(c)));
}
{
  // W1: the lock check runs after the issue is read, right before the first write.
  const t = makeTracker({ assignees: ['me'] });
  run(t, park());
  ok('order: issue read, lock check, label ensure, comment', idx(t, /^issue view/) < idx(t, /^api repos\/o\/r\/git\/ref\/trailhead\/claims\/7/) && idx(t, /^api repos\/o\/r\/git\/ref\/trailhead\/claims\/7/) < idx(t, /^label create/) && idx(t, /^label create/) < idx(t, /^issue comment/));
  // Another session takes the lock while the issue is being read: held, no write at all.
  const t2 = makeTracker({ assignees: ['me'] });
  t2.onView = (x) => { x.locks = [{ sha: SHA_A, holder: OTHER }]; };
  const r2 = run(t2, park());
  ok('a lock taken while the issue is read answers held', r2.code === 0 && r2.json.status === 'held' && r2.json.holder === OTHER);
  ok('... with no write, the repo label included', !t2.ensured && t2.comments.length === 0 && t2.assignees.length === 1 && t2.calls.every((c) => !/^(label |issue (comment|edit))/.test(c)));
}
{
  // The lock changed hands between the check and the release: not-yours skips the rest.
  const t = makeTracker({ assignees: ['me'], locks: [{ sha: SHA_A, holder: ME }, { sha: SHA_B, holder: OTHER }] });
  const r = run(t, park());
  ok('not-yours at the release answers held', r.code === 0 && r.json.status === 'held' && r.json.lock === SHA_B && r.json.holder === OTHER);
  ok('not-yours skips the unassign and the label', t.assignees.length === 1 && !t.labels.includes('trailhead:needs-you') && !t.calls.some((c) => /--remove-assignee|--add-label/.test(c)));
}
{
  const t = makeTracker({ assignees: ['me'], failOn: 'lock' });
  const r = run(t, park());
  ok('a failed lock read is a park error, nothing written', r.code === 1 && r.json.status === 'error' && /lock/.test(r.json.reason) && t.calls.every((c) => /^(api |issue view )/.test(c)));
  const t2 = makeTracker({ assignees: ['me'], locks: [{ sha: SHA_A, holder: ME }, { sha: SHA_B, holder: null }] });
  const r2 = run(t2, park());
  ok('a release error is a park error and keeps the assignee', r2.code === 1 && r2.json.status === 'error' && t2.assignees.length === 1 && !t2.labels.includes('trailhead:needs-you'));
}
{
  const t = makeTracker({ assignees: ['me'], locks: [{ sha: SHA_A, holder: 'anon:u-1' }] });
  const r = run(t, [...park(), '--session', 'anon:u-1'], {});
  ok('--session names the holder when no id is in the environment', r.json.status === 'ok' && t.released === 1);
  ok('--session is for park only', run(makeTracker(), [...clear, '--session', 'x']).code === 2);
  const t2 = makeTracker({ assignees: ['me'], locks: [{ sha: SHA_A, holder: ME }] });
  const r2 = run(t2, park(), { env: { CLAUDE_CODE_SESSION_ID: 'sess-z' } });
  ok('the injected env decides who we are', r2.json.status === 'held' && r2.json.holder === ME);
}
{
  // defaultGh honours a timeout: a fake gh that outlives it is a failure, not a hang.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'needs-you-to-'));
  fs.writeFileSync(path.join(tmp, 'gh'), '#!/bin/sh\nsleep 5\n', { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = tmp + path.delimiter + saved;
  const t0 = Date.now();
  const r = defaultGh(['x'], { timeout: 200 });
  process.env.PATH = saved;
  fs.rmSync(tmp, { recursive: true, force: true });
  ok('defaultGh gives up after its timeout', r.status !== 0 && Date.now() - t0 < 4000);
}

// --- usage ----------------------------------------------------------------------
for (const argv of [['sweep'], ['sweep', '--repo', 'nope'], ['sweep', '--repo', 'o/r', '--issue', '7'],
  [], ['bogus'], ['park'], ['park', '--issue', '7', '--repo', 'o/r'], ['park', '--issue', 'x', '--reason', 'r', '--repo', 'o/r'],
  ['park', '--issue', '7', '--reason', '  ', '--repo', 'o/r'], ['park', '--issue', '7', '--reason', 'r'], ['clear', '--issue', '7'], ['clear', '--repo', 'o/r'],
  ['clear', '--issue', '7', '--repo', 'nope'], ['clear', '--issue', '7', '--repo', 'o/r', '--reason', 'r'], ['clear', '--issue']]) {
  const t = makeTracker();
  const r = run(t, argv);
  ok(`usage error exit 2: ${argv.join(' ')}`, r.code === 2 && t.calls.length === 0 && r.errOut.length > 0);
}

// --- end-to-end with a fake gh on PATH --------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'needs-you-'));
  const binDir = path.join(tmp, 'bin');
  fs.mkdirSync(binDir);
  const log = path.join(tmp, 'calls.log');
  const script = `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  api*) echo '{"message":"Not Found","status":"404"}'; echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
  "issue view"*)
    if grep -q -- '--add-label' "${log}"; then L='{"name":"trailhead:needs-you"}'; else L=''; fi
    echo "{\\"labels\\":[$L],\\"assignees\\":[{\\"login\\":\\"me\\"}],\\"comments\\":[]}" ;;
  *) exit 0 ;;
esac
`;
  fs.writeFileSync(path.join(binDir, 'gh'), script, { mode: 0o755 });
  const env = { ...process.env, PATH: binDir + path.delimiter + process.env.PATH };
  const res = spawnSync('node', [scriptPath, ...park('Needs a human call')], { encoding: 'utf8', env });
  const j = JSON.parse(res.stdout.trim());
  ok('e2e: park prints one ok JSON line', res.status === 0 && j.status === 'ok' && j.commented === true && j.unassigned === true);
  const calls = fs.readFileSync(log, 'utf8');
  ok('e2e: comment before unassign before label', calls.indexOf('issue comment') < calls.indexOf('--remove-assignee') && calls.indexOf('--remove-assignee') < calls.indexOf('--add-label'));
  const cl = spawnSync('node', [scriptPath, ...clear], { encoding: 'utf8', env });
  ok('e2e: clear removes the present label', cl.status === 0 && JSON.parse(cl.stdout.trim()).cleared === true && fs.readFileSync(log, 'utf8').includes('--remove-label trailhead:needs-you'));
  fs.writeFileSync(path.join(binDir, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const bad = spawnSync('node', [scriptPath, ...clear], { encoding: 'utf8', env });
  ok('e2e: gh failing exits 1 with an error line', bad.status === 1 && JSON.parse(bad.stdout.trim()).status === 'error');
  ok('e2e: usage error exits 2', spawnSync('node', [scriptPath, '--bogus'], { encoding: 'utf8' }).status === 2);
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`needs-you.test.js: ${passed} checks passed`);
