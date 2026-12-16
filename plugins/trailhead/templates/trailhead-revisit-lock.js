#!/usr/bin/env node
'use strict';
// trailhead revisit lock helper (self-contained, ships in templates/ so it reaches every
// install channel). Two sessions revisiting the same closed decision must not both write
// a `Revisits:` line unseen: this lists the tickets that already revisit a decision and
// (in later subcommands) locks the decision through a git ref. #439.
//
// CLI:
//   node trailhead-revisit-lock.js check --decision <n> --repo <owner/name>
//
// check lists every issue (open and closed, pull requests dropped) and keeps the ones
// with a line starting `Revisits:` that points at the decision. It writes nothing.
//
// Prints exactly one JSON line on stdout:
//   ok:    {"status":"none"|"single"|"duplicate"|"duplicate-closed","decision":n,
//           "successors":[{"number","url","state","resolved","needsYou"}],"keep":n|null}
//   error: {"status":"error","reason":"..."}  (never read it as "no duplicate")
// Exit 0 on an answered status, 1 on an error, 2 on a usage error (stderr).

const { spawnSync } = require('child_process');
const { gitEnv } = require('./trailhead-git-env.js');

const NEEDS_YOU_LABEL = 'trailhead:needs-you';
const DROPPED_LABELS = ['trailhead:superseded', 'trailhead:out-of-scope'];
const URL_RE = /https:\/\/github\.com\/([^/\s)]+)\/([^/\s)]+)\/issues\/(\d+)(?![\w])/gi;

function defaultGh(args) {
  const r = spawnSync('gh', args, { encoding: 'utf8', env: gitEnv(), maxBuffer: 256 * 1024 * 1024 });
  return { status: r.status === null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || (r.error ? String(r.error.message) : '') };
}

const firstLine = (s) => String(s || '').split('\n').find((l) => l.trim()) || '';
const byNumber = (a, b) => a.number - b.number;

// --- args ---------------------------------------------------------------------

const POSITIVE_INT = /^[1-9]\d*$/;

function parseArgs(argv) {
  const cmd = argv[0];
  if (cmd !== 'check') return { error: `usage: expected check, got: ${cmd === undefined ? '(nothing)' : cmd}` };
  const allowed = ['--decision', '--repo'];
  const o = { cmd, decision: null, repo: null };
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i];
    if (!allowed.includes(flag)) return { error: `usage: unknown argument: ${flag}` };
    i++;
    if (i >= argv.length) return { error: `usage: ${flag} requires a value` };
    const v = argv[i];
    if (flag === '--repo') {
      if (!/^[^/\s]+\/[^/\s]+$/.test(v)) return { error: `usage: --repo must be owner/name, got: ${v}` };
      o.repo = v;
    } else {
      if (!POSITIVE_INT.test(v)) return { error: `usage: --decision must be a positive integer, got: ${v}` };
      o.decision = Number(v);
    }
  }
  if (!o.repo) return { error: `usage: ${cmd} requires --repo` };
  if (!o.decision) return { error: `usage: ${cmd} requires --decision` };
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

const labelNames = (issue) => (Array.isArray(issue.labels) ? issue.labels : []).map((l) => (typeof l === 'string' ? l : l && l.name)).filter(Boolean);

// A successor counts while it is open, or closed as completed: closed as duplicate or
// not_planned is dropped. The labels are checked too, since a superseded ticket can
// still read `completed`.
function isValidSuccessor(issue) {
  if (labelNames(issue).some((l) => DROPPED_LABELS.includes(l))) return false;
  if (String(issue.state).toLowerCase() === 'open') return true;
  const reason = issue.state_reason;
  return reason === null || reason === undefined || reason === 'completed';
}

function toSuccessor(issue, repo) {
  const open = String(issue.state).toLowerCase() === 'open';
  return {
    number: issue.number,
    url: issue.html_url || `https://github.com/${repo}/issues/${issue.number}`,
    state: open ? 'open' : 'closed',
    resolved: !open,
    needsYou: labelNames(issue).includes(NEEDS_YOU_LABEL),
  };
}

// The valid successors of `decision`, lowest number first, leaving out the numbers in
// `except` (a ticket being dropped).
function successorsOf(issues, decision, repo, except = []) {
  return issues
    .filter((i) => !i.pull_request && !except.includes(i.number) && pointsAt(i.body, decision, repo) && isValidSuccessor(i))
    .map((i) => toSuccessor(i, repo))
    .sort(byNumber);
}

// --- listing ------------------------------------------------------------------

// { issues:[...] } or { error }. `--slurp` wraps every page in one outer array.
function listIssues(run, repo) {
  const r = run(['api', '--paginate', '--slurp', `repos/${repo}/issues?state=all&sort=created&direction=asc&per_page=100`]);
  if (r.status !== 0) return { error: `gh api issues listing failed: ${firstLine(r.stderr) || 'exit ' + r.status}` };
  let j;
  try { j = JSON.parse(r.stdout); } catch { return { error: 'issues listing returned unparseable JSON' }; }
  if (!Array.isArray(j)) return { error: 'issues listing returned unexpected JSON' };
  const issues = j.flat().filter((i) => i && typeof i === 'object');
  if (issues.some((i) => !Number.isInteger(i.number))) return { error: 'issues listing returned unexpected JSON' };
  return { issues };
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
  emit({ status: verdict(successors), decision: o.decision, successors, keep: successors.length ? successors[0].number : null });
  return 0;
}

function main(argv, { gh, stdout, stderr } = {}) {
  const out = stdout || process.stdout;
  const err = stderr || process.stderr;
  const o = parseArgs(argv || []);
  if (o.error) { err.write(o.error + '\n'); return 2; }
  const run = gh || defaultGh;
  const emit = (obj) => out.write(JSON.stringify(obj) + '\n');
  return check(run, o, emit);
}

module.exports = { main, parseArgs, pointsAt, isValidSuccessor, successorsOf, listIssues };

if (require.main === module) {
  process.exit(main(process.argv.slice(2), {}));
}
