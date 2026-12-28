#!/usr/bin/env node
'use strict';
// Codebase facet check for Resolve: which facets of the codebase map cite a file a
// ticket touched, and has each been patched or reasonably restamped.
//
//   check   --repo <dir> --ticket <n> --issue <codebase n> --floor <sha>
//           [--gh-repo <owner/name>] [--before <file>] [--comment-file <file>]
//   restamp --repo <dir> --ticket <n> --issue <codebase n> --facet <name> --stamp <sha>
//           --reason "<file>: <why>" [--reason ...] [--gh-repo <owner/name>]
//   select  --repo <dir> --issue <codebase n> [--file <path>]... [--text-file <file>]
//           [--gh-repo <owner/name>]       (read-only: the Plan step's by-file facet filter)
//
// Every successful `check` (and only `check`) is recorded in the gitignored
// .trailhead/facet-check.json of the main checkout, one entry per ticket: its commit set,
// the pending facet names and the time. hooks/trailhead-facet-guard.js reads it before
// `gh issue close`. A failed record adds a `warnings` entry and changes nothing else.
//
// The ticket's commits carry `Refs: #<n>` or, with --gh-repo, `Refs: <owner/name>#<n>`.
// Both count in every checkout: in another repo (a submodule) a bare `#<n>` could be an
// issue of that repo, but listing one commit too many is safer than missing the ticket's.
//
// Prints one JSON line. Exit 0 on success, 2 on a usage error, a fatal error or a
// refusal ({"error":...} / {"status":"error"|"refused",...}), 1 when the guarded write
// of `restamp` failed after the refusal checks passed. Self-contained: it ships with
// the other templates and reuses the audit walk's path helpers and the issue-body
// write guards, so no parsing or write logic is duplicated here.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { gitEnv } = require('./trailhead-git-env.js');
const { sanitizeToken, citedTokens, facetStatus, makeCtx } = require('./trailhead-audit-walk.js');
const { facetsOf, applyOp, guardedWrite, readIssue, defaultGh } = require('./trailhead-issue-body.js');
const { RUNTIME_DIR, prepareRuntimeFile } = require('./trailhead-runtime-dir.js');

const RECORD_FILE = 'facet-check.json';
const RECORD_KEEP = 20;

const SHA_RE = /^[0-9a-f]{7,40}$/;
const STAMP_LINE_RE = /^_as of [0-9a-f]{7,40}_$/;

// A fatal or refused run: `status` is the JSON status, always exit 2.
class Fail extends Error {
  constructor(message, status = 'error') { super(message); this.status = status; }
}

// --- git ----------------------------------------------------------------------------
function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8', env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024,
  });
}

function gitOk(repo, args) {
  try { git(repo, args); return true; } catch { return false; }
}

// The full commit sha of a hex rev, or null when it is unknown or ambiguous.
function resolveCommit(repo, rev) {
  if (!SHA_RE.test(String(rev))) return null;
  try {
    const full = git(repo, ['rev-parse', '--verify', '-q', `${rev}^{commit}`]).trim();
    return /^[0-9a-f]{40}$/.test(full) ? full : null;
  } catch {
    return null;
  }
}

// The trailer lines that name the ticket.
function trailersOf({ ticket, ghRepo }) {
  const bare = `Refs: #${ticket}`;
  return ghRepo ? [bare, `Refs: ${ghRepo}#${ticket}`] : [bare];
}

// Literal text inside a basic regexp (there `+ ? ( ) { } |` are plain characters).
const literal = (text) => text.replace(/[\\.*[\]^$]/g, '\\$&');

// Commits at HEAD carrying any of these trailer lines: exactly the Ticket diff command
// (anchored Refs trailer line, one --grep per form: git ORs them).
function commitsWith(repo, trailers) {
  // --no-show-signature (here and in touchedOf): log.showSignature=true would print signature checks on stdout, parsed as data.
  const out = git(repo, ['log', '--no-show-signature', '--reverse', '--basic-regexp', ...trailers.map((t) => `--grep=^${literal(t)}$`), '--format=%H', 'HEAD']);
  return out.split('\n').filter(Boolean);
}

// The ticket's commit set for one or more ticket repositories (bare trailer always).
function refsCommits(repo, ticket, ghRepos = []) {
  return commitsWith(repo, [`Refs: #${ticket}`, ...ghRepos.map((r) => `Refs: ${r}#${ticket}`)]);
}

// The ticket's commits. Throws when there are none.
function commitsOf(o, purpose) {
  const trailers = trailersOf(o);
  const commits = commitsWith(o.repo, trailers);
  if (!commits.length) throw new Fail(`no commit carries ${trailers.map((t) => `"${t}"`).join(' or ')}: nothing to ${purpose} against`);
  return commits;
}

// Union of the files each commit changed (a merge against its remerge): a rename lists
// both sides, a deletion its old path.
function touchedOf(repo, shas) {
  const all = new Set();
  for (const sha of shas) {
    const out = git(repo, ['show', '--no-show-signature', '--remerge-diff', '--format=', '--name-only', '-z', '--no-renames', sha]);
    for (const p of out.split('\0')) if (p) all.add(p);
  }
  return [...all].sort();
}

// --- facets ---------------------------------------------------------------------------
// A facet's cited paths: its `Cites:` line (sanitised), or, legacy, every backticked token.
function citedPaths(facet) {
  if (facet.cites === null) return citedTokens(facet.text);
  const out = [];
  for (const raw of facet.cites) {
    const t = sanitizeToken(raw);
    if (t !== null && !out.includes(t)) out.push(t);
  }
  return out;
}

// The touched files a facet cites (a cited directory counts its touched files).
function touchedCites(paths, touched) {
  const hit = new Set();
  for (const p of paths) {
    for (const f of touched) if (f === p || f.startsWith(p + '/')) hit.add(f);
  }
  return [...hit].sort();
}

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// Hash of a facet's text without its stamp line (and the one blank line after it), so a
// stamp-only move never changes it.
function textHash(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  while (lines.length && lines[0].trim() === '') lines.shift();
  if (lines.length && STAMP_LINE_RE.test(lines[0].trim())) lines.splice(0, lines.length > 1 && lines[1].trim() === '' ? 2 : 1);
  return sha256(lines.join('\n').trim());
}

function assertUniqueNames(facets) {
  const seen = new Set();
  for (const f of facets) {
    if (seen.has(f.name)) throw new Fail(`duplicate facet name "${f.name}": the section writes pick the first match, fix the codebase body first`);
    seen.add(f.name);
  }
}

// Per-facet facts against the ticket: flagged cites, coverage by the floor, text hash.
function describeFacets(ctx, facets) {
  const { repo, touched, floor } = ctx;
  return facets.map((f) => {
    const paths = citedPaths(f);
    const info = { name: f.name, stamp: f.sha, covered: false, cites: touchedCites(paths, touched), textHash: textHash(f.text), uncheckable: null };
    if (!f.sha) { info.uncheckable = 'unstamped'; return info; }
    const live = paths.filter((p) => touched.some((t) => t === p || t.startsWith(p + '/')) || gitOk(repo, ['cat-file', '-e', `HEAD:${p}`]));
    if (!live.length) info.uncheckable = 'no-paths';
    const stamp = resolveCommit(repo, f.sha);
    info.covered = stamp !== null && gitOk(repo, ['merge-base', '--is-ancestor', floor, stamp]);
    return info;
  });
}

// --- changed since the stamp -------------------------------------------------------------
const isAncestor = (repo, a, b) => gitOk(repo, ['merge-base', '--is-ancestor', a, b]);
const union = (...lists) => [...new Set(lists.flat())];
const baselineOf = (facets) => facets.map((f) => ({ name: f.name, stamp: f.sha, citedPaths: citedPaths(f), textHash: textHash(f.text) }));

function memo(ctx, key, compute) {
  if (!ctx.cache.has(key)) ctx.cache.set(key, compute());
  return ctx.cache.get(key);
}

// The files each commit of from..to changed (a merge against its remerge). No pathspec: it
// would prune side branches.
function rangeCommits(repo, from, to) {
  const out = git(repo, ['log', '--no-show-signature', '--remerge-diff', '--format=%x1e%H', '--name-only', '-z', '--no-renames', `${from}..${to}`]);
  return out.split('\x1e').slice(1).map((chunk) => {
    const [sha, ...files] = chunk.split('\0');
    // git puts a newline before the first file of a commit
    return { sha: sha.trim(), files: files.map((f) => f.replace(/^\n/, '')).filter(Boolean) };
  });
}

// The commit a facet's changes are read up to: the stamp it moved to, else the floor, or its
// own stamp when that already covers the floor.
function targetOf(ctx, stamp, liveStamp) {
  const from = stamp ? resolveCommit(ctx.repo, stamp) : null;
  const to = liveStamp ? resolveCommit(ctx.repo, liveStamp) : null;
  if (from && to && from !== to) return to;
  return from && isAncestor(ctx.repo, ctx.floor, from) ? from : ctx.floor;
}

// The cited files changed between `stamp` and `to`, or { problem } when the two cannot be
// compared. A patch owes the changes of commits outside the ticket; a restamp owes every
// change, the ticket's commits not yet in the old stamp included (they are not in the range
// when `to` is a fork point).
function changedSince(ctx, stamp, to, paths) {
  if (!stamp) return { problem: 'unstamped' };
  const from = resolveCommit(ctx.repo, stamp);
  if (!from) return { problem: 'unknown' };
  if (!isAncestor(ctx.repo, from, to)) return { problem: 'not-ancestor' };
  const range = memo(ctx, `${from}..${to}`, () => rangeCommits(ctx.repo, from, to));
  const unmerged = memo(ctx, `own ${from}`, () => touchedOf(ctx.repo, ctx.commits.filter((c) => !isAncestor(ctx.repo, c, from))));
  return {
    onPatch: touchedCites(paths, range.filter((c) => !ctx.commits.includes(c.sha)).flatMap((c) => c.files)),
    onRestamp: touchedCites(paths, [...range.flatMap((c) => c.files), ...unmerged]),
  };
}

// The files that will need a reason, per facet, and the old stamps that cannot be compared.
function forecast(ctx, baseline, facets, flagged) {
  const rows = baseline.map((base) => {
    const live = facets.find((f) => f.name === base.name);
    const paths = union(base.citedPaths, live ? citedPaths(live) : []);
    return { name: base.name, ...changedSince(ctx, base.stamp, targetOf(ctx, base.stamp, live && live.sha), paths) };
  });
  const flaggedNames = new Set(flagged);
  return {
    reasons: rows.filter((r) => !r.problem && (r.onPatch.length || r.onRestamp.length))
      .map(({ name, onPatch, onRestamp }) => ({ name, flagged: flaggedNames.has(name), onPatch, onRestamp })),
    uncompared: rows.filter((r) => r.problem).map(({ name, problem }) => ({ name, reason: problem })),
  };
}

const listOf = (entries) => entries.map((e) => `${e.name}: ${e.reason}`).join(', ');

function auditOf(uncheckable, uncompared) {
  const notes = [];
  if (uncheckable.length) notes.push(`${uncheckable.length} facet(s) cannot be checked against files (${listOf(uncheckable)}): run the trailhead audit verb to backfill them`);
  if (uncompared.length) notes.push(`${uncompared.length} facet(s) have an old stamp that cannot be compared (${listOf(uncompared)}): no reason is asked for their earlier changes`);
  return notes.length ? notes.join('. ') : null;
}

// --- reasons ------------------------------------------------------------------------------
// The known files `text` names at `at`, as "<file>: ".
const namedAt = (text, at, known) => known.filter((k) => text.startsWith(`${k}: `, at));

const repeated = (files) => files.find((f, i) => files.indexOf(f) !== i);

// Null, or why these { file, why } entries are not acceptable.
function entriesProblem(entries) {
  const empty = entries.find((e) => !e.why);
  if (empty) return `empty reason for ${empty.file}`;
  const twice = repeated(entries.map((e) => e.file));
  return twice ? `${twice} is given twice` : null;
}

// The text between a line's parentheses. An entry starts only where a known file is named, so
// any other punctuation belongs to the reason and a path with spaces parses.
function parseEntries(text, known) {
  const starts = [{ at: 0, files: namedAt(text, 0, known) }];
  if (!starts[0].files.length) return { problem: 'the first reason names no changed, touched or cited file of this facet' };
  for (let i = text.indexOf('; '); i >= 0; i = text.indexOf('; ', i + 1)) {
    const files = namedAt(text, i + 2, known);
    if (files.length) starts.push({ at: i + 2, files });
  }
  if (starts.some((s) => s.files.length > 1)) return { problem: 'two files match at one position' };
  const entries = starts.map(({ at, files: [file] }, n) => {
    const end = n + 1 < starts.length ? starts[n + 1].at - 2 : text.length;
    return { file, why: text.slice(at + file.length + 2, end).trim() };
  });
  const problem = entriesProblem(entries);
  return problem ? { problem } : { entries };
}

const formatEntries = (entries) => entries.map((e) => `${e.file}: ${e.why}`).join('; ');

// The `--reason` values as entries, each naming one known file.
function entriesOf(reasons, known) {
  const entries = [];
  for (const raw of reasons.map((r) => r.trim())) {
    const files = namedAt(raw, 0, known);
    if (files.length > 1) return { problem: `two files match "${raw}"` };
    if (!files.length) return { problem: `${raw.split(': ')[0]} is not a changed or touched file that this facet cites` };
    entries.push({ file: files[0], why: raw.slice(files[0].length + 2).trim() });
  }
  const problem = entriesProblem(entries);
  return problem ? { problem } : { entries };
}

// The `restamped` line of these reasons, or { problem }: one reason on a changed or touched
// file at least, one for every changed file, and a line that reads back as given.
function restampLine(name, reasons, { paths, changed, touched }) {
  const known = union(paths, changed, touched);
  const { entries, problem } = entriesOf(reasons, known);
  if (problem) return { problem };
  const given = entries.map((e) => e.file);
  if (![...changed, ...touched].some((f) => given.includes(f))) return { problem: `no reason names a changed or touched file that facet "${name}" cites` };
  const missing = changed.filter((f) => !given.includes(f));
  if (missing.length) return { problem: `no reason for ${missing.join(', ')}: give one --reason each` };
  const text = formatEntries(entries);
  const back = parseEntries(text, known);
  if (back.problem || JSON.stringify(back.entries) !== JSON.stringify(entries)) {
    return { problem: 'the line would not read back as given (a reason holds "; <file>: "): reword it' };
  }
  return { line: `Codebase: ${name} restamped, no change (${text})` };
}

// --- comment lines ----------------------------------------------------------------------
// The single `Codebase:` line of a facet in the comment, as { kind } or { problem }.
function lineFor(lines, name, allowedFiles) {
  const prefix = `Codebase: ${name} `;
  const mine = lines.filter((l) => l === `${prefix}patched` || l.startsWith(`${prefix}restamped`));
  if (mine.length === 0) return { problem: 'no `Codebase:` line' };
  if (mine.length > 1) return { problem: 'more than one `Codebase:` line' };
  if (mine[0] === `${prefix}patched`) return { kind: 'patched' };
  const m = /^restamped, no change \(([^:]+): (.*)\)$/.exec(mine[0].slice(prefix.length));
  if (!m || m[2].trim() === '') return { problem: 'malformed restamped line, expected `restamped, no change (<file>: <why>)` with a reason' };
  if (!allowedFiles.includes(m[1].trim())) return { problem: `restamped file ${m[1].trim()} is not a touched file this facet cites` };
  return { kind: 'restamped' };
}

// The disposition a change proves, or null when there is no snapshot to compare with.
function requiredKind(live, before, hasBefore) {
  if (!hasBefore) return null;
  if (!live || !before) return 'patched';
  return live.textHash !== before.textHash ? 'patched' : 'restamped';
}

function judge(name, live, before, commentLines, hasBefore) {
  const problems = [];
  const lineProblems = [];
  if (live && !live.covered) problems.push('stamp does not cover the floor');
  const required = requiredKind(live, before, hasBefore);
  if (commentLines) {
    const r = lineFor(commentLines, name, live ? live.cites : []);
    const bad = r.problem || (required && r.kind !== required ? `needs a ${required} line for this change, got ${r.kind}` : null);
    if (bad) { problems.push(bad); lineProblems.push({ facet: name, problem: bad }); }
  }
  return { problems, lineProblems };
}

// --- check -------------------------------------------------------------------------------
// The baseline of an earlier check. It depends neither on the floor nor on the commits, so it
// stays valid when they change: refusing it would make a new first check save the patched
// stamps as the old ones.
function readSnapshot(file, ticket, issue) {
  let snap;
  try { snap = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Fail(`cannot read --before ${file}: ${e.message}`); }
  if (!snap || snap.status !== 'ok') throw new Fail(`--before ${file} is not a check result`);
  if (snap.ticket !== ticket || snap.issue !== issue) throw new Fail('--before was taken for another ticket or codebase issue: run check again');
  const valid = (b) => isObject(b) && typeof b.name === 'string' && Array.isArray(b.citedPaths);
  if (!Array.isArray(snap.baseline) || !snap.baseline.every(valid)) throw new Fail(`--before ${file} has no baseline (an older script wrote it): run check again`);
  return snap.baseline;
}

// The baseline facets that cited a touched file then.
const flaggedBefore = (ctx, baseline) => baseline.filter((b) => b.stamp && touchedCites(b.citedPaths, ctx.touched).length);

function readLines(file) {
  try { return fs.readFileSync(file, 'utf8').split('\n').map((l) => l.replace(/\r$/, '').trimEnd()); } catch (e) { throw new Fail(`cannot read --comment-file ${file}: ${e.message}`); }
}

function context(o) {
  const floor = resolveCommit(o.repo, o.floor);
  if (!floor) throw new Fail(`--floor ${o.floor} is not a known commit sha`);
  const commits = commitsOf(o, 'check');
  return { repo: o.repo, floor, commits, touched: touchedOf(o.repo, commits), cache: new Map() };
}

function check(o, io) {
  const ctx = context(o);
  const read = readIssue(o.issue, { gh: io.gh, repo: o.ghRepo });
  if (read.error) throw new Fail(read.error);
  const facets = facetsOf(read.body);
  assertUniqueNames(facets);
  const infos = describeFacets(ctx, facets);
  const flagged = infos.filter((i) => !i.uncheckable && i.cites.length);
  const uncheckable = infos.filter((i) => i.uncheckable).map((i) => ({ name: i.name, reason: i.uncheckable }));
  const before = o.before ? readSnapshot(o.before, o.ticket, o.issue) : null;
  const commentLines = o.commentFile ? readLines(o.commentFile) : null;
  const liveBy = new Map(infos.map((i) => [i.name, i]));
  const beforeBy = new Map((before || []).map((b) => [b.name, b]));
  const judged = union(flaggedBefore(ctx, before || []).map((b) => b.name), flagged.map((f) => f.name));
  const pending = [];
  const lineProblems = [];
  for (const name of judged) {
    const j = judge(name, liveBy.get(name) || null, beforeBy.get(name) || null, commentLines, before !== null);
    if (j.problems.length) pending.push({ name, problems: j.problems });
    lineProblems.push(...j.lineProblems);
  }
  const baseline = before || baselineOf(facets);
  const { reasons, uncompared } = forecast(ctx, baseline, facets, judged);
  return {
    status: 'ok', ticket: o.ticket, issue: o.issue, floor: ctx.floor, commits: ctx.commits, touched: ctx.touched,
    flagged: flagged.map(({ name, stamp, covered, cites, textHash: h }) => ({ name, stamp, covered, cites, textHash: h })),
    baseline, reasons, uncheckable, uncompared, pending, lineProblems, audit: auditOf(uncheckable, uncompared), bodyHash: sha256(read.body),
  };
}

// --- record ------------------------------------------------------------------------------
// The main checkout of `repo`: a linked worktree shares its git common dir.
function mainCheckout(repo) {
  const common = git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  if (path.basename(common) === '.git') return path.dirname(common);
  return git(repo, ['rev-parse', '--show-toplevel']).trim();
}

const recordPath = (repo) => path.join(mainCheckout(repo), RUNTIME_DIR, RECORD_FILE);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// The records keyed by ticket number; a missing or corrupt file is empty.
function readRecords(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isObject(data) ? data : {};
  } catch {
    return {};
  }
}

// Atomic write of this run's entry plus the latest others. Null, or the warning text.
function recordCheck(o, result) {
  let tmp = null;
  try {
    const file = recordPath(o.repo);
    prepareRuntimeFile(file);
    const key = String(o.ticket);
    const entry = { commits: result.commits, pending: result.pending.map((p) => p.name), checkedAt: new Date().toISOString() };
    const time = (v) => String((v && v.checkedAt) || '');
    const others = Object.entries(readRecords(file))
      .filter(([k]) => k !== key)
      .sort(([, a], [, b]) => time(b).localeCompare(time(a)))
      .slice(0, RECORD_KEEP - 1);
    tmp = `${file}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries([[key, entry], ...others]), null, 2) + '\n');
    fs.renameSync(tmp, file);
    return null;
  } catch (err) {
    if (tmp) { try { fs.unlinkSync(tmp); } catch { /* best-effort cleanup */ } }
    return `could not record this check in ${RUNTIME_DIR}/${RECORD_FILE}: ${(err && err.message) || err}`;
  }
}

// --- restamp -----------------------------------------------------------------------------
// The syntax of a `--reason`, checked before anything is read. Which file it names is judged
// against the live facet.
function assertReason(reason) {
  const i = reason.indexOf(': ');
  if (i < 0 || !reason.slice(0, i).trim() || !reason.slice(i + 2).trim()) throw new Fail('--reason must be "<file>: <why>" with a non-empty why', 'refused');
  if (/[\r\n]/.test(reason)) throw new Fail('a --reason cannot contain a line break', 'refused');
}

// Validated on the live body inside the write's compute step; a refusal there is
// recorded in `state` (nothing is written) and reported as a refusal, exit 2.
function restampCompute(o, ctx, state) {
  return (body) => {
    state.refusal = null;
    const refuse = (msg) => { state.refusal = msg; return { error: msg }; };
    const matches = facetsOf(body).filter((f) => f.name === o.facet);
    if (matches.length === 0) return refuse(`no facet named "${o.facet}"`);
    if (matches.length > 1) return refuse(`duplicate facet name "${o.facet}"`);
    const [f] = matches;
    const paths = citedPaths(f);
    // an old stamp that cannot be compared asks for no file: only the touched ones remain
    const { onRestamp = [] } = changedSince(ctx, f.sha, resolveCommit(o.repo, o.stamp), paths);
    const built = restampLine(f.name, o.reasons, { paths, changed: onRestamp, touched: touchedCites(paths, ctx.touched) });
    if (built.problem) return refuse(built.problem);
    state.line = built.line;
    const text = f.text.replace(/^(?:[ \t]*\n)+/, '');
    const r = applyOp(body, { kind: 'replace', section: f.name, text, stamp: o.stamp });
    return r.error ? refuse(r.error) : r.body;
  };
}

function restamp(o, io) {
  if (!o.reasons.length) throw new Fail('--reason must be "<file>: <why>" with a non-empty why', 'refused');
  o.reasons.forEach(assertReason);
  if (!SHA_RE.test(String(o.stamp)) || !resolveCommit(o.repo, o.stamp)) throw new Fail(`--stamp ${o.stamp} is not a known commit sha`, 'refused');
  const commits = commitsOf(o, 'restamp');
  const ctx = { repo: o.repo, commits, touched: touchedOf(o.repo, commits), cache: new Map() };
  const state = { refusal: null, line: null };
  const g = guardedWrite(o.issue, restampCompute(o, ctx, state), {
    gh: io.gh, repo: o.ghRepo, guard: io.guard, scanText: ' ', tmpdir: io.tmpdir, firstEditDelta2: io.firstEditDelta2,
  });
  if (state.refusal) throw new Fail(state.refusal, 'refused');
  if (!g.ok) return { code: 1, result: { status: 'error', error: g.reason } };
  return { code: 0, result: { status: 'restamped', line: state.line } };
}

// --- select ------------------------------------------------------------------------------
// Candidate files of a Plan: each --file path whole (a comma is never split), plus the
// backticked path tokens of the text file; both sanitised like a facet's cites.
function candidatesOf(o) {
  const out = [];
  const add = (t) => { if (t !== null && !out.includes(t)) out.push(t); };
  for (const raw of o.files) add(sanitizeToken(raw));
  if (o.textFile) {
    let text;
    try { text = fs.readFileSync(o.textFile, 'utf8'); } catch (e) { throw new Fail(`cannot read --text-file ${o.textFile}: ${e.message}`); }
    for (const t of citedTokens(text)) add(t);
  }
  return out.sort();
}

// Read-only: the facets citing a candidate, each with its freshness against HEAD.
function select(o, io) {
  const read = readIssue(o.issue, { gh: io.gh, repo: o.ghRepo });
  if (read.error) throw new Fail(read.error);
  const facets = facetsOf(read.body);
  assertUniqueNames(facets);
  const candidates = candidatesOf(o);
  const head = git(o.repo, ['rev-parse', 'HEAD']).trim();
  const ctx = makeCtx(o.repo);
  const selected = [];
  for (const f of facets) {
    const cites = touchedCites(citedPaths(f), candidates);
    if (!cites.length) continue;
    const st = facetStatus(ctx, f, head);
    selected.push({ name: f.name, stamp: f.sha, status: st.status, cites, changed: st.changed, text: f.text });
  }
  const warnings = selected.filter((s) => s.status === 'stale').map((s) => `${s.name} stale since ${s.stamp}: ${s.changed.join(', ')}`);
  const unchecked = selected.filter((s) => s.status === 'unstamped' || s.status === 'unresolved');
  const audit = unchecked.length
    ? `${unchecked.length} selected facet(s) cannot be checked for freshness (${unchecked.map((u) => `${u.name}: ${u.status}`).join(', ')}): run the trailhead audit verb to backfill them`
    : null;
  return { status: 'ok', head, candidates, selected, warnings, audit };
}

// --- CLI -----------------------------------------------------------------------------------
const FLAGS = {
  check: { '--repo': 'repo', '--ticket': 'ticket', '--issue': 'issue', '--gh-repo': 'ghRepo', '--floor': 'floor', '--before': 'before', '--comment-file': 'commentFile' },
  select: { '--repo': 'repo', '--issue': 'issue', '--gh-repo': 'ghRepo', '--file': 'files', '--text-file': 'textFile' },
  restamp: { '--repo': 'repo', '--ticket': 'ticket', '--issue': 'issue', '--gh-repo': 'ghRepo', '--facet': 'facet', '--stamp': 'stamp', '--reason': 'reasons' },
};
const REQUIRED = { check: ['ticket', 'issue', 'floor'], restamp: ['ticket', 'issue', 'facet', 'stamp'], select: ['issue'] };
const REPEATABLE = new Set(['files', 'reasons']);

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!FLAGS[command]) throw new Fail('usage: trailhead-facet-touch.js <check|restamp|select> --repo <dir> --ticket <n> --issue <n> ...');
  const o = { command, repo: '.', files: [], reasons: [] };
  for (let i = 0; i < rest.length; i++) {
    const key = FLAGS[command][rest[i]];
    if (!key) throw new Fail(`usage: unknown argument: ${rest[i]}`);
    if (i + 1 >= rest.length) throw new Fail(`usage: ${rest[i]} requires a value`);
    if (REPEATABLE.has(key)) o[key].push(rest[++i]);
    else o[key] = rest[++i];
  }
  for (const k of REQUIRED[command]) if (o[k] === undefined) throw new Fail(`usage: ${command} needs --${k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}`);
  if (o.ghRepo !== undefined && !/^[^/\s]+\/[^/\s]+$/.test(o.ghRepo)) throw new Fail(`usage: --gh-repo must be owner/name, got: ${o.ghRepo}`);
  for (const k of ['ticket', 'issue']) {
    if (o[k] === undefined) continue;
    if (!/^\d+$/.test(o[k])) throw new Fail(`usage: --${k} must be a number, got: ${o[k]}`);
    o[k] = Number(o[k]);
  }
  return o;
}

function main(argv, { gh, stdout, guard, tmpdir, firstEditDelta2, cwd } = {}) {
  const out = stdout || process.stdout;
  const emit = (obj) => out.write(JSON.stringify(obj) + '\n');
  try {
    const o = parseArgs(argv || []);
    o.repo = path.resolve(cwd || process.cwd(), o.repo);
    const io = { gh: gh || defaultGh, guard, tmpdir, firstEditDelta2 };
    if (o.command === 'check') {
      const result = check(o, io);
      const warning = recordCheck(o, result);
      emit(warning ? { ...result, warnings: [warning] } : result);
      return 0;
    }
    if (o.command === 'select') { emit(select(o, io)); return 0; }
    const r = restamp(o, io);
    emit(r.result);
    return r.code;
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    emit(err instanceof Fail && err.status !== 'error' ? { status: err.status, error: msg } : { status: 'error', error: msg });
    return 2;
  }
}

module.exports = { main, parseArgs, textHash, touchedCites, citedPaths, refsCommits, recordPath, readRecords };

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2), { cwd: process.cwd(), stdout: process.stdout });
}
