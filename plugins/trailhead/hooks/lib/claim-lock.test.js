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
  t.descends = (sha, ancestor) => {
    const seen = [sha];
    while (seen.length) {
      const cur = seen.pop();
      if (cur === ancestor) return true;
      seen.push(...((t.commits[cur] || { parents: [] }).parents));
    }
    return false;
  };
  const valueOf = (args, key) => { const a = args.find((x) => x.startsWith(`${key}=`)); return a === undefined ? undefined : a.slice(key.length + 1); };
  const urlOf = (args) => args.find((a) => /^repos\//.test(a)) || '';
  const kindOf = (args) => {
    const url = urlOf(args);
    const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
    if (/\/commits\/HEAD$/.test(url)) return 'tree';
    if (method === 'POST' && /\/git\/commits$/.test(url)) return 'commit';
    if (method === 'POST' && /\/git\/refs$/.test(url)) return 'create';
    if (args[0] === 'api' && args[1] === 'graphql') return 'graphql';
    if (url === `repos/${REPO}`) return 'repo';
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
    repo: () => res('R_kgDOTEST\n'),
    // updateRefs is a compare-and-swap: beforeOid must be the tip. A delete is an afterOid
    // of all zeros; a move needs a commit whose STORED parents include the old tip (a commit
    // made without its parent is refused). Anything else answers the captured mismatch.
    graphql: (args) => {
      const v = (k) => valueOf(args, k);
      const mismatch = () => res(JSON.stringify({ errors: [{ message: 'Something went wrong while executing your query on 2026-12-16T12:45:20Z. Please include `F058:11603C` when reporting this issue.' }] }), 1, 'gh: Something went wrong while executing your query on 2026-12-16T12:45:20Z. Please include `F058:11603C` when reporting this issue.');
      const next = v('a');
      const moves = next === ZERO || (t.commits[next] && t.commits[next].parents.includes(v('b')));
      if (v('r') !== 'R_kgDOTEST' || t.refs[v('n')] !== v('b') || !moves) return mismatch();
      if (next === ZERO) delete t.refs[v('n')]; else t.refs[v('n')] = next;
      return res(JSON.stringify({ data: { updateRefs: { clientMutationId: null } } }));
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
const waits = [];
function run(t, argv, env = ENV) {
  let out = '';
  let errOut = '';
  const code = main(argv, { gh: t.gh, env, wait: (ms) => { waits.push(ms); }, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { errOut += s; } } });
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

// --- takeover --------------------------------------------------------------------
// A compare-and-swap through updateRefs (a PATCH with force=false is not atomic on GitHub:
// two of eight parallel PATCHes both answered 200).
const takeover = (lock, n = 7) => cmd('takeover', n, '--lock', lock);
const mutations = (t) => t.calls.filter((c) => /^api graphql/.test(c));
const sent = (t) => mutations(t).length;
const MISMATCH = res(JSON.stringify({ errors: [{ message: 'Something went wrong while executing your query on 2026-12-16T12:45:20Z. Please include `F058:11603C` when reporting this issue.' }] }), 1, 'gh: Something went wrong');
// A rival takes over the same lock: its commit has the old lock as parent.
const rivalOf = (t, old, who = B) => {
  const rival = t.addCommit(`claim lock: ticket 7\n\nsession ${who}\nnonce rival`, [old]);
  t.refs[refOf(7)] = rival;
  return rival;
};
{
  const t = makeTracker();
  const old = t.lockBy(7, B);
  waits.length = 0;
  const r = run(t, takeover(old));
  ok('a stale lock is taken over', r.code === 0 && r.json.status === 'taken' && r.json.ticket === 7 && r.json.session === A);
  eq('the ref moved to the new commit', t.refs[refOf(7)], r.json.lock);
  const c = t.commits[r.json.lock];
  eq('the new commit has the old lock as its one parent', c.parents, [old]);
  ok('the new commit names the new holder', /^claim lock: ticket 7\n\nsession claude:sess-a\nnonce [0-9a-f-]{36}$/.test(c.message));
  eq('one mutation, before = the shown lock, after = our commit', sent(t), 1);
  const m = mutations(t)[0];
  ok('the mutation carries repo id, ref name, beforeOid and afterOid', m.includes('-f r=R_kgDOTEST') && m.includes(`-f n=${refOf(7)}`) && m.includes(`-f b=${old}`) && m.includes(`-f a=${r.json.lock}`));
  ok('the parent is sent as parents[]', t.calls.some((x) => x.includes(`-f parents[]=${old}`)));
  ok('no call uses PATCH, force or push, none deletes', t.calls.every((x) => !/PATCH|force|push|DELETE/.test(x)));
  ok('every lock call carries a timeout', t.opts.every((o) => o && o.timeout > 0));
  ok('the repo id is read before the commit is made', t.calls.indexOf(`api repos/${REPO} --jq .node_id`) < t.calls.findIndex((x) => /git\/commits /.test(x) && /--method POST/.test(x)));
  eq('a success does not wait', waits.length, 0);
  eq('the new holder now reads as mine', run(t, cmd('check')).json.status, 'mine');
}
{
  // Lost: another session swaps first, between our commit and our mutation.
  const t = makeTracker({ override: { graphql: (n, args, tr) => { if (n === 1) tr.rival = rivalOf(tr, tr.refs[refOf(7)], B); return undefined; } } });
  const old = t.lockBy(7, 'claude:sess-old');
  waits.length = 0;
  const r = run(t, takeover(old));
  ok('a loser is held by the winner, with its sha and holder', r.code === 0 && r.json.status === 'held' && r.json.lock === t.rival && r.json.holder === B);
  eq('the loser changed nothing', t.refs[refOf(7)], t.rival);
  eq('the loser sent one mutation, never a second on the new tip', sent(t), 1);
  eq('a read that already shows the winner does not wait', waits.length, 0);
}
{
  // Lost response: the swap lands, the answer is lost.
  const t = makeTracker({ override: { graphql: (n, args, tr) => {
    tr.refs[refOf(7)] = args.find((a) => a.startsWith('a=')).slice(2);
    return res('', 1, 'gh: timeout');
  } } });
  const old = t.lockBy(7, B);
  const r = run(t, takeover(old));
  ok('a lost response is read back as taken', r.json.status === 'taken' && r.json.lock === t.refs[refOf(7)]);
  eq('the lost response sent one mutation only', sent(t), 1);
}
{
  // Late read: the first read still shows the old lock, the second shows the winner.
  const t = makeTracker({ override: {
    graphql: (n, args, tr) => { tr.rival = rivalOf(tr, tr.refs[refOf(7)], B); return MISMATCH; },
    read: (n, args, tr) => (n === 1 ? res(refJson(refOf(7), tr.oldTip)) : undefined),
  } });
  const old = t.lockBy(7, 'claude:sess-old');
  t.oldTip = old;
  waits.length = 0;
  const r = run(t, takeover(old));
  ok('a late read is waited out once, then held by the winner', r.json.status === 'held' && r.json.lock === t.rival && r.json.holder === B);
  eq('it waited about 1.5 s, once', waits, [1500]);
  eq('the late read sent no second mutation', sent(t), 1);
}
{
  // The old lock twice: nothing moved, the failure is reported as unlocked.
  const t = makeTracker({ override: { graphql: () => MISMATCH } });
  const old = t.lockBy(7, B);
  waits.length = 0;
  const r = run(t, takeover(old));
  ok('the old lock twice is unlocked with the reason', r.code === 0 && r.json.status === 'unlocked' && /Something went wrong/.test(r.json.reason));
  eq('it waited once and sent one mutation', [waits.length, sent(t)], [1, 1]);
  eq('the lock is untouched', t.refs[refOf(7)], old);
}
{
  const t = makeTracker();
  const old = t.lockBy(7, B);
  delete t.refs[refOf(7)]; // the holder released first
  const r = run(t, takeover(old));
  ok('a deleted ref is gone, never taken', r.code === 0 && r.json.status === 'gone');
  eq('gone creates nothing', Object.keys(t.refs), []);
}
{
  // The mutation was sent and the ref cannot be read: we cannot know, so fail towards not working.
  const t = makeTracker({ override: { graphql: () => MISMATCH, read: () => http(500, 'Server Error') } });
  const r = run(t, takeover(t.lockBy(7, B)));
  ok('sent and unreadable is held with lock null', r.code === 0 && r.json.status === 'held' && r.json.lock === null && r.json.holder === null);
}
{
  // Nothing sent: the repo id cannot be read.
  const t = makeTracker({ override: { repo: () => http(500, 'Server Error') } });
  const old = t.lockBy(7, B);
  const r = run(t, takeover(old));
  ok('no repo id: unlocked with the reason, nothing sent', r.json.status === 'unlocked' && /repository id/.test(r.json.reason) && sent(t) === 0);
  eq('no commit was made either', Object.keys(t.commits).length, 1);
  const t2 = makeTracker({ override: { repo: () => http(500, 'Server Error') } });
  const o2 = t2.lockBy(7, B);
  delete t2.refs[refOf(7)];
  eq('nothing sent and the ref gone is gone', run(t2, takeover(o2)).json.status, 'gone');
  const t3 = makeTracker({ override: { repo: () => http(500, 'Server Error'), read: () => http(500, 'Server Error') } });
  eq('nothing sent and unreadable is unlocked', run(t3, takeover(t3.lockBy(7, B))).json.status, 'unlocked');
}
{
  // The new commit cannot be made: nothing was sent, the read-back still classifies.
  const t = makeTracker({ override: { commit: () => http(500, 'Server Error') } });
  const old = t.lockBy(7, B);
  waits.length = 0;
  const r = run(t, takeover(old));
  ok('a failed commit with the old lock in place is unlocked', r.json.status === 'unlocked' && /creating the lock commit failed/.test(r.json.reason));
  eq('no mutation and no wait without a commit', [sent(t), waits.length], [0, 0]);
  const t2 = makeTracker({ override: { commit: () => http(500, 'Server Error') } });
  const o2 = t2.lockBy(7, B);
  const rival = rivalOf(t2, o2);
  eq('a failed commit with a new holder is held', [run(t2, takeover(o2)).json.status, run(t2, takeover(o2)).json.lock], ['held', rival]);
  const t3 = makeTracker({ override: { commit: () => http(500, 'Server Error') } });
  const o3 = t3.lockBy(7, B);
  delete t3.refs[refOf(7)];
  eq('a failed commit with the ref gone is gone', run(t3, takeover(o3)).json.status, 'gone');
}
{
  // The lock moved on before the takeover: refused by the swap, held by the new holder.
  const t = makeTracker();
  const old = t.lockBy(7, B);
  const rival = rivalOf(t, old, 'claude:sess-c');
  const r = run(t, takeover(old));
  ok('a lock that moved on before the takeover is held, not taken', r.json.status === 'held' && r.json.lock === rival && r.json.holder === 'claude:sess-c');
}
{
  // The fake refuses a commit made without its parent: the swap needs the parent.
  const t = makeTracker({ override: { commit: (n, args, tr) => {
    const sha = tr.addCommit(args.find((a) => a.startsWith('message=')).slice(8), []);
    return res(`${sha}\n`);
  } } });
  const old = t.lockBy(7, B);
  ok('a commit without its parent never wins the swap', run(t, takeover(old)).json.status === 'unlocked' && t.refs[refOf(7)] === old);
}
{
  const t = makeTracker();
  const eqUsage = (argv) => run(t, argv).code;
  eq('takeover requires --lock', eqUsage(['takeover', '--ticket', '7', '--repo', REPO]), 2);
  eq('--lock must be a 40-hex sha', eqUsage(['takeover', '--ticket', '7', '--repo', REPO, '--lock', 'abc']), 2);
}

// --- release ---------------------------------------------------------------------
const release = (n = 7) => cmd('release', n);
const gql = (t) => t.calls.filter((c) => /^api graphql/.test(c));
{
  const t = makeTracker();
  const sha = t.lockBy(7, A);
  const r = run(t, release());
  ok('our lock is released', r.code === 0 && r.json.status === 'released' && r.json.ticket === 7 && r.json.session === A);
  eq('the ref is gone', t.refs[refOf(7)], undefined);
  const call = gql(t)[0];
  ok('the delete is an updateRefs with one inline update', call.includes('updateRefs(input:{repositoryId:$r,refUpdates:[{name:$n,beforeOid:$b,afterOid:$a}]})'));
  ok('the variables are scalars: repo id, full ref name, our sha, all zeros', call.includes('-f r=R_kgDOTEST') && call.includes(`-f n=${refOf(7)}`) && call.includes(`-f b=${sha}`) && call.includes(`-f a=${ZERO}`));
  ok('no call uses --method DELETE or push', t.calls.every((x) => !/DELETE/.test(x) && !/push/.test(x)));
  ok('the repo id is read through the API', t.calls.includes(`api repos/${REPO} --jq .node_id`));
}
{
  const t = makeTracker();
  const r = run(t, release());
  ok('a missing ref is absent, nothing sent', r.json.status === 'absent' && gql(t).length === 0);
}
{
  const t = makeTracker();
  const sha = t.lockBy(7, B);
  const r = run(t, release());
  ok('another holder: not-yours, with lock, holder and since', r.code === 0 && r.json.status === 'not-yours' && r.json.lock === sha && r.json.holder === B && r.json.since === '2026-12-15T18:37:21Z');
  ok('not-yours deletes nothing', t.refs[refOf(7)] === sha && gql(t).length === 0);
}
{
  const t = makeTracker();
  const sha = crypto.randomBytes(20).toString('hex');
  t.refs[refOf(7)] = sha;
  const r = run(t, release());
  ok('an unreadable holder is an error and deletes nothing', r.code === 1 && r.json.status === 'error' && t.refs[refOf(7)] === sha && gql(t).length === 0);
  const bad = makeTracker({ override: { read: () => http(500, 'Server Error') } });
  bad.lockBy(7, A);
  const e = run(bad, release());
  ok('a failed read is an error and deletes nothing', e.code === 1 && e.json.status === 'error' && gql(bad).length === 0);
}
{
  // Taken over between our read and our delete: beforeOid no longer matches.
  const t = makeTracker({ override: { repo: (n, args, tr) => {
    const rival = tr.addCommit(`claim lock: ticket 7\n\nsession ${B}\nnonce r`, [tr.refs[refOf(7)]]);
    tr.refs[refOf(7)] = rival;
    tr.rival = rival;
    return undefined;
  } } });
  t.lockBy(7, A);
  const r = run(t, release());
  ok('a takeover in between makes the delete fail and reads not-yours', r.code === 0 && r.json.status === 'not-yours' && r.json.lock === t.rival);
  eq('the new holder keeps the ref', t.refs[refOf(7)], t.rival);
}
{
  // Lost response: the delete lands, the answer is a failure with text we never read.
  const t = makeTracker({ override: { graphql: (n, args, tr) => { delete tr.refs[refOf(7)]; return res('', 1, 'gh: timeout'); } } });
  t.lockBy(7, A);
  eq('a lost delete response reads back as released', run(t, release()).json.status, 'released');
  // The failure text is not trusted: the "mismatch" text with our lock still there is an error.
  const t2 = makeTracker({ override: { graphql: () => res(JSON.stringify({ errors: [{ message: 'Something went wrong' }] }), 1, 'gh: Something went wrong') } });
  const sha = t2.lockBy(7, A);
  const r2 = run(t2, release());
  ok('a failed delete with our lock still there is an error', r2.code === 1 && r2.json.status === 'error' && t2.refs[refOf(7)] === sha);
  const t3 = makeTracker({ override: { graphql: () => res(JSON.stringify({ data: { updateRefs: null } })) } });
  t3.lockBy(7, A);
  eq('exit 0 with a null updateRefs is read back, not trusted', run(t3, release()).json.status, 'error');
  const t4 = makeTracker({ override: { graphql: () => res('', 1, 'gh: boom'), read: (n) => (n >= 2 ? http(500, 'Server Error') : undefined) } });
  t4.lockBy(7, A);
  eq('a failed delete with an unreadable ref is an error', run(t4, release()).json.status, 'error');
}
{
  const t = makeTracker({ override: { repo: () => http(500, 'Server Error') } });
  const sha = t.lockBy(7, A);
  const r = run(t, release());
  ok('no repo id: error, nothing deleted', r.code === 1 && r.json.status === 'error' && t.refs[refOf(7)] === sha && gql(t).length === 0);
}
{
  // Same session again: take, release, take. Each is its own answer.
  const t = makeTracker();
  eq('take', run(t, cmd('take')).json.status, 'acquired');
  eq('release', run(t, release()).json.status, 'released');
  eq('release again', run(t, release()).json.status, 'absent');
  eq('take again', run(t, cmd('take')).json.status, 'acquired');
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
