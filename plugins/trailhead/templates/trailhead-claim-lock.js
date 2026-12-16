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
// Every command prints exactly one JSON line on stdout, always with "ticket" and
// "session". Exit 0 on an answered status, 1 on an error, 2 on a usage error (stderr).

const { spawnSync } = require('child_process');
const crypto = require('crypto');
const { gitEnv } = require('./trailhead-git-env.js');
const { readRef, takeRef, readHolder } = require('./trailhead-git-ref.js');

const REF_PREFIX = 'refs/trailhead/claims/';
const POSITIVE_INT = /^[1-9]\d*$/;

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
};

function parseValue(o, flag, v) {
  if (flag === '--repo') {
    if (!/^[^/\s]+\/[^/\s]+$/.test(v)) return `usage: --repo must be owner/name, got: ${v}`;
    o.repo = v;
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
  if (!FLAGS[cmd]) return { error: `usage: expected take or check, got: ${cmd === undefined ? '(nothing)' : cmd}` };
  const o = { cmd, ticket: null, repo: null, session: null };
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

// --- main ------------------------------------------------------------------------

function main(argv, { gh, stdout, stderr, env } = {}) {
  const out = stdout || process.stdout;
  const err = stderr || process.stderr;
  const o = parseArgs(argv || []);
  if (o.error) { err.write(o.error + '\n'); return 2; }
  const run = gh || defaultGh;
  const session = identity(env || process.env, o.session).id;
  const answer = o.cmd === 'take' ? takeLock(run, o.repo, o.ticket, session) : checkLock(run, o.repo, o.ticket, session);
  out.write(JSON.stringify({ ...answer, ticket: o.ticket, session }) + '\n');
  return answer.status === 'error' ? 1 : 0;
}

module.exports = { main, parseArgs, identity, refPathFor, subjectFor, checkLock, takeLock };

if (require.main === module) {
  process.exit(main(process.argv.slice(2), {}));
}
