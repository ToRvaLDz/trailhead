#!/usr/bin/env node
'use strict';
// trailhead map order (self-contained, ships in templates/ so it reaches every
// install channel). Reads a map's working order, the native sub-issue position, and
// filters the frontier by it. #450. The rule is in skills/_shared/map-order.md.
//
// CLI:
//   node trailhead-map-order.js show --map <n> [--repo <owner/name>]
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
// Prints exactly one JSON line on stdout:
//   show:  {"status":"ok","map","total","free","unverified",
//           "tickets":[{"number","title","type","state","position"}],
//           "frontier":[n...],"heldBack":[{"number","behind"}]}
//   error: {"status":"error","reason":"..."}
// Exit 0 on an answer, 1 on an error, 2 on a usage error (stderr).

const { spawnSync } = require('child_process');
const { gitEnv } = require('./trailhead-git-env.js');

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

function parseArgs(argv) {
  const cmd = argv[0];
  if (cmd !== 'show') return { error: `usage: expected show, got: ${cmd === undefined ? '(nothing)' : cmd}` };
  const o = { cmd, map: null, repo: null };
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i];
    if (flag !== '--map' && flag !== '--repo') return { error: `usage: unknown argument: ${flag}` };
    i++;
    if (i >= argv.length) return { error: `usage: ${flag} requires a value` };
    const v = argv[i];
    if (flag === '--repo') {
      if (!/^[^/\s]+\/[^/\s]+$/.test(v)) return { error: `usage: --repo must be owner/name, got: ${v}` };
      o.repo = v;
    } else {
      if (!/^[1-9]\d*$/.test(v)) return { error: `usage: --map must be a positive integer, got: ${v}` };
      o.map = Number(v);
    }
  }
  if (!o.map) return { error: 'usage: requires --map' };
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

function main(argv, { gh, stdout, stderr } = {}) {
  const out = stdout || process.stdout;
  const err = stderr || process.stderr;
  const o = parseArgs(argv || []);
  if (o.error) { err.write(o.error + '\n'); return 2; }
  const emit = (obj) => out.write(JSON.stringify(obj) + '\n');
  const answer = show(gh || defaultGh, o);
  if (answer.error) { emit({ status: 'error', reason: answer.error }); return 1; }
  emit(answer);
  return 0;
}

module.exports = { main, parseArgs, readPositions, byOrder, heldBack };

if (require.main === module) {
  process.exit(main(process.argv.slice(2), {}));
}
