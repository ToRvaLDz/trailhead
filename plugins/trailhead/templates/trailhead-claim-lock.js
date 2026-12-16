#!/usr/bin/env node
'use strict';
// trailhead claim lock helper (self-contained, ships in templates/ so it reaches every
// install channel). Two parallel sessions of ONE GitHub account share the same `@me`
// assignee, so the assignee cannot tell them apart. The lock can: a git ref
// refs/trailhead/claims/<n> on a commit whose message names the holding session. All
// calls go through the API (never git push). #441.
//
// CLI (all take --ticket <n> --repo <owner/name> [--session <id>]):
//   node trailhead-claim-lock.js take
//   node trailhead-claim-lock.js check
//   node trailhead-claim-lock.js takeover --lock <sha>
//   node trailhead-claim-lock.js release
//
// Session identity: --session when given, else `claude:<CLAUDE_CODE_SESSION_ID>`,
// `codex:<CODEX_THREAD_ID>`, or `claude:<id>+codex:<id>` when both are set. With neither
// the helper makes `anon:<uuid>` and prints it as "session"; pass it back with --session
// or the lock reads as another holder. Only the orchestrating session makes lock calls.
//
// take: reads the ref first. A lock that exists is decided by the holder in its commit
// (ours is mine, anything else or unreadable is held). A missing ref, or a failed read,
// goes to a create; the read-back after the create decides, never the error text.
//   acquired (lock) | mine (lock) | held (lock, holder, since) | unlocked (reason)
//   unlocked means no lock could be taken. held with lock null: the lock exists but
//   cannot be read.
//
// check: read-only.
//   free | mine (lock) | held (lock, holder, since) | error (reason)
//
// takeover: the human chose to take a lock held by another session; --lock is the lock
// that was shown. Reads the repository id, makes a commit whose one parent is that lock,
// then swaps the ref onto it with GraphQL updateRefs: beforeOid is the shown lock and
// afterOid our commit, so the swap succeeds only while the ref still sits on the lock
// that was shown (a compare-and-swap). A PATCH with force=false looks the same but is NOT
// atomic on GitHub: with 8 parallel takeovers of one lock, two PATCHes both answered 200
// in 2 rounds out of 40, so a caller could not trust its own exit 0. updateRefs with
// beforeOid gave exactly one winner in 30 rounds out of 30. #441.
// A mismatch answers the same generic "Something went wrong" as a server fault, so the
// error text is never used: a failed swap is classified by reading the ref back, which
// never feeds a second mutation. Our sha is taken; another sha is held; a missing ref is
// gone; an unreadable ref is held with lock null when the mutation was sent (we cannot
// know whether we lost, so fail towards not working) and unlocked when nothing was sent.
// The old lock still there may be a late read: wait about 1.5 s, read once more, and only
// if it is still the old lock answer unlocked.
//   taken (lock) | held (lock, holder, since) | gone | unlocked (reason)
//   gone: the old holder released first. held with lock null: the ref cannot be read.
//
// release: reads the ref and its holder first. Missing is absent, another holder is
// not-yours (lock, holder, since), a failed read or an unreadable holder is error; none
// of these deletes anything. Ours is deleted through GraphQL updateRefs with beforeOid
// set to the sha just read and an all-zero afterOid, so a takeover in between fails the
// delete instead of removing the new holder's lock. A failed delete is read back: missing
// is released, another sha is not-yours, our sha or a failed read is error. The error text
// is never used.
//   released | absent | not-yours (lock, holder, since) | error (reason)
//
// Every command prints exactly one JSON line on stdout, always with "ticket" and
// "session". Exit 0 on an answered status, 1 on an error, 2 on a usage error (stderr).

const { spawnSync } = require('child_process');
const crypto = require('crypto');
const { gitEnv } = require('./trailhead-git-env.js');
const { describe, lockCall, readRef, takeRef, makeCommit, lockMessage, readHolder } = require('./trailhead-git-ref.js');

const REF_PREFIX = 'refs/trailhead/claims/';
const POSITIVE_INT = /^[1-9]\d*$/;
const SHA_RE = /^[0-9a-f]{40}$/i;
const ZERO_OID = '0'.repeat(40);
const LATE_READ_MS = 1500; // a read just after a swap can still show the old tip
// One scalar per variable, the single update written inline: no array goes through -f.
const SWAP_REF = 'mutation($r:ID!,$n:GitRefname!,$b:GitObjectID!,$a:GitObjectID!){updateRefs(input:{repositoryId:$r,refUpdates:[{name:$n,beforeOid:$b,afterOid:$a}]}){clientMutationId}}';

function defaultGh(args, opts = {}) {
  const r = spawnSync('gh', args, { encoding: 'utf8', env: gitEnv(), maxBuffer: 256 * 1024 * 1024, timeout: opts.timeout });
  return { status: r.status === null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || (r.error ? String(r.error.message) : '') };
}

const refPathFor = (ticket) => `${REF_PREFIX}${ticket}`;
const subjectFor = (ticket) => `claim lock: ticket ${ticket}`;

// --- session identity ----------------------------------------------------------

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// { id, generated }: an explicit id wins; else the host variables; else a one-off anon id.
function identity(env = process.env, explicit = null) {
  const given = clean(explicit);
  if (given) return { id: given, generated: false };
  const parts = [];
  const claude = clean(env.CLAUDE_CODE_SESSION_ID);
  const codex = clean(env.CODEX_THREAD_ID);
  if (claude) parts.push(`claude:${claude}`);
  if (codex) parts.push(`codex:${codex}`);
  if (parts.length) return { id: parts.join('+'), generated: false };
  return { id: `anon:${crypto.randomUUID()}`, generated: true };
}

// --- args ------------------------------------------------------------------------

const FLAGS = {
  take: ['--ticket', '--repo', '--session'],
  check: ['--ticket', '--repo', '--session'],
  takeover: ['--ticket', '--repo', '--session', '--lock'],
  release: ['--ticket', '--repo', '--session'],
};

function parseValue(o, flag, v) {
  if (flag === '--repo') {
    if (!/^[^/\s]+\/[^/\s]+$/.test(v)) return `usage: --repo must be owner/name, got: ${v}`;
    o.repo = v;
  } else if (flag === '--lock') {
    if (!SHA_RE.test(v)) return `usage: --lock must be a 40-hex commit sha, got: ${v}`;
    o.lock = v.toLowerCase();
  } else if (flag === '--ticket') {
    if (!POSITIVE_INT.test(v)) return `usage: --ticket must be a positive integer, got: ${v}`;
    o.ticket = Number(v);
  } else {
    if (!v.trim()) return 'usage: --session must not be empty';
    o.session = v;
  }
  return null;
}

function parseArgs(argv) {
  const cmd = argv[0];
  if (!FLAGS[cmd]) return { error: `usage: expected take, check, takeover or release, got: ${cmd === undefined ? '(nothing)' : cmd}` };
  const o = { cmd, ticket: null, repo: null, session: null, lock: null };
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i];
    if (!FLAGS[cmd].includes(flag)) return { error: `usage: unknown argument: ${flag}` };
    i++;
    if (i >= argv.length) return { error: `usage: ${flag} requires a value` };
    const bad = parseValue(o, flag, argv[i]);
    if (bad) return { error: bad };
  }
  if (!o.repo) return { error: `usage: ${cmd} requires --repo` };
  if (!o.ticket) return { error: `usage: ${cmd} requires --ticket` };
  if (cmd === 'takeover' && !o.lock) return { error: 'usage: takeover requires --lock' };
  return o;
}

// --- verdicts --------------------------------------------------------------------

// The holder test on a lock that exists: mine, or held (holder and since null when the
// commit cannot be read). `sha` null is a lock that exists but cannot be read.
function judge(run, repo, sha, session) {
  const who = readHolder(run, repo, sha);
  if (sha && who.holder === session) return { status: 'mine', lock: sha };
  return { status: 'held', lock: sha, holder: who.holder, since: who.since };
}

// free | mine | held | error. Read-only.
function checkLock(run, repo, ticket, session) {
  const cur = readRef(run, repo, refPathFor(ticket));
  if (cur.missing) return { status: 'free' };
  if (cur.error) return { status: 'error', reason: `reading the lock failed: ${cur.error}` };
  return judge(run, repo, cur.sha, session);
}

// acquired | mine | held | unlocked.
function takeLock(run, repo, ticket, session) {
  const cur = readRef(run, repo, refPathFor(ticket));
  if (cur.sha) return judge(run, repo, cur.sha, session);
  const got = takeRef(run, repo, refPathFor(ticket), subjectFor(ticket), session);
  if (got.status === 'acquired') return { status: 'acquired', lock: got.sha };
  if (got.status === 'held') return judge(run, repo, got.sha, session);
  return { status: 'unlocked', reason: got.reason };
}

const pick = ({ holder, since }) => ({ holder, since });
// The holder of a lock this call has just seen, as a held answer.
const heldBy = (run, repo, sha) => ({ status: 'held', lock: sha, ...pick(readHolder(run, repo, sha)) });

// --- the swap (shared by takeover and release) -------------------------------------

// { node } | { reason }: the repository's GraphQL id.
function repoNodeId(run, repo) {
  const id = lockCall(run, ['api', `repos/${repo}`, '--jq', '.node_id']);
  const node = id.stdout.trim();
  if (id.status !== 0 || !node) return { reason: `reading the repository id failed: ${id.status !== 0 ? describe(id) : 'empty answer'}` };
  return { node };
}

// Move the ref from `before` to `after` (all zeros deletes it) only while it still sits
// on `before`. { ok: true } on exit 0 with a non-null data.updateRefs, else { reason }:
// the caller reads the ref back, the error text decides nothing.
function swapRef(run, node, ticket, before, after) {
  const r = lockCall(run, ['api', 'graphql', '-f', `query=${SWAP_REF}`, '-f', `r=${node}`, '-f', `n=${refPathFor(ticket)}`, '-f', `b=${before}`, '-f', `a=${after}`]);
  try {
    if (r.status === 0 && JSON.parse(r.stdout).data.updateRefs) return { ok: true };
  } catch { /* read back by the caller */ }
  return { reason: `moving the lock failed: ${describe(r)}` };
}

// --- takeover --------------------------------------------------------------------

// Blocks the process for `ms` (the CLI is synchronous); tests inject their own.
function defaultWait(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// What the read-back says about a takeover that did not answer success. `mine` is our new
// commit (null when never made), `old` the lock we meant to replace, `sent` whether the
// mutation went out, `again` false on the one re-read after the wait.
function classify(run, repo, ticket, { mine, old, sent, reason, wait }, again = true) {
  const back = readRef(run, repo, refPathFor(ticket));
  if (back.missing) return { status: 'gone' };
  if (back.error) return sent ? { status: 'held', lock: null, holder: null, since: null } : { status: 'unlocked', reason };
  if (mine && back.sha === mine) return { status: 'taken', lock: mine };
  if (back.sha !== old) return heldBy(run, repo, back.sha);
  if (!sent || !again) return { status: 'unlocked', reason };
  wait(LATE_READ_MS);
  return classify(run, repo, ticket, { mine, old, sent, reason, wait }, false);
}

function takeoverLock(run, repo, ticket, session, old, wait = defaultWait) {
  const base = { mine: null, old, sent: false, wait };
  const id = repoNodeId(run, repo);
  if (id.reason) return classify(run, repo, ticket, { ...base, reason: id.reason });
  const made = makeCommit(run, repo, lockMessage(subjectFor(ticket), session), old);
  if (made.error) return classify(run, repo, ticket, { ...base, reason: made.error });
  const swap = swapRef(run, id.node, ticket, old, made.sha);
  if (swap.ok) return { status: 'taken', lock: made.sha };
  return classify(run, repo, ticket, { ...base, mine: made.sha, sent: true, reason: swap.reason });
}

// --- release ---------------------------------------------------------------------

function releaseLock(run, repo, ticket, session) {
  const cur = readRef(run, repo, refPathFor(ticket));
  if (cur.missing) return { status: 'absent' };
  if (cur.error) return { status: 'error', reason: `reading the lock failed: ${cur.error}` };
  const who = readHolder(run, repo, cur.sha);
  if (who.holder === null) return { status: 'error', reason: 'the lock holder cannot be read, nothing deleted', lock: cur.sha };
  if (who.holder !== session) return { status: 'not-yours', lock: cur.sha, ...pick(who) };
  const id = repoNodeId(run, repo);
  if (id.reason) return { status: 'error', reason: id.reason };
  const del = swapRef(run, id.node, ticket, cur.sha, ZERO_OID);
  if (del.ok) return { status: 'released' };
  const back = readRef(run, repo, refPathFor(ticket));
  if (back.missing) return { status: 'released' };
  if (back.sha && back.sha !== cur.sha) return { ...heldBy(run, repo, back.sha), status: 'not-yours' };
  return { status: 'error', reason: back.error ? `${del.reason}; read-back failed: ${back.error}` : del.reason };
}

// --- main ------------------------------------------------------------------------

const ANSWER = {
  take: (run, o, session) => takeLock(run, o.repo, o.ticket, session),
  check: (run, o, session) => checkLock(run, o.repo, o.ticket, session),
  takeover: (run, o, session, wait) => takeoverLock(run, o.repo, o.ticket, session, o.lock, wait),
  release: (run, o, session) => releaseLock(run, o.repo, o.ticket, session),
};

function main(argv, { gh, stdout, stderr, env, wait } = {}) {
  const out = stdout || process.stdout;
  const err = stderr || process.stderr;
  const o = parseArgs(argv || []);
  if (o.error) { err.write(o.error + '\n'); return 2; }
  const run = gh || defaultGh;
  const session = identity(env || process.env, o.session).id;
  const answer = ANSWER[o.cmd](run, o, session, wait);
  out.write(JSON.stringify({ ...answer, ticket: o.ticket, session }) + '\n');
  return answer.status === 'error' ? 1 : 0;
}

module.exports = { main, parseArgs, identity, refPathFor, subjectFor, checkLock, takeLock, takeoverLock, releaseLock };

if (require.main === module) {
  process.exit(main(process.argv.slice(2), {}));
}
