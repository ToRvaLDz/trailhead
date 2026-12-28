#!/usr/bin/env node
// Tests for templates/trailhead-revisit-checks.js. Run: node revisit-checks.test.js
// No framework: plain asserts, main() against a fake tracker behind an injected `gh`,
// clock and secret guard (same style as revisit-lock.test.js).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const scriptPath = path.resolve(__dirname, '..', '..', 'templates', 'trailhead-revisit-checks.js');
const { main } = require(scriptPath);

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };
const eq = (name, got, want) => { assert.deepStrictEqual(got, want, name); passed++; };

const REPO = 'o/r';
const MARKER = '<!-- trailhead:revisit-checks -->';
const HEADING = '**Revisit checks** (last public lookup per decision)';
const commentUrl = (id) => `https://github.com/${REPO}/issues/9#issuecomment-${id}`;
const rec = (n, outcome = 'met', link = 'https://example.com/changelog', date = '2026-12-01') => `- ${n} · ${date} · ${outcome} · \`${link}\``;
const bodyOf = (...lines) => [MARKER, HEADING, '', ...lines].join('\n');

// --- fake tracker ------------------------------------------------------------
const res = (stdout, status = 0, stderr = '') => ({ status, stdout, stderr });
const http = (code, message) => res(JSON.stringify({ message, status: String(code) }), 1, `gh: ${message} (HTTP ${code})`);
const comment = (id, body, extra = {}) => ({ id, body, author: 'me', createdAt: `2026-12-0${(id % 9) + 1}T00:00:00Z`, ...extra });

// override[kind] is (n, args, t) => response | undefined: n counts the calls of that
// kind, undefined falls through to the normal behaviour.
function makeTracker(init = {}) {
  const t = {
    comments: init.comments || [],
    dashboards: init.dashboards || [9],
    access: init.access || 'ADMIN',
    permissions: init.permissions || {},
    override: init.override || {},
    pageSize: init.pageSize || 2,
    calls: [], kinds: [], counts: {}, files: [], nextId: 500,
  };
  const find = (id) => t.comments.find((c) => c.id === Number(id));
  const rest = (c) => res(JSON.stringify({ id: c.id, html_url: commentUrl(c.id), body: c.body }));
  const node = (c) => ({ fullDatabaseId: String(c.id), url: commentUrl(c.id), body: c.body, createdAt: c.createdAt, viewerDidAuthor: c.author === 'me', author: c.author === null ? null : { login: c.author } });
  const bodyArg = (args) => {
    const file = args.find((a) => a.startsWith('body=@')).slice(6);
    t.files.push(file);
    return fs.readFileSync(file, 'utf8');
  };
  const kindOf = (args) => {
    if (args[1] === 'graphql') return args.some((a) => a.includes('viewerPermission')) ? 'dashboard' : 'list';
    const url = args.find((a) => a.startsWith('repos/')) || '';
    const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
    if (url.includes('/collaborators/')) return 'permission';
    if (method === 'POST') return 'create';
    if (method === 'PATCH') return 'update';
    if (/\/issues\/comments\/\d+$/.test(url)) return 'get';
    return 'unknown';
  };
  const urlOf = (args) => args.find((a) => a.startsWith('repos/'));
  const handlers = {
    dashboard: () => res(JSON.stringify({ data: { repository: { viewerPermission: t.access, issues: { nodes: t.dashboards.map((n) => ({ number: n, url: `https://github.com/${REPO}/issues/${n}` })) } } } })),
    list: (args) => {
      const afterArg = args.find((a) => a.startsWith('after='));
      const from = afterArg ? Number(afterArg.slice(6)) : 0;
      const more = from + t.pageSize < t.comments.length;
      return res(JSON.stringify({ data: { repository: { issue: { comments: { nodes: t.comments.slice(from, from + t.pageSize).map(node), pageInfo: { hasNextPage: more, endCursor: more ? String(from + t.pageSize) : null } } } } } }));
    },
    permission: (args) => {
      const login = urlOf(args).split('/collaborators/')[1].split('/')[0];
      const p = t.permissions[login];
      return p ? res(JSON.stringify(p)) : http(404, 'Not Found');
    },
    get: (args) => {
      const c = find(urlOf(args).split('/').pop());
      return c ? rest(c) : http(404, 'Not Found');
    },
    create: (args) => {
      const c = comment(t.nextId++, bodyArg(args));
      t.comments.push(c);
      return rest(c);
    },
    update: (args) => {
      const c = find(urlOf(args).split('/').pop());
      if (!c) return http(404, 'Not Found');
      c.body = bodyArg(args);
      return rest(c);
    },
  };
  t.gh = (args) => {
    const kind = kindOf(args);
    t.calls.push(args.join(' '));
    t.kinds.push(kind);
    t.counts[kind] = (t.counts[kind] || 0) + 1;
    const over = t.override[kind] && t.override[kind](t.counts[kind], args, t);
    if (over) return over;
    return handlers[kind] ? handlers[kind](args) : res('', 1, 'unexpected call');
  };
  t.writes = () => t.kinds.filter((k) => k === 'create' || k === 'update').length;
  return t;
}

const cleanGuard = { scan: () => null };

function run(argv, t, extra = {}) {
  let out = '';
  let err = '';
  const code = main(argv, {
    gh: t.gh,
    guard: cleanGuard,
    now: () => new Date('2026-12-28T23:30:00Z'),
    stdout: { write: (x) => { out += x; } },
    stderr: { write: (x) => { err += x; } },
    ...extra,
  });
  return { code, out: out ? JSON.parse(out) : null, raw: out, err };
}
const read = (t) => run(['read', '--repo', REPO], t);

// --- read --------------------------------------------------------------------
{
  const t = makeTracker({ comments: [comment(1, 'hello'), comment(2, `> ${MARKER}\nquoted`), comment(3, `${MARKER} trailing`), comment(4, bodyOf(rec(451)).replace(/\n/g, '\r\n'))] });
  const r = read(t);
  eq('read: finds the marked comment across pages', r.out, {
    status: 'ok', issue: 9, comment: commentUrl(4),
    entries: [{ decision: 451, date: '2026-12-01', outcome: 'met', link: 'https://example.com/changelog' }],
    malformed: 0, duplicates: [], ignored: 0,
  });
  ok('read: exit 0, one line', r.code === 0 && r.raw.endsWith('\n') && r.raw.trim().split('\n').length === 1);
  ok('read: writes nothing', t.writes() === 0);
}
{
  const r = read(makeTracker({ comments: [comment(1, 'hello')] }));
  ok('read: no marked comment gives a null url', r.code === 0 && r.out.comment === null && r.out.entries.length === 0);
}
{
  const t = makeTracker({ dashboards: [] });
  const r = read(t);
  eq('read: no dashboard issue', r.out, { status: 'no-dashboard' });
  ok('read: no dashboard is exit 0 and stops there', r.code === 0 && t.calls.length === 1);
}
{
  const r = read(makeTracker({ dashboards: [9, 12] }));
  ok('read: two open dashboards are an error naming each', r.code === 1 && r.out.status === 'error' && r.out.written === false && /#9\b/.test(r.out.reason) && /#12\b/.test(r.out.reason));
}
{
  const comments = [comment(1, 'a'), comment(2, 'b'), comment(3, bodyOf(rec(451)))];
  const page = (nodes, info) => res(JSON.stringify({ data: { repository: { issue: { comments: { nodes, pageInfo: info } } } } }));
  const bad = {
    'a graphql error': () => res(JSON.stringify({ errors: [{ message: 'boom' }] })),
    'a failed call': () => res('', 1, 'gh: HTTP 502'),
    'unparseable JSON': () => res('nope'),
    'a malformed node': () => page([{ url: 'x' }], { hasNextPage: false, endCursor: null }),
    'no pageInfo': () => page([], undefined),
    'a missing cursor': () => page([], { hasNextPage: true, endCursor: null }),
    'a repeated cursor': () => page([], { hasNextPage: true, endCursor: '2' }),
  };
  for (const [name, answer] of Object.entries(bad)) {
    const t = makeTracker({ comments, override: { list: (n) => (n >= 2 ? answer() : undefined) } });
    const r = read(t);
    ok(`read: ${name} fails the whole read`, r.code === 1 && r.out.status === 'error' && r.out.entries === undefined);
  }
}
{
  const stored = bodyOf(
    rec(1),
    rec(2, 'maybe'),
    rec(3, 'met', 'http://example.com/x'),
    rec(4, 'met', 'https://localhost/x'),
    rec(5, 'met', 'https://github.com/O/R/issues/1'),
    rec(6, 'met', 'https://example.com/?access_token=abc'),
    `${rec(7)} extra text`,
    '- 8 junk',
    'some prose',
  );
  const r = read(makeTracker({ comments: [comment(1, stored)] }));
  eq('read: invalid stored lines are never returned', r.out.entries.map((e) => e.decision), [1]);
  eq('read: and are counted as malformed', r.out.malformed, 7);
}
{
  const r = read(makeTracker({ comments: [comment(1, bodyOf(rec(1, 'not met', undefined, '2026-12-05'), rec(1, 'met', undefined, '2026-12-02')))] }));
  eq('read: one entry per decision, the newest date', r.out.entries.map((e) => [e.decision, e.outcome]), [[1, 'not met']]);
}
{
  let err = '';
  const t = makeTracker();
  for (const argv of [[], ['nope'], ['read'], ['read', '--repo', 'x'], ['read', '--repo', REPO, '--dry-run'], ['write', '--repo', REPO]]) {
    const r = run(argv, t);
    err += r.err;
    ok(`usage: ${argv.join(' ') || '(nothing)'} exits 2`, r.code === 2 && r.out === null && r.err.startsWith('usage:'));
  }
  ok('usage: no gh call', t.calls.length === 0);
}

// --- trust ---------------------------------------------------------------------
const WRITER = { permission: 'write', role_name: 'write' };
const only = (author, extra = {}) => makeTracker({ comments: [comment(1, bodyOf(rec(1)), { author })], ...extra });
for (const [name, permission, trusted] of [
  ['admin', { permission: 'admin', role_name: 'admin' }, true],
  ['write', WRITER, true],
  ['maintain', { permission: 'write', role_name: 'maintain' }, true],
  ['the maintain role alone', { permission: 'read', role_name: 'maintain' }, true],
  ['triage', { permission: 'read', role_name: 'triage' }, false],
  ['read', { permission: 'read', role_name: 'read' }, false],
]) {
  const r = read(only('bob', { permissions: { bob: permission } }));
  ok(`trust: ${name} is ${trusted ? '' : 'not '}trusted`, r.code === 0 && (r.out.comment !== null) === trusted && r.out.ignored === (trusted ? 0 : 1));
}
{
  const gone = read(only('ghost'));
  ok('trust: a 404 author is skipped and counted', gone.code === 0 && gone.out.comment === null && gone.out.ignored === 1 && gone.out.entries.length === 0);
  const t = only(null);
  const deleted = read(t);
  ok('trust: a deleted author is untrusted, with no lookup', deleted.out.ignored === 1 && !t.kinds.includes('permission'));
  const failed = read(only('bob', { override: { permission: () => http(403, 'Forbidden') } }));
  ok('trust: any other lookup failure is an error', failed.code === 1 && failed.out.status === 'error');
  const junk = read(only('bob', { override: { permission: () => res('nope') } }));
  ok('trust: an unparseable permission answer is an error', junk.code === 1);
  ok('trust: the viewer needs write access too', read(only('me', { access: 'READ' })).out.ignored === 1);
}
{
  const t = makeTracker({
    permissions: { bob: WRITER },
    comments: [
      comment(30, bodyOf(rec(3)), { createdAt: '2026-12-03T00:00:00Z' }),
      comment(20, bodyOf(rec(2)), { createdAt: '2026-12-02T00:00:00Z', author: 'bob' }),
      comment(10, bodyOf(rec(1)), { createdAt: '2026-12-02T00:00:00Z', author: 'bob' }),
      comment(5, bodyOf(rec(9)), { createdAt: '2026-12-01T00:00:00Z', author: 'eve' }),
      comment(6, 'unmarked', { author: 'mallory' }),
    ],
  });
  const r = read(t);
  eq('trust: the oldest trusted comment wins, then the lowest id', [r.out.comment, r.out.entries[0].decision], [commentUrl(10), 1]);
  eq('trust: the others are listed as duplicates', r.out.duplicates, [commentUrl(20), commentUrl(30)]);
  eq('trust: the outsider is ignored', r.out.ignored, 1);
  eq('trust: one lookup per marked author', t.counts.permission, 2);
}

console.log(`revisit-checks.test.js: ${passed} checks passed`);
