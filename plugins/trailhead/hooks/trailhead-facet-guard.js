#!/usr/bin/env node
// trailhead-facet-guard.js: PreToolUse(Bash) hook.
// A `build` or `bug` ticket is closed only after its codebase facet check ran (#459): the
// rule is prose in ticket-engines.md (the spec, and the only path on a host without hooks),
// and this guard is its backstop. `trailhead-facet-touch.js check` records each run in
// .trailhead/facet-check.json of the main checkout; on `gh issue close <n>` the guard reads it.
//   - Ticket: a literal number or issue URL; a variable argument means the ticket of
//     .trailhead/session-ticket, else allow.
//   - Allowed with no lookup: `--reason "not planned"` or duplicate, a literal -R or URL
//     repo that is not a remote of this checkout, no commit at HEAD carrying the ticket's
//     `Refs:` trailer, no trailhead-facet-touch.js installed; a record that covers every
//     such commit and has no pending facet, or has pending ones while the same command
//     runs `trailhead-facet-touch.js check --comment-file` before the close (the usual
//     final check; its result is not seen, `check` exits 0 with facets pending). A plain
//     check judges no line, so it clears nothing.
//   - Otherwise one lookup of the ticket labels and URL and the open `trailhead:codebase`
//     issue: block only a `build` / `bug` ticket not superseded or out of scope, in a repo
//     with one. A failed lookup is an advisory, never a block.
//   - The URL names the ticket's repository (with no -R, gh may default to a remote other
//     than origin): commits and record are then judged for that one alone, because
//     `check --gh-repo` records only the bare trailers and its own.
// Not covered (the written Resolve step is the only protection there):
//   - the working directory is a submodule or another code repo and the close names with
//     -R a tickets repo that is not a remote there;
//   - a superproject that has no bump commit for the ticket yet;
//   - an unmerged ticket branch closed from the main checkout;
//   - `cd <worktree> && gh issue close <n>`: judged against the session's directory;
//   - commits whose qualified trailer names the tickets repo differently from the issue's
//     current URL (its name before a rename, a second spelling, or a repo chosen by a
//     variable -R or GH_REPO): not counted.
// Blocks with exit 2 + {"decision":"block",...}; allows everything else. No config key.
// Crash-safe: any internal error -> allow. Self-contained except for sibling modules and
// the installed template. Pure functions are exported for tests and trailhead-bash-guards.js.

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { basename, splitStatements, substitutionBodies } = require('./lib/shell-scan.js');
const { dequote } = require('./lib/gh-subcommand.js');
const { gitEnv } = require('./lib/trailhead-git-env.js');
const { normalise, readMarker } = require('./trailhead-outward-guard.js');
const { gitTop } = require('./trailhead-test-guard.js');

const SCRIPT = 'trailhead-facet-touch.js';
const MARKER = path.join('.trailhead', 'session-ticket');
const LOOKUP_TIMEOUT_MS = 8000;
const MAX_DEPTH = 4;
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
const TICKET_LABELS = ['trailhead:build', 'trailhead:bug'];
const DROPPED_LABELS = ['trailhead:superseded', 'trailhead:out-of-scope'];
const DROP_REASONS = ['not planned', 'duplicate'];
// The value-taking flags of `gh issue close`.
const CLOSE_FLAGS = {
  '-R': 'repo', '--repo': 'repo', '-r': 'reason', '--reason': 'reason',
  '-c': 'comment', '--comment': 'comment', '--duplicate-of': 'duplicateOf',
};

const isVariable = (word) => /[$`]/.test(word);

// --- the command line ------------------------------------------------------

// Flags and positionals of gh words: `-x v`, `--x v`, `--x=v`, `-xv`.
function ghArgs(words) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w.startsWith('-') || w === '-') { positionals.push(w); continue; }
    if (w === '--help' || w === '-h') { flags.help = true; continue; }
    const eq = w.indexOf('=');
    const glued = !w.startsWith('--') && w.length > 2;
    const flag = glued ? w.slice(0, 2) : eq > 0 ? w.slice(0, eq) : w;
    const key = CLOSE_FLAGS[flag];
    if (!key) continue;
    const value = glued ? w.slice(2).replace(/^=/, '') : eq > 0 ? w.slice(eq + 1) : words[++i];
    flags[key] = dequote(value || '');
  }
  return { flags, positionals };
}

// The close a statement runs ({ target, flags }), or null.
function closeOf(words) {
  if (basename(words[0] || '') !== 'gh') return null;
  const { flags, positionals } = ghArgs(words.slice(1));
  const [sub, verb, target] = positionals;
  if (sub !== 'issue' || verb !== 'close' || target === undefined || flags.help) return null;
  return { target, flags };
}

function isCheck(words) {
  if (!/^node(js)?$/.test(basename(words[0] || ''))) return false;
  const at = words.findIndex((w, i) => i > 0 && !w.startsWith('-'));
  return at > 0 && basename(words[at]) === SCRIPT && words[at + 1] === 'check' && words.includes('--comment-file');
}

// Closes of a command line in run order, each with whether a check of the comment ran before it.
function closesOf(cmd) {
  const closes = [];
  let checked = false;
  const walk = (text, depth) => {
    for (const stmt of splitStatements(String(text))) {
      // $(...) and `...` bodies run first
      if (depth < MAX_DEPTH) for (const body of substitutionBodies(stmt)) walk(body, depth + 1);
      const words = normalise(stmt);
      if (isCheck(words)) checked = true;
      const close = closeOf(words);
      if (close) closes.push({ ...close, checked });
      if (depth < MAX_DEPTH && SHELLS.has(basename(words[0] || ''))) {
        const c = words.findIndex((w, i) => i > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(w));
        if (c > 0 && words[c + 1] !== undefined) walk(words[c + 1], depth + 1);
      }
    }
  };
  walk(cmd, 0);
  return closes;
}

// --- the checkout ----------------------------------------------------------

// `owner/name` of a remote URL or a -R value (`[HOST/]owner/name`), or null.
function slugOf(text) {
  const m = /([^/:\s]+)\/([^/:\s]+?)(?:\.git)?\/?$/.exec(String(text));
  return m ? `${m[1]}/${m[2]}` : null;
}

// The `owner/name` of every remote, origin first. [] when there is none.
function remoteSlugs(top) {
  const r = spawnSync('git', ['-C', top, 'config', '--get-regexp', '^remote\\..*\\.url$'], { encoding: 'utf8', env: gitEnv() });
  if (r.status !== 0 && r.status !== 1) throw new Error('git config failed');
  const lines = String(r.stdout || '').split('\n').filter(Boolean)
    .sort((a, b) => Number(b.startsWith('remote.origin.')) - Number(a.startsWith('remote.origin.')));
  return [...new Set(lines.map((l) => slugOf(l.slice(l.indexOf(' ') + 1))).filter(Boolean))];
}

// The installed facet script (plugin and Codex layout, or npm Claude), or null.
function findScript(hooksDir = __dirname) {
  const candidates = [['..', 'templates'], ['..', 'trailhead', 'templates']];
  return candidates.map((c) => path.join(hooksDir, ...c, SCRIPT)).find((f) => fs.existsSync(f)) || null;
}

// --- tracker ---------------------------------------------------------------

function ghJson(args, cwd) {
  const r = spawnSync('gh', args, { cwd, timeout: LOOKUP_TIMEOUT_MS, encoding: 'utf8' });
  if (r.error) {
    if (r.error.code === 'ENOENT') return { error: 'gh not found' };
    return { error: r.error.code === 'ETIMEDOUT' ? 'timed out' : r.error.message };
  }
  if (r.status !== 0) return { error: String(r.stderr || '').split('\n').find((l) => l.trim()) || `gh exited with ${r.status}` };
  try {
    return { data: JSON.parse(r.stdout) };
  } catch {
    return { error: 'gh returned unparsable output' };
  }
}

const labelNames = (labels) => (Array.isArray(labels) ? labels : []).map((l) => (typeof l === 'string' ? l : l && l.name));

// A ticket whose close needs the facet check.
const isGated = (labels) => TICKET_LABELS.some((l) => labels.includes(l)) && !DROPPED_LABELS.some((l) => labels.includes(l));

// The default lookup: { labels, url, codebase } or { error }.
function ghLookup(n, repo, cwd) {
  const at = repo ? ['-R', repo] : [];
  const view = ghJson(['issue', 'view', String(n), '--json', 'labels,url', ...at], cwd);
  if (view.error) return view;
  const labels = labelNames(view.data && view.data.labels);
  const url = view.data && view.data.url;
  if (!isGated(labels)) return { labels, url, codebase: null };
  const list = ghJson(['issue', 'list', '--label', 'trailhead:codebase', '--state', 'open', '--json', 'number', ...at], cwd);
  if (list.error) return list;
  if (!Array.isArray(list.data)) return { error: 'gh returned no issue list' };
  return { labels, url, codebase: list.data.length ? list.data[0].number : null };
}

// --- verdict ---------------------------------------------------------------

const quoted = (word) => (/^[\w./:@+-]+$/.test(word) ? word : `"${word.replace(/(["\\$`])/g, '\\$1')}"`);

// What the record says about the ticket's commits: null (clear to close) or the finding.
function finding(record, commits, checked) {
  if (!record || !Array.isArray(record.commits) || !Array.isArray(record.pending)) {
    return { code: 'FACET_CHECK_MISSING', why: 'the codebase facet check never ran for it' };
  }
  const missing = commits.filter((c) => !record.commits.includes(c));
  if (missing.length) {
    const shas = missing.map((c) => c.slice(0, 7)).join(', ');
    return { code: 'FACET_CHECK_STALE', why: `its last codebase facet check is older than its latest commits (${shas})` };
  }
  if (!record.pending.length || checked) return null;
  return { code: 'FACET_CHECK_PENDING', why: `its last codebase facet check left facets pending: ${record.pending.join(', ')}` };
}

function advisory(n, why, error) {
  const text = `trailhead facet-guard: could not look up #${n} (${error}), so the close is not held, but ${why}. ` +
    'If it is a build or bug ticket, run the codebase facet check of its Resolve step.';
  return {
    kind: 'advise',
    stderr: `${text}\n`,
    payload: { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: text } },
  };
}

// The number and repo of an issue URL, or null.
function issueUrl(text) {
  const m = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/issues\/(\d+)/.exec(String(text));
  return m ? { n: Number(m[2]), repo: m[1] } : null;
}

// The one spelling of the ticket's repository to judge and print, or null without an issue
// URL. `git log --grep` is case-sensitive: among the spellings of the URL's repository, the
// one whose trailers add commits wins, else the URL's. A literal repo that differs by more
// than case (a renamed repository) is kept as written.
function ticketRepo(url, named, remotes, commitsFor) {
  const found = issueUrl(url);
  if (!found) return null;
  const same = (r) => r.toLowerCase() === found.repo.toLowerCase();
  if (named && !same(named)) return named;
  const spellings = [found.repo, named, ...remotes].filter((r) => r && same(r));
  return spellings.reduce((best, r) => (commitsFor(r).length > commitsFor(best).length ? r : best));
}

// The ticket number and URL repo of a close target, or null.
function ticketOf(target, top) {
  const url = issueUrl(target);
  if (url) return url;
  const num = /^#?(\d+)$/.exec(target);
  if (num) return { n: Number(num[1]), repo: null };
  if (!isVariable(target)) return null;
  const marker = readMarker(path.join(top, MARKER), (f) => fs.readFileSync(f, 'utf8'));
  return marker.malformed ? null : { n: marker.n, repo: null };
}

function blockVerdict({ found, n, script, top, issue, floor, slug }) {
  const command = `node ${quoted(script)} check --repo ${quoted(top)} --ticket ${n} --issue ${issue}` +
    ` --floor ${floor}${slug ? ` --gh-repo ${slug}` : ''}`;
  const clearing = found.code === 'FACET_CHECK_PENDING'
    ? "A plain check no longer clears it: add --comment-file <resolution comment>, and --before <first check's JSON> when you have it.\n"
    : '';
  const reason =
    `trailhead facet-guard: closing #${n} is held: ${found.why}.\n` +
    `Run: ${command}\n` +
    clearing +
    '(--floor is the stamp floor of the Resolve step: the trunk tip after integration, or the fork point for an unmerged PR.)\n' +
    'The record is read from this checkout: a check run in a clone does not count, run it here after integration. ' +
    'A submodule\'s files need their own check with --repo <submodule>; this one does not replace it, and facets citing superproject paths are judged by hand.\n' +
    'Patch or restamp every flagged facet, with its `Codebase:` line in the resolution comment, then close. ' +
    'A superseded or out-of-scope ticket must get its label first, in a separate command.';
  return { kind: 'block', payload: { decision: 'block', code: found.code, reason } };
}

function closeVerdict(close, o) {
  const { flags } = close;
  if (flags.duplicateOf !== undefined || DROP_REASONS.includes(String(flags.reason).toLowerCase())) return null;
  const top = gitTop(o.cwd);
  const ticket = top && ticketOf(close.target, top);
  if (!ticket) return null;
  // A variable -R cannot be judged here: it is neither a reason to allow nor passed on.
  const named = flags.repo && !isVariable(flags.repo) ? slugOf(flags.repo) : ticket.repo;
  const remotes = remoteSlugs(top);
  if (named && !remotes.some((r) => r.toLowerCase() === named.toLowerCase())) return null;
  const script = o.script === undefined ? findScript() : o.script;
  if (!script) return null;
  const touch = require(script);
  // The ticket's commits and what the record says of them, for these ticket repositories.
  const judge = (repos) => {
    const commits = touch.refsCommits(top, ticket.n, repos);
    const record = () => touch.readRecords(touch.recordPath(top))[String(ticket.n)];
    return { commits, found: commits.length ? finding(record(), commits, close.checked) : null };
  };
  // Before the lookup the repository is a guess, so every candidate counts.
  const broad = judge([...new Set(named ? [...remotes, named] : remotes)]);
  if (!broad.found) return null;

  const lookup = o.lookup || ((n, repo) => ghLookup(n, repo, top));
  let res;
  try {
    res = lookup(ticket.n, named);
  } catch (e) {
    res = { error: String((e && e.message) || e).split('\n')[0] };
  }
  if (!res || res.error) return advisory(ticket.n, broad.found.why, (res && res.error) || 'no answer');
  if (!isGated(labelNames(res.labels)) || !res.codebase) return null;
  // Judge for the ticket's repository alone, so the printed command clears the finding.
  const repo = ticketRepo(res.url, named, remotes, (r) => touch.refsCommits(top, ticket.n, [r]));
  const { commits, found } = repo ? judge([repo]) : broad;
  if (!found) return null;
  return blockVerdict({
    found, n: ticket.n, script, top, issue: res.codebase,
    floor: commits[commits.length - 1].slice(0, 7), slug: repo || named || remotes[0],
  });
}

// Pure verdict: null (allow), { kind:'block', payload } or { kind:'advise', stderr, payload }.
// Never exits or writes; any internal error allows. opts: { env, cwd, lookup, script }.
function evaluate(cmd, opts) {
  try {
    const o = opts || {};
    let advice = null;
    for (const close of closesOf(cmd)) {
      const v = closeVerdict(close, o);
      if (v && v.kind === 'block') return v;
      advice = advice || v;
    }
    return advice;
  } catch {
    return null; // a guard must never wedge the workflow
  }
}

function run(data) {
  let cmd = '';
  let cwd;
  try {
    const input = JSON.parse(data);
    cmd = (input.tool_input || {}).command || '';
    cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined;
  } catch {
    process.exit(0);
  }
  const v = evaluate(cmd, { cwd, env: process.env });
  if (!v) process.exit(0);
  if (v.kind === 'advise') process.stderr.write(v.stderr);
  process.stdout.write(JSON.stringify(v.payload));
  process.exit(v.kind === 'block' ? 2 : 0);
}

if (require.main === module) {
  let data = '';
  const timer = setTimeout(() => process.exit(0), 5000); // stdin never ends -> give up
  process.stdin.on('data', (c) => (data += c));
  process.stdin.on('end', () => {
    clearTimeout(timer);
    run(data);
  });
}

module.exports = { evaluate, closesOf, findScript };
