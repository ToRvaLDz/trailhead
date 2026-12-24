#!/usr/bin/env node
'use strict';
// trailhead map order (self-contained, ships in templates/ so it reaches every
// install channel). Reads a map's working order, the native sub-issue position, and
// filters the frontier by it, and moves tickets in it. #450. The rule is in skills/_shared/map-order.md.
//
// CLI:
//   node trailhead-map-order.js show --map <n> [--repo <owner/name>]
//   node trailhead-map-order.js move --map <n> --tickets <csv>
//        (--before <n> | --after <n> | --first | --at <csv> | --all [--check]) [--repo <owner/name>]
//
// Reads are GraphQL only. A map holds at most 100 sub-issues, so one page of
// `subIssues` is the whole order; open tickets are paged 100 at a time. A read that
// is failed, unparseable or incomplete is an error: a partial order is never printed.
//
// Rows are the map's open `trailhead:ticket` issues, the `trailhead:unverified` ones
// only counted. Tickets with an edge come first in stored order, the others after by
// number. `frontier` is what is left to rank: a frontier ticket behind a
// higher-numbered frontier ticket is in `heldBack` instead.
//
// `move` places the tickets consecutively in the order given (`--at` takes the highest
// place held by the listed tickets, for a split or a merge). `--all` sets the whole order:
// `--tickets` lists every open ticket of the map, and only those out of place are written;
// with `--check` it stops before the writes and answers `ok` with the order. The resulting order is
// checked before any write: whether it is the current one, so that nothing would move
// (`already`, not for `--at`: a ticket on the right side of the target but not next to it
// is moved), then the open blockers inside the map, then the free slots. Only the edge-less tickets at or
// before the last moved one get an edge; an id of a ticket with no edge is never sent.
//
// Prints exactly one JSON line on stdout:
//   show:  {"status":"ok","map","total","free","unverified",
//           "tickets":[{"number","title","type","state","position"}],
//           "frontier":[n...],"heldBack":[{"number","behind"}]}
//   move:  {"status":"moved","tickets":[...],"aheadOfBlockers"?:[{"ticket","blocker","title"}]}
//          {"status":"ok","order":[n...]} (--check)
//          {"status":"already"} | {"status":"no-slot","need","free"}
//          {"status":"blocked","conflicts":[{"ticket","blocker","title"}]}
//   error: {"status":"error","reason":"..."}, plus "attached" and "moved" after a partial write
// Exit 0 on an answer, 1 on an error, 2 on a usage error (stderr).

const { spawnSync } = require('child_process');
const { gitEnv } = require('./trailhead-git-env.js');
const { parseLines } = require('./trailhead-unblock.js');

const CAP = 100;
const TYPES = ['decision', 'research', 'prototype', 'build', 'bug', 'task'];
const MAP_FIELDS = 'issue(number:$map){labels(first:100){nodes{name}}subIssues(first:100){totalCount nodes{number}pageInfo{hasNextPage}}}';
const POSITIONS_QUERY = `query($owner:String!,$repo:String!,$map:Int!){repository(owner:$owner,name:$repo){${MAP_FIELDS}}}`;
const ORDER_QUERY = `query($owner:String!,$repo:String!,$map:Int!,$label:String!,$after:String){repository(owner:$owner,name:$repo){${MAP_FIELDS}issues(first:100,after:$after,states:OPEN,labels:[$label]){nodes{number title labels(first:50){nodes{name}}assignees(first:1){totalCount}}pageInfo{hasNextPage endCursor}}}}`;

function defaultGh(args) {
  const r = spawnSync('gh', args, { encoding: 'utf8', env: gitEnv(), maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status === null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || (r.error ? String(r.error.message) : '') };
}

const firstLine = (s) => String(s || '').split('\n').find((l) => l.trim()) || '';
const failed = (what, r) => ({ error: `${what} failed: ${firstLine(r.stderr) || 'exit ' + r.status}` });

const positive = (v) => /^[1-9]\d*$/.test(v);

// csv of distinct ticket numbers, or null.
function numberList(v) {
  const parts = String(v).split(',').map((x) => x.trim());
  if (!parts.every(positive) || new Set(parts).size !== parts.length) return null;
  return parts.map(Number);
}

function parseArgs(argv) {
  const cmd = argv[0];
  if (cmd !== 'show' && cmd !== 'move') return { error: `usage: expected show or move, got: ${cmd === undefined ? '(nothing)' : cmd}` };
  const o = { cmd, map: null, repo: null, tickets: null, mode: null, targets: [], check: false };
  const valued = cmd === 'move' ? ['--map', '--repo', '--tickets', '--before', '--after', '--at'] : ['--map', '--repo'];
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i];
    if (cmd === 'move' && ['--before', '--after', '--at', '--first', '--all'].includes(flag)) {
      if (o.mode) return { error: 'usage: only one of --before, --after, --first, --at, --all' };
      o.mode = flag.slice(2);
      if (flag === '--first' || flag === '--all') continue;
    }
    if (cmd === 'move' && flag === '--check') { o.check = true; continue; }
    if (!valued.includes(flag)) return { error: `usage: unknown argument: ${flag}` };
    i++;
    if (i >= argv.length) return { error: `usage: ${flag} requires a value` };
    const v = argv[i];
    if (flag === '--repo') {
      if (!/^[^/\s]+\/[^/\s]+$/.test(v)) return { error: `usage: --repo must be owner/name, got: ${v}` };
      o.repo = v;
    } else if (flag === '--map') {
      if (!positive(v)) return { error: `usage: --map must be a positive integer, got: ${v}` };
      o.map = Number(v);
    } else {
      const list = numberList(v);
      if (!list || ((flag === '--before' || flag === '--after') && list.length !== 1)) return { error: `usage: bad ticket numbers for ${flag}: ${v}` };
      if (flag === '--tickets') o.tickets = list;
      else o.targets = list;
    }
  }
  if (!o.map) return { error: 'usage: requires --map' };
  if (cmd === 'move' && (!o.tickets || !o.mode)) return { error: 'usage: move requires --tickets and one of --before, --after, --first, --at, --all' };
  if (o.check && o.mode !== 'all') return { error: 'usage: --check goes with --all' };
  return o;
}

// Without --repo gh fills the placeholders from the checkout's remote (only with -F).
const repoFields = (repo) => (repo
  ? ['-f', `owner=${repo.split('/')[0]}`, '-f', `repo=${repo.split('/')[1]}`]
  : ['-F', 'owner={owner}', '-F', 'repo={repo}']);

// One GraphQL read -> { repository } or { error }.
function query(run, repo, map, text, extra = []) {
  const what = `gh api graphql (order of map #${map})`;
  const r = run(['api', 'graphql', ...repoFields(repo), '-F', `map=${map}`, ...extra, '-f', `query=${text}`]);
  if (r.status !== 0) return failed(what, r);
  let j;
  try { j = JSON.parse(r.stdout); } catch { return { error: `${what} returned unparseable JSON` }; }
  if (!j || j.errors) return { error: `${what} returned errors` };
  const repository = j.data && j.data.repository;
  if (!repository) return { error: `${what} returned unexpected JSON` };
  return { repository };
}

// The stored order of a map's sub-issues, open and closed -> { positions, total } or { error }.
function mapOrderOf(repository, map) {
  const issue = repository.issue;
  if (!issue || !issue.labels || !Array.isArray(issue.labels.nodes)) return { error: `issue #${map} could not be read` };
  if (!issue.labels.nodes.some((l) => l.name === 'trailhead:map')) return { error: `issue #${map} is not a trailhead:map` };
  const sub = issue.subIssues;
  if (!sub || !Array.isArray(sub.nodes) || !Number.isInteger(sub.totalCount)) return { error: `the sub-issues of #${map} could not be read` };
  if (!sub.pageInfo || sub.pageInfo.hasNextPage !== false) return { error: `incomplete order: the sub-issues of #${map} did not come back in one page` };
  return { positions: sub.nodes.map((n) => n.number), total: sub.totalCount };
}

function readPositions(run, repo, map) {
  const q = query(run || defaultGh, repo, map, POSITIONS_QUERY);
  if (q.error) return q;
  const order = mapOrderOf(q.repository, map);
  return order.error ? order : { positions: order.positions };
}

// Comparator over {number}: stored position first, then number for what has none.
function byOrder(positions) {
  const rank = new Map((positions || []).map((n, i) => [n, i]));
  const of = (x) => (rank.has(x.number) ? rank.get(x.number) : Number.MAX_SAFE_INTEGER);
  return (a, b) => (of(a) - of(b)) || (a.number - b.number);
}

// Rows in working order: the frontier tickets behind a higher-numbered frontier ticket.
function heldBack(rows) {
  const passed = [];
  const out = [];
  for (const row of rows) {
    if (row.state !== 'frontier') continue;
    const behind = passed.find((n) => n > row.number);
    if (behind !== undefined) out.push({ number: row.number, behind });
    passed.push(row.number);
  }
  return out;
}

function rowOf(node, positions) {
  const labels = ((node.labels && node.labels.nodes) || []).map((l) => l.name);
  const at = positions.indexOf(node.number);
  const state = labels.includes('trailhead:paused') ? 'paused'
    : labels.includes('trailhead:blocked') ? 'blocked'
      : node.assignees && node.assignees.totalCount > 0 ? 'claimed'
        : 'frontier';
  return {
    labels,
    row: { number: node.number, title: node.title, type: TYPES.find((t) => labels.includes(`trailhead:${t}`)) || null, state, position: at < 0 ? null : at + 1 },
  };
}

// The whole map: stored order plus its open tickets -> { total, unverified, rows } or { error }.
function readMap(run, repo, map) {
  const nodes = [];
  let order = null;
  let after = null;
  do {
    const extra = ['-f', `label=trailhead:map-${map}`, ...(after === null ? [] : ['-f', `after=${after}`])];
    const q = query(run, repo, map, ORDER_QUERY, extra);
    if (q.error) return q;
    order = mapOrderOf(q.repository, map);
    if (order.error) return order;
    const list = q.repository.issues;
    const page = list && list.pageInfo;
    if (!list || !Array.isArray(list.nodes) || !page || typeof page.hasNextPage !== 'boolean' || (page.hasNextPage && !page.endCursor)) {
      return { error: `incomplete list: the open tickets of map #${map} could not be read whole` };
    }
    nodes.push(...list.nodes);
    after = page.hasNextPage ? page.endCursor : null;
  } while (after !== null);
  const tickets = nodes.map((n) => rowOf(n, order.positions)).filter((x) => x.labels.includes('trailhead:ticket'));
  const rows = tickets.filter((x) => !x.labels.includes('trailhead:unverified')).map((x) => x.row).sort(byOrder(order.positions));
  return { total: order.total, unverified: tickets.length - rows.length, rows };
}

function show(run, o) {
  const m = readMap(run, o.repo, o.map);
  if (m.error) return m;
  const held = heldBack(m.rows);
  const dropped = new Set(held.map((h) => h.number));
  return {
    status: 'ok', map: o.map, total: m.total, free: Math.max(0, CAP - m.total), unverified: m.unverified, tickets: m.rows,
    frontier: m.rows.filter((r) => r.state === 'frontier' && !dropped.has(r.number)).map((r) => r.number),
    heldBack: held,
  };
}

// Every ticket and target must be an open ticket of the map, and none may be both;
// `--all` must name every one.
function checkTickets(rows, tickets, targets, mode) {
  const known = new Set(rows.map((r) => r.number));
  const stray = [...tickets, ...targets].find((n) => !known.has(n));
  if (stray !== undefined) return `#${stray} is not an open ticket of this map`;
  const left = mode === 'all' ? rows.filter((r) => !tickets.includes(r.number)) : [];
  if (left.length) return `the new order leaves out ${left.map((r) => `#${r.number}`).join(', ')}`;
  const both = tickets.find((n) => targets.includes(n));
  return both === undefined ? null : `#${both} is both a ticket to move and a target`;
}

// The order the move would give, as ticket numbers.
function simulate(current, tickets, mode, targets) {
  const rest = current.filter((n) => !tickets.includes(n));
  let at = 0;
  if (mode === 'before') at = rest.indexOf(targets[0]);
  else if (mode === 'after') at = rest.indexOf(targets[0]) + 1;
  else if (mode === 'at') at = Math.min(...targets.map((n) => rest.indexOf(n)));
  return [...rest.slice(0, at), ...tickets, ...rest.slice(at)];
}

// Blocker pairs the simulated order gets wrong. `refused` stops the move; `ahead` is
// reported after an `--at` move, which keeps the place of the originals.
function inversions({ current, order, tickets, mode, blockedBy, blocking }) {
  const was = (n) => current.indexOf(n);
  const will = (n) => order.indexOf(n);
  const found = [];
  for (const moved of tickets) {
    // a moved ticket ahead of its own blocker
    for (const b of (blockedBy[moved] || [])) {
      if (will(b) >= 0 && will(moved) < will(b)) found.push({ ticket: moved, blocker: b });
    }
    // a moved ticket that falls behind a ticket it blocks
    for (const d of (blocking[moved] || [])) {
      if (will(d) >= 0 && will(moved) > will(d) && was(moved) < was(d)) found.push({ ticket: d, blocker: moved });
    }
  }
  const pairs = found.filter((c, i) => found.findIndex((x) => x.ticket === c.ticket && x.blocker === c.blocker) === i);
  if (mode !== 'at') return { refused: pairs, ahead: [] };
  const listed = (c) => tickets.includes(c.ticket) && tickets.includes(c.blocker);
  return { refused: pairs.filter(listed), ahead: pairs.filter((c) => !listed(c)) };
}

// Whether the move would change nothing: the order it would give is the current one.
// `--at` always writes.
const alreadyThere = (current, tickets, mode, targets) => mode !== 'at'
  && simulate(current, tickets, mode, targets).every((n, i) => n === current[i]);

// Where the first moved ticket is anchored: the neighbour that has an edge, the one
// before it for `--after`, the one behind it otherwise.
function anchorOf(order, tickets, mode, edged) {
  const start = order.indexOf(tickets[0]);
  const previous = start > 0 ? { after: order[start - 1] } : null;
  const behind = order[start + tickets.length];
  const next = behind !== undefined && edged.has(behind) ? { before: behind } : null;
  return mode === 'after' ? previous || next : next || previous;
}

// The tickets that need an edge for the order to hold: the edge-less ones, except the
// trailing ones already in number order (`--all`), or those behind the last moved ticket.
function toAttach(order, tickets, mode, edged) {
  let end = Math.max(...tickets.map((n) => order.indexOf(n))) + 1;
  if (mode === 'all') {
    while (end > 0 && !edged.has(order[end - 1]) && (end === order.length || order[end - 1] < order[end])) end--;
  }
  return order.slice(0, end).filter((n) => !edged.has(n));
}

// The tickets of `order` that can stay where they are: the longest run already in the
// relative order of `stored`.
function staying(stored, order) {
  const best = [];
  order.forEach((n, i) => {
    const before = best.slice(0, i).filter((run) => stored.indexOf(run[run.length - 1]) < stored.indexOf(n));
    best.push([...before.reduce((a, b) => (b.length > a.length ? b : a), []), n]);
  });
  return new Set(best.reduce((a, b) => (b.length > a.length ? b : a), []));
}

// The writes of a move, in order: [{ n, anchor }].
function stepsOf({ current, order, tickets, mode, edged, attach }) {
  const all = new Set([...edged, ...attach]);
  if (mode !== 'all') {
    const first = anchorOf(order, tickets, mode, all);
    return tickets.map((n, i) => ({ n, anchor: i === 0 ? first : { after: tickets[i - 1] } })).filter((s) => s.anchor);
  }
  const placed = order.filter((n) => all.has(n));
  // an attached ticket enters last
  const stay = staying([...current.filter((n) => edged.has(n)), ...attach], placed);
  return placed.map((n, i) => ({ n, anchor: i === 0 ? { before: placed.find((x) => stay.has(x)) } : { after: placed[i - 1] } }))
    .filter((s) => !stay.has(s.n));
}

// Pure. `rows` are the map's open tickets in working order (position null without an
// edge); `blockedBy` / `blocking` map a moved ticket to the open tickets concerned.
function planMove({ rows, tickets, mode, targets, blockedBy = {}, blocking = {}, free }) {
  const bad = checkTickets(rows, tickets, targets, mode);
  if (bad) return { status: 'error', reason: bad };
  const current = rows.map((r) => r.number);
  if (alreadyThere(current, tickets, mode, targets)) return { status: 'already' };
  const order = simulate(current, tickets, mode, targets);
  const titled = (c) => ({ ...c, title: rows[current.indexOf(c.blocker)].title });
  const { refused, ahead } = inversions({ current, order, tickets, mode, blockedBy, blocking });
  if (refused.length) return { status: 'blocked', conflicts: refused.map(titled) };
  const edged = new Set(rows.filter((r) => r.position !== null).map((r) => r.number));
  const attach = toAttach(order, tickets, mode, edged);
  if (attach.length > free) return { status: 'no-slot', need: attach.length, free };
  const steps = stepsOf({ current, order, tickets, mode, edged, attach });
  return { status: 'ok', order, attach, steps, aheadOfBlockers: ahead.map(titled) };
}

const restPath = (repo) => `repos/${repo || '{owner}/{repo}'}/issues`;

// Open tickets on the `kind` side of ticket n -> { numbers } or { error }.
function readDependencies(run, repo, n, kind) {
  const what = `gh api dependencies/${kind} of #${n}`;
  const r = run(['api', '--paginate', `${restPath(repo)}/${n}/dependencies/${kind}`, '--jq', '.[] | {number, state}']);
  if (r.status !== 0) return failed(what, r);
  const lines = parseLines(r.stdout, what);
  if (lines.error) return lines;
  return { numbers: lines.items.filter((x) => String(x.state).toLowerCase() === 'open').map((x) => x.number) };
}

// The REST database ids the sub-issue endpoints take -> { ids } or { error }.
function readIds(run, repo, numbers) {
  const ids = new Map();
  for (const n of numbers) {
    const r = run(['api', `${restPath(repo)}/${n}`, '--jq', '.id']);
    if (r.status !== 0) return failed(`gh api id of #${n}`, r);
    const id = r.stdout.trim();
    if (!positive(id)) return { error: `gh api id of #${n} returned unexpected output` };
    ids.set(n, id);
  }
  return { ids };
}

// Attaches, then repositions; stops at the first failed write and says what was done.
function write(run, o, plan) {
  const sub = `${restPath(o.repo)}/${o.map}/sub_issues`;
  const { steps } = plan;
  const anchors = steps.map((s) => (s.anchor.before === undefined ? s.anchor.after : s.anchor.before));
  const read = readIds(run, o.repo, [...new Set([...plan.attach, ...steps.map((s) => s.n), ...anchors])]);
  if (read.error) return read;
  const attached = [];
  const moved = [];
  for (const n of plan.attach) {
    const r = run(['api', '--method', 'POST', sub, '-F', `sub_issue_id=${read.ids.get(n)}`]);
    if (r.status !== 0) return { ...failed(`attaching #${n}`, r), attached, moved };
    attached.push(n);
  }
  for (const [i, step] of steps.entries()) {
    const key = step.anchor.before === undefined ? 'after_id' : 'before_id';
    const r = run(['api', '--method', 'PATCH', `${sub}/priority`, '-F', `sub_issue_id=${read.ids.get(step.n)}`, '-F', `${key}=${read.ids.get(anchors[i])}`]);
    if (r.status !== 0) return { ...failed(`moving #${step.n}`, r), attached, moved };
    moved.push(step.n);
  }
  return { attached, moved };
}

function move(run, o) {
  const m = readMap(run, o.repo, o.map);
  if (m.error) return m;
  const bad = checkTickets(m.rows, o.tickets, o.targets, o.mode);
  if (bad) return { error: bad };
  // answered before the dependency reads: nothing would move
  if (alreadyThere(m.rows.map((r) => r.number), o.tickets, o.mode, o.targets)) return { status: 'already' };
  // with every ticket listed, each blocker pair already shows in `blocked_by`
  const deps = o.mode === 'all' ? { blocked_by: {} } : { blocked_by: {}, blocking: {} };
  for (const n of o.tickets) {
    for (const kind of Object.keys(deps)) {
      const read = readDependencies(run, o.repo, n, kind);
      if (read.error) return read;
      deps[kind][n] = read.numbers;
    }
  }
  const plan = planMove({
    rows: m.rows, tickets: o.tickets, mode: o.mode, targets: o.targets,
    blockedBy: deps.blocked_by, blocking: deps.blocking, free: Math.max(0, CAP - m.total),
  });
  if (plan.status !== 'ok') return plan;
  if (o.check) return { status: 'ok', order: plan.order };
  const done = write(run, o, plan);
  if (done.error) return done;
  const after = readMap(run, o.repo, o.map);
  if (after.error) return { ...after, ...done };
  // Another session may add or close a ticket meanwhile: compare only the tickets in
  // both, but every moved one must still be there.
  const seen = after.rows.map((r) => r.number);
  const kept = plan.order.filter((n) => seen.includes(n));
  if (o.tickets.some((n) => !seen.includes(n)) || seen.filter((n) => plan.order.includes(n)).join() !== kept.join()) {
    return { error: `the order read back does not match the move on map #${o.map}`, ...done };
  }
  return { status: 'moved', tickets: after.rows, ...(plan.aheadOfBlockers.length ? { aheadOfBlockers: plan.aheadOfBlockers } : {}) };
}

function main(argv, { gh, stdout, stderr } = {}) {
  const out = stdout || process.stdout;
  const err = stderr || process.stderr;
  const o = parseArgs(argv || []);
  if (o.error) { err.write(o.error + '\n'); return 2; }
  const emit = (obj) => out.write(JSON.stringify(obj) + '\n');
  const answer = (o.cmd === 'show' ? show : move)(gh || defaultGh, o);
  if (answer.error) {
    const { error: reason, ...done } = answer;
    emit({ status: 'error', reason, ...done });
    return 1;
  }
  emit(answer);
  return 0;
}

module.exports = { main, parseArgs, readPositions, byOrder, heldBack, planMove };

if (require.main === module) {
  process.exit(main(process.argv.slice(2), {}));
}
