#!/usr/bin/env node
'use strict';
// trailhead revisit checks (self-contained, ships in templates/ so it reaches every
// install channel). Keeps the record of the audit's public lookups of `Revisit if:`
// conditions in one marked comment of the dashboard issue. The audit judges; this owns
// the mechanics: find, trust, validate, splice, read back. #457.
//
// CLI:
//   node trailhead-revisit-checks.js read --repo <owner/name>
//   node trailhead-revisit-checks.js write --repo <owner/name> --file <json> [--dry-run]
// The file is {"set":[{"decision":n,"outcome":"met|not met|unclear","link":"https://..."}],
// "remove":[n]}. No free text: unknown keys are refused and the whole input is validated
// before any gh call ({"status":"error","reason":"invalid input","invalid":[...]}).
//
// read prints
//   {"status":"ok","issue","comment":url|null,"entries":[{decision,date,outcome,link}],
//    "malformed":n,"duplicates":[urls],"ignored":n}
// or {"status":"no-dashboard"} (write also {"status":"no-access"}). Stored lines that fail the link and outcome rules are
// counted in `malformed` and never returned.
//
// Every command prints exactly one JSON line on stdout; an error is
// {"status":"error","reason":"...","written":bool} (never read it as "no record").
// Exit 0 on an answered status, 1 on an error, 2 on a usage error (stderr).

const fs = require('fs');
const { spawnSync } = require('child_process');
const { gitEnv } = require('./trailhead-git-env.js');

const DASHBOARD_LABEL = 'trailhead:dashboard';
const MARKER = '<!-- trailhead:revisit-checks -->';
const OUTCOMES = Object.freeze(['met', 'not met', 'unclear']);
const WRITE_PERMISSIONS = Object.freeze(['ADMIN', 'MAINTAIN', 'WRITE']);
const MAX_LINK = 300;
const MAX_PAGES = 1000; // 1000 pages x 100 comments: far above any real thread
const GH_TIMEOUT_MS = 30000;

const RECORD_RE = /^- ([1-9]\d*) · (\d{4}-\d{2}-\d{2}) · (met|not met|unclear) · `([^`]+)`$/;
const PRIVATE_SUFFIX_RE = /(^|\.)(localhost|local|internal|lan|home\.arpa|test)$/;
const HOST_LABEL_RE = /^[a-z0-9_-]+$/;
const CREDENTIAL_RE = /(^|[-_])(token|key|sig|signature|auth|session|code|password)$/;
const FORBIDDEN_CHARS_RE = /[\s`<>\\\u0000-\u001f\u007f-\u009f]/;

const DASHBOARD_QUERY = 'query($owner:String!,$name:String!,$label:String!){repository(owner:$owner,name:$name){viewerPermission issues(first:10,states:OPEN,labels:[$label]){nodes{number url}}}}';
const COMMENTS_QUERY = 'query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){issue(number:$number){comments(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{fullDatabaseId url body createdAt viewerDidAuthor author{login}}}}}}';

const firstLine = (s) => String(s || '').split('\n').find((l) => l.trim()) || '';
const isNotFound = (r) => /HTTP 404|"status":\s*"404"/.test(`${r.stderr}\n${r.stdout}`);
const stripCr = (line) => line.replace(/\r?\n$/, '').replace(/\r$/, '');

function defaultGh(args) {
  const r = spawnSync('gh', args, { encoding: 'utf8', env: gitEnv(), maxBuffer: 256 * 1024 * 1024, timeout: GH_TIMEOUT_MS });
  return { status: r.status === null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || (r.error ? String(r.error.message) : '') };
}

// --- links and stored lines ----------------------------------------------------

const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

// The host forms under which the audited repository itself is reachable.
function inOwnRepo(url, host, repo) {
  const segments = url.pathname.split('/').filter(Boolean).map((s) => safeDecode(s).toLowerCase());
  const at = host === 'api.github.com' ? 1 : 0;
  if (!['github.com', 'www.github.com', 'raw.githubusercontent.com', 'api.github.com'].includes(host)) return false;
  const [owner, name] = repo.toLowerCase().split('/');
  return segments[at] === owner && String(segments[at + 1]).replace(/\.git$/, '') === name;
}

function hostProblem(host) {
  const labels = host.split('.');
  if (host.startsWith('[') || /^\d+$/.test(labels[labels.length - 1])) return 'the link host is an IP address';
  if (labels.length < 2 || !labels.every((l) => HOST_LABEL_RE.test(l))) return 'the link host is not a public DNS name';
  return PRIVATE_SUFFIX_RE.test(host) ? 'the link host is private' : null;
}

// Parameter names of the query and of a `key=value` fragment.
function parameterNames(url) {
  const inHash = url.hash.slice(1).split(/[?&#]/).filter((p) => p.includes('=')).map((p) => safeDecode(p.split('=')[0]));
  return [...url.searchParams.keys(), ...inHash];
}

// null when `link` is a public https link that may be recorded, else the reason.
function linkProblem(link, repo) {
  if (typeof link !== 'string') return 'the link is not a string';
  if (link.length > MAX_LINK) return `the link is longer than ${MAX_LINK} characters`;
  if (FORBIDDEN_CHARS_RE.test(link)) return 'the link holds whitespace, a backtick, an angle bracket, a backslash or a control character';
  if (!/^https:\/\/[^/]/i.test(link)) return 'the link is not an https URL';
  const authority = link.slice('https://'.length).split(/[/?#]/)[0];
  if (authority.includes('@')) return 'the link carries user info';
  if (/:\d*$/.test(authority)) return 'the link names a port';
  let url;
  try { url = new URL(link); } catch { return 'the link does not parse as a URL'; }
  const host = url.hostname.replace(/\.+$/, '');
  const bad = hostProblem(host);
  if (bad) return bad;
  if (inOwnRepo(url, host, repo)) return 'the link points into the audited repository, which is not a public source';
  const secret = parameterNames(url).find((n) => CREDENTIAL_RE.test(n.toLowerCase()));
  return secret === undefined ? null : `the link parameter "${secret}" looks like a credential`;
}

// A valid stored line as { decision, date, outcome, link }, else null.
function parseRecord(line, repo) {
  const m = RECORD_RE.exec(stripCr(line));
  if (!m || linkProblem(m[4], repo)) return null;
  return { decision: Number(m[1]), date: m[2], outcome: m[3], link: m[4] };
}

// One entry per decision (the newest date, the later line on a tie) and the count of
// list lines that are not valid records.
function parseEntries(body, repo) {
  const byDecision = new Map();
  let malformed = 0;
  for (const line of body.split('\n').map(stripCr).filter((l) => l.startsWith('- '))) {
    const entry = parseRecord(line, repo);
    if (!entry) { malformed++; continue; }
    const seen = byDecision.get(entry.decision);
    if (!seen || entry.date >= seen.date) byDecision.set(entry.decision, entry);
  }
  return { entries: [...byDecision.values()].sort((a, b) => a.decision - b.decision), malformed };
}

const isMarked = (body) => stripCr(body.split('\n')[0]) === MARKER;

// --- tracker reads -------------------------------------------------------------

// The `data` of one GraphQL call: { data } | { error }.
function graphql(run, query, vars) {
  const args = ['api', 'graphql', '-f', `query=${query}`];
  for (const [key, value] of Object.entries(vars)) args.push(typeof value === 'number' ? '-F' : '-f', `${key}=${value}`);
  const r = run(args);
  if (r.status !== 0) return { error: `gh api graphql failed: ${firstLine(r.stderr) || 'exit ' + r.status}` };
  let j;
  try { j = JSON.parse(r.stdout); } catch { return { error: 'gh api graphql returned unparseable JSON' }; }
  if (j && Array.isArray(j.errors) && j.errors.length) return { error: `graphql errors: ${firstLine(j.errors[0] && j.errors[0].message) || 'unknown'}` };
  return j && j.data && j.data.repository ? { data: j.data.repository } : { error: 'gh api graphql returned no repository' };
}

// The single open dashboard issue: { issue: number|null, access } | { error }.
function findDashboard(run, repo) {
  const [owner, name] = repo.split('/');
  const r = graphql(run, DASHBOARD_QUERY, { owner, name, label: DASHBOARD_LABEL });
  if (r.error) return r;
  const nodes = r.data.issues && r.data.issues.nodes;
  if (!Array.isArray(nodes) || !nodes.every((n) => n && Number.isInteger(n.number))) return { error: 'the dashboard lookup returned unexpected JSON' };
  if (nodes.length > 1) return { error: `more than one open ${DASHBOARD_LABEL} issue: ${nodes.map((n) => `#${n.number} ${n.url}`).join(', ')}` };
  return { issue: nodes.length ? nodes[0].number : null, access: WRITE_PERMISSIONS.includes(r.data.viewerPermission) };
}

function toComment(n) {
  if (!n || !/^\d+$/.test(String(n.fullDatabaseId)) || typeof n.url !== 'string' || typeof n.body !== 'string') return null;
  if (typeof n.createdAt !== 'string' || typeof n.viewerDidAuthor !== 'boolean') return null;
  return { id: String(n.fullDatabaseId), url: n.url, body: n.body, createdAt: n.createdAt, mine: n.viewerDidAuthor, login: (n.author && n.author.login) || null };
}

// One page: { nodes, hasNext, cursor } | { error }.
function commentPage(run, vars) {
  const r = graphql(run, COMMENTS_QUERY, vars);
  if (r.error) return r;
  const page = r.data.issue && r.data.issue.comments;
  if (!page || !Array.isArray(page.nodes) || !page.pageInfo || typeof page.pageInfo.hasNextPage !== 'boolean') return { error: 'the comment listing returned unexpected JSON' };
  const nodes = page.nodes.map(toComment);
  if (nodes.includes(null)) return { error: 'the comment listing returned a malformed comment' };
  return { nodes, hasNext: page.pageInfo.hasNextPage, cursor: page.pageInfo.endCursor };
}

// { comments } | { error }: never a partial list.
function listComments(run, repo, issue) {
  const [owner, name] = repo.split('/');
  const comments = [];
  const seen = new Set();
  let after = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const p = commentPage(run, { owner, name, number: issue, ...(after === null ? {} : { after }) });
    if (p.error) return p;
    comments.push(...p.nodes);
    if (!p.hasNext) return { comments };
    if (typeof p.cursor !== 'string' || !p.cursor || seen.has(p.cursor)) return { error: 'the comment listing gave a missing or repeated cursor' };
    seen.add(p.cursor);
    after = p.cursor;
  }
  return { error: `incomplete read: more than ${MAX_PAGES} pages of comments` };
}

// Does `login` hold write access? { trusted } | { error }. A 404 is an answer (no such
// user); any other failure is not, or a second comment would be posted over a real one.
// hasWrite in trailhead-capture.js is not reused: it reads a failure as "no access".
function writerLookup(run, repo, login) {
  const r = run(['api', `repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`]);
  if (r.status !== 0) {
    if (isNotFound(r)) return { trusted: false };
    return { error: `permission lookup for ${login} failed: ${firstLine(r.stderr) || 'exit ' + r.status}` };
  }
  let j;
  try { j = JSON.parse(r.stdout); } catch { return { error: `permission lookup for ${login} returned unparseable JSON` }; }
  if (!j || typeof j.permission !== 'string') return { error: `permission lookup for ${login} returned no permission` };
  return { trusted: ['admin', 'write'].includes(j.permission) || j.role_name === 'maintain' };
}

// The trusted comments among the marked ones: { trusted } | { error }.
function trustedOnly(run, repo, marked, viewerHasAccess) {
  const byLogin = new Map();
  const trusted = [];
  for (const c of marked) {
    if (c.mine && viewerHasAccess) { trusted.push(c); continue; }
    if (c.mine || c.login === null) continue;
    if (!byLogin.has(c.login)) byLogin.set(c.login, writerLookup(run, repo, c.login));
    const answer = byLogin.get(c.login);
    if (answer.error) return answer;
    if (answer.trusted) trusted.push(c);
  }
  return { trusted };
}

const oldestFirst = (a, b) => a.createdAt.localeCompare(b.createdAt) || (BigInt(a.id) < BigInt(b.id) ? -1 : 1);

// The marked comments that count: { comment, duplicates, ignored } | { error }.
function findRecord(run, repo, dashboard) {
  const listed = listComments(run, repo, dashboard.issue);
  if (listed.error) return listed;
  const marked = listed.comments.filter((c) => isMarked(c.body));
  const checked = trustedOnly(run, repo, marked, dashboard.access);
  if (checked.error) return checked;
  const [first, ...rest] = [...checked.trusted].sort(oldestFirst);
  return { comment: first || null, duplicates: rest.map((c) => c.url), ignored: marked.length - checked.trusted.length };
}

// --- commands ------------------------------------------------------------------

function readCommand(run, o, emit) {
  const fail = (reason) => { emit({ status: 'error', reason, written: false }); return 1; };
  const dashboard = findDashboard(run, o.repo);
  if (dashboard.error) return fail(dashboard.error);
  if (dashboard.issue === null) { emit({ status: 'no-dashboard' }); return 0; }
  const found = findRecord(run, o.repo, dashboard);
  if (found.error) return fail(found.error);
  const { entries, malformed } = parseEntries(found.comment ? found.comment.body : '', o.repo);
  emit({ status: 'ok', issue: dashboard.issue, comment: found.comment ? found.comment.url : null, entries, malformed, duplicates: found.duplicates, ignored: found.ignored });
  return 0;
}

// --- input ---------------------------------------------------------------------

const INPUT_KEYS = Object.freeze(['set', 'remove']);
const ENTRY_KEYS = Object.freeze(['decision', 'outcome', 'link']);
const isDecision = (n) => Number.isSafeInteger(n) && n > 0;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function entryProblem(e, repo) {
  if (!isObject(e)) return 'the entry is not an object';
  const unknown = Object.keys(e).find((k) => !ENTRY_KEYS.includes(k));
  if (unknown !== undefined) return `unknown key "${unknown}"`;
  if (!isDecision(e.decision)) return 'decision is not a positive integer';
  if (!OUTCOMES.includes(e.outcome)) return `outcome is not one of: ${OUTCOMES.join(', ')}`;
  return linkProblem(e.link, repo);
}

// One { decision, reason } per bad entry of the whole input, in file order.
function entryErrors(set, remove, repo) {
  const seen = new Set();
  const invalid = [];
  const check = (decision, problem) => {
    const reason = problem || (seen.has(decision) ? 'the decision appears twice' : null);
    if (reason) invalid.push({ decision: decision === undefined ? null : decision, reason });
    if (isDecision(decision)) seen.add(decision);
  };
  set.forEach((e) => check(isObject(e) ? e.decision : undefined, entryProblem(e, repo)));
  remove.forEach((n) => check(n, isDecision(n) ? null : 'decision is not a positive integer'));
  return invalid;
}

// { set, remove } | { invalid: [{ decision, reason }] }.
function validateInput(text, repo) {
  const whole = (reason) => ({ invalid: [{ decision: null, reason }] });
  let j;
  try { j = JSON.parse(text); } catch { return whole('the file is not JSON'); }
  if (!isObject(j)) return whole('the file is not a JSON object');
  const { set = [], remove = [] } = j;
  if (!Array.isArray(set) || !Array.isArray(remove)) return whole('set and remove must be arrays');
  const extra = Object.keys(j).filter((k) => !INPUT_KEYS.includes(k)).map((k) => ({ decision: null, reason: `unknown key "${k}"` }));
  const invalid = [...extra, ...entryErrors(set, remove, repo)];
  return invalid.length ? { invalid } : { set, remove };
}

function writeCommand(run, o, emit) {
  const fail = (reason, extra = {}) => { emit({ status: 'error', reason, written: false, ...extra }); return 1; };
  const input = validateInput(o.input, o.repo);
  if (input.invalid) return fail('invalid input', { invalid: input.invalid });
  const dashboard = findDashboard(run, o.repo);
  if (dashboard.error) return fail(dashboard.error);
  if (dashboard.issue === null) { emit({ status: 'no-dashboard' }); return 0; }
  if (!dashboard.access) { emit({ status: 'no-access' }); return 0; }
  return fail('write is not implemented');
}

// --- cli -----------------------------------------------------------------------

const VALUE_FLAGS = Object.freeze({ read: ['--repo'], write: ['--repo', '--file'] });

function parseArgs(argv) {
  const cmd = argv[0];
  if (cmd !== 'read' && cmd !== 'write') return { error: `usage: expected read or write, got: ${cmd === undefined ? '(nothing)' : cmd}` };
  const values = {};
  let dryRun = false;
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--dry-run' && cmd === 'write') { dryRun = true; continue; }
    if (!VALUE_FLAGS[cmd].includes(flag)) return { error: `usage: unknown argument: ${flag}` };
    if (++i >= argv.length) return { error: `usage: ${flag} requires a value` };
    values[flag.slice(2)] = argv[i];
  }
  const missing = VALUE_FLAGS[cmd].find((f) => values[f.slice(2)] === undefined);
  if (missing) return { error: `usage: ${cmd} requires ${missing}` };
  if (!/^[^/\s]+\/[^/\s]+$/.test(values.repo)) return { error: `usage: --repo must be owner/name, got: ${values.repo}` };
  return { cmd, repo: values.repo, file: values.file, dryRun };
}

function main(argv, { gh, stdout, stderr } = {}) {
  const out = stdout || process.stdout;
  const usage = (message) => { (stderr || process.stderr).write(message + '\n'); return 2; };
  const o = parseArgs(argv || []);
  if (o.error) return usage(o.error);
  const emit = (obj) => out.write(JSON.stringify(obj) + '\n');
  if (o.cmd === 'read') return readCommand(gh || defaultGh, o, emit);
  let input;
  try { input = fs.readFileSync(o.file, 'utf8'); } catch (e) { return usage(`usage: cannot read --file ${o.file}: ${e.message}`); }
  return writeCommand(gh || defaultGh, { ...o, input }, emit);
}

module.exports = { main, parseArgs, linkProblem };

if (require.main === module) {
  process.exit(main(process.argv.slice(2), {}));
}
