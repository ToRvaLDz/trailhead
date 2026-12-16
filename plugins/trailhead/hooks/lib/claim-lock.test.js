#!/usr/bin/env node
// Tests for templates/trailhead-claim-lock.js. Run: node claim-lock.test.js
// No framework: plain asserts, same style as revisit-lock.test.js.
//
// Every call injects `env`, so the verdicts never depend on the session that runs the
// tests. The fake gh answers with the shapes captured from the live API (identities
// anonymised): a failed call prints the JSON body on stdout and `gh: <message> (HTTP n)`
// on stderr.
const assert = require('assert');
const path = require('path');
const crypto = require('crypto');

const scriptPath = path.resolve(__dirname, '..', '..', 'templates', 'trailhead-claim-lock.js');
const { main, identity } = require(scriptPath);

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };
const eq = (name, a, b) => { assert.deepStrictEqual(a, b, name); passed++; };

const REPO = 'o/r';
const TREE = 'fb5a31a3d63474e7aabaa02b8af2fc052f00b572';
const ZERO = '0'.repeat(40);
const refOf = (n) => `refs/trailhead/claims/${n}`;
const res = (stdout, status = 0, stderr = '') => ({ status, stdout, stderr });
const http = (code, message) => res(JSON.stringify({ message, documentation_url: 'https://docs.github.com/rest', status: String(code) }), 1, `gh: ${message} (HTTP ${code})`);
const refJson = (ref, sha) => JSON.stringify({ ref, node_id: 'REF_x', url: `https://api.github.com/repos/${REPO}/git/${ref}`, object: { sha, type: 'commit', url: `https://api.github.com/repos/${REPO}/git/commits/${sha}` } });
const commitJson = (sha, message, parents, date = '2026-12-15T18:37:21Z') => JSON.stringify({ sha, node_id: 'C_x', author: { name: 'Jane Doe', email: 'jane@example.com', date }, committer: { name: 'Jane Doe', email: 'jane@example.com', date }, tree: { sha: TREE }, message, parents: parents.map((p) => ({ sha: p })), verification: { verified: false, reason: 'unsigned' } });

// --- fake tracker --------------------------------------------------------------
// One repo: refs, commits (message and stored parents), every call recorded.
// override[kind] is (n, args) => response | undefined: n counts the calls of that kind,
// undefined falls through to the normal behaviour.
function makeTracker(init = {}) {
  const t = { calls: [], opts: [], refs: {}, commits: {}, override: init.override || {}, counts: {} };
  t.addCommit = (message, parents = []) => {
    const sha = crypto.createHash('sha1').update(`${message}#${parents.join(',')}#${Object.keys(t.commits).length}`).digest('hex');
    t.commits[sha] = { message, parents };
    return sha;
  };
  // A lock somebody else (or an earlier call of ours) already holds.
  t.lockBy = (n, session) => {
    const sha = t.addCommit(`claim lock: ticket ${n}\n\nsession ${session}\nnonce ${crypto.randomUUID()}`);
    t.refs[refOf(n)] = sha;
    return sha;
  };
  const valueOf = (args, key) => { const a = args.find((x) => x.startsWith(`${key}=`)); return a === undefined ? undefined : a.slice(key.length + 1); };
  const urlOf = (args) => args.find((a) => /^repos\//.test(a)) || '';
  const kindOf = (args) => {
    const url = urlOf(args);
    const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
    if (/\/commits\/HEAD$/.test(url)) return 'tree';
    if (method === 'POST' && /\/git\/commits$/.test(url)) return 'commit';
    if (method === 'POST' && /\/git\/refs$/.test(url)) return 'create';
    if (/\/git\/ref\//.test(url)) return 'read';
    if (/\/git\/commits\/[0-9a-f]{40}$/.test(url)) return 'commitread';
    return 'unknown';
  };
  const handlers = {
    tree: () => res(`${TREE}\n`),
    commit: (args) => res(`${t.addCommit(valueOf(args, 'message'), args.filter((a) => a.startsWith('parents[]=')).map((a) => a.slice(10)))}\n`),
    create: (args) => {
      const ref = valueOf(args, 'ref');
      const sha = valueOf(args, 'sha');
      if (t.refs[ref]) return http(422, 'Reference already exists');
      if (!t.commits[sha]) return http(422, 'Object does not exist');
      t.refs[ref] = sha;
      return res(refJson(ref, sha));
    },
    read: (args) => {
      const ref = `refs/${urlOf(args).split('/git/ref/')[1]}`;
      return t.refs[ref] ? res(refJson(ref, t.refs[ref])) : http(404, 'Not Found');
    },
    commitread: (args) => {
      const sha = urlOf(args).split('/git/commits/')[1];
      const c = t.commits[sha];
      return c ? res(commitJson(sha, c.message, c.parents)) : http(404, 'Not Found');
    },
  };
  t.gh = (args, opts) => {
    t.calls.push(args.join(' '));
    t.opts.push(opts);
    const kind = kindOf(args);
    t.counts[kind] = (t.counts[kind] || 0) + 1;
    const over = t.override[kind] && t.override[kind](t.counts[kind], args, t);
    if (over) return over;
    return handlers[kind] ? handlers[kind](args) : res('', 1, 'unexpected call');
  };
  return t;
}

const ENV = { CLAUDE_CODE_SESSION_ID: 'sess-a' };
const A = 'claude:sess-a';
const B = 'claude:sess-b';

// Runs the CLI against the fake. `env` is always injected.
function run(t, argv, env = ENV) {
  let out = '';
  let errOut = '';
  const code = main(argv, { gh: t.gh, env, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { errOut += s; } } });
  let json = null;
  try { json = JSON.parse(out.trim()); } catch { /* not json */ }
  return { code, out, json, errOut };
}
const cmd = (name, n = 7, ...more) => [name, '--ticket', String(n), '--repo', REPO, ...more];

// --- session identity ------------------------------------------------------------
{
  eq('a Claude Code id is prefixed', identity({ CLAUDE_CODE_SESSION_ID: 'x' }).id, 'claude:x');
  eq('a Codex thread id is prefixed', identity({ CODEX_THREAD_ID: 'y' }).id, 'codex:y');
  eq('both variables give one combined id', identity({ CLAUDE_CODE_SESSION_ID: 'x', CODEX_THREAD_ID: 'y' }).id, 'claude:x+codex:y');
  ok('a Codex child differs from its Claude Code parent', identity({ CLAUDE_CODE_SESSION_ID: 'x', CODEX_THREAD_ID: 'y' }).id !== identity({ CLAUDE_CODE_SESSION_ID: 'x' }).id);
  eq('an empty variable counts as unset', identity({ CLAUDE_CODE_SESSION_ID: '', CODEX_THREAD_ID: 'y' }).id, 'codex:y');
  eq('a blank variable counts as unset', identity({ CLAUDE_CODE_SESSION_ID: '  ' }).id.startsWith('anon:'), true);
  const none = identity({});
  ok('no variable makes an anon id', /^anon:[0-9a-f-]{36}$/.test(none.id) && none.generated === true);
  ok('two anon ids differ', identity({}).id !== none.id);
  eq('an explicit session wins', identity({ CLAUDE_CODE_SESSION_ID: 'x' }, 'mine-1').id, 'mine-1');
}

// --- take ------------------------------------------------------------------------
{
  const t = makeTracker();
  const r = run(t, cmd('take'));
  ok('a free ticket is acquired', r.code === 0 && r.json.status === 'acquired' && r.json.ticket === 7 && r.json.session === A);
  eq('the lock is the ref tip', r.json.lock, t.refs[refOf(7)]);
  const c = t.commits[r.json.lock];
  ok('the commit message names the ticket, the session and a nonce', /^claim lock: ticket 7\n\nsession claude:sess-a\nnonce [0-9a-f-]{36}$/.test(c.message));
  eq('a fresh lock is a root commit', c.parents, []);
  ok('one JSON line on stdout', r.out.trim().split('\n').length === 1);
  ok('no call pushes, and none deletes', t.calls.every((x) => !/push/.test(x) && !/DELETE/.test(x)));
  ok('every lock call carries a timeout', t.opts.every((o) => o && o.timeout > 0));

  const again = run(t, cmd('take'));
  ok('the same session meets its own lock: mine', again.code === 0 && again.json.status === 'mine' && again.json.lock === r.json.lock);
  eq('the ref tip is unchanged after mine', t.refs[refOf(7)], r.json.lock);
  eq('mine made no second commit', Object.keys(t.commits).length, 1);
}
{
  const t = makeTracker();
  const sha = t.lockBy(7, B);
  const r = run(t, cmd('take'));
  ok('another session holds it: held', r.code === 0 && r.json.status === 'held' && r.json.lock === sha && r.json.holder === B);
  eq('held carries the date of the lock', r.json.since, '2026-12-15T18:37:21Z');
  eq('held made no commit and moved no ref', [Object.keys(t.commits).length, t.refs[refOf(7)]], [1, sha]);
}
{
  const t = makeTracker();
  t.lockBy(7, 'claude:sess-a+codex:thr-1');
  eq('a claude id against a claude+codex id is held', run(t, cmd('take')).json.status, 'held');
  const t2 = makeTracker();
  t2.lockBy(7, 'claude:sess-a');
  eq('the same id is mine', run(t2, cmd('take')).json.status, 'mine');
  eq('a longer id is not mine', run(t2, cmd('take'), { CLAUDE_CODE_SESSION_ID: 'sess-a2' }).json.status, 'held');
}
{
  const t = makeTracker();
  const sha = crypto.randomBytes(20).toString('hex');
  t.refs[refOf(7)] = sha; // a ref whose commit cannot be read
  const r = run(t, cmd('take'));
  ok('an unreadable holder is held, never mine', r.json.status === 'held' && r.json.lock === sha && r.json.holder === null && r.json.since === null);
}
{
  const t = makeTracker();
  const r = run(t, cmd('take'), {});
  ok('no session id makes an anon id and prints it', r.json.status === 'acquired' && /^anon:/.test(r.json.session));
  const back = run(t, cmd('take', 7, '--session', r.json.session), {});
  eq('passing the anon id back is mine', [back.json.status, back.json.session], ['mine', r.json.session]);
  eq('without it the lock reads as another holder', run(t, cmd('take'), {}).json.status, 'held');
}
{
  const t = makeTracker({ override: { read: (n) => (n === 1 ? http(500, 'Server Error') : undefined) } });
  const r = run(t, cmd('take'));
  eq('a failed first read still creates when the ref is free', r.json.status, 'acquired');
  const t2 = makeTracker({ override: { read: () => http(500, 'Server Error') } });
  const sha = t2.lockBy(7, B);
  const h = run(t2, cmd('take'));
  ok('an unreadable ref that already exists is held with lock null', h.code === 0 && h.json.status === 'held' && h.json.lock === null && h.json.holder === null);
  ok('a read failure is not an error for take', sha && h.json.status !== 'error');
}
{
  const t = makeTracker({ override: { create: (n, args, tr) => {
    // The create lands, the answer is lost.
    tr.refs[refOf(7)] = args.find((a) => a.startsWith('sha=')).slice(4);
    return res('', 1, 'gh: timeout');
  } } });
  const r = run(t, cmd('take'));
  ok('a lost create response is read back as ours', r.json.status === 'acquired' && r.json.lock === t.refs[refOf(7)]);
}
{
  const t = makeTracker({ override: { tree: () => http(500, 'Server Error') } });
  const r = run(t, cmd('take'));
  ok('no lock could be made: unlocked with the reason, exit 0', r.code === 0 && r.json.status === 'unlocked' && /reading the tree failed/.test(r.json.reason));
  eq('unlocked writes no ref', Object.keys(t.refs), []);
}
{
  const t = makeTracker({ override: { create: () => http(422, 'Validation Failed') } });
  const r = run(t, cmd('take'));
  ok('a refused create with nothing there is unlocked', r.json.status === 'unlocked');
}

// --- check -----------------------------------------------------------------------
{
  const t = makeTracker();
  const r = run(t, cmd('check'));
  ok('check on a free ticket: free', r.code === 0 && r.json.status === 'free' && r.json.ticket === 7 && r.json.session === A);
  eq('check never creates', [t.calls.length, Object.keys(t.refs)], [1, []]);
  const mine = makeTracker();
  const sha = mine.lockBy(7, A);
  const m = run(mine, cmd('check'));
  ok('check on our lock: mine', m.json.status === 'mine' && m.json.lock === sha);
  const other = makeTracker();
  const osha = other.lockBy(7, B);
  const h = run(other, cmd('check'));
  ok('check on another lock: held with holder and since', h.json.status === 'held' && h.json.lock === osha && h.json.holder === B && h.json.since === '2026-12-15T18:37:21Z');
  ok('check only reads', [mine, other].every((x) => x.calls.every((c) => !/--method/.test(c))));
  const bad = makeTracker({ override: { read: () => http(500, 'Server Error') } });
  const e = run(bad, cmd('check'));
  ok('a failed read is an error, exit 1, never free', e.code === 1 && e.json.status === 'error' && /Server Error/.test(e.json.reason) && e.json.ticket === 7);
  const unreadable = makeTracker();
  unreadable.refs[refOf(7)] = crypto.randomBytes(20).toString('hex');
  const u = run(unreadable, cmd('check'));
  ok('check with an unreadable holder is held, holder null', u.json.status === 'held' && u.json.holder === null);
}

// --- usage -----------------------------------------------------------------------
{
  const t = makeTracker();
  const bad = (argv) => run(t, argv);
  eq('no command is a usage error', bad([]).code, 2);
  eq('an unknown command is a usage error', bad(['steal', '--ticket', '7', '--repo', REPO]).code, 2);
  eq('a missing --ticket is a usage error', bad(['take', '--repo', REPO]).code, 2);
  eq('a missing --repo is a usage error', bad(['take', '--ticket', '7']).code, 2);
  eq('a non-numeric ticket is a usage error', bad(['take', '--ticket', 'x', '--repo', REPO]).code, 2);
  eq('a bad repo is a usage error', bad(['take', '--ticket', '7', '--repo', 'nope']).code, 2);
  eq('an unknown flag is a usage error', bad(['take', '--ticket', '7', '--repo', REPO, '--force']).code, 2);
  eq('an empty --session is a usage error', bad(['take', '--ticket', '7', '--repo', REPO, '--session', ' ']).code, 2);
  eq('--lock belongs to takeover only', bad(['take', '--ticket', '7', '--repo', REPO, '--lock', 'a'.repeat(40)]).code, 2);
  ok('a usage error prints to stderr and calls nothing', bad([]).errOut.startsWith('usage:') && t.calls.length === 0 && bad([]).out === '');
}

console.log(`${passed} passed`);
