#!/usr/bin/env node
'use strict';
// trailhead revisit lock helper (self-contained, ships in templates/ so it reaches every
// install channel). Two sessions revisiting the same closed decision must not both write
// a `Revisits:` line unseen: this lists the tickets that already revisit a decision and
// (in later subcommands) locks the decision through a git ref. #439.
//
// CLI (all take --decision <n> --repo <owner/name>):
//   node trailhead-revisit-lock.js check [--flag [--tracked-in <ticket>]]
//   node trailhead-revisit-lock.js acquire [--session <id>]
//   node trailhead-revisit-lock.js release (--dropped <ticket> | --lock <sha>)
//
// check lists every issue (open and closed, pull requests dropped) and keeps the ones
// with a line starting `Revisits:` that points at the decision. It writes nothing.
//   {"status":"none"|"single"|"duplicate"|"duplicate-closed","decision":n,
//    "successors":[{"number","url","state","resolved","needsYou"}],"keep":n|null}
//
// check --flag (#439) also marks a duplicate: each OPEN successor gets the needs-you
// mark (`trailhead-needs-you.js park --keep-claim`: the same text from both sessions, so
// the comment dedupe holds and both propose the same ticket). A CLOSED successor gets only
// the one line `Duplicate revisit tracked in: <open ticket url>`, posted after the open
// ticket carries the action (maintainer's exception to #406). With every successor
// closed nothing is written unless --tracked-in names an open ticket, which then takes
// the place of the open successor. Adds "flagged":[{number,state,mark,comment,label}] and
// "flagFailed":[{number,reason}]; exit 1 when flagFailed is not empty.
//
// acquire lists first (a valid successor means `tracked`, no lock), then takes the lock:
// a commit with no parent and a ref refs/trailhead/revisits/<n> on it, all through the
// API (never git push). The ref read-back decides the verdict, not the error text:
//   acquired | held (lock, holder, since, mine, successors) | unlocked (reason) | tracked
//
// release deletes the ref only when no valid successor relies on it, lists again after
// the delete, and puts the lock back when a successor appeared meanwhile:
//   released | absent | kept (by, lock, restored?) | not-yours | error
//
// Every command prints exactly one JSON line on stdout; an error is
// {"status":"error","reason":"..."} (never read it as "no duplicate").
// Exit 0 on an answered status, 1 on an error, 2 on a usage error (stderr).

const { spawnSync } = require('child_process');
const crypto = require('crypto');
const { gitEnv } = require('./trailhead-git-env.js');
const needsYou = require('./trailhead-needs-you.js');

const NEEDS_YOU_LABEL = 'trailhead:needs-you';
const DROPPED_LABELS = ['trailhead:superseded', 'trailhead:out-of-scope'];
const REF_PREFIX = 'refs/trailhead/revisits/';
const LOCK_TIMEOUT_MS = 30000; // a hang becomes a failure the read-back can resolve
const SHA_RE = /^[0-9a-f]{40}$/i;
const URL_RE = /https:\/\/github\.com\/([^/\s)]+)\/([^/\s)]+)\/issues\/(\d+)(?![\w])/gi;

function defaultGh(args, opts = {}) {
  const r = spawnSync('gh', args, { encoding: 'utf8', env: gitEnv(), maxBuffer: 256 * 1024 * 1024, timeout: opts.timeout });
  return { status: r.status === null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || (r.error ? String(r.error.message) : '') };
}

const firstLine = (s) => String(s || '').split('\n').find((l) => l.trim()) || '';
const byNumber = (a, b) => a.number - b.number;

// --- args ---------------------------------------------------------------------

const POSITIVE_INT = /^[1-9]\d*$/;

const FLAGS = {
  check: ['--decision', '--repo', '--flag', '--tracked-in'],
  acquire: ['--decision', '--repo', '--session'],
  release: ['--decision', '--repo', '--dropped', '--lock'],
};

function parseValue(o, flag, v) {
  if (flag === '--repo') {
    if (!/^[^/\s]+\/[^/\s]+$/.test(v)) return `usage: --repo must be owner/name, got: ${v}`;
    o.repo = v;
  } else if (flag === '--decision' || flag === '--dropped' || flag === '--tracked-in') {
    if (!POSITIVE_INT.test(v)) return `usage: ${flag} must be a positive integer, got: ${v}`;
    o[{ '--decision': 'decision', '--dropped': 'dropped', '--tracked-in': 'trackedIn' }[flag]] = Number(v);
  } else if (flag === '--lock') {
    if (!SHA_RE.test(v)) return `usage: --lock must be a 40-hex commit sha, got: ${v}`;
    o.lock = v.toLowerCase();
  } else {
    if (!v.trim()) return 'usage: --session must not be empty';
    o.session = v;
  }
  return null;
}

function parseArgs(argv) {
  const cmd = argv[0];
  if (!FLAGS[cmd]) return { error: `usage: expected check, acquire or release, got: ${cmd === undefined ? '(nothing)' : cmd}` };
  const o = { cmd, decision: null, repo: null, session: null, dropped: null, lock: null, flag: false, trackedIn: null };
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i];
    if (!FLAGS[cmd].includes(flag)) return { error: `usage: unknown argument: ${flag}` };
    if (flag === '--flag') { o.flag = true; continue; }
    i++;
    if (i >= argv.length) return { error: `usage: ${flag} requires a value` };
    const bad = parseValue(o, flag, argv[i]);
    if (bad) return { error: bad };
  }
  if (!o.repo) return { error: `usage: ${cmd} requires --repo` };
  if (!o.decision) return { error: `usage: ${cmd} requires --decision` };
  if (o.trackedIn && !o.flag) return { error: 'usage: --tracked-in requires --flag' };
  if (cmd === 'release' && (o.dropped === null) === (o.lock === null)) return { error: 'usage: release requires exactly one of --dropped or --lock' };
  return o;
}

// --- matching -----------------------------------------------------------------

// Pure: does a `Revisits:` line of the body point at issue `decision` of `repo`? Same
// rules as pointsAt in trailhead-uat-followup.js: a URL on the line wins over a bare
// `#n` (so a link title mentioning "#39" does not match), and a mid-line mention is not
// a pointer.
function pointsAt(body, decision, repo) {
  const want = repo.toLowerCase();
  const lines = String(body || '').replace(/\r/g, '').split('\n');
  for (const line of lines) {
    const m = /^Revisits:(.*)$/.exec(line);
    if (!m) continue;
    const rest = m[1];
    const urls = [...rest.matchAll(URL_RE)];
    if (urls.length) {
      if (urls.some((u) => `${u[1]}/${u[2]}`.toLowerCase() === want && Number(u[3]) === decision)) return true;
      continue;
    }
    const bare = [...rest.matchAll(/(?:^|[^\w/])#(\d+)\b/g)];
    if (bare.some((b) => Number(b[1]) === decision)) return true;
  }
  return false;
}

// Issues are normalised once, at the listing boundary (see listIssues): { number, url,
// state: 'OPEN' | 'CLOSED', stateReason, labels: [names], body }.
const needsYouMark = (issue) => issue.labels.includes(NEEDS_YOU_LABEL);

// A successor counts while it is open, or closed as completed: closed as duplicate or
// not_planned is dropped. The labels are checked too, since a superseded ticket can
// still read `completed`.
function isValidSuccessor(issue) {
  if (issue.labels.some((l) => DROPPED_LABELS.includes(l))) return false;
  if (issue.state === 'OPEN') return true;
  return issue.stateReason === null || issue.stateReason === 'COMPLETED';
}

function toSuccessor(issue) {
  const open = issue.state === 'OPEN';
  return { number: issue.number, url: issue.url, state: open ? 'open' : 'closed', resolved: !open, needsYou: needsYouMark(issue) };
}

// The valid successors of `decision`, lowest number first, leaving out the numbers in
// `except` (a ticket being dropped).
function successorsOf(issues, decision, repo, except = []) {
  return issues
    .filter((i) => !except.includes(i.number) && pointsAt(i.body, decision, repo) && isValidSuccessor(i))
    .map(toSuccessor)
    .sort(byNumber);
}

// --- listing ------------------------------------------------------------------

// The listing is GraphQL, never the REST issues endpoint: on GitHub the REST listing was
// measured to show a new issue only 1 to 12 s after it was created, and that window is
// exactly what the re-check after the write and the second listing in release exist to
// close. GraphQL `repository.issues` showed a create, an edit and a close at once. It
// excludes pull requests.
const MAX_PAGES = 1000; // 1000 pages x 100 issues: far above any repo this runs on
const QUERY = 'query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){issues(first:100,after:$after,orderBy:{field:CREATED_AT,direction:ASC}){pageInfo{hasNextPage endCursor} nodes{number url state stateReason body labels(first:100){nodes{name}}}}}}';
const STATES = ['OPEN', 'CLOSED'];
const REASONS = ['COMPLETED', 'NOT_PLANNED', 'DUPLICATE', 'REOPENED'];

// One node in the shape the rest of the file reads, or null when it is malformed.
function normalizeNode(n) {
  if (!n || typeof n !== 'object' || !Number.isInteger(n.number) || typeof n.url !== 'string') return null;
  if (!STATES.includes(n.state)) return null;
  if (n.stateReason !== null && n.stateReason !== undefined && !REASONS.includes(n.stateReason)) return null;
  if (!n.labels || !Array.isArray(n.labels.nodes)) return null;
  const names = n.labels.nodes.map((l) => l && l.name);
  if (names.some((x) => typeof x !== 'string')) return null;
  return { number: n.number, url: n.url, state: n.state, stateReason: n.stateReason || null, labels: names, body: typeof n.body === 'string' ? n.body : '' };
}

// One page: { nodes, hasNext, cursor } or { error }.
function readPage(r) {
  if (r.status !== 0) return { error: `gh api graphql issues listing failed: ${firstLine(r.stderr) || 'exit ' + r.status}` };
  let j;
  try { j = JSON.parse(r.stdout); } catch { return { error: 'issues listing returned unparseable JSON' }; }
  if (!j || typeof j !== 'object') return { error: 'issues listing returned unexpected JSON' };
  if (Array.isArray(j.errors) && j.errors.length) return { error: `graphql errors: ${firstLine(j.errors[0] && j.errors[0].message) || 'unknown'}` };
  const issues = j.data && j.data.repository && j.data.repository.issues;
  if (!issues || !Array.isArray(issues.nodes)) return { error: 'issues listing has no repository.issues.nodes' };
  const info = issues.pageInfo;
  if (!info || typeof info.hasNextPage !== 'boolean') return { error: 'issues listing has no pageInfo' };
  const nodes = issues.nodes.map(normalizeNode);
  if (nodes.some((n) => n === null)) return { error: 'issues listing returned a malformed issue' };
  return { nodes, hasNext: info.hasNextPage, cursor: info.endCursor };
}

// { issues:[...] } or { error }: never a partial list.
function listIssues(run, repo) {
  const [owner, name] = repo.split('/');
  const issues = [];
  const seen = new Set();
  let after = null;
  for (let page = 1; ; page++) {
    if (page > MAX_PAGES) return { error: `incomplete read: more than ${MAX_PAGES} pages of issues` };
    const args = ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`];
    if (after !== null) args.push('-f', `after=${after}`);
    const p = readPage(run(args));
    if (p.error) return { error: p.error };
    issues.push(...p.nodes);
    if (!p.hasNext) return { issues };
    if (typeof p.cursor !== 'string' || !p.cursor) return { error: 'issues listing has hasNextPage without an endCursor' };
    if (seen.has(p.cursor)) return { error: 'issues listing repeated an endCursor' };
    seen.add(p.cursor);
    after = p.cursor;
  }
}

// --- flagging -----------------------------------------------------------------

const pointerLine = (url) => `Duplicate revisit tracked in: ${url}`;
const refs = (list) => list.map((n) => `#${n}`).join(', ');

// The NEEDS YOU reason. It depends only on the successors, so both sessions write the
// same text (the comment dedupe holds) and propose the same ticket.
function needsYouText(decision, successors) {
  const all = successors.map((s) => s.number);
  const resolved = successors.filter((s) => s.resolved).map((s) => s.number);
  const parts = [
    `Duplicate revisit of decision #${decision}: ${refs(all)} each carry a Revisits: line that points at it.`,
    `Proposed to keep: #${all[0]} (lowest number).`,
  ];
  if (resolved.length) parts.push(`Already resolved: ${refs(resolved)}.`);
  parts.push('Settle which one stands, then close the extra ticket or remove its line.');
  return parts.join(' ');
}

// { state, url, comments:[bodies] } or { error }.
function viewTicket(run, repo, n) {
  const r = run(['issue', 'view', String(n), '--json', 'state,url,comments', '-R', repo]);
  if (r.status !== 0) return { error: `gh issue view #${n} failed: ${firstLine(r.stderr) || 'exit ' + r.status}` };
  try {
    const j = JSON.parse(r.stdout);
    const list = Array.isArray(j.comments) ? j.comments : [];
    return { state: String(j.state || '').toUpperCase(), url: String(j.url || ''), comments: list.map((c) => String((c && c.body) || '')) };
  } catch { return { error: `gh issue view #${n} returned unparseable JSON` }; }
}

// Mark an open successor through park --keep-claim (it reads the state itself).
function markOpen(run, o, number, text) {
  let out = '';
  needsYou.main(['park', '--issue', String(number), '--reason', text, '--repo', o.repo, '--keep-claim'], { gh: run, stdout: { write: (x) => { out += x; } }, stderr: { write: () => {} } });
  let j = null;
  try { j = JSON.parse(out.trim()); } catch { /* handled below */ }
  if (!j) return { failed: { number, reason: 'needs-you gave no answer' } };
  if (j.status === 'closed') return { failed: { number, reason: 'state changed, run check again' } };
  if (j.status !== 'ok') return { failed: { number, reason: j.reason || 'needs-you failed' } };
  return { entry: { number, state: 'open', mark: 'needs-you', comment: j.commented ? 'posted' : 'present', label: j.labelled ? 'added' : 'present' } };
}

// The single pointer line on a closed successor, unless the same line is already there.
function pointClosed(run, o, number, url) {
  const line = pointerLine(url);
  const t = viewTicket(run, o.repo, number);
  if (t.error) return { failed: { number, reason: t.error } };
  if (t.state === 'OPEN') return { failed: { number, reason: 'state changed, run check again' } };
  const present = t.comments.some((c) => c.trim() === line);
  if (!present) {
    const c = run(['issue', 'comment', String(number), '--body', line, '-R', o.repo]);
    if (c.status !== 0) return { failed: { number, reason: `gh issue comment failed: ${firstLine(c.stderr) || 'exit ' + c.status}` } };
  }
  return { entry: { number, state: 'closed', mark: 'pointer', comment: present ? 'present' : 'posted', label: 'none' } };
}

// Where the pointer leads: the open ticket that carries the action. { url } | { error }.
function pointerTarget(run, o, successors, flagged) {
  if (!successors.some((s) => s.state === 'open')) {
    if (!o.trackedIn) return { error: 'no open ticket carries the action' };
    const t = viewTicket(run, o.repo, o.trackedIn);
    if (t.error) return { error: t.error };
    if (t.state !== 'OPEN') return { error: `--tracked-in #${o.trackedIn} is not open` };
    return { url: t.url || `https://github.com/${o.repo}/issues/${o.trackedIn}` };
  }
  const carrier = flagged.find((f) => f.state === 'open');
  const found = carrier && successors.find((s) => s.number === carrier.number);
  return found ? { url: found.url } : { error: 'no open ticket carries the action' };
}

// Flag a duplicate: needs-you on every open successor, then the pointer on every closed
// one. Returns { flagged, flagFailed } or { error } (a --tracked-in ticket that is not open).
function flagDuplicate(run, o, successors) {
  const flagged = [];
  const flagFailed = [];
  const take = (r) => (r.entry ? flagged.push(r.entry) : flagFailed.push(r.failed));
  const open = successors.filter((s) => s.state === 'open');
  const shut = successors.filter((s) => s.state === 'closed');
  const text = needsYouText(o.decision, successors);
  if (open.length) open.forEach((s) => take(markOpen(run, o, s.number, text)));
  const target = pointerTarget(run, o, successors, flagged);
  if (target.error && !open.length) return { error: target.error };
  shut.forEach((s) => {
    if (target.error) flagFailed.push({ number: s.number, reason: `pointer not written: ${target.error}` });
    else take(pointClosed(run, o, s.number, target.url));
  });
  return { flagged, flagFailed };
}

// --- check --------------------------------------------------------------------

function verdict(successors) {
  if (successors.length === 0) return 'none';
  if (successors.length === 1) return 'single';
  return successors.some((s) => s.state === 'open') ? 'duplicate' : 'duplicate-closed';
}

function check(run, o, emit) {
  const listed = listIssues(run, o.repo);
  if (listed.error) { emit({ status: 'error', reason: listed.error }); return 1; }
  const successors = successorsOf(listed.issues, o.decision, o.repo);
  const status = verdict(successors);
  const out = { status, decision: o.decision, successors, keep: successors.length ? successors[0].number : null };
  const flagging = o.flag && (status === 'duplicate' || (status === 'duplicate-closed' && o.trackedIn));
  if (!flagging) { emit(out); return 0; }
  const done = flagDuplicate(run, o, successors);
  if (done.error) { emit({ ...out, status: 'error', reason: done.error }); return 1; }
  emit({ ...out, ...done });
  return done.flagFailed.length ? 1 : 0;
}

// --- git refs (take, read, drop: reused by #441 with its own ref path and subject) ----

const refPathFor = (decision) => `${REF_PREFIX}${decision}`;
const lockCall = (run, args) => run(args, { timeout: LOCK_TIMEOUT_MS });

// The API answer of a failed gh call: the JSON message, else the first stderr line.
function describe(r) {
  try {
    const j = JSON.parse(r.stdout);
    if (j && typeof j.message === 'string') return j.message;
  } catch { /* not a JSON body */ }
  return firstLine(r.stderr) || `exit ${r.status}`;
}

const isNotFound = (r) => /HTTP 404|"status":\s*"404"/.test(`${r.stderr}\n${r.stdout}`);
const alreadyExists = (r) => /Reference already exists/i.test(describe(r));
const doesNotExist = (r) => /Reference does not exist/i.test(describe(r));

// { sha } | { missing: true } | { error }.
function readRef(run, repo, refPath) {
  const r = lockCall(run, ['api', `repos/${repo}/git/ref/${refPath.slice('refs/'.length)}`]);
  if (r.status !== 0) return isNotFound(r) ? { missing: true } : { error: describe(r) };
  try {
    const sha = JSON.parse(r.stdout).object.sha;
    if (SHA_RE.test(sha)) return { sha: sha.toLowerCase() };
  } catch { /* falls through */ }
  return { error: 'ref read returned unexpected JSON' };
}

// Create the ref at `sha`. The create error is only supporting evidence: a failed create
// is read back, and the read-back decides. A bare 422 proves nothing ("Object does not
// exist" is also a 422).
//   { kind: 'ours' } | { kind: 'other', sha } | { kind: 'absent', reason }
//   | { kind: 'unreadable', exists, reason }
function putRef(run, repo, refPath, sha, retry = true) {
  const c = lockCall(run, ['api', '--method', 'POST', `repos/${repo}/git/refs`, '-f', `ref=${refPath}`, '-f', `sha=${sha}`]);
  if (c.status === 0) return { kind: 'ours' };
  const exists = alreadyExists(c);
  const back = readRef(run, repo, refPath);
  if (back.sha) return back.sha === sha ? { kind: 'ours' } : { kind: 'other', sha: back.sha };
  if (!back.missing) return { kind: 'unreadable', exists, reason: `${describe(c)}; read-back failed: ${back.error}` };
  // "already exists" then 404: released in between, so one more try.
  if (exists && retry) return putRef(run, repo, refPath, sha, false);
  return { kind: 'absent', reason: describe(c) };
}

// A parentless commit on the default branch's tree: { sha } | { error }.
function makeCommit(run, repo, message) {
  const tree = lockCall(run, ['api', `repos/${repo}/commits/HEAD`, '--jq', '.commit.tree.sha']);
  const treeSha = tree.stdout.trim();
  if (tree.status !== 0 || !SHA_RE.test(treeSha)) return { error: `reading the tree failed: ${tree.status !== 0 ? describe(tree) : 'unexpected answer'}` };
  const c = lockCall(run, ['api', '--method', 'POST', `repos/${repo}/git/commits`, '-f', `message=${message}`, '-f', `tree=${treeSha}`, '--jq', '.sha']);
  const sha = c.stdout.trim();
  if (c.status !== 0 || !SHA_RE.test(sha)) return { error: `creating the lock commit failed: ${c.status !== 0 ? describe(c) : 'unexpected answer'}` };
  return { sha: sha.toLowerCase() };
}

// { status: 'acquired', sha } | { status: 'held', sha|null } | { status: 'unlocked', reason }.
// `subject` names what is locked, `session` who locks it; a fresh nonce keeps two
// commits made in the same second from sharing a SHA.
function takeRef(run, repo, refPath, subject, session) {
  const made = makeCommit(run, repo, `${subject}\n\nsession ${session}\nnonce ${crypto.randomUUID()}`);
  if (made.error) return { status: 'unlocked', reason: made.error };
  const put = putRef(run, repo, refPath, made.sha);
  if (put.kind === 'ours') return { status: 'acquired', sha: made.sha };
  if (put.kind === 'other') return { status: 'held', sha: put.sha };
  if (put.kind === 'unreadable' && put.exists) return { status: 'held', sha: null };
  return { status: 'unlocked', reason: put.reason };
}

// Holder (the session named in the commit message) and date; null when unreadable.
function readHolder(run, repo, sha) {
  const none = { holder: null, since: null };
  if (!sha) return none;
  const r = lockCall(run, ['api', `repos/${repo}/git/commits/${sha}`]);
  if (r.status !== 0) return none;
  try {
    const j = JSON.parse(r.stdout);
    const m = /^session (.+)$/m.exec(String(j.message || ''));
    const who = (j.committer && j.committer.name) || (j.author && j.author.name) || null;
    const when = (j.committer && j.committer.date) || (j.author && j.author.date) || null;
    return { holder: m ? m[1].trim() : who, since: when };
  } catch { return none; }
}

// { deleted: true } | { gone: true } (another session deleted it first) | { error }.
function dropRef(run, repo, refPath) {
  const d = lockCall(run, ['api', '--method', 'DELETE', `repos/${repo}/git/${refPath}`]);
  if (d.status === 0) return { deleted: true };
  if (doesNotExist(d)) return { gone: true };
  const back = readRef(run, repo, refPath);
  if (back.missing) return { gone: true };
  if (back.sha) return { error: `deleting the lock failed: ${describe(d)}` };
  return { error: `deleting the lock failed (${describe(d)}) and its state is unknown: ${back.error}` };
}

// --- acquire ------------------------------------------------------------------

function sessionId(o, env) {
  return o.session || env.CLAUDE_CODE_SESSION_ID || env.CODEX_THREAD_ID || crypto.randomUUID();
}

// { successors, listing: 'ok' } or { successors: [], listing: 'failed', reason }.
function listSuccessors(run, o, except = []) {
  const listed = listIssues(run, o.repo);
  if (listed.error) return { successors: [], listing: 'failed', reason: listed.error };
  return { successors: successorsOf(listed.issues, o.decision, o.repo, except), listing: 'ok' };
}

function acquire(run, o, emit, env) {
  const base = { decision: o.decision };
  const first = listSuccessors(run, o);
  if (first.successors.length) { emit({ status: 'tracked', ...base, successors: first.successors, listing: 'ok' }); return 0; }
  const session = sessionId(o, env);
  const got = takeRef(run, o.repo, refPathFor(o.decision), `revisit lock: decision ${o.decision}`, session);
  if (got.status === 'acquired') emit({ status: 'acquired', ...base, lock: got.sha, session, listing: first.listing });
  else if (got.status === 'unlocked') emit({ status: 'unlocked', ...base, reason: got.reason, listing: first.listing });
  else {
    const who = readHolder(run, o.repo, got.sha);
    const again = listSuccessors(run, o);
    emit({ status: 'held', ...base, lock: got.sha, holder: who.holder, since: who.since, mine: who.holder === session, successors: again.successors, listing: again.listing });
  }
  return 0;
}

// --- release ------------------------------------------------------------------

// Put the lock back at `sha` after the delete, when a successor appeared meanwhile or
// the second listing failed. { restored: true } | { restored: false, lock } | { failed }.
function restore(run, repo, refPath, sha) {
  const put = putRef(run, repo, refPath, sha);
  if (put.kind === 'ours') return { restored: true };
  if (put.kind === 'other') return { restored: false, lock: put.sha };
  return { failed: true };
}

// Steps 5 and 6: list again, then restore when needed. `deleted` tells released from absent.
function settle(run, o, refPath, sha, deleted, emit) {
  const second = listSuccessors(run, o, o.dropped ? [o.dropped] : []);
  if (second.listing === 'ok' && !second.successors.length) {
    emit({ status: deleted ? 'released' : 'absent', decision: o.decision });
    return 0;
  }
  const by = second.successors.length ? second.successors[0].number : null;
  const back = restore(run, o.repo, refPath, sha);
  const base = { decision: o.decision, by };
  if (second.listing === 'ok') {
    if (back.failed) { emit({ status: 'error', ...base, reason: 'a successor relies on the lock and putting it back failed', unprotected: true }); return 1; }
    emit({ status: 'kept', ...base, lock: back.restored ? sha : back.lock, restored: back.restored });
    return 0;
  }
  const reason = `the second listing failed (${second.reason}), so the delete could not be confirmed safe`;
  if (back.failed) emit({ status: 'error', ...base, reason: `${reason}, and putting the lock back failed`, unprotected: true });
  else emit({ status: 'error', ...base, reason, restored: back.restored, ...(back.restored ? {} : { lock: back.lock }) });
  return 1;
}

function release(run, o, emit) {
  const refPath = refPathFor(o.decision);
  const err = (reason, extra = {}) => { emit({ status: 'error', decision: o.decision, reason, ...extra }); return 1; };
  const notYours = () => { emit({ status: 'not-yours', decision: o.decision }); return 0; };
  const cur = readRef(run, o.repo, refPath);
  if (cur.missing) { emit({ status: 'absent', decision: o.decision }); return 0; }
  if (cur.error) return err(`reading the lock failed: ${cur.error}`);
  if (o.lock && cur.sha !== o.lock) return notYours();

  const first = listSuccessors(run, o, o.dropped ? [o.dropped] : []);
  if (first.listing === 'failed') return err(first.reason);
  if (first.successors.length) { emit({ status: 'kept', decision: o.decision, by: first.successors[0].number, lock: cur.sha }); return 0; }

  const again = readRef(run, o.repo, refPath);
  if (again.error) return err(`reading the lock failed: ${again.error}`);
  if (again.sha && again.sha !== cur.sha) return o.lock ? notYours() : err('the lock changed hands, nothing deleted', { lock: again.sha });
  if (again.missing) return settle(run, o, refPath, cur.sha, false, emit);

  const dropped = dropRef(run, o.repo, refPath);
  if (dropped.error) return err(dropped.error);
  return settle(run, o, refPath, cur.sha, !!dropped.deleted, emit);
}

function main(argv, { gh, stdout, stderr, env } = {}) {
  const out = stdout || process.stdout;
  const err = stderr || process.stderr;
  const o = parseArgs(argv || []);
  if (o.error) { err.write(o.error + '\n'); return 2; }
  const run = gh || defaultGh;
  const emit = (obj) => out.write(JSON.stringify(obj) + '\n');
  if (o.cmd === 'acquire') return acquire(run, o, emit, env || process.env);
  if (o.cmd === 'release') return release(run, o, emit);
  return check(run, o, emit);
}

module.exports = { main, parseArgs, pointsAt, isValidSuccessor, successorsOf, listIssues, takeRef, readRef, dropRef, readHolder };

if (require.main === module) {
  process.exit(main(process.argv.slice(2), {}));
}
