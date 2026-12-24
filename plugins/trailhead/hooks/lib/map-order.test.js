#!/usr/bin/env node
// Tests for templates/trailhead-map-order.js. Run: node map-order.test.js
// No framework: plain asserts. Every `gh` call goes to a fake tracker behind an
// injected runner (or a fake `gh` on PATH): nothing here touches a real tracker.
const assert = require('assert');
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const scriptPath = path.resolve(__dirname, '..', '..', 'templates', 'trailhead-map-order.js');
const { main, readPositions, byOrder, heldBack, planMove } = require(scriptPath);

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };
const same = (name, a, b) => { assert.deepStrictEqual(a, b, name); passed++; };

// --- fake tracker ------------------------------------------------------------
const MAP = 1;
const ID = 1000; // REST database id = number + ID

const tk = (number, extra = {}) => ({ number, title: `T${number}`, labels: ['trailhead:ticket', 'trailhead:build', `trailhead:map-${MAP}`], assignee: null, state: 'open', ...extra });
const tl = (number, ...labels) => tk(number, { labels: [...tk(number).labels, ...labels] });

// edges: the stored sub-issue order (ticket numbers). deps: { n: [blockers of n] }.
function makeTracker({ issues = [], edges = [], deps = {}, mapLabels = ['trailhead:map'], filler = 0, hasNextPage = false, pageSize = 100, fail = null, reply = null, ignorePatch = false, meanwhile = null } = {}) {
  const t = { issues, edges: [...edges], calls: [], writes: [] };
  // closed sub-issues that only take up slots
  for (let i = 0; i < filler; i++) t.edges.push(5000 + i);
  const res = (stdout, status = 0) => ({ status, stdout, stderr: status ? 'forced failure' : '' });
  const byNumber = (n) => t.issues.find((i) => i.number === n);
  const fields = (args) => {
    const o = {};
    for (let i = 0; i < args.length - 1; i++) {
      if (args[i] === '-f' || args[i] === '-F') {
        const [k, ...v] = args[i + 1].split('=');
        o[k] = { value: v.join('='), typed: args[i] === '-F' };
      }
    }
    return o;
  };
  t.gh = (args) => {
    t.calls.push(args);
    if (fail && fail(args)) return res('', 1);
    if (args[0] !== 'api') return res('', 1);
    if (args[1] === 'graphql') {
      if (reply !== null) return res(reply);
      const f = fields(args);
      if (!f.map || !f.map.typed) return res('', 1); // $map is an Int
      const subIssues = { totalCount: t.edges.length, nodes: t.edges.slice(0, 100).map((number) => ({ number })), pageInfo: { hasNextPage } };
      const issue = { labels: { nodes: mapLabels.map((name) => ({ name })) }, subIssues };
      const query = f.query.value;
      if (!query.includes('issues(')) return res(JSON.stringify({ data: { repository: { issue } } }));
      const open = t.issues.filter((i) => i.state === 'open' && i.labels.includes(f.label.value));
      const from = f.after ? Number(f.after.value) : 0;
      const nodes = open.slice(from, from + pageSize).map((i) => ({ number: i.number, title: i.title, labels: { nodes: i.labels.map((name) => ({ name })) }, assignees: { totalCount: i.assignee ? 1 : 0 } }));
      const more = from + pageSize < open.length;
      return res(JSON.stringify({ data: { repository: { issue, issues: { nodes, pageInfo: { hasNextPage: more, endCursor: more ? String(from + pageSize) : null } } } } }));
    }
    const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
    const url = args.find((a) => a.startsWith('repos/'));
    let m;
    if (method === 'GET' && (m = /\/issues\/(\d+)$/.exec(url))) return res(`${Number(m[1]) + ID}\n`);
    if (method === 'GET' && (m = /\/issues\/(\d+)\/dependencies\/(blocked_by|blocking)$/.exec(url))) {
      const n = Number(m[1]);
      const list = m[2] === 'blocked_by' ? (deps[n] || []) : Object.keys(deps).map(Number).filter((k) => deps[k].includes(n));
      return res(list.map((x) => JSON.stringify({ number: x, state: (byNumber(x) || { state: 'closed' }).state })).join('\n'));
    }
    const f = fields(args);
    const num = (k) => (f[k] && f[k].typed ? Number(f[k].value) - ID : null); // ids are integers: -F only
    if (method === 'POST' && url.endsWith(`/issues/${MAP}/sub_issues`)) {
      const n = num('sub_issue_id');
      if (n === null || t.edges.includes(n) || t.edges.length >= 100) return res('', 1);
      t.edges.push(n);
      t.writes.push(['attach', n]);
      return res('{}');
    }
    if (method === 'PATCH' && url.endsWith(`/issues/${MAP}/sub_issues/priority`)) {
      const n = num('sub_issue_id');
      const before = num('before_id');
      const anchor = before === null ? num('after_id') : before;
      // an id without an edge is refused, as GitHub does
      if (n === null || anchor === null || !t.edges.includes(n) || !t.edges.includes(anchor) || n === anchor) return res('', 1);
      t.writes.push(['move', n, before === null ? 'after' : 'before', anchor]);
      if (!ignorePatch) {
        const rest = t.edges.filter((x) => x !== n);
        rest.splice(rest.indexOf(anchor) + (before === null ? 1 : 0), 0, n);
        t.edges = rest;
      }
      if (meanwhile) meanwhile(t);
      return res('{}');
    }
    return res('', 1);
  };
  return t;
}

function run(t, argv) {
  let out = '';
  let errOut = '';
  const code = main(argv, { gh: t.gh, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { errOut += s; } } });
  let json = null;
  try { json = JSON.parse(out.trim()); } catch { /* not json */ }
  return { code, out, json, errOut };
}
const show = (t, extra = []) => run(t, ['show', '--map', String(MAP), ...extra]);
const nums = (rows) => rows.map((r) => r.number);

// --- show: order and rows ----------------------------------------------------
{
  const issues = [tk(10), tk(11), tk(12), tk(30), tk(20), tl(40, 'trailhead:unverified'), tk(50, { state: 'closed' }),
    { number: 60, title: 'not a ticket', labels: [`trailhead:map-${MAP}`], assignee: null, state: 'open' }];
  const t = makeTracker({ issues, edges: [12, 50, 10, 11, 40] });
  const r = show(t);
  ok('one JSON line, exit 0', r.code === 0 && r.json.status === 'ok' && r.out.trim().split('\n').length === 1);
  same('edged tickets in stored order, then the others by number', nums(r.json.tickets), [12, 10, 11, 20, 30]);
  same('position is the stored place, null without an edge', r.json.tickets.map((x) => x.position), [1, 3, 4, null, null]);
  same('row shape', r.json.tickets[0], { number: 12, title: 'T12', type: 'build', state: 'frontier', position: 1 });
  ok('total counts every sub-issue, closed ones too', r.json.map === MAP && r.json.total === 5 && r.json.free === 95);
  ok('unverified tickets are counted, never listed', r.json.unverified === 1);
  ok('show only reads', t.writes.length === 0 && t.calls.every((a) => a[1] === 'graphql'));
}

// --- show: states ------------------------------------------------------------
{
  const issues = [tl(10, 'trailhead:paused', 'trailhead:blocked'), tk(11, { labels: tl(11, 'trailhead:blocked').labels, assignee: 'me' }), tk(12, { assignee: 'me' }), tk(13)];
  const r = show(makeTracker({ issues, edges: [10, 11, 12, 13] }));
  same('first match wins', r.json.tickets.map((x) => x.state), ['paused', 'blocked', 'claimed', 'frontier']);
}

// --- show: filter ------------------------------------------------------------
{
  const view = (edges, issues = edges.map((n) => tk(n))) => show(makeTracker({ issues, edges })).json;
  let j = view([401, 404, 405]);
  same('nothing held back on an ascending order', [j.frontier, j.heldBack], [[401, 404, 405], []]);
  j = view([404, 405, 401, 429]);
  same('a lower number behind a higher one is held back', [j.frontier, j.heldBack], [[404, 405, 429], [{ number: 401, behind: 404 }]]);
  j = view([450, 412, 422]);
  same('only the first stays', [j.frontier, j.heldBack], [[450], [{ number: 412, behind: 450 }, { number: 422, behind: 450 }]]);
  j = view([450, 451, 412], [tl(450, 'trailhead:blocked'), tk(451, { assignee: 'x' }), tk(412)]);
  same('blocked and claimed tickets hold nothing back', [j.frontier, j.heldBack], [[412], []]);
  same('heldBack is pure over rows', heldBack([{ number: 5, state: 'frontier' }, { number: 3, state: 'frontier' }]), [{ number: 3, behind: 5 }]);
}

// --- byOrder / readPositions -------------------------------------------------
{
  same('byOrder: positions first, then numbers', [30, 9, 5, 7].map((number) => ({ number })).sort(byOrder([7, 30])).map((x) => x.number), [7, 30, 5, 9]);
  const t = makeTracker({ issues: [], edges: [405, 401] });
  same('readPositions returns the stored order', readPositions(t.gh, 'o/r', MAP), { positions: [405, 401] });
  ok('readPositions is one query', t.calls.length === 1);
  const args = t.calls[0].join(' ');
  ok('an explicit repo is passed as strings', args.includes('-f owner=o ') && args.includes('-f repo=r ') && args.includes(`-F map=${MAP}`));
  const u = makeTracker({ edges: [1] });
  readPositions(u.gh, null, MAP);
  ok('without a repo gh fills the placeholders', u.calls[0].join(' ').includes('-F owner={owner} -F repo={repo}'));
  ok('readPositions fails closed', readPositions(makeTracker({ hasNextPage: true }).gh, null, MAP).error);
}

// --- show: paging ------------------------------------------------------------
{
  const issues = [tk(10), tk(11), tk(12)];
  const t = makeTracker({ issues, edges: [12], pageSize: 2 });
  same('every page of open tickets is read', nums(show(t).json.tickets), [12, 10, 11]);
  ok('the second page sends the cursor', t.calls.length === 2 && t.calls[1].includes('after=2'));
}

// --- show: fail closed -------------------------------------------------------
{
  const issues = [tk(10)];
  const bad = {
    'a failing gh': { fail: () => true },
    'unparseable JSON': { reply: 'nope' },
    'GraphQL errors beside data': { reply: JSON.stringify({ errors: [{ message: 'x' }], data: { repository: { issue: { labels: { nodes: [{ name: 'trailhead:map' }] }, subIssues: { totalCount: 0, nodes: [], pageInfo: { hasNextPage: false } } }, issues: { nodes: [], pageInfo: { hasNextPage: false } } } } }) },
    'a missing issue': { reply: JSON.stringify({ data: { repository: { issue: null } } }) },
    'an issue that is not a map': { mapLabels: ['trailhead:ticket'] },
    'a missing page info': { reply: JSON.stringify({ data: { repository: { issue: { labels: { nodes: [{ name: 'trailhead:map' }] }, subIssues: { totalCount: 0, nodes: [] } }, issues: { nodes: [], pageInfo: { hasNextPage: false } } } } }) },
    'a further sub-issue page': { hasNextPage: true },
  };
  for (const [name, init] of Object.entries(bad)) {
    const r = show(makeTracker({ issues, ...init }));
    ok(`${name} is an error, never a partial order`, r.code === 1 && r.json.status === 'error' && r.json.reason && !r.json.tickets);
    ok(`${name}: no command literal`, !r.json.reason.includes('/trailhead:'));
  }
}

// --- move --------------------------------------------------------------------
const move = (t, tickets, ...where) => run(t, ['move', '--map', String(MAP), '--tickets', tickets, ...where]);
const openOrder = (t) => nums(show(t).json.tickets);
// 10 11 12 have edges, 20 21 22 do not; `filler` closed sub-issues fill the cap.
const six = () => [tk(10), tk(11), tk(12), tk(20), tk(21), tk(22)];
const sixMap = (init = {}) => makeTracker({ issues: six(), edges: [10, 11, 12], ...init });

// mover with / without an edge x target with / without an edge x before / after.
// The mover always lands next to the target, also when it is already on that side of it.
const TABLE = [
  // mover, flag, target, resulting order, edges needed
  [12, '--before', 11, [10, 12, 11, 20, 21, 22], 0],
  [10, '--after', 11, [11, 10, 12, 20, 21, 22], 0],
  [10, '--before', 21, [11, 12, 20, 10, 21, 22], 1],
  [10, '--after', 21, [11, 12, 20, 21, 10, 22], 2],
  [21, '--before', 11, [10, 21, 11, 12, 20, 22], 1],
  [21, '--after', 11, [10, 11, 21, 12, 20, 22], 1],
  [22, '--before', 21, [10, 11, 12, 20, 22, 21], 2],
  [20, '--after', 21, [10, 11, 12, 21, 20, 22], 2],
];
for (const [mover, flag, target, order, need] of TABLE) {
  for (const atCap of [false, true]) {
    const name = `move ${mover} ${flag} ${target}${atCap ? ' at the cap' : ''}`;
    const t = sixMap({ filler: atCap ? 97 : 0 });
    const r = move(t, String(mover), flag, String(target));
    if (atCap && need > 0) {
      same(`${name}: no slot`, r.json, { status: 'no-slot', need, free: 0 });
      ok(`${name}: exit 0, nothing written`, r.code === 0 && t.writes.length === 0);
      continue;
    }
    ok(`${name}: moved`, r.code === 0 && r.json.status === 'moved');
    same(`${name}: resulting order`, nums(r.json.tickets), order);
    same(`${name}: the tracker agrees`, openOrder(t), order);
    ok(`${name}: attaches only what is needed`, t.writes.filter((w) => w[0] === 'attach').length === need);
    ok(`${name}: no aheadOfBlockers field when empty`, !('aheadOfBlockers' in r.json));
  }
}
{
  let t = sixMap();
  let r = move(t, '22', '--before', '20');
  same('an edge-less ticket between mover and target is not overtaken', nums(r.json.tickets), [10, 11, 12, 22, 20, 21]);
  same('only the mover needs an edge', t.writes.filter((w) => w[0] === 'attach'), [['attach', 22]]);

  t = sixMap();
  r = move(t, '12', '--first');
  same('--first puts it before the first open ticket', nums(r.json.tickets), [12, 10, 11, 20, 21, 22]);
  t = sixMap();
  r = move(t, '22,11', '--first');
  same('several tickets keep the order given', nums(r.json.tickets), [22, 11, 10, 12, 20, 21]);

  t = makeTracker({ issues: six() });
  r = move(t, '21', '--first');
  same('a map with no edges: one attach is enough to be first', t.writes, [['attach', 21]]);
  same('a map with no edges: order', nums(r.json.tickets), [21, 10, 11, 12, 20, 22]);
  t = makeTracker({ issues: six() });
  r = move(t, '22', '--before', '11');
  same('a map with no edges: --before', openOrder(t), [10, 22, 11, 12, 20, 21]);

  // split: two new tickets take the original's place
  t = sixMap();
  r = move(t, '22,21', '--at', '11');
  same('--at puts the children at the original place, consecutively', nums(r.json.tickets), [10, 22, 21, 11, 12, 20]);
  // regroup: the merged ticket takes the highest place among the members
  t = sixMap();
  r = move(t, '22', '--at', '12,11,20');
  same('--at takes the highest place held by the listed tickets', nums(r.json.tickets), [10, 22, 11, 12, 20, 21]);
  t = sixMap();
  r = move(t, '11', '--at', '12');
  ok('--at skips the already check', r.json.status === 'moved');
}

// --- move: already ------------------------------------------------------------
{
  for (const argv of [['10', '--before', '11'], ['11', '--after', '10'], ['10', '--first'], ['10,11', '--first'], ['10,11', '--before', '12'], ['11,12', '--after', '10'], ['20', '--after', '12'], ['22', '--after', '21']]) {
    const t = sixMap();
    const r = move(t, ...argv);
    ok(`already: ${argv.join(' ')}`, r.code === 0 && r.json.status === 'already' && t.writes.length === 0);
  }
  // on the right side of the target but not next to it, or not consecutive: a real move
  for (const [argv, order] of [
    [['22', '--after', '10'], [10, 22, 11, 12, 20, 21]],
    [['10', '--before', '12'], [11, 10, 12, 20, 21, 22]],
    [['11,20', '--after', '10'], [10, 11, 20, 12, 21, 22]],
    [['10,12', '--before', '20'], [11, 10, 12, 20, 21, 22]],
    [['12,11', '--after', '10'], [10, 12, 11, 20, 21, 22]],
  ]) {
    const t = sixMap();
    const r = move(t, ...argv);
    same(`right side, wrong place: ${argv.join(' ')}`, [r.code, r.json.status, openOrder(t)], [0, 'moved', order]);
  }
  const t = sixMap();
  ok('the wrong relative order is not already', move(t, '11,10', '--first').json.status === 'moved');
  same('and it is applied', openOrder(t).slice(0, 2), [11, 10]);
}

// --- move: blockers -----------------------------------------------------------
{
  // stored order T(10) Y(11) B(12) X(20); X is blocked by B
  const four = (deps, edges = [10, 11, 12, 20]) => makeTracker({ issues: [tk(10), tk(11), tk(12), tk(20)], edges, deps });
  let t = four({ 20: [12] });
  let r = move(t, '20', '--before', '11');
  same('a move ahead of the own blocker is refused', r.json, { status: 'blocked', conflicts: [{ ticket: 20, blocker: 12, title: 'T12' }] });
  ok('refused: exit 0, nothing written', r.code === 0 && t.writes.length === 0);
  for (const argv of [['--before', '10'], ['--first']]) {
    t = four({ 20: [12] });
    ok(`refused with ${argv[0]} too`, move(t, '20', ...argv).json.status === 'blocked' && t.writes.length === 0);
  }
  t = four({ 20: [12] });
  r = move(t, '12', '--after', '20');
  same('a blocker may not fall behind the ticket it blocks', r.json.conflicts, [{ ticket: 20, blocker: 12, title: 'T12' }]);
  ok('nothing written', t.writes.length === 0);
  // already inverted: 20 sits ahead of its blocker 12; moving the blocker up is fine
  t = four({ 20: [12] }, [20, 10, 11, 12]);
  ok('an inversion that existed does not stop the blocker moving up', move(t, '12', '--before', '10').json.status === 'moved');
  t = four({ 20: [12] }, [20, 10, 11, 12]);
  ok('nor moving it down', move(t, '12', '--after', '11').json.status === 'already');
  t = four({ 20: [99] });
  ok('a closed or foreign blocker does not count', move(t, '20', '--first').json.status === 'moved');
  // already there: nothing would move, so there is nothing to refuse
  t = four({ 11: [10] }, [10, 11, 12]);
  same('a blocker already next to the target is already there', move(t, '10', '--before', '11').json, { status: 'already' });
  ok('nothing written, no dependency read', t.writes.length === 0 && !t.calls.some((a) => a.some((x) => /dependencies/.test(x))));
  t = four({ 11: [10] }, [10, 11, 12]);
  same('a far blocker may not be moved back past the ticket it blocks', move(t, '10', '--before', '12').json, { status: 'blocked', conflicts: [{ ticket: 11, blocker: 10, title: 'T10' }] });
  ok('and nothing is written', t.writes.length === 0);
  t = four({ 20: [12] });
  same('a blocked ticket may not be moved up next to a target ahead of its blocker', move(t, '20', '--after', '10').json, { status: 'blocked', conflicts: [{ ticket: 20, blocker: 12, title: 'T12' }] });
  ok('nor here', t.writes.length === 0);
  t = four({ 20: [12] }, [20, 10, 11, 12]);
  ok('an inverted place that already holds is already too', move(t, '20', '--first').json.status === 'already');
  t = four({ 20: [12] }, [20, 10, 11, 12]);
  same('also next to a target', move(t, '20', '--before', '10').json, { status: 'already' });
  t = four({ 20: [12] }, [20, 10, 11, 12]);
  r = move(t, '20', '--after', '10');
  ok('--after refuses while the relation does not hold yet', r.json.status === 'blocked' && r.json.conflicts[0].blocker === 12 && t.writes.length === 0);
  t = four({ 11: [10] });
  r = move(t, '11', '--before', '10');
  ok('--before the own blocker is still refused', r.json.status === 'blocked' && r.json.conflicts[0].blocker === 10 && t.writes.length === 0);

  t = four({ 20: [12] });
  r = move(t, '20', '--at', '10');
  same('--at reports the inversion instead of refusing', [r.json.status, r.json.aheadOfBlockers], ['moved', [{ ticket: 20, blocker: 12, title: 'T12' }]]);
  t = four({ 20: [12] });
  r = move(t, '12', '--at', '20');
  ok('a blocker placed at its dependent is no inversion', r.json.status === 'moved' && !('aheadOfBlockers' in r.json));
  t = four({ 11: [10] });
  r = move(t, '10', '--at', '12');
  same('--at reports a dependent left ahead of its moved blocker', r.json.aheadOfBlockers, [{ ticket: 11, blocker: 10, title: 'T10' }]);
  t = four({ 20: [12] });
  r = move(t, '20,12', '--at', '10');
  ok('--at refuses listed tickets that block each other in the wrong order', r.json.status === 'blocked' && r.json.conflicts[0].blocker === 12 && t.writes.length === 0);
  t = four({ 20: [12] });
  ok('the right order among them passes', move(t, '12,20', '--at', '10').json.status === 'moved');

  t = four({});
  move(t, '20', '--first');
  const reads = t.calls.filter((a) => a.some((x) => /dependencies/.test(x)));
  ok('both dependency lists are read, paginated', reads.length === 2 && reads.every((a) => a.includes('--paginate')));
}

// --- move --all: the whole order at once ---------------------------------------
{
  const all = (t, tickets, ...rest) => move(t, tickets, '--all', ...rest);
  let t = sixMap();
  let r = all(t, '12,10,11,20,21,22');
  same('--all applies the whole order', [r.code, r.json.status, openOrder(t)], [0, 'moved', [12, 10, 11, 20, 21, 22]]);
  same('only the ticket out of place is written, no edge for the trailing ones', t.writes, [['move', 12, 'before', 10]]);

  t = sixMap();
  r = all(t, '10,21,11,22,12,20');
  same('edge-less tickets are attached and placed', openOrder(t), [10, 21, 11, 22, 12, 20]);
  same('but not the last one, already in its place', t.writes.filter((w) => w[0] === 'attach'), [['attach', 21], ['attach', 22]]);

  t = sixMap();
  r = all(t, '22,21,20,12,11,10');
  same('a full reversal', [r.json.status, openOrder(t)], ['moved', [22, 21, 20, 12, 11, 10]]);
  t = makeTracker({ issues: six() });
  r = all(t, '22,10,11,12,20,21');
  same('a map with no edges', [r.json.status, openOrder(t)], ['moved', [22, 10, 11, 12, 20, 21]]);

  // closed sub-issues between the open ones do not get in the way
  t = makeTracker({ issues: [tk(10), tk(11), tk(12)], edges: [7000, 10, 7001, 11, 7002, 12] });
  all(t, '11,12,10');
  same('closed sub-issues are left alone', [openOrder(t), t.edges.filter((n) => n >= 7000)], [[11, 12, 10], [7000, 7001, 7002]]);

  t = sixMap();
  r = all(t, '10,11,12,20,21,22');
  ok('the current order is already', r.json.status === 'already' && t.writes.length === 0);
  t = sixMap({ filler: 97 });
  r = all(t, '10,21,11,12,20,22');
  same('at the cap', [r.json, t.writes.length], [{ status: 'no-slot', need: 1, free: 0 }, 0]);
  t = sixMap({ filler: 97 });
  same('at the cap with no edge needed', all(t, '11,10,12,20,21,22').json.status, 'moved');

  t = sixMap();
  r = all(t, '12,10,11');
  ok('a ticket left out is an error that names it', r.code === 1 && /#20, #21, #22/.test(r.json.reason) && t.writes.length === 0);
  t = sixMap({ deps: { 10: [12] } });
  r = all(t, '10,11,12,20,22,21');
  same('a blocked ticket ahead of its blocker is refused, also when it already was', [r.json, t.writes.length],
    [{ status: 'blocked', conflicts: [{ ticket: 10, blocker: 12, title: 'T12' }] }, 0]);

  t = sixMap();
  r = all(t, '12,10,11,20,21,22', '--check');
  same('--check answers ok and writes nothing', [r.code, r.json, t.writes.length], [0, { status: 'ok', order: [12, 10, 11, 20, 21, 22] }, 0]);
  t = sixMap({ deps: { 12: [11] } });
  same('--check reports the blockers', all(t, '12,10,11,20,21,22', '--check').json.status, 'blocked');
  same('one dependency list per ticket is enough', t.calls.filter((a) => a.some((x) => /dependencies/.test(x))).length, 6);
}

// --- move: errors -------------------------------------------------------------
{
  const bad = (argv, re, init) => {
    const t = sixMap(init);
    const r = move(t, ...argv);
    ok(`move error: ${argv.join(' ')} ${re}`, r.code === 1 && r.json.status === 'error' && re.test(r.json.reason) && !r.json.reason.includes('/trailhead:') && t.writes.length === 0);
  };
  bad(['99', '--first'], /#99/);
  bad(['10', '--before', '99'], /#99/);
  bad(['10', '--before', '10'], /#10/);
  bad(['10,11', '--at', '11'], /#11/);
  bad(['12', '--first'], /failed/, { fail: (a) => a.some((x) => /dependencies/.test(x)) });
  bad(['12', '--first'], /failed/, { fail: (a) => a.includes('.id') });

  let t = sixMap({ ignorePatch: true });
  let r = move(t, '12', '--first');
  ok('a re-read that does not match is an error', r.code === 1 && r.json.status === 'error' && /does not match/.test(r.json.reason));

  // another session changes the map between the write and the read-back
  t = sixMap({ meanwhile: (x) => { x.issues.push(tk(5)); } });
  r = move(t, '12', '--first');
  same('a ticket appearing meanwhile does not fail the move', [r.json.status, nums(r.json.tickets)], ['moved', [12, 10, 11, 5, 20, 21, 22]]);
  t = sixMap({ meanwhile: (x) => { x.issues.find((i) => i.number === 10).state = 'closed'; } });
  r = move(t, '12', '--first');
  same('a bystander closing meanwhile does not fail the move', [r.json.status, nums(r.json.tickets)], ['moved', [12, 11, 20, 21, 22]]);
  t = sixMap({ meanwhile: (x) => { x.issues.find((i) => i.number === 12).state = 'closed'; } });
  r = move(t, '12', '--first');
  ok('a moved ticket missing from the read-back is an error', r.code === 1 && /does not match/.test(r.json.reason));

  t = sixMap({ fail: (a) => a.includes('PATCH') });
  r = move(t, '21', '--first');
  same('a failed write lists what was already done', [r.code, r.json.status, r.json.attached, r.json.moved], [1, 'error', [21], []]);
  let patches = 0;
  t = sixMap({ fail: (a) => a.includes('PATCH') && ++patches === 2 });
  r = move(t, '11,12', '--first');
  same('and stops there', [r.json.attached, r.json.moved], [[], [11]]);

  t = sixMap();
  r = move(t, '12', '--first', '--repo', 'o/r');
  const writes = t.calls.filter((a) => a.includes('--method'));
  ok('with --repo the REST paths name it', writes.length === 1 && writes[0].includes('repos/o/r/issues/1/sub_issues/priority'));
  t = sixMap();
  move(t, '12', '--first');
  ok('without it gh fills the placeholders', t.calls.some((a) => a.includes('repos/{owner}/{repo}/issues/1/sub_issues/priority')));
}

// --- planMove (pure) ----------------------------------------------------------
{
  const rows = [{ number: 3, title: 'c', position: 1 }, { number: 5, title: 'e', position: null }];
  same('planMove: a plan names the attaches and the anchor', planMove({ rows, tickets: [5], mode: 'first', targets: [], free: 1 }),
    { status: 'ok', order: [5, 3], attach: [5], steps: [{ n: 5, anchor: { before: 3 } }], aheadOfBlockers: [] });
  ok('planMove: a stray ticket is an error', planMove({ rows, tickets: [9], mode: 'first', targets: [], free: 1 }).status === 'error');
  same('planMove: no slot', planMove({ rows, tickets: [5], mode: 'first', targets: [], free: 0 }), { status: 'no-slot', need: 1, free: 0 });
}

// --- move: usage --------------------------------------------------------------
for (const argv of [['--tickets', '1'], ['--first'], ['--tickets', '1,x', '--first'], ['--tickets', '1,1', '--first'], ['--tickets', '1', '--first', '--before', '2'],
  ['--tickets', '1', '--before', 'x'], ['--tickets', '1', '--at', ''], ['--tickets', '1', '--after'], ['--tickets', '1', '--all', '--first'], ['--tickets', '1', '--first', '--check'], ['--all']]) {
  const t = makeTracker();
  const r = run(t, ['move', '--map', '1', ...argv]);
  ok(`usage error exit 2: move ${argv.join(' ')}`, r.code === 2 && t.calls.length === 0);
}

// --- usage -------------------------------------------------------------------
for (const argv of [[], ['bogus'], ['show'], ['show', '--map', 'x'], ['show', '--map', '1', '--bogus'], ['show', '--map', '1', '--repo', 'nope'], ['show', '--map']]) {
  const t = makeTracker();
  const r = run(t, argv);
  ok(`usage error exit 2: ${argv.join(' ')}`, r.code === 2 && r.out === '' && r.errOut && t.calls.length === 0);
}

// --- end-to-end with a fake gh on PATH ---------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'map-order-'));
  const binDir = path.join(tmp, 'bin');
  fs.mkdirSync(binDir);
  const reply = makeTracker({ issues: [tk(10)], edges: [10] }).gh(['api', 'graphql', '-F', `map=${MAP}`, '-f', 'query=issues(', '-f', `label=trailhead:map-${MAP}`]).stdout;
  fs.writeFileSync(path.join(binDir, 'gh'), `#!/bin/sh\ncat <<'JSON'\n${reply}\nJSON\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: binDir + path.delimiter + process.env.PATH };
  const res = spawnSync('node', [scriptPath, 'show', '--map', String(MAP)], { encoding: 'utf8', env });
  same('e2e: show prints the order', nums(JSON.parse(res.stdout.trim()).tickets), [10]);
  ok('e2e: usage error exits 2', spawnSync('node', [scriptPath, '--bogus'], { encoding: 'utf8' }).status === 2);
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`map-order.test.js: ${passed} checks passed`);
