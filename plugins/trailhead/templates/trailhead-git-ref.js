'use strict';
// trailhead git ref primitives (shared by the revisit lock #439 and the claim lock #441).
// A lock is a ref under refs/trailhead/ that points at a commit whose message names the
// holder. Everything goes through the GitHub API (never git push). This module spawns
// nothing: every function takes `run(args, opts)`, the caller's gh runner, and returns
// { status, stdout, stderr }.
//
// Requires run one way: needs-you -> claim-lock -> git-ref, and revisit-lock -> needs-you
// and git-ref.

const crypto = require('crypto');

const LOCK_TIMEOUT_MS = 30000; // a hang becomes a failure the read-back can resolve
const SHA_RE = /^[0-9a-f]{40}$/i;

const firstLine = (s) => String(s || '').split('\n').find((l) => l.trim()) || '';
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

// A commit on the default branch's tree: { sha } | { error }. Without `parent` it is a
// root commit; with one, that commit is its only parent (what a fast-forward needs).
function makeCommit(run, repo, message, parent) {
  const tree = lockCall(run, ['api', `repos/${repo}/commits/HEAD`, '--jq', '.commit.tree.sha']);
  const treeSha = tree.stdout.trim();
  if (tree.status !== 0 || !SHA_RE.test(treeSha)) return { error: `reading the tree failed: ${tree.status !== 0 ? describe(tree) : 'unexpected answer'}` };
  const args = ['api', '--method', 'POST', `repos/${repo}/git/commits`, '-f', `message=${message}`, '-f', `tree=${treeSha}`];
  if (parent) args.push('-f', `parents[]=${parent}`);
  const c = lockCall(run, [...args, '--jq', '.sha']);
  const sha = c.stdout.trim();
  if (c.status !== 0 || !SHA_RE.test(sha)) return { error: `creating the lock commit failed: ${c.status !== 0 ? describe(c) : 'unexpected answer'}` };
  return { sha: sha.toLowerCase() };
}

// The commit message of a lock: subject, then who holds it, then a fresh nonce so two
// commits made in the same second never share a SHA.
const lockMessage = (subject, session) => `${subject}\n\nsession ${session}\nnonce ${crypto.randomUUID()}`;

// { status: 'acquired', sha } | { status: 'held', sha|null } | { status: 'unlocked', reason }.
// `subject` names what is locked, `session` who locks it.
function takeRef(run, repo, refPath, subject, session) {
  const made = makeCommit(run, repo, lockMessage(subject, session));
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

module.exports = {
  LOCK_TIMEOUT_MS, SHA_RE, firstLine, lockCall, describe, isNotFound,
  readRef, putRef, makeCommit, lockMessage, takeRef, readHolder, dropRef,
};
