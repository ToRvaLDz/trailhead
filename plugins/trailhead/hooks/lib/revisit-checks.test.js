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
  for (const argv of [[], ['nope'], ['read'], ['read', '--repo', 'x'], ['read', '--repo', REPO, '--dry-run'], ['write', '--repo', REPO], ['write', '--repo', REPO, '--file'], ['write', '--repo', REPO, '--file', '/no/such/file']]) {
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

// --- input validation ------------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'revisit-checks-test-'));
let files = 0;
function inputFile(value) {
  const file = path.join(tmp, `in-${files++}.json`);
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
}
const write = (t, value, flags = [], extra = {}) => run(['write', '--repo', REPO, '--file', inputFile(value), ...flags], t, extra);
const entry = (decision, extra = {}) => ({ decision, outcome: 'met', link: 'https://example.com/changelog', ...extra });
const refused = (value) => {
  const t = makeTracker();
  const r = write(t, value);
  return { ...r, clean: t.calls.length === 0, t };
};
const REASONS = [
  [['http', 'no scheme'], /not an https URL/],
  [['user info'], /user info/],
  [['a port', 'the default port'], /names a port/],
  [['a space', 'a tab', 'a newline', 'a backtick', 'an angle bracket', 'a backslash', 'a backslash in the path', 'a control character'], /holds whitespace, a backtick/],
  [['too long'], /longer than 300/],
  [['IPv4', 'decimal IPv4', 'hex IPv4', 'IPv6'], /IP address/],
  [['localhost', 'a single label'], /not a public DNS name/],
  [['.local', '.internal', '.lan', '.home.arpa', '.test'], /host is private/],
  [['the audited repo', 'the audited repo on www', 'the audited repo by raw url', 'the audited repo by api url'], /audited repository/],
  [['token', 'key', 'sig', 'a signature suffix', 'auth', 'session', 'code', 'password', 'an encoded name', 'a fragment token'], /looks like a credential/],
];
for (const [name, link] of Object.entries({
  'http': 'http://example.com/',
  'no scheme': 'example.com/x',
  'user info': 'https://user@example.com/',
  'a port': 'https://example.com:8443/',
  'the default port': 'https://example.com:443/',
  'a space': 'https://example.com/a b',
  'a tab': 'https://exa\tmple.com/',
  'a newline': 'https://example.com/\n',
  'a backtick': 'https://example.com/`x',
  'an angle bracket': 'https://example.com/<x>',
  'a backslash': 'https://example.com\\@localhost/',
  'a backslash in the path': 'https://example.com/a\\b',
  'the audited repo on www': 'https://www.github.com/o/r/releases',
  'a control character': 'https://example.com/\u0001',
  'too long': `https://example.com/${'a'.repeat(300)}`,
  'IPv4': 'https://192.168.1.10/',
  'decimal IPv4': 'https://2130706433/',
  'hex IPv4': 'https://0x7f.1/',
  'IPv6': 'https://[::1]/',
  'localhost': 'https://localhost./',
  'a single label': 'https://intranet/',
  '.local': 'https://x.local./',
  '.internal': 'https://x.internal/',
  '.lan': 'https://x.lan/',
  '.home.arpa': 'https://x.home.arpa/',
  '.test': 'https://x.test/',
  'the audited repo': 'https://github.com/o/r/releases',
  'the audited repo by raw url': 'https://raw.githubusercontent.com/o/r/main/x',
  'the audited repo by api url': 'https://api.github.com/repos/o/r.git',
  'token': 'https://example.com/?token=1',
  'key': 'https://example.com/?a=1&key=1',
  'sig': 'https://example.com/?sig=1',
  'a signature suffix': 'https://example.com/?X-Amz-Signature=1',
  'auth': 'https://example.com/?auth=1',
  'session': 'https://example.com/?my_session=1',
  'code': 'https://example.com/?code=1',
  'password': 'https://example.com/?Password=1',
  'an encoded name': 'https://example.com/?access%5Ftoken=1',
  'a fragment token': 'https://example.com/#access_token=1',
})) {
  const r = refused({ set: [entry(1, { link })] });
  ok(`input: a link with ${name} is refused`, r.code === 1 && r.out.reason === 'invalid input' && r.out.written === false && r.out.invalid[0].decision === 1 && r.clean);
  ok(`input: a link with ${name} says why`, REASONS.find(([names]) => names.includes(name))[1].test(r.out.invalid[0].reason));
}
{
  const r = refused({ set: [entry(0), entry(2, { outcome: 'maybe' }), entry(3, { note: 'x' }), { decision: 4, outcome: 'met' }, entry(5), entry(5), entry(6), 'x'], remove: [6, -1], extra: true });
  eq('input: every bad entry is named at once', r.out.invalid.map((i) => i.decision), [null, 0, 2, 3, 4, 5, null, 6, -1]);
  ok('input: nothing is read for a refused file', r.clean && r.code === 1);
  for (const value of ['not json', '[]', 'null', { set: {} }, { remove: 'x' }]) {
    const bad = refused(value);
    ok(`input: ${JSON.stringify(value)} is invalid input`, bad.code === 1 && bad.out.reason === 'invalid input' && bad.out.invalid.length === 1 && bad.clean);
  }
  const twice = refused({ remove: [7, 7] });
  ok('input: a decision twice in remove is refused', twice.out.invalid.length === 1 && twice.out.invalid[0].decision === 7);
}
for (const link of ['https://play.google.com/store/apps/details?id=com.example.app&hl=en', 'https://github.com/other/repo/releases', 'https://github.com/o/r2', 'https://docs.example.co.uk/a/b?version=2#section']) {
  const r = write(makeTracker({ dashboards: [] }), { set: [entry(1, { link })] });
  ok(`input: ${link} is accepted`, r.code === 0 && r.out.status === 'no-dashboard');
}
{
  const t = makeTracker({ access: 'TRIAGE' });
  const r = write(t, { set: [entry(1)] });
  eq('write: no write access', r.out, { status: 'no-access' });
  ok('write: no access is exit 0 and writes nothing', r.code === 0 && t.writes() === 0);
}

// --- write ---------------------------------------------------------------------
const changed = (extra = {}) => ({ status: 'ok', issue: 9, comment: commentUrl(1), created: false, set: [], removed: [], restored: [], superseded: [], duplicates: [], ...extra });
const NEW = rec(451, 'not met', 'https://example.com/changelog', '2026-12-28');
const NEW_ENTRY = entry(451, { outcome: 'not met' });
{
  const t = makeTracker({ comments: [comment(1, 'hello')] });
  const r = write(t, { set: [entry(500), NEW_ENTRY] });
  eq('write: creates the comment on the dashboard', r.out, changed({ comment: commentUrl(500), created: true, set: [451, 500] }));
  eq('write: marker, heading, one line per decision, UTC day', t.comments[1].body, `${bodyOf(NEW, rec(500, 'met', undefined, '2026-12-28'))}\n`);
  ok('write: posted on the dashboard issue', t.calls.some((c) => c.includes('--method POST repos/o/r/issues/9/comments')));
  ok('write: no cross-reference syntax in the body', !t.comments[1].body.slice(MARKER.length).includes('#'));
  ok('write: the temp file is removed', t.files.length === 1 && !fs.existsSync(t.files[0]));
  ok('write: exit 0', r.code === 0);
}
{
  const before = [MARKER, HEADING, '', 'a note someone added', rec(1), '- 451 junk', rec(451), rec(2, 'unclear'), rec(451, 'unclear'), rec(3), '', 'footer'].join('\r\n');
  const t = makeTracker({ comments: [comment(1, before)] });
  const r = write(t, { set: [NEW_ENTRY, entry(9)], remove: [2, 77] });
  eq('write: reports what changed', r.out, changed({ set: [9, 451], removed: [2] }));
  eq('write: other lines stay byte-identical, duplicates collapse', t.comments[0].body,
    [MARKER, HEADING, '', 'a note someone added', rec(1), '- 451 junk', NEW, rec(3), rec(9, 'met', undefined, '2026-12-28'), '', 'footer'].join('\r\n'));
  ok('write: updated in place, the fresh body read by id first', t.calls.some((c) => c.includes('--method PATCH repos/o/r/issues/comments/1')) && t.kinds.indexOf('get') < t.kinds.indexOf('update'));
}
{
  const t = makeTracker({ comments: [comment(1, bodyOf(NEW))] });
  const r = write(t, { set: [NEW_ENTRY], remove: [8] });
  eq('write: nothing to change', r.out, changed({ status: 'unchanged' }));
  ok('write: unchanged writes nothing', r.code === 0 && t.writes() === 0);
  const none = makeTracker();
  const only = write(none, { remove: [8] });
  ok('write: no comment is created to remove a line', only.out.status === 'unchanged' && only.out.comment === null && none.writes() === 0);
}
{
  const t = makeTracker({ comments: [comment(1, bodyOf(rec(1)))] });
  const r = write(t, { set: [NEW_ENTRY], remove: [1] }, ['--dry-run'], { guard: undefined });
  eq('dry-run: same shape, with the real secret guard', r.out, changed({ set: [451], removed: [1], dryRun: true }));
  ok('dry-run: nothing written', t.writes() === 0 && t.files.length === 0);
  const same = write(makeTracker({ comments: [comment(1, bodyOf(NEW))] }), { set: [NEW_ENTRY] }, ['--dry-run']);
  eq('dry-run: nothing to change keeps the flag', same.out, changed({ status: 'unchanged', dryRun: true }));
  const fresh = write(makeTracker(), { set: [NEW_ENTRY] }, ['--dry-run'], { guard: undefined });
  ok('dry-run: says it would create', fresh.out.created === true && fresh.out.comment === null);
}
for (const [name, guard] of [['a hit', { scan: () => 'token' }], ['no guard', null], ['a throwing guard', { scan: () => { throw new Error('x'); } }]]) {
  const t = makeTracker({ comments: [comment(1, bodyOf(rec(1)))] });
  const r = write(t, { set: [NEW_ENTRY] }, [], { guard });
  ok(`secret scan: ${name} writes nothing`, r.code === 1 && r.out.status === 'error' && r.out.written === false && t.writes() === 0);
}
{
  const ghp = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
  const t = makeTracker({ comments: [comment(1, bodyOf(`leftover ${ghp}`))] });
  const r = write(t, { set: [NEW_ENTRY] }, [], { guard: undefined });
  ok('secret scan: the whole new body is scanned', r.code === 1 && t.writes() === 0 && !r.raw.includes(ghp));
}
{
  const comments = () => [comment(1, bodyOf(rec(1)), { author: 'bob' })];
  const failures = {
    'the dashboard lookup': { dashboard: () => res('', 1, 'gh: HTTP 502') },
    'the comment list': { list: () => res('', 1, 'gh: HTTP 502') },
    'a permission lookup': { permission: () => http(502, 'Bad Gateway') },
    'the re-read': { get: () => res('', 1, 'gh: HTTP 502') },
    'a re-read that lost the marker': { get: () => res(JSON.stringify({ id: 1, html_url: commentUrl(1), body: 'rewritten' })) },
  };
  for (const [name, override] of Object.entries(failures)) {
    const t = makeTracker({ comments: comments(), permissions: { bob: WRITER }, override });
    const r = write(t, { set: [NEW_ENTRY] });
    ok(`read before write: a failure of ${name} writes nothing`, r.code === 1 && r.out.status === 'error' && r.out.written === false && t.writes() === 0);
  }
}
{
  const refusedCall = makeTracker({ override: { create: () => http(403, 'Forbidden') } });
  const r = write(refusedCall, { set: [NEW_ENTRY] });
  ok('write failure: a refused call reports written false', r.code === 1 && r.out.written === false);
  const lost = write(makeTracker({ override: { create: () => res('', 1, 'gh: HTTP 502') } }), { set: [NEW_ENTRY] });
  ok('write failure: an unknown outcome reports written true', lost.code === 1 && lost.out.written === true);
  const dir = fs.mkdtempSync(path.join(tmp, 'staging-'));
  write(makeTracker(), { set: [NEW_ENTRY] }, [], { tmpdir: dir });
  eq('write: the private temp directory is removed', fs.readdirSync(dir), []);
  const unstaged = makeTracker();
  const no = write(unstaged, { set: [NEW_ENTRY] }, [], { tmpdir: path.join(tmp, 'missing') });
  ok('write: no temp file means nothing written', no.code === 1 && no.out.written === false && unstaged.writes() === 0);
}

// --- read back -------------------------------------------------------------------
// Another session rewrites the comment right before the n-th read by id (1 is the
// read before writing, 2 the first read-back).
const meddle = (changes) => ({ get: (n, args, t) => { if (changes[n]) t.comments[0].body = changes[n](t.comments[0].body); return undefined; } });
const OLD = rec(451, 'unclear');
const session = (changes, value = { set: [NEW_ENTRY] }, start = bodyOf(rec(1), OLD)) => {
  const t = makeTracker({ comments: [comment(1, start)], override: meddle(changes) });
  return { t, r: write(t, value), body: () => t.comments[0].body };
};
for (const [name, lose] of [['absent', (b) => b.replace(`\n${NEW}`, '')], ['back to the old value', (b) => b.replace(NEW, OLD)]]) {
  const s = session({ 2: lose });
  eq(`read back: a line ${name} is restored`, [s.r.out.status, s.r.out.restored, s.r.out.set], ['ok', [451], [451]]);
  ok(`read back: ${name}: one restore only`, s.t.counts.update === 2 && s.body().split(NEW).length === 2 && s.body().includes(rec(1)));
}
{
  const s = session({ 2: (b) => b.replace(`\n${NEW}`, '').replace(rec(1), `${rec(1)}\n${rec(88)}`) });
  ok('read back: the restore is applied onto the fresh body', s.body().includes(rec(88)) && s.body().includes(NEW));
}
{
  const theirs = rec(451, 'met', 'https://example.org/other', '2026-12-28');
  const s = session({ 2: (b) => b.replace(NEW, theirs) });
  eq('read back: another session result is left and listed', [s.r.out.status, s.r.out.superseded, s.r.out.restored, s.r.out.set], ['ok', [451], [], []]);
  ok('read back: it is not overwritten', s.t.counts.update === 1 && s.body().includes(theirs) && s.r.code === 0);
}
{
  const s = session({ 2: (b) => `${b}\n${rec(1, 'met')}` }, { remove: [451] });
  eq('read back: a removed line that stays gone is fine', [s.r.out.removed, s.r.out.restored], [[451], []]);
  const back = session({ 2: (b) => `${b}\n${OLD}` }, { remove: [451] });
  eq('read back: a removed line that is back is removed again', [back.r.out.status, back.r.out.restored], ['ok', [451]]);
  ok('read back: it is gone', !back.body().includes(OLD));
  const newer = session({ 2: (b) => `${b}\n${rec(451, 'met')}` }, { remove: [451] });
  eq('read back: a newer line for a removed decision is left', [newer.r.out.superseded, newer.r.out.removed, newer.t.counts.update], [[451], [], 1]);
}
{
  const drop = (b) => b.replace(`\n${NEW}`, '');
  const s = session({ 2: drop, 3: drop });
  eq('read back: still missing after one restore', [s.r.code, s.r.out.status, s.r.out.written, s.r.out.missing, s.t.counts.update], [1, 'error', true, [451], 2]);
}
{
  const failAt = (at) => ({ get: (n) => (n === at ? res('', 1, 'gh: HTTP 502') : undefined) });
  const t = makeTracker({ comments: [comment(1, bodyOf(rec(1)))], override: failAt(2) });
  const r = write(t, { set: [NEW_ENTRY] });
  ok('read back: a failed read reports written true', r.code === 1 && r.out.status === 'error' && r.out.written === true && r.out.missing === undefined);
  const again = makeTracker({
    comments: [comment(1, bodyOf(OLD))],
    override: { get: (n, args, tr) => { if (n === 2) tr.comments[0].body = bodyOf(OLD); return undefined; }, update: (n) => (n === 2 ? http(403, 'Forbidden') : undefined) },
  });
  const lost = write(again, { set: [NEW_ENTRY] });
  eq('read back: a failed restore names the missing lines', [lost.code, lost.out.written, lost.out.missing], [1, true, [451]]);
  let scans = 0;
  const guard = { scan: () => (++scans > 1 ? 'token' : null) };
  const hit = makeTracker({ comments: [comment(1, bodyOf(OLD))], override: meddle({ 2: () => bodyOf(OLD) }) });
  const blocked = write(hit, { set: [NEW_ENTRY] }, [], { guard });
  ok('read back: the restore is scanned too', blocked.code === 1 && blocked.out.written === true && hit.counts.update === 1);
  const made = makeTracker();
  const created = write(made, { set: [NEW_ENTRY] });
  ok('read back: a new comment is read back by id', created.out.status === 'ok' && made.calls.some((c) => c === 'api repos/o/r/issues/comments/500'));
}

// A comment that lost its marker is no longer the record: nothing is restored into it.
{
  const bare = (b) => b.replace(MARKER, 'rewritten');
  for (const [name, changes, updates] of [
    ['lines lost with the marker', { 2: () => 'rewritten' }, 1],
    ['lines kept without the marker', { 2: bare }, 1],
    ['the marker gone after the restore', { 2: (b) => b.replace(`\n${NEW}`, ''), 3: bare }, 2],
  ]) {
    const s = session(changes);
    ok(`read back: ${name} is an error`, s.r.code === 1 && s.r.out.status === 'error' && s.r.out.written === true && /marker/.test(s.r.out.reason));
    eq(`read back: ${name}: a reason true with or without a restore`, s.r.out.reason, 'the comment lost its marker after the write, no further write made');
    eq(`read back: ${name}: no restore into it`, s.t.counts.update, updates);
  }
}

{
  const theirs = rec(451, 'met', 'https://example.org/other', '2026-12-28');
  const s = session({ 2: (b) => b.replace(`\n${NEW}`, ''), 3: (b) => b.replace(NEW, theirs) });
  eq('read back: a restored line then replaced is superseded only', [s.r.out.status, s.r.out.superseded, s.r.out.restored, s.r.out.set], ['ok', [451], [], []]);
}

// --- credential-like names -------------------------------------------------------
for (const query of ['?secret=1', '?client_secret=1', '?clientSecret=1', '?apikey=1', '?api_key=1', '?access_token=1', '?accessToken=1', '?session_id=1', '?sessionId=1', '?session-id=1', '?pwd=1', '?passwd=1', '?a=1;token=2', '?a=1;pwd', '#a=1;secret=2']) {
  const r = refused({ set: [entry(1, { link: `https://example.com/${query}` })] });
  ok(`input: ${query} is refused as a credential`, r.code === 1 && /looks like a credential/.test(r.out.invalid[0].reason));
}
{
  const link = 'https://example.com/?id=1&hl=en;gl=it&tab=a&version=2&keyword=x&monkey=1&secretary=2';
  const r = write(makeTracker({ dashboards: [] }), { set: [entry(1, { link })] });
  ok('input: ordinary parameter names are accepted', r.code === 0 && r.out.status === 'no-dashboard');
}

// Compound names, camelCase or not.
for (const name of ['refreshToken', 'idToken', 'authToken', 'apiToken', 'sessionToken', 'APIToken', 'apiSecret', 'secretKey', 'accesskey', 'accessKey', 'credential', 'X-Amz-Credential', 'SessionID', 'PassWord', 'sortKey']) {
  const r = refused({ set: [entry(1, { link: `https://example.com/?${name}=1` })] });
  ok(`input: ?${name}= is refused as a credential`, r.code === 1 && /looks like a credential/.test(r.out.invalid[0].reason));
}
{
  const link = 'https://example.com/?id=1&hl=en&gl=it&tab=a&version=2&keyword=x&monkey=1&pageId=2&utmSource=a&hasCode2=1';
  const r = write(makeTracker({ dashboards: [] }), { set: [entry(1, { link })] });
  ok('input: ordinary camelCase names are accepted', r.code === 0 && r.out.status === 'no-dashboard');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`revisit-checks.test.js: ${passed} checks passed`);
