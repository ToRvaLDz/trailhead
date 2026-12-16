#!/usr/bin/env node
// Tests for templates/trailhead-revisit-lock.js. Run: node revisit-lock.test.js
// No framework: plain asserts, same style as needs-you.test.js.
//
// Layers covered:
//   1. main() against a fake tracker behind an injected `gh`.
//   2. End-to-end: the script itself with a fake `gh` on PATH.
const assert = require('assert');
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const scriptPath = path.resolve(__dirname, '..', '..', 'templates', 'trailhead-revisit-lock.js');
const { main, pointsAt } = require(scriptPath);

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

const REPO = 'o/r';
const url0 = (n) => `https://github.com/${REPO}/issues/${n}`;

// --- fake tracker ------------------------------------------------------------
// issues: plain fixtures (state, state_reason, labels as objects, html_url, body) that
// gqlNode turns into GraphQL nodes. failOn names a step.
const issue = (number, body, extra = {}) => ({
  number,
  html_url: `https://github.com/${REPO}/issues/${number}`,
  state: 'open',
  state_reason: null,
  labels: [],
  body,
  ...extra,
});
const closed = (number, body, reason = 'completed', extra = {}) => issue(number, body, { state: 'closed', state_reason: reason, ...extra });

// Real API shapes (captured from a private test repo, identity anonymised): a failed gh
// call prints the JSON body on stdout and `gh: <message> (HTTP <code>)` on stderr.
const TREE = 'fb5a31a3d63474e7aabaa02b8af2fc052f00b572';
const res = (stdout, status = 0, stderr = '') => ({ status, stdout, stderr });
const http = (code, message) => res(JSON.stringify({ message, documentation_url: 'https://docs.github.com/rest', status: String(code) }), 1, `gh: ${message} (HTTP ${code})`);
const refJson = (ref, sha) => JSON.stringify({ ref, node_id: 'REF_x', url: `https://api.github.com/repos/${REPO}/git/${ref}`, object: { sha, type: 'commit', url: `https://api.github.com/repos/${REPO}/git/commits/${sha}` } });
const commitJson = (sha, message, date = '2026-12-15T18:37:21Z') => JSON.stringify({ sha, node_id: 'C_x', author: { name: 'Jane Doe', email: 'jane@example.com', date }, committer: { name: 'Jane Doe', email: 'jane@example.com', date }, tree: { sha: TREE }, message, parents: [], verification: { verified: false, reason: 'unsigned' } });

// GraphQL repository.issues: the shape the listing reads. The REST-like issue() fixtures
// above are translated here, so the tests keep one way of writing a ticket.
const gqlNode = (i) => ({ number: i.number, url: i.html_url, state: String(i.state).toUpperCase(), stateReason: i.state_reason ? String(i.state_reason).toUpperCase() : null, body: i.body, labels: { nodes: i.labels.map((l) => ({ name: l.name })) } });
const gqlPage = (nodes, endCursor) => ({ data: { repository: { issues: { nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } } } } });

// A fake tracker for the issue listing and the git refs of one repo. override[kind] is
// (n, args) => response | undefined: n counts the calls of that kind, undefined falls
// through to the normal behaviour. onDelete runs when a DELETE arrives (before the ref
// goes), afterDelete once it is gone: both play another session acting in between.
function makeTracker(init = {}) {
  const t = { issues: init.issues || [], failOn: init.failOn || null, badJson: !!init.badJson, calls: [], opts: [], refs: {}, commits: {}, override: init.override || {}, counts: {}, onDelete: null, afterDelete: null, tickets: {}, beforeView: null, ensured: 0, pageSize: init.pageSize || 2 };
  t.ticket = (n) => {
    if (!t.tickets[n]) {
      const i = t.issues.find((x) => x.number === n) || { state: 'open', labels: [] };
      t.tickets[n] = { state: String(i.state).toUpperCase(), labels: i.labels.map((l) => l.name), assignees: ['me'], comments: [] };
    }
    return t.tickets[n];
  };
  t.addCommit = (message) => {
    const sha = crypto.createHash('sha1').update(`${message}#${Object.keys(t.commits).length}`).digest('hex');
    t.commits[sha] = message;
    return sha;
  };
  const kindOf = (args) => {
    if (args[0] === 'api' && args[1] === 'graphql') return 'list';
    if (args[0] === 'issue') return `issue-${args[1]}`;
    if (args[0] === 'label') return 'ensure';
    const url = args.find((a) => /^repos\//.test(a)) || '';
    const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
    if (args[0] === 'api' && args[1] === 'graphql') return 'list';
    if (/\/commits\/HEAD$/.test(url)) return 'tree';
    if (method === 'POST' && /\/git\/commits$/.test(url)) return 'commit';
    if (method === 'POST' && /\/git\/refs$/.test(url)) return 'create';
    if (method === 'DELETE') return 'delete';
    if (/\/git\/ref\//.test(url)) return 'read';
    if (/\/git\/commits\/[0-9a-f]{40}$/.test(url)) return 'commitread';
    return 'unknown';
  };
  const handlers = {
    list: (args) => {
      if (t.failOn === 'list') return res('', 1, 'gh: HTTP 502');
      if (t.badJson) return res('not json');
      if (t.rawList !== undefined) return res(t.rawList);
      // what GraphQL repository.issues answers: pages of t.pageSize, cursor = start index
      const afterArg = args.find((a) => a.startsWith('after='));
      const from = afterArg ? Number(afterArg.slice(6)) : 0;
      const slice = t.issues.slice(from, from + t.pageSize);
      const more = from + t.pageSize < t.issues.length;
      return res(JSON.stringify(gqlPage(slice.map(gqlNode), more ? String(from + t.pageSize) : null)));
    },
    tree: () => res(`${TREE}\n`),
    commit: (args) => res(`${t.addCommit(args.find((a) => a.startsWith('message=')).slice(8))}\n`),
    create: (args) => {
      const ref = args.find((a) => a.startsWith('ref=')).slice(4);
      const sha = args.find((a) => a.startsWith('sha=')).slice(4);
      if (t.refs[ref]) return http(422, 'Reference already exists');
      if (!t.commits[sha]) return http(422, 'Object does not exist');
      t.refs[ref] = sha;
      return res(refJson(ref, sha));
    },
    read: (args) => {
      const ref = `refs/${args.find((a) => /\/git\/ref\//.test(a)).split('/git/ref/')[1]}`;
      return t.refs[ref] ? res(refJson(ref, t.refs[ref])) : http(404, 'Not Found');
    },
    commitread: (args) => {
      const sha = args.find((a) => /\/git\/commits\//.test(a)).split('/git/commits/')[1];
      return t.commits[sha] ? res(commitJson(sha, t.commits[sha])) : http(404, 'Not Found');
    },
    ensure: () => { t.ensured++; return res(''); },
    'issue-view': (args) => {
      const n = Number(args[2]);
      if (t.beforeView) t.beforeView(n, t);
      const k = t.ticket(n);
      const want = args[args.indexOf('--json') + 1].split(',');
      const all = { labels: k.labels.map((name) => ({ name })), assignees: k.assignees.map((login) => ({ login })), comments: k.comments.map((body) => ({ body })), state: k.state, url: `https://github.com/${REPO}/issues/${n}` };
      return res(JSON.stringify(Object.fromEntries(want.map((f) => [f, all[f]]))));
    },
    'issue-comment': (args) => { t.ticket(Number(args[2])).comments.push(args[args.indexOf('--body') + 1]); return res(''); },
    'issue-edit': (args) => {
      const k = t.ticket(Number(args[2]));
      if (args.includes('--add-label')) k.labels.push(args[args.indexOf('--add-label') + 1]);
      if (args.includes('--remove-assignee')) k.assignees = [];
      return res('');
    },
    delete: (args) => {
      const ref = args.find((a) => /\/git\/refs\//.test(a)).split('/git/')[1];
      if (t.onDelete) t.onDelete(t);
      if (!t.refs[ref]) return http(422, 'Reference does not exist');
      delete t.refs[ref];
      if (t.afterDelete) t.afterDelete(t);
      return res('');
    },
  };
  t.gh = (args, opts) => {
    t.calls.push(args.join(' '));
    t.opts.push(opts);
    const kind = kindOf(args);
    t.counts[kind] = (t.counts[kind] || 0) + 1;
    const over = t.override[kind] && t.override[kind](t.counts[kind], args);
    if (over) return over;
    return handlers[kind] ? handlers[kind](args) : res('', 1, 'unexpected call');
  };
  return t;
}

function run(t, argv, extra = {}) {
  let out = '';
  let errOut = '';
  const code = main(argv, { gh: t.gh, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { errOut += s; } }, ...extra });
  let json = null;
  try { json = JSON.parse(out.trim()); } catch { /* not json */ }
  return { code, out, json, errOut };
}

const check = (n = 5) => ['check', '--decision', String(n), '--repo', REPO];
const numbers = (r) => r.json.successors.map((s) => s.number);

// --- matching: pointsAt ----------------------------------------------------------
{
  const at = (body, n = 39) => pointsAt(body, n, REPO);
  ok('a bare #n on a Revisits line matches', at('Revisits: #39'));
  ok('#39 does not match #391', !at('Revisits: #391'));
  ok('#39 does not match a longer number elsewhere on the line', !at('Revisits: #3 and #139'));
  ok('a same-repo URL matches', at(`Revisits: https://github.com/${REPO}/issues/39`));
  ok('the repo name is compared case-insensitively', at('Revisits: https://github.com/O/R/issues/39'));
  ok('another repo URL does not match', !at('Revisits: https://github.com/x/y/issues/39'));
  ok('a URL wins over a bare #n in its link title', !at(`Revisits: [#39 wrong](https://github.com/${REPO}/issues/7)`));
  ok('a URL to #39 matches though the title names another', at(`Revisits: [#7 title](https://github.com/${REPO}/issues/39)`));
  ok('a prose mention is not a pointer', !at('This revisits #39 and Revisits #39'));
  ok('a mid-line Revisits: is not a pointer', !at('see Revisits: #39'));
  ok('an indented line is not a pointer', !at('  Revisits: #39'));
  ok('the line may sit anywhere in the body', at('intro\r\n\r\nRevisits: #39\r\nmore'));
  ok('a URL to a longer number does not match', !at(`Revisits: https://github.com/${REPO}/issues/391`));
  ok('a null body never matches', !at(null));
}

// --- check: statuses ---------------------------------------------------------------
{
  const r = run(makeTracker({ issues: [issue(2, 'nothing here')] }), check());
  ok('no successor is none, keep null', r.code === 0 && r.json.status === 'none' && r.json.keep === null && r.json.successors.length === 0 && r.json.decision === 5);
  ok('one JSON line on stdout', r.out.trim().split('\n').length === 1);
}
{
  const r = run(makeTracker({ issues: [issue(9, 'Revisits: #5')] }), check());
  ok('one open successor is single', r.code === 0 && r.json.status === 'single' && r.json.keep === 9);
  ok('the successor carries number, url, state, resolved, needsYou', JSON.stringify(r.json.successors[0]) === JSON.stringify({ number: 9, url: `https://github.com/${REPO}/issues/9`, state: 'open', resolved: false, needsYou: false }));
}
{
  const r = run(makeTracker({ issues: [closed(7, 'Revisits: #5')] }), check());
  ok('one closed-as-completed successor is single and resolved', r.json.status === 'single' && r.json.successors[0].state === 'closed' && r.json.successors[0].resolved === true);
  const rn = run(makeTracker({ issues: [closed(7, 'Revisits: #5', null)] }), check());
  ok('a closed successor with a null reason is valid', rn.json.status === 'single');
}
{
  const r = run(makeTracker({ issues: [issue(12, 'Revisits: #5'), issue(9, 'Revisits: #5'), issue(15, 'Revisits: #5')] }), check());
  ok('several successors, one open at least: duplicate', r.code === 0 && r.json.status === 'duplicate' && JSON.stringify(numbers(r)) === '[9,12,15]');
  ok('keep is the lowest number', r.json.keep === 9);
}
{
  const r = run(makeTracker({ issues: [issue(12, 'Revisits: #5'), closed(9, 'Revisits: #5')] }), check());
  ok('one open and one closed successor is duplicate', r.json.status === 'duplicate' && r.json.keep === 9);
  const tc = makeTracker({ issues: [closed(12, 'Revisits: #5'), closed(9, 'Revisits: #5')] });
  const rc = run(tc, check());
  ok('all closed successors are duplicate-closed', rc.code === 0 && rc.json.status === 'duplicate-closed' && rc.json.keep === 9);
  ok('check only reads: one listing call, no write', tc.calls.length === 1 && !tc.calls.some((c) => /--method|issue (comment|edit)/.test(c)));
}

// --- check: which tickets count --------------------------------------------------
{
  const dropped = [
    closed(11, 'Revisits: #5', 'duplicate'),
    closed(12, 'Revisits: #5', 'not_planned'),
    closed(13, 'Revisits: #5', 'completed', { labels: [{ name: 'trailhead:superseded' }] }),
    issue(14, 'Revisits: #5', { labels: [{ name: 'trailhead:out-of-scope' }] }),
  ];
  const r = run(makeTracker({ issues: [...dropped, issue(20, 'Revisits: #5')] }), check());
  ok('duplicate, not_planned, superseded and out-of-scope are dropped', r.json.status === 'single' && r.json.keep === 20);
  const rn = run(makeTracker({ issues: dropped }), check());
  ok('only dropped tickets leave none', rn.json.status === 'none');
}
{
  const t = makeTracker({ issues: [
    issue(31, 'Revisits: #50'),
    issue(32, 'Revisits: https://github.com/x/y/issues/5'),
    issue(33, `Revisits: [#5 title](https://github.com/${REPO}/issues/6)`),
    issue(34, 'I may revisit #5 later'),
    issue(35, 'Revisits: #5'),
  ] });
  const r = run(t, check());
  ok('other numbers, another repo, a link title and prose do not count', JSON.stringify(numbers(r)) === '[35]');
}
{
  const r = run(makeTracker({ issues: [issue(9, 'Revisits: #5', { labels: [{ name: 'trailhead:needs-you' }] })] }), check());
  ok('needsYou is true when the ticket carries the label', r.json.successors[0].needsYou === true);
}
{
  const many = Array.from({ length: 7 }, (_, k) => issue(100 + k, k === 6 ? 'Revisits: #5' : 'x'));
  ok('every issue of the listing is read', numbers(run(makeTracker({ issues: many }), check())).join() === '106');
}
{
  const t = makeTracker({ issues: [issue(9, 'intro\nRevisits: #5\nquote \" and \\ and   line sep   end')] });
  const r = run(t, check());
  ok('a body with newlines, quotes and U+2028 survives', r.code === 0 && r.json.status === 'single');
  const tl = makeTracker({ issues: [issue(9, 'x Revisits: #5')] });
  ok('U+2028 is not a line break: it does not start a Revisits line', run(tl, check()).json.status === 'none');
  const te = makeTracker();
  const re = run(te, check());
  ok('an empty repo is none, not an error', re.code === 0 && re.json.status === 'none');
}

// --- listing: GraphQL, paged, fail closed -----------------------------------------
{
  const issues = [issue(1, 'x'), issue(2, 'x'), issue(3, 'x'), issue(4, 'x'), issue(5, 'x'), issue(6, 'Revisits: #5')];
  const t = makeTracker({ issues, pageSize: 2 });
  const r = run(t, check());
  ok('a successor on the last page is found', r.code === 0 && r.json.status === 'single' && r.json.keep === 6);
  ok('the listing walks the cursor, one call per page', t.counts.list === 3 && /after=2/.test(t.calls[1]) && /after=4/.test(t.calls[2]) && !/after=/.test(t.calls[0]));
  ok('owner and name go as variables, not in the query', t.calls.every((c) => / -f owner=o -f name=r/.test(c)) && !/repository\(owner:"/.test(t.calls[0]));
  ok('the query reads all states in creation order with the fields used', /issues\(first:100,after:\$after,orderBy:\{field:CREATED_AT,direction:ASC\}\)/.test(t.calls[0]) && /stateReason/.test(t.calls[0]) && /labels\(first:100\)/.test(t.calls[0]) && !/states:/.test(t.calls[0]));
  ok('no call uses the REST issues listing', t.calls.every((c) => /^api graphql /.test(c) && !/issues\?/.test(c)));
}
for (const [reason, valid] of [['COMPLETED', true], [null, true], ['NOT_PLANNED', false], ['DUPLICATE', false]]) {
  const node = { number: 9, url: url0(9), state: 'CLOSED', stateReason: reason, body: 'Revisits: #5', labels: { nodes: [] } };
  const t = makeTracker();
  t.rawList = JSON.stringify(gqlPage([node], null));
  const r = run(t, check());
  ok(`closed as ${reason} is ${valid ? 'valid' : 'dropped'}`, r.code === 0 && r.json.status === (valid ? 'single' : 'none'));
}
{
  const node = { number: 9, url: url0(9), state: 'OPEN', stateReason: 'REOPENED', body: 'Revisits: #5', labels: { nodes: [] } };
  const t = makeTracker();
  t.rawList = JSON.stringify(gqlPage([node], null));
  const r = run(t, check());
  ok('an open reopened ticket is valid', r.json.status === 'single' && r.json.successors[0].state === 'open');
  ok('the url comes from the node', r.json.successors[0].url === url0(9));
}
{
  const good = { number: 9, url: url0(9), state: 'OPEN', stateReason: null, body: 'Revisits: #5', labels: { nodes: [] } };
  const page = (issues, extra = {}) => JSON.stringify({ data: { repository: { issues } }, ...extra });
  const info = (hasNextPage, endCursor) => ({ hasNextPage, endCursor });
  const bad = {
    'non-empty errors with data present': JSON.stringify({ ...gqlPage([good], null), errors: [{ message: 'rate limited' }] }),
    'null repository': JSON.stringify({ data: { repository: null } }),
    'null data': JSON.stringify({ data: null }),
    'null issues': page(null),
    'nodes missing': page({ pageInfo: info(false, null) }),
    'pageInfo missing': page({ nodes: [good] }),
    'a null node': page({ nodes: [good, null], pageInfo: info(false, null) }),
    'a node without a number': page({ nodes: [{ ...good, number: 'x' }], pageInfo: info(false, null) }),
    'an unknown state': page({ nodes: [{ ...good, state: 'MERGED' }], pageInfo: info(false, null) }),
    'an unknown stateReason': page({ nodes: [{ ...good, stateReason: 'WEIRD' }], pageInfo: info(false, null) }),
    'labels missing': page({ nodes: [{ ...good, labels: null }], pageInfo: info(false, null) }),
    'hasNextPage without an endCursor': page({ nodes: [good], pageInfo: info(true, null) }),
    'a truncated document': JSON.stringify(gqlPage([good], null)).slice(0, -9),
    'not json': 'not json',
    'a json array': '[1,2]',
    'an empty answer': '',
  };
  for (const [name, raw] of Object.entries(bad)) {
    const t = makeTracker();
    t.rawList = raw;
    const r = run(t, check());
    ok(`fail closed on ${name}: error, exit 1, never none`, r.code === 1 && r.json.status === 'error');
  }
  const tf = makeTracker({ failOn: 'list' });
  ok('fail closed on a non-zero exit', run(tf, check()).code === 1);
  // a failure on a later page never gives the partial list
  const tp = makeTracker({ issues: [issue(1, 'Revisits: #5'), issue(2, 'x'), issue(3, 'x')], pageSize: 2 });
  tp.override.list = (n) => (n === 2 ? http(502, 'Bad Gateway') : undefined);
  const rp = run(tp, check());
  ok('a failed second page is an error, not the first page only', rp.code === 1 && rp.json.status === 'error');
  // a repeating cursor
  const tr = makeTracker();
  tr.override.list = () => res(JSON.stringify(gqlPage([good], 'same')));
  const rr = run(tr, check());
  ok('an endCursor that repeats is an error, after two calls', rr.code === 1 && rr.json.status === 'error' && tr.counts.list === 2);
  // the page cap
  const tc = makeTracker();
  tc.override.list = (n) => res(JSON.stringify(gqlPage([good], `c${n}`)));
  const rc = run(tc, check());
  ok('the page cap is an error, never a partial list', rc.code === 1 && rc.json.status === 'error' && /pages/.test(rc.json.reason) && tc.counts.list === 1000);
}

// --- check: errors -----------------------------------------------------------------
{
  const t = makeTracker({ issues: [issue(9, 'Revisits: #5')], failOn: 'list' });
  const r = run(t, check());
  ok('a failed listing is an error, exit 1, never none', r.code === 1 && r.json.status === 'error' && /listing failed/.test(r.json.reason));
  const rb = run(makeTracker({ badJson: true }), check());
  ok('an unparseable listing is an error', rb.code === 1 && rb.json.status === 'error');
  const ro = run({ gh: () => ({ status: 0, stdout: '{"a":1}', stderr: '' }) }, check());
  ok('an unexpected listing shape is an error', ro.code === 1 && ro.json.status === 'error');
}

// --- acquire ---------------------------------------------------------------------
const REF = 'refs/trailhead/revisits/5';
const acquire = (extra = []) => ['acquire', '--decision', '5', '--repo', REPO, ...extra];
const release = (...extra) => ['release', '--decision', '5', '--repo', REPO, ...extra];
const noEnv = { env: {} };
const writes = (t) => t.calls.filter((c) => /--method (POST|DELETE|PATCH)/.test(c));

{
  const t = makeTracker({ issues: [issue(2, 'nothing here')] });
  const r = run(t, acquire(['--session', 'sess-A']), noEnv);
  ok('a free decision is acquired', r.code === 0 && r.json.status === 'acquired' && r.json.session === 'sess-A' && r.json.listing === 'ok');
  ok('the ref points at the commit that acquire reports', t.refs[REF] === r.json.lock && /^[0-9a-f]{40}$/.test(r.json.lock));
  ok('the commit message names the decision (no #), the session and a nonce', /^revisit lock: decision 5\n\nsession sess-A\nnonce [0-9a-f-]{36}$/.test(t.commits[r.json.lock]));
  ok('the commit message has no host or path', !/\/|home|localhost/i.test(t.commits[r.json.lock].replace('revisit lock: decision 5', '')));
  ok('the lock commit has no parents', !t.calls.some((c) => /parents/.test(c)) && /-f tree=fb5a31a3/.test(t.calls.find((c) => /git\/commits /.test(c))));
  ok('every call is a gh api call, none pushes', t.calls.every((c) => c.startsWith('api ')) && !t.calls.some((c) => /push/.test(c)));
  ok('lock calls carry the 30 s timeout, the listing none', t.opts.filter((o, i) => !/^api graphql/.test(t.calls[i])).every((o) => o && o.timeout === 30000));
  const r2 = run(makeTracker(), acquire(['--session', 'sess-A']), noEnv);
  ok('a nonce makes two locks differ', r2.json.lock !== r.json.lock);
}
{
  const t = makeTracker({ issues: [issue(9, 'Revisits: #5')] });
  const r = run(t, acquire(['--session', 'S']), noEnv);
  ok('a valid successor is tracked, no lock taken', r.code === 0 && r.json.status === 'tracked' && r.json.successors[0].number === 9 && writes(t).length === 0);
  const tc = makeTracker({ issues: [closed(9, 'Revisits: #5')] });
  const rc = run(tc, acquire(['--session', 'S']), noEnv);
  ok('a resolved successor is tracked too', rc.json.status === 'tracked' && rc.json.successors[0].resolved === true && writes(tc).length === 0);
  const td = makeTracker({ issues: [closed(9, 'Revisits: #5', 'duplicate')] });
  ok('a dropped successor does not stop the lock', run(td, acquire(['--session', 'S']), noEnv).json.status === 'acquired');
}
{
  const t = makeTracker({ failOn: 'list' });
  const r = run(t, acquire(['--session', 'S']), noEnv);
  ok('a failed listing does not stop the lock, and says so', r.code === 0 && r.json.status === 'acquired' && r.json.listing === 'failed');
}
// session id: --session, else the host ids (both when both are set), else an anon id
{
  const sid = (extra, env) => run(makeTracker(), acquire(extra), { env }).json.session;
  const CC = { CLAUDE_CODE_SESSION_ID: 'cc' };
  const BOTH = { CLAUDE_CODE_SESSION_ID: 'cc', CODEX_THREAD_ID: 'cx' };
  ok('--session wins', sid(['--session', 'flag'], BOTH) === 'flag');
  ok('CLAUDE_CODE_SESSION_ID alone gives claude:<id>', sid([], CC) === 'claude:cc');
  ok('CODEX_THREAD_ID alone gives codex:<id>', sid([], { CODEX_THREAD_ID: 'cx' }) === 'codex:cx');
  ok('both set give the combined id', sid([], BOTH) === 'claude:cc+codex:cx');
  ok('neither set gives an anon UUID', /^anon:[0-9a-f-]{36}$/.test(sid([], {})));
  // a Codex started inside Claude Code inherits the parent's id: it is another session
  const ask = (t, env) => run(t, acquire(), { env }).json;
  const t1 = makeTracker();
  ok('the parent acquires', ask(t1, CC).status === 'acquired');
  const child = ask(t1, BOTH);
  ok('the child sees the parent holding: not mine', child.status === 'held' && child.mine === false);
  ok('the parent rerun is still mine', ask(t1, CC).mine === true);
  const t2 = makeTracker();
  ok('the child acquires', ask(t2, BOTH).status === 'acquired');
  ok('the parent sees the child holding: not mine', ask(t2, CC).mine === false);
  ok('the child rerun is still mine', ask(t2, BOTH).mine === true);
}
// held: the ref belongs to another commit
{
  const t = makeTracker();
  const other = t.addCommit('revisit lock: decision 5\n\nsession sess-B\nnonce n');
  t.refs[REF] = other;
  const r = run(t, acquire(['--session', 'sess-A']), noEnv);
  ok('another holder: held with lock, holder, since', r.code === 0 && r.json.status === 'held' && r.json.lock === other && r.json.holder === 'sess-B' && r.json.since === '2026-12-15T18:37:21Z');
  ok('another holder is not mine, successors listed again', r.json.mine === false && Array.isArray(r.json.successors) && r.json.successors.length === 0);
  ok('held writes nothing but our own lock commit', t.calls.filter((c) => /--method DELETE|git\/refs/.test(c)).length === 1 && t.refs[REF] === other);
  const mine = run(t, acquire(['--session', 'sess-B']), noEnv);
  ok('the same session finds its own earlier lock: mine', mine.json.status === 'held' && mine.json.mine === true);
  t.issues.push(issue(30, 'Revisits: #5'));
  t.counts.list = 0;
  t.override.list = (n) => (n === 1 ? res(JSON.stringify([[]])) : undefined);
  const raced = run(t, acquire(['--session', 'sess-A']), noEnv);
  ok('held lists the successors again (written after the first listing)', raced.json.status === 'held' && raced.json.successors.length === 1 && raced.json.successors[0].number === 30);
}
// the read-back decides
{
  const t = makeTracker();
  t.override.create = (n, args) => {
    const sha = args.find((a) => a.startsWith('sha=')).slice(4);
    t.refs[REF] = sha;
    return http(502, 'Bad Gateway');
  };
  const r = run(t, acquire(['--session', 'S']), noEnv);
  ok('a lost create response is recognised as our own lock', r.json.status === 'acquired' && r.json.lock === t.refs[REF]);
}
{
  const t = makeTracker();
  t.override.create = (n, args) => (n === 1 ? http(422, 'Reference already exists') : undefined);
  const r = run(t, acquire(['--session', 'S']), noEnv);
  ok('"already exists" then 404: released in between, one retry', r.json.status === 'acquired' && t.counts.create === 2);
  const t2 = makeTracker();
  t2.override.create = () => http(422, 'Reference already exists');
  const r2 = run(t2, acquire(['--session', 'S']), noEnv);
  ok('still 404 after the retry is unlocked, retried once only', r2.json.status === 'unlocked' && t2.counts.create === 2);
}
for (const [name, failure] of [['Object does not exist', http(422, 'Object does not exist')], ['403', http(403, 'Resource not accessible by integration')], ['404 (no access)', http(404, 'Not Found')], ['500', http(500, 'Server Error')], ['network', res('', 1, 'dial tcp: i/o timeout')]]) {
  const t = makeTracker();
  t.override.create = () => failure;
  const r = run(t, acquire(['--session', 'S']), noEnv);
  ok(`create failing with ${name} and no ref: unlocked with a reason`, r.code === 0 && r.json.status === 'unlocked' && r.json.reason.length > 0 && t.counts.create === 1);
}
{
  const t = makeTracker();
  t.override.create = () => http(422, 'Reference already exists');
  t.override.read = () => http(500, 'Server Error');
  const r = run(t, acquire(['--session', 'S']), noEnv);
  ok('"already exists" with an unreadable ref is held, lock and holder null', r.json.status === 'held' && r.json.lock === null && r.json.holder === null && r.json.mine === false);
  const t2 = makeTracker();
  t2.override.create = () => http(500, 'Server Error');
  t2.override.read = () => http(500, 'Server Error');
  ok('any other failure with an unreadable ref is unlocked', run(t2, acquire(['--session', 'S']), noEnv).json.status === 'unlocked');
}
for (const [name, kind] of [['the tree read', 'tree'], ['the commit', 'commit']]) {
  const t = makeTracker();
  t.override[kind] = () => http(500, 'Server Error');
  const r = run(t, acquire(['--session', 'S']), noEnv);
  ok(`a failed ${name} is unlocked, no ref created`, r.json.status === 'unlocked' && !t.counts.create);
}
{
  const t = makeTracker();
  t.override.read = () => res('{"unexpected":true}');
  t.override.create = () => http(500, 'Server Error');
  ok('an unexpected read-back shape is not taken for a lock', run(t, acquire(['--session', 'S']), noEnv).json.status === 'unlocked');
}

// --- release ---------------------------------------------------------------------
// A lock held by session H on decision 5. `lock` is its commit sha.
function lockedTracker(init = {}) {
  const t = makeTracker(init);
  t.lock = t.addCommit('revisit lock: decision 5\n\nsession H\nnonce n');
  t.refs[REF] = t.lock;
  t.otherLock = t.addCommit('revisit lock: decision 5\n\nsession X\nnonce m');
  return t;
}
const deletes = (t) => t.calls.filter((c) => /--method DELETE/.test(c));
const SUCC = () => issue(40, 'Revisits: #5');

{
  const t = lockedTracker();
  const r = run(t, release('--lock', t.lock));
  ok('no successor: released, the ref is gone', r.code === 0 && r.json.status === 'released' && !t.refs[REF] && deletes(t).length === 1);
  ok('release reads the ref and lists twice around the delete', t.counts.list === 2 && t.counts.read === 2);
  ok('release makes only API calls, none pushes', t.calls.every((c) => c.startsWith('api ')) && !t.calls.some((c) => /push|PATCH/.test(c)));
}
{
  const t = makeTracker();
  const r = run(t, release('--dropped', '40'));
  ok('no ref is absent after one read', r.code === 0 && r.json.status === 'absent' && t.calls.length === 1);
}
{
  const t = lockedTracker({ issues: [SUCC()] });
  const r = run(t, release('--dropped', '41'));
  ok('an open sibling keeps the lock, nothing deleted', r.code === 0 && r.json.status === 'kept' && r.json.by === 40 && r.json.lock === t.lock && deletes(t).length === 0 && t.refs[REF] === t.lock);
  const tr = lockedTracker({ issues: [closed(40, 'Revisits: #5')] });
  const rr = run(tr, release('--dropped', '41'));
  ok('a resolved sibling keeps the lock too', rr.json.status === 'kept' && rr.json.by === 40 && deletes(tr).length === 0);
}
{
  const t = lockedTracker({ issues: [SUCC(), closed(41, 'Revisits: #5', 'duplicate')] });
  const r = run(t, release('--dropped', '40'));
  ok('only the dropped and invalid siblings: released', r.json.status === 'released' && deletes(t).length === 1);
}
{
  const t = lockedTracker({ issues: [SUCC()] });
  t.failOn = 'list';
  const r = run(t, release('--dropped', '41'));
  ok('a failed first listing is an error with no delete', r.code === 1 && r.json.status === 'error' && deletes(t).length === 0 && t.refs[REF] === t.lock);
}
{
  const t = lockedTracker();
  t.override.read = () => http(500, 'Server Error');
  const r = run(t, release('--dropped', '41'));
  ok('a failed first read is an error, nothing deleted', r.code === 1 && r.json.status === 'error' && deletes(t).length === 0);
}
// --lock: the lock must be the one the user saw
{
  const t = lockedTracker();
  const r = run(t, release('--lock', t.otherLock));
  ok('--lock on another sha is not-yours, nothing deleted or listed', r.code === 0 && r.json.status === 'not-yours' && deletes(t).length === 0 && !t.counts.list && t.refs[REF] === t.lock);
  const held = run(t, release('--lock', t.lock.toUpperCase()));
  ok('the sha is compared case-insensitively', held.json.status === 'released');
}
{
  // held, then the holder writes its successor, then the user clears: no DELETE call
  const t = lockedTracker();
  t.issues.push(SUCC());
  const r = run(t, release('--lock', t.lock));
  ok('--lock with a successor written since gives kept, no DELETE', r.json.status === 'kept' && r.json.by === 40 && deletes(t).length === 0);
}
{
  const t = lockedTracker();
  t.override.read = (n) => (n === 2 ? res(refJson(REF, t.otherLock)) : undefined);
  const r = run(t, release('--lock', t.lock));
  ok('the lock replaced between the reads: not-yours with --lock, no delete', r.json.status === 'not-yours' && deletes(t).length === 0);
  const t2 = lockedTracker();
  t2.override.read = (n) => (n === 2 ? res(refJson(REF, t2.otherLock)) : undefined);
  const r2 = run(t2, release('--dropped', '41'));
  ok('the lock replaced between the reads: error with --dropped, no delete', r2.code === 1 && r2.json.status === 'error' && r2.json.lock === t2.otherLock && deletes(t2).length === 0);
}
{
  const t = lockedTracker();
  t.override.read = (n) => (n === 2 ? http(404, 'Not Found') : undefined);
  const r = run(t, release('--lock', t.lock));
  ok('a ref gone before the delete goes straight to the second listing: absent', r.json.status === 'absent' && deletes(t).length === 0 && t.counts.list === 2);
}
// delete failures
{
  const t = lockedTracker();
  t.override.delete = () => http(500, 'Server Error');
  const r = run(t, release('--lock', t.lock));
  ok('a failed delete with the ref still there is an error, no restore', r.code === 1 && r.json.status === 'error' && !t.counts.create && t.refs[REF] === t.lock);
  const t2 = lockedTracker();
  t2.override.delete = () => http(500, 'Server Error');
  t2.override.read = (n) => (n >= 3 ? http(500, 'Server Error') : undefined);
  const r2 = run(t2, release('--lock', t2.lock));
  ok('a failed delete and a failed read: the reason says the state is unknown', r2.code === 1 && /unknown/.test(r2.json.reason));
  const t3 = lockedTracker();
  t3.override.delete = () => { delete t3.refs[REF]; return res('', 1, 'context deadline exceeded'); };
  const r3 = run(t3, release('--lock', t3.lock));
  ok('a delete whose response is lost but took effect: the 404 read-back goes on', r3.code === 0 && r3.json.status === 'absent' && !t3.refs[REF]);
  const t4 = lockedTracker();
  t4.override.delete = () => { delete t4.refs[REF]; t4.issues.push(SUCC()); return res('', 1, 'context deadline exceeded'); };
  const r4 = run(t4, release('--lock', t4.lock));
  ok('a lost delete response and a successor written meanwhile: lock restored', r4.json.status === 'kept' && r4.json.restored === true && t4.refs[REF] === t4.lock);
}

// The restore table, once with our delete succeeding and once with the DELETE answering
// 422 "Reference does not exist" (another session deleted the ref first).
const afterDelete = {
  free: () => {},
  putBack: (t) => { t.refs[REF] = t.lock; },
  otherLock: (t) => { t.refs[REF] = t.otherLock; },
};
const ROWS = [
  { name: 'successor, ref free', second: 'successor', after: 'free', expect: { status: 'kept', restored: true, by: 40 }, ref: (t) => t.lock, code: 0 },
  { name: 'successor, put back by another releaser', second: 'successor', after: 'putBack', expect: { status: 'kept', restored: true, by: 40 }, ref: (t) => t.lock, code: 0 },
  { name: 'successor, another lock in place', second: 'successor', after: 'otherLock', expect: { status: 'kept', restored: false, by: 40 }, lockOf: (t) => t.otherLock, ref: (t) => t.otherLock, code: 0 },
  { name: 'successor, restore fails', second: 'successor', after: 'free', failCreate: true, expect: { status: 'error', unprotected: true, by: 40 }, ref: () => undefined, code: 1 },
  { name: 'listing fails, ref free', second: 'listfail', after: 'free', expect: { status: 'error', restored: true, by: null }, ref: (t) => t.lock, code: 1 },
  { name: 'listing fails, another lock in place', second: 'listfail', after: 'otherLock', expect: { status: 'error', restored: false, by: null }, lockOf: (t) => t.otherLock, ref: (t) => t.otherLock, code: 1 },
  { name: 'listing fails, restore fails', second: 'listfail', after: 'free', failCreate: true, expect: { status: 'error', unprotected: true, by: null }, ref: () => undefined, code: 1 },
];
for (const mode of ['delete ok', 'delete 422']) {
  for (const row of ROWS) {
    const t = lockedTracker();
    t.afterDelete = afterDelete[row.after];
    if (row.second === 'successor') t.onDelete = (tr) => { tr.issues.push(SUCC()); };
    if (row.second === 'listfail') t.override.list = (n) => (n === 2 ? http(502, 'Bad Gateway') : undefined);
    if (row.failCreate) t.override.create = () => http(500, 'Server Error');
    if (mode === 'delete 422') {
      // another session deleted the ref (and may have acted after) before our DELETE
      const hook = t.onDelete;
      t.override.delete = () => {
        if (hook) hook(t);
        delete t.refs[REF];
        afterDelete[row.after](t);
        return http(422, 'Reference does not exist');
      };
    }
    const r = run(t, release('--lock', t.lock));
    const label = `${mode}, ${row.name}`;
    const exp = row.expect;
    ok(`${label}: status and exit`, r.json.status === exp.status && r.code === row.code);
    for (const key of ['restored', 'unprotected', 'by']) if (key in exp) ok(`${label}: ${key}`, r.json[key] === exp[key]);
    if (row.lockOf) ok(`${label}: the other lock's sha is reported`, r.json.lock === row.lockOf(t));
    if (row.expect.status === 'kept' && row.expect.restored) ok(`${label}: kept reports the old lock`, r.json.lock === t.lock);
    ok(`${label}: the ref ends as expected`, t.refs[REF] === row.ref(t));
  }
}
{
  const t = lockedTracker();
  t.onDelete = (tr) => { tr.issues.push(SUCC()); };
  t.override.delete = () => { delete t.refs[REF]; t.issues.push(SUCC()); return http(422, 'Reference does not exist'); };
  const r = run(t, release('--dropped', '41'));
  ok('--dropped follows the same restore path', r.json.status === 'kept' && r.json.restored === true && t.refs[REF] === t.lock);
}
{
  const t = lockedTracker({ issues: [SUCC()] });
  const r = run(t, release('--dropped', '40'));
  ok('the dropped ticket is left out of both listings: released', r.json.status === 'released');
}

// --- check --flag ------------------------------------------------------------------
const flag = (...extra) => [...check(), '--flag', ...extra];
const NY = 'trailhead:needs-you';
const url = (n) => `https://github.com/${REPO}/issues/${n}`;
const pointer = (n) => `Duplicate revisit tracked in: ${url(n)}`;
const issueWrites = (t) => t.calls.filter((c) => /^issue (comment|edit)|^label create/.test(c));
const dup = (...extra) => makeTracker({ issues: [issue(9, 'Revisits: #5'), issue(12, 'Revisits: #5'), ...extra] });

// both open: comment and label on each, the claim kept, the same text on both
{
  const t = dup();
  const r = run(t, flag());
  ok('both open: duplicate, exit 0, both flagged', r.code === 0 && r.json.status === 'duplicate' && r.json.flagFailed.length === 0 && r.json.flagged.length === 2);
  ok('both open: each carries the needs-you mark, comment and label', r.json.flagged.every((f) => f.state === 'open' && f.mark === 'needs-you' && f.comment === 'posted' && f.label === 'added'));
  ok('both open: label and one comment on each ticket', [9, 12].every((n) => t.ticket(n).labels.includes(NY) && t.ticket(n).comments.length === 1));
  ok('both open: the claim is kept on both', [9, 12].every((n) => t.ticket(n).assignees.length === 1) && !t.calls.some((c) => /--remove-assignee/.test(c)));
  ok('both open: the same text on both, naming the keep', t.ticket(9).comments[0] === t.ticket(12).comments[0] && /^NEEDS YOU\n\n/.test(t.ticket(9).comments[0]) && /#9, #12/.test(t.ticket(9).comments[0]) && /keep: #9/.test(t.ticket(9).comments[0]));
  ok('both open: the text names no resolved ticket and is not a Revisits line', !/resolved/.test(t.ticket(9).comments[0]) && !/^Revisits:/m.test(t.ticket(9).comments[0]));
  ok('both open: no pointer line is written', !t.ticket(9).comments.concat(t.ticket(12).comments).some((c) => /tracked in/.test(c)));
  ok('both open: keep is the lowest number', r.json.keep === 9);
}
// the other session runs the same check: nothing new, same keep
{
  const t = dup();
  const a = run(t, flag());
  const before = JSON.stringify([t.ticket(9), t.ticket(12)]);
  const b = run(t, flag());
  ok('a second session posts nothing new', JSON.stringify([t.ticket(9), t.ticket(12)]) === before);
  ok('a second session reports present and the same keep', b.code === 0 && b.json.flagged.every((f) => f.comment === 'present' && f.label === 'present') && b.json.keep === a.json.keep);
}
// plain check never writes
{
  const t = dup();
  const r = run(t, check());
  ok('check without --flag writes nothing on a duplicate', r.json.status === 'duplicate' && !('flagged' in r.json) && issueWrites(t).length === 0);
}
// one open, one closed: action on the open one, the pointer on the closed one
{
  const t = makeTracker({ issues: [closed(9, 'Revisits: #5'), issue(12, 'Revisits: #5')] });
  const r = run(t, flag());
  ok('one open one closed: duplicate, exit 0', r.code === 0 && r.json.status === 'duplicate' && r.json.flagFailed.length === 0);
  const byN = Object.fromEntries(r.json.flagged.map((f) => [f.number, f]));
  ok('the open ticket carries the needs-you mark', byN[12].mark === 'needs-you' && byN[12].state === 'open' && t.ticket(12).labels.includes(NY));
  ok('the closed ticket gets the pointer, no label', byN[9].mark === 'pointer' && byN[9].state === 'closed' && byN[9].comment === 'posted' && byN[9].label === 'none' && t.ticket(9).labels.length === 0);
  ok('the only write to the closed ticket is the pointer line, to the open ticket', t.ticket(9).comments.length === 1 && t.ticket(9).comments[0] === pointer(12));
  ok('the closed ticket never sees a NEEDS YOU, label or edit', !t.calls.some((c) => /^issue (comment|edit) 9 /.test(c) && !/--body Duplicate revisit tracked in: /.test(c)));
  ok('the closed ticket is written after the open one carries the label', t.calls.findIndex((c) => /^issue comment 9 /.test(c)) > t.calls.findIndex((c) => /^issue edit 12 --add-label/.test(c)));
  ok('the needs-you text names the resolved ticket', /Already resolved: #9\./.test(t.ticket(12).comments[0]) && /keep: #9/.test(t.ticket(12).comments[0]));
  const again = run(t, flag());
  ok('a repeat posts no second pointer', again.code === 0 && t.ticket(9).comments.length === 1 && again.json.flagged.find((f) => f.number === 9).comment === 'present');
}
// several successors: the pointer leads to the lowest open one
{
  const t = makeTracker({ issues: [closed(7, 'Revisits: #5'), issue(12, 'Revisits: #5'), issue(15, 'Revisits: #5')] });
  run(t, flag());
  ok('the pointer names the lowest open successor', t.ticket(7).comments[0] === pointer(12) && t.ticket(15).labels.includes(NY));
}
// both closed
{
  const t = makeTracker({ issues: [closed(9, 'Revisits: #5'), closed(12, 'Revisits: #5')] });
  const r = run(t, flag());
  ok('both closed, no ticket given: duplicate-closed, nothing written', r.code === 0 && r.json.status === 'duplicate-closed' && !('flagged' in r.json) && t.calls.length === 1);
  t.issues.push(issue(30, 'Follows up: #9 #12'));
  const r2 = run(t, flag('--tracked-in', '30'));
  ok('both closed with an open --tracked-in ticket: the pointer on each', r2.code === 0 && r2.json.status === 'duplicate-closed' && r2.json.flagged.length === 2 && r2.json.flagged.every((f) => f.mark === 'pointer' && f.comment === 'posted'));
  ok('the pointer names the tracked-in ticket', t.ticket(9).comments[0] === pointer(30) && t.ticket(12).comments[0] === pointer(30));
  ok('the tracked-in ticket itself gets no write', t.ticket(30).comments.length === 0 && t.ticket(30).labels.length === 0 && !t.calls.some((c) => /^issue (comment|edit) 30 /.test(c)));
  const r3 = run(t, flag('--tracked-in', '30'));
  ok('a repeat posts nothing new', r3.code === 0 && t.ticket(9).comments.length === 1 && t.ticket(12).comments.length === 1 && r3.json.flagged.every((f) => f.comment === 'present'));
}
{
  const t = makeTracker({ issues: [closed(9, 'Revisits: #5'), closed(12, 'Revisits: #5'), closed(30, 'x')] });
  const r = run(t, flag('--tracked-in', '30'));
  ok('a closed --tracked-in ticket is an error, nothing written', r.code === 1 && r.json.status === 'error' && /not open/.test(r.json.reason) && issueWrites(t).length === 0);
  const t2 = makeTracker({ issues: [closed(9, 'Revisits: #5'), closed(12, 'Revisits: #5')] });
  t2.override['issue-view'] = () => res('', 1, 'gh: Could not resolve to an issue');
  const r2 = run(t2, flag('--tracked-in', '31'));
  ok('an unreadable --tracked-in ticket is an error, nothing written', r2.code === 1 && r2.json.status === 'error' && issueWrites(t2).length === 0);
}
{
  const t = dup();
  t.issues.push(issue(30, 'x'));
  const r = run(t, flag('--tracked-in', '30'));
  ok('--tracked-in is ignored when a successor is open', r.json.status === 'duplicate' && !t.calls.some((c) => /issue view 30/.test(c)));
}
// no duplicate: nothing to flag
for (const [name, issues] of [['none', []], ['single', [issue(9, 'Revisits: #5')]]]) {
  const t = makeTracker({ issues });
  const r = run(t, flag());
  ok(`${name} with --flag writes nothing`, r.code === 0 && r.json.status === name && !('flagged' in r.json) && t.calls.length === 1);
}
// a ticket that changes state between the listing and the write
{
  const t = dup();
  t.beforeView = (n, tr) => { if (n === 9) tr.ticket(9).state = 'CLOSED'; };
  const r = run(t, flag());
  ok('an open successor that closed meanwhile is flagFailed, exit 1', r.code === 1 && r.json.flagFailed.length === 1 && r.json.flagFailed[0].number === 9 && /state changed, run check again/.test(r.json.flagFailed[0].reason));
  ok('nothing is written on the ticket that closed', t.ticket(9).comments.length === 0 && t.ticket(9).labels.length === 0);
  ok('the other ticket is still flagged', r.json.flagged.length === 1 && r.json.flagged[0].number === 12 && t.ticket(12).labels.includes(NY));
}
{
  const t = makeTracker({ issues: [closed(9, 'Revisits: #5'), issue(12, 'Revisits: #5')] });
  t.beforeView = (n, tr) => { if (n === 9) tr.ticket(9).state = 'OPEN'; };
  const r = run(t, flag());
  ok('a closed successor that reopened meanwhile gets no pointer', r.code === 1 && /state changed/.test(r.json.flagFailed[0].reason) && t.ticket(9).comments.length === 0);
}
{
  const t = makeTracker({ issues: [closed(9, 'Revisits: #5'), issue(12, 'Revisits: #5')] });
  t.beforeView = (n, tr) => { if (n === 12) tr.ticket(12).state = 'CLOSED'; };
  const r = run(t, flag());
  ok('the open ticket closing before the mark: no pointer is written anywhere', r.code === 1 && r.json.flagFailed.length === 2 && t.ticket(9).comments.length === 0 && t.ticket(12).comments.length === 0);
  ok('the skipped pointer says why', /pointer not written/.test(r.json.flagFailed.find((f) => f.number === 9).reason));
}
// one ticket failing is reported, not hidden
{
  const t = dup();
  t.override['issue-comment'] = (n, args) => (args[2] === '12' ? res('', 1, 'gh: HTTP 500') : undefined);
  const r = run(t, flag());
  ok('one ticket failing: the other is flagged, the failure named, exit 1', r.code === 1 && r.json.flagged.length === 1 && r.json.flagged[0].number === 9 && r.json.flagFailed.length === 1 && r.json.flagFailed[0].number === 12 && r.json.flagFailed[0].reason.length > 0);
  ok('the failed ticket carries no label', !t.ticket(12).labels.includes(NY));
}
{
  const t = makeTracker({ issues: [closed(9, 'Revisits: #5'), issue(12, 'Revisits: #5')] });
  t.override['issue-comment'] = (n, args) => (args[2] === '12' ? res('', 1, 'gh: HTTP 500') : undefined);
  const r = run(t, flag());
  ok('a pointer is never written when the open ticket failed', r.code === 1 && t.ticket(9).comments.length === 0 && r.json.flagFailed.some((f) => f.number === 9));
  const t2 = makeTracker({ issues: [closed(9, 'Revisits: #5'), issue(12, 'Revisits: #5')] });
  t2.override['issue-comment'] = (n, args) => (args[2] === '9' ? res('', 1, 'gh: HTTP 500') : undefined);
  const r2 = run(t2, flag());
  ok('a failed pointer is flagFailed, exit 1', r2.code === 1 && r2.json.flagFailed[0].number === 9 && r2.json.flagged.length === 1);
}
{
  const t = dup();
  t.failOn = 'list';
  const r = run(t, flag());
  ok('--flag with a failed listing is an error and writes nothing', r.code === 1 && r.json.status === 'error' && issueWrites(t).length === 0);
}

// usage (flag options)
for (const argv of [[...check(), '--tracked-in', '30'], [...check(), '--flag', '--tracked-in', 'x'], [...check(), '--flag', '--tracked-in'], ['acquire', '--decision', '5', '--repo', REPO, '--flag']]) {
  const t = makeTracker();
  const r = run(t, argv);
  ok(`usage error exit 2: ${argv.join(' ')}`, r.code === 2 && t.calls.length === 0 && r.errOut.length > 0);
}

{
  // a malformed second listing is handled as a failed listing
  const tl = lockedTracker();
  tl.override.list = (n) => (n === 2 ? res(JSON.stringify({ data: { repository: null } })) : undefined);
  const rl = run(tl, release('--lock', tl.lock));
  ok('release treats a malformed second listing as failed: lock restored', rl.code === 1 && rl.json.status === 'error' && rl.json.restored === true && tl.refs[REF] === tl.lock);
}

// --- usage (acquire, release) ----------------------------------------------------
for (const argv of [['acquire'], ['acquire', '--repo', REPO], ['acquire', '--decision', '5', '--repo', REPO, '--session', ' '], ['acquire', '--decision', '5', '--repo', REPO, '--flag'],
  ['release', '--decision', '5', '--repo', REPO], ['release', '--decision', '5', '--repo', REPO, '--dropped', '3', '--lock', 'a'.repeat(40)],
  ['release', '--decision', '5', '--repo', REPO, '--lock', 'abc'], ['release', '--decision', '5', '--repo', REPO, '--dropped', 'x'], ['release', '--decision', '5', '--repo', REPO, '--session', 's', '--dropped', '3']]) {
  const t = makeTracker();
  const r = run(t, argv);
  ok(`usage error exit 2: ${argv.join(' ')}`, r.code === 2 && t.calls.length === 0 && r.errOut.length > 0);
}

// --- usage -------------------------------------------------------------------------
for (const argv of [[], ['bogus'], ['check'], ['check', '--repo', REPO], ['check', '--decision', '5'], ['check', '--decision', 'x', '--repo', REPO],
  ['check', '--decision', '0', '--repo', REPO], ['check', '--decision', '5', '--repo', 'nope'], ['check', '--decision', '5', '--repo', REPO, '--bogus', '1'],
  ['check', '--decision']]) {
  const t = makeTracker();
  const r = run(t, argv);
  ok(`usage error exit 2: ${argv.join(' ')}`, r.code === 2 && t.calls.length === 0 && r.errOut.length > 0);
}

// --- end-to-end with a fake gh on PATH ---------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'revisit-lock-'));
  const binDir = path.join(tmp, 'bin');
  fs.mkdirSync(binDir);
  const listing = path.join(tmp, 'listing.json');
  fs.writeFileSync(listing, JSON.stringify(gqlPage([gqlNode(issue(9, 'Revisits: #5'))], null)));
  fs.writeFileSync(path.join(binDir, 'gh'), `#!/bin/sh\ncat "${listing}"\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: binDir + path.delimiter + process.env.PATH };
  const res = spawnSync('node', [scriptPath, ...check()], { encoding: 'utf8', env });
  ok('e2e: check prints one JSON line, exit 0', res.status === 0 && JSON.parse(res.stdout.trim()).status === 'single');
  fs.writeFileSync(path.join(binDir, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const bad = spawnSync('node', [scriptPath, ...check()], { encoding: 'utf8', env });
  ok('e2e: gh failing exits 1 with an error line', bad.status === 1 && JSON.parse(bad.stdout.trim()).status === 'error');
  ok('e2e: usage error exits 2', spawnSync('node', [scriptPath, '--bogus'], { encoding: 'utf8' }).status === 2);
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`revisit-lock.test.js: ${passed} checks passed`);
