#!/usr/bin/env node
'use strict';
// trailhead needs-you helper (self-contained, ships in templates/ so it reaches every
// install channel). Marks a ticket an autonomous run parked for the human, and clears
// the mark when a human takes the ticket back. #282.
//
// CLI:
//   node trailhead-needs-you.js park  --issue <n> --reason <text> --repo <owner/name> [--keep-claim] [--session <id>]
//   node trailhead-needs-you.js clear --issue <n> --repo <owner/name>
//   node trailhead-needs-you.js sweep --repo <owner/name>
//
// park, in this order (so any partial failure leaves the ticket visible: a label is
// never set on a ticket still claimed by the run):
//   1. secret-scan the reason with the shipped secret-guard (fail closed: nothing is
//      written when the guard is missing or hits);
//   2. read the ticket's labels, assignees and comments (a read, no write);
//   2b. (#441) check the claim lock (trailhead-claim-lock.js). Held by another session:
//      nothing is written (the repo label included) and the answer is `held` (below). A
//      failed read is an error;
//   3. ensure the repo label `trailhead:needs-you` (`gh label create --force`);
//   4. post a comment whose first line is exactly `NEEDS YOU`, a blank line, then the
//      reason, unless the latest comment with that first line carries the same reason
//      (whitespace-normalised). Limit: dedup only sees the comments `gh` returns, so on
//      a very long thread the worst case is one duplicate comment, never a missing one;
//   5. release our claim lock, then unassign `@me` when the ticket is assigned. A release
//      that finds another holder (it changed hands meanwhile) skips the unassign and the
//      label and answers `held`; a release error is a park error;
//      Remaining window: another session that takes the lock between the check (2b) and
//      the comment (4) still gets one NEEDS YOU comment (and the repo label); the release
//      then refuses to unassign or label, so its assignee and ticket labels stay;
//   6. add the label last.
// --session names the holder when the environment carries no session id (the `anon:`
//   id a claim printed). Without it the id is read from CLAUDE_CODE_SESSION_ID and
//   CODEX_THREAD_ID, as the claim lock does.
// park --keep-claim (#439): for a mark that must not strip a claim, e.g. a duplicate
//   revisit flagged from one of two sessions sharing an account. Step 5 is skipped, the
//   claim lock is never read or released, and
//   the ticket's state is read before anything is written: a closed ticket gets no
//   comment and no label (`{"status":"closed","issue":n}`, exit 0).
// clear: when the ticket carries the label, remove it; otherwise a no-op.
// sweep: remove the label from every CLOSED issue that still carries it, however it was
//   closed (a Resolve, a hand close, the web UI): a closed ticket never waits on the human.
//
// Prints exactly one JSON line on stdout:
//   park:  {"status":"ok","issue":n,"commented":bool,"unassigned":bool,"labelled":bool}
//          {"status":"held","issue":n,"lock":sha|null,"holder":id|null,"since":date|null}
//          (another session holds the claim lock; exit 0)
//   clear: {"status":"ok","issue":n,"cleared":bool}
//   sweep: {"status":"ok","cleared":[n,...]}  (an error also carries the cleared list)
//   error: {"status":"error","reason":"..."}
// Exit 0 on ok, 1 on an error (any failed or unparseable gh step), 2 on a usage error
// (stderr).

const { spawnSync } = require('child_process');
const { gitEnv } = require('./trailhead-git-env.js');
const claimLock = require('./trailhead-claim-lock.js');
const fs = require('fs');
const path = require('path');

const LABEL = 'trailhead:needs-you';
const LABEL_COLOR = 'D93F0B';
const LABEL_DESC = 'Needs you: an autonomous run parked it for the human';
const MARKER = 'NEEDS YOU';
const SWEEP_LIMIT = 1000;

function defaultGh(args, opts = {}) {
  const r = spawnSync('gh', args, { encoding: 'utf8', env: gitEnv(), maxBuffer: 64 * 1024 * 1024, timeout: opts.timeout });
  return { status: r.status === null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || (r.error ? String(r.error.message) : '') };
}

const firstLine = (s) => String(s || '').split('\n').find((l) => l.trim()) || '';
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// --- secret guard (same approach as trailhead-issue-body.js) -----------------

function guardCandidates() {
  return [
    path.join(__dirname, '..', 'hooks', 'trailhead-secret-guard.js'),
    path.join(__dirname, '..', '..', 'hooks', 'trailhead-secret-guard.js'),
  ];
}

// The shipped secret-guard module ({ scan }), or null when none is found.
function loadGuard(candidates = guardCandidates()) {
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const m = require(file);
      if (m && typeof m.scan === 'function') return m;
    } catch { /* try the next layout */ }
  }
  return null;
}

// null when the text is clean, else the abort reason (fail closed).
function secretProblem(text, guard) {
  if (!guard || typeof guard.scan !== 'function') return 'secret-scan unavailable, nothing written';
  try {
    const hit = guard.scan(text, {});
    return hit ? `secret detected (${hit}) in the reason, nothing written` : null;
  } catch {
    return 'secret-scan unavailable, nothing written';
  }
}

// --- args ---------------------------------------------------------------------

function parseArgs(argv) {
  const cmd = argv[0];
  if (!['park', 'clear', 'sweep'].includes(cmd)) return { error: `usage: expected park, clear or sweep, got: ${cmd === undefined ? '(nothing)' : cmd}` };
  const allowed = { park: ['--issue', '--reason', '--repo', '--keep-claim', '--session'], clear: ['--issue', '--repo'], sweep: ['--repo'] }[cmd];
  const o = { cmd, issue: null, reason: null, repo: null, keepClaim: false, session: null };
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i];
    if (!allowed.includes(flag)) return { error: `usage: unknown argument: ${flag}` };
    if (flag === '--keep-claim') { o.keepClaim = true; continue; }
    i++;
    if (i >= argv.length) return { error: `usage: ${flag} requires a value` };
    const v = argv[i];
    if (flag === '--repo') {
      if (!/^[^/\s]+\/[^/\s]+$/.test(v)) return { error: `usage: --repo must be owner/name, got: ${v}` };
      o.repo = v;
    } else if (flag === '--session') {
      if (!v.trim()) return { error: 'usage: --session must not be empty' };
      o.session = v;
    } else if (flag === '--issue') {
      if (!/^[1-9]\d*$/.test(v)) return { error: `usage: --issue must be a positive integer, got: ${v}` };
      o.issue = Number(v);
    } else {
      o.reason = v;
    }
  }
  if (!o.repo) return { error: `usage: ${cmd} requires --repo` };
  if (cmd !== 'sweep' && !o.issue) return { error: `usage: ${cmd} requires --issue` };
  if (cmd === 'park' && (o.reason === null || !o.reason.trim())) return { error: 'usage: park requires a non-empty --reason' };
  return o;
}

// --- gh steps -----------------------------------------------------------------

// { labels:[names], assignees:[logins], comments:[bodies] } or { error }.
function readIssue(run, o) {
  const fields = o.keepClaim ? 'labels,assignees,comments,state' : 'labels,assignees,comments';
  const r = run(['issue', 'view', String(o.issue), '--json', fields, '-R', o.repo]);
  if (r.status !== 0) return { error: `gh issue view failed: ${firstLine(r.stderr) || 'exit ' + r.status}` };
  let j;
  try { j = JSON.parse(r.stdout); } catch { return { error: 'gh issue view returned unparseable JSON' }; }
  if (!j || typeof j !== 'object') return { error: 'gh issue view returned unexpected JSON' };
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    labels: list(j.labels).map((l) => (typeof l === 'string' ? l : l && l.name)).filter(Boolean),
    assignees: list(j.assignees).map((a) => (typeof a === 'string' ? a : a && a.login)).filter(Boolean),
    comments: list(j.comments).map((c) => (typeof c === 'string' ? c : String((c && c.body) || ''))),
    state: String(j.state || '').toUpperCase(),
  };
}

// Numeri delle issue chiuse che portano ancora la label, ordinati; oppure { error }.
function listClosedLabelled(run, repo) {
  const r = run(['issue', 'list', '--state', 'closed', '--label', LABEL, '--json', 'number', '--limit', String(SWEEP_LIMIT), '-R', repo]);
  if (r.status !== 0) return { error: `gh issue list failed: ${firstLine(r.stderr) || 'exit ' + r.status}` };
  let j;
  try { j = JSON.parse(r.stdout); } catch { return { error: 'gh issue list returned unparseable JSON' }; }
  if (!Array.isArray(j)) return { error: 'gh issue list returned unexpected JSON' };
  return { numbers: j.map((i) => i && i.number).filter((n) => Number.isInteger(n)).sort((a, b) => a - b) };
}

// Toglie la label da ogni issue chiusa; continua dopo un errore e lo riporta alla fine.
function sweep(run, repo, emit) {
  const list = listClosedLabelled(run, repo);
  if (list.error) { emit({ status: 'error', reason: list.error, cleared: [] }); return 1; }
  const results = list.numbers.map((n) => ({ n, r: run(['issue', 'edit', String(n), '--remove-label', LABEL, '-R', repo]) }));
  const cleared = results.filter((x) => x.r.status === 0).map((x) => x.n);
  const failed = results.filter((x) => x.r.status !== 0);
  if (failed.length) {
    const reason = failed.map((x) => `#${x.n}: ${firstLine(x.r.stderr) || 'exit ' + x.r.status}`).join('; ');
    emit({ status: 'error', reason: `gh issue edit (remove label) failed for ${reason}`, cleared });
    return 1;
  }
  emit({ status: 'ok', cleared });
  return 0;
}

// True when the latest NEEDS YOU comment already carries this reason.
function alreadyCommented(comments, reason) {
  const mine = comments.filter((b) => String(b).replace(/\r/g, '').split('\n')[0] === MARKER);
  if (!mine.length) return false;
  const latest = String(mine[mine.length - 1]).replace(/\r/g, '');
  return norm(latest.slice(latest.indexOf('\n') + 1)) === norm(reason);
}

function main(argv, { gh, guard, stdout, stderr, env } = {}) {
  const out = stdout || process.stdout;
  const err = stderr || process.stderr;
  const o = parseArgs(argv || []);
  if (o.error) { err.write(o.error + '\n'); return 2; }
  const run = gh || defaultGh;
  const emit = (obj) => out.write(JSON.stringify(obj) + '\n');
  const fail = (reason) => { emit({ status: 'error', reason }); return 1; };
  const R = ['-R', o.repo];
  const n = String(o.issue);

  if (o.cmd === 'sweep') return sweep(run, o.repo, emit);

  if (o.cmd === 'clear') {
    const cur = readIssue(run, o);
    if (cur.error) return fail(cur.error);
    if (!cur.labels.includes(LABEL)) { emit({ status: 'ok', issue: o.issue, cleared: false }); return 0; }
    const r = run(['issue', 'edit', n, '--remove-label', LABEL, ...R]);
    if (r.status !== 0) return fail(`gh issue edit (remove label) failed: ${firstLine(r.stderr) || 'exit ' + r.status}`);
    emit({ status: 'ok', issue: o.issue, cleared: true });
    return 0;
  }

  const problem = secretProblem(o.reason, guard === undefined ? loadGuard() : guard);
  if (problem) return fail(problem);

  // Read first (no write), then the claim lock, then the first write: another session's
  // ticket sees no write at all, the repo label included. A session that takes the lock
  // after this check still gets the comment (the release then refuses the unassign and the
  // label, and answers held).
  const cur = readIssue(run, o);
  if (cur.error) return fail(cur.error);
  // keep-claim: a closed ticket gets no comment and no label.
  if (o.keepClaim && cur.state !== 'OPEN') { emit({ status: 'closed', issue: o.issue }); return 0; }

  const session = o.keepClaim ? null : claimLock.identity(env || process.env, o.session).id;
  const held = (l) => { emit({ status: 'held', issue: o.issue, lock: l.lock ?? null, holder: l.holder ?? null, since: l.since ?? null }); return 0; };
  if (!o.keepClaim) {
    const lock = claimLock.checkLock(run, o.repo, o.issue, session);
    if (lock.status === 'error') return fail(lock.reason);
    if (lock.status === 'held') return held(lock);
  }

  const ensure = run(['label', 'create', LABEL, '--color', LABEL_COLOR, '--description', LABEL_DESC, '--force', ...R]);
  if (ensure.status !== 0) return fail(`gh label create failed: ${firstLine(ensure.stderr) || 'exit ' + ensure.status}`);

  let commented = false;
  if (!alreadyCommented(cur.comments, o.reason)) {
    const c = run(['issue', 'comment', n, '--body', `${MARKER}\n\n${o.reason.trim()}`, ...R]);
    if (c.status !== 0) return fail(`gh issue comment failed: ${firstLine(c.stderr) || 'exit ' + c.status}`);
    commented = true;
  }

  if (!o.keepClaim) {
    const rel = claimLock.releaseLock(run, o.repo, o.issue, session);
    if (rel.status === 'error') return fail(`releasing the claim lock failed: ${rel.reason}`);
    if (rel.status === 'not-yours') return held(rel);
  }

  let unassigned = false;
  if (cur.assignees.length && !o.keepClaim) {
    const u = run(['issue', 'edit', n, '--remove-assignee', '@me', ...R]);
    if (u.status !== 0) return fail(`gh issue edit (unassign) failed: ${firstLine(u.stderr) || 'exit ' + u.status}`);
    unassigned = true;
  }

  let labelled = false;
  if (!cur.labels.includes(LABEL)) {
    const l = run(['issue', 'edit', n, '--add-label', LABEL, ...R]);
    if (l.status !== 0) return fail(`gh issue edit (add label) failed: ${firstLine(l.stderr) || 'exit ' + l.status}`);
    labelled = true;
  }
  emit({ status: 'ok', issue: o.issue, commented, unassigned, labelled });
  return 0;
}

module.exports = { main, defaultGh, parseArgs, alreadyCommented, loadGuard, secretProblem };

if (require.main === module) {
  process.exit(main(process.argv.slice(2), {}));
}
