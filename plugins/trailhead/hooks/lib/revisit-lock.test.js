#!/usr/bin/env node
// Tests for templates/trailhead-revisit-lock.js. Run: node revisit-lock.test.js
// No framework: plain asserts, same style as needs-you.test.js.
//
// Layers covered:
//   1. main() against a fake tracker behind an injected `gh`.
//   2. End-to-end: the script itself with a fake `gh` on PATH.
const assert = require('assert');
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const scriptPath = path.resolve(__dirname, '..', '..', 'templates', 'trailhead-revisit-lock.js');
const { main, pointsAt } = require(scriptPath);

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

const REPO = 'o/r';

// --- fake tracker ------------------------------------------------------------
// issues: REST issue objects as the real listing returns them (state, state_reason,
// labels as objects, html_url, body, pull_request on a PR). failOn names a step.
const issue = (number, body, extra = {}) => ({
  number,
  html_url: `https://github.com/${REPO}/issues/${number}`,
  state: 'open',
  state_reason: null,
  labels: [],
  body,
  ...extra,
});
const closed = (number, body, reason = 'completed', extra = {}) => issue(number, body, { state: 'closed', state_reason: reason, ...extra });

function makeTracker(init = {}) {
  const t = { issues: init.issues || [], failOn: init.failOn || null, badJson: !!init.badJson, calls: [] };
  const res = (stdout, status = 0, stderr = '') => ({ status, stdout, stderr });
  t.gh = (args) => {
    t.calls.push(args.join(' '));
    if (args[0] === 'api' && args.includes('--paginate') && /\/issues\?/.test(args[args.length - 1])) {
      if (t.failOn === 'list') return res('', 1, 'gh: HTTP 502');
      if (t.badJson) return res('not json');
      // --slurp wraps the pages in one outer array: split in pages of two.
      const pages = [];
      for (let i = 0; i < t.issues.length; i += 2) pages.push(t.issues.slice(i, i + 2));
      return res(JSON.stringify(pages));
    }
    return res('', 1, 'unexpected call');
  };
  return t;
}

function run(t, argv, extra = {}) {
  let out = '';
  let errOut = '';
  const code = main(argv, { gh: t.gh, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { errOut += s; } }, ...extra });
  let json = null;
  try { json = JSON.parse(out.trim()); } catch { /* not json */ }
  return { code, out, json, errOut };
}

const check = (n = 5) => ['check', '--decision', String(n), '--repo', REPO];
const numbers = (r) => r.json.successors.map((s) => s.number);

// --- matching: pointsAt ----------------------------------------------------------
{
  const at = (body, n = 39) => pointsAt(body, n, REPO);
  ok('a bare #n on a Revisits line matches', at('Revisits: #39'));
  ok('#39 does not match #391', !at('Revisits: #391'));
  ok('#39 does not match a longer number elsewhere on the line', !at('Revisits: #3 and #139'));
  ok('a same-repo URL matches', at(`Revisits: https://github.com/${REPO}/issues/39`));
  ok('the repo name is compared case-insensitively', at('Revisits: https://github.com/O/R/issues/39'));
  ok('another repo URL does not match', !at('Revisits: https://github.com/x/y/issues/39'));
  ok('a URL wins over a bare #n in its link title', !at(`Revisits: [#39 wrong](https://github.com/${REPO}/issues/7)`));
  ok('a URL to #39 matches though the title names another', at(`Revisits: [#7 title](https://github.com/${REPO}/issues/39)`));
  ok('a prose mention is not a pointer', !at('This revisits #39 and Revisits #39'));
  ok('a mid-line Revisits: is not a pointer', !at('see Revisits: #39'));
  ok('an indented line is not a pointer', !at('  Revisits: #39'));
  ok('the line may sit anywhere in the body', at('intro\r\n\r\nRevisits: #39\r\nmore'));
  ok('a URL to a longer number does not match', !at(`Revisits: https://github.com/${REPO}/issues/391`));
  ok('a null body never matches', !at(null));
}

// --- check: statuses ---------------------------------------------------------------
{
  const r = run(makeTracker({ issues: [issue(2, 'nothing here')] }), check());
  ok('no successor is none, keep null', r.code === 0 && r.json.status === 'none' && r.json.keep === null && r.json.successors.length === 0 && r.json.decision === 5);
  ok('one JSON line on stdout', r.out.trim().split('\n').length === 1);
}
{
  const r = run(makeTracker({ issues: [issue(9, 'Revisits: #5')] }), check());
  ok('one open successor is single', r.code === 0 && r.json.status === 'single' && r.json.keep === 9);
  ok('the successor carries number, url, state, resolved, needsYou', JSON.stringify(r.json.successors[0]) === JSON.stringify({ number: 9, url: `https://github.com/${REPO}/issues/9`, state: 'open', resolved: false, needsYou: false }));
}
{
  const r = run(makeTracker({ issues: [closed(7, 'Revisits: #5')] }), check());
  ok('one closed-as-completed successor is single and resolved', r.json.status === 'single' && r.json.successors[0].state === 'closed' && r.json.successors[0].resolved === true);
  const rn = run(makeTracker({ issues: [closed(7, 'Revisits: #5', null)] }), check());
  ok('a closed successor with a null reason is valid', rn.json.status === 'single');
}
{
  const r = run(makeTracker({ issues: [issue(12, 'Revisits: #5'), issue(9, 'Revisits: #5'), issue(15, 'Revisits: #5')] }), check());
  ok('several successors, one open at least: duplicate', r.code === 0 && r.json.status === 'duplicate' && JSON.stringify(numbers(r)) === '[9,12,15]');
  ok('keep is the lowest number', r.json.keep === 9);
}
{
  const r = run(makeTracker({ issues: [issue(12, 'Revisits: #5'), closed(9, 'Revisits: #5')] }), check());
  ok('one open and one closed successor is duplicate', r.json.status === 'duplicate' && r.json.keep === 9);
  const tc = makeTracker({ issues: [closed(12, 'Revisits: #5'), closed(9, 'Revisits: #5')] });
  const rc = run(tc, check());
  ok('all closed successors are duplicate-closed', rc.code === 0 && rc.json.status === 'duplicate-closed' && rc.json.keep === 9);
  ok('check only reads: one listing call, no write', tc.calls.length === 1 && !tc.calls.some((c) => /--method|issue (comment|edit)/.test(c)));
}

// --- check: which tickets count --------------------------------------------------
{
  const dropped = [
    closed(11, 'Revisits: #5', 'duplicate'),
    closed(12, 'Revisits: #5', 'not_planned'),
    closed(13, 'Revisits: #5', 'completed', { labels: [{ name: 'trailhead:superseded' }] }),
    issue(14, 'Revisits: #5', { labels: [{ name: 'trailhead:out-of-scope' }] }),
  ];
  const r = run(makeTracker({ issues: [...dropped, issue(20, 'Revisits: #5')] }), check());
  ok('duplicate, not_planned, superseded and out-of-scope are dropped', r.json.status === 'single' && r.json.keep === 20);
  const rn = run(makeTracker({ issues: dropped }), check());
  ok('only dropped tickets leave none', rn.json.status === 'none');
}
{
  const t = makeTracker({ issues: [
    issue(30, 'Revisits: #5', { pull_request: { url: 'x' } }),
    issue(31, 'Revisits: #50'),
    issue(32, 'Revisits: https://github.com/x/y/issues/5'),
    issue(33, `Revisits: [#5 title](https://github.com/${REPO}/issues/6)`),
    issue(34, 'I may revisit #5 later'),
    issue(35, 'Revisits: #5'),
  ] });
  const r = run(t, check());
  ok('a pull request, other numbers, another repo, a link title and prose do not count', JSON.stringify(numbers(r)) === '[35]');
}
{
  const r = run(makeTracker({ issues: [issue(9, 'Revisits: #5', { labels: [{ name: 'trailhead:needs-you' }] })] }), check());
  ok('needsYou is true when the ticket carries the label', r.json.successors[0].needsYou === true);
}
{
  const many = Array.from({ length: 7 }, (_, k) => issue(100 + k, k === 6 ? 'Revisits: #5' : 'x'));
  ok('every page of the listing is read', numbers(run(makeTracker({ issues: many }), check())).join() === '106');
}

// --- check: errors -----------------------------------------------------------------
{
  const t = makeTracker({ issues: [issue(9, 'Revisits: #5')], failOn: 'list' });
  const r = run(t, check());
  ok('a failed listing is an error, exit 1, never none', r.code === 1 && r.json.status === 'error' && /listing failed/.test(r.json.reason));
  const rb = run(makeTracker({ badJson: true }), check());
  ok('an unparseable listing is an error', rb.code === 1 && rb.json.status === 'error');
  const ro = run({ gh: () => ({ status: 0, stdout: '{"a":1}', stderr: '' }) }, check());
  ok('an unexpected listing shape is an error', ro.code === 1 && ro.json.status === 'error');
}

// --- usage -------------------------------------------------------------------------
for (const argv of [[], ['bogus'], ['check'], ['check', '--repo', REPO], ['check', '--decision', '5'], ['check', '--decision', 'x', '--repo', REPO],
  ['check', '--decision', '0', '--repo', REPO], ['check', '--decision', '5', '--repo', 'nope'], ['check', '--decision', '5', '--repo', REPO, '--bogus', '1'],
  ['check', '--decision']]) {
  const t = makeTracker();
  const r = run(t, argv);
  ok(`usage error exit 2: ${argv.join(' ')}`, r.code === 2 && t.calls.length === 0 && r.errOut.length > 0);
}

// --- end-to-end with a fake gh on PATH ---------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'revisit-lock-'));
  const binDir = path.join(tmp, 'bin');
  fs.mkdirSync(binDir);
  const listing = path.join(tmp, 'listing.json');
  fs.writeFileSync(listing, JSON.stringify([[issue(9, 'Revisits: #5')]]));
  fs.writeFileSync(path.join(binDir, 'gh'), `#!/bin/sh\ncat "${listing}"\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: binDir + path.delimiter + process.env.PATH };
  const res = spawnSync('node', [scriptPath, ...check()], { encoding: 'utf8', env });
  ok('e2e: check prints one JSON line, exit 0', res.status === 0 && JSON.parse(res.stdout.trim()).status === 'single');
  fs.writeFileSync(path.join(binDir, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const bad = spawnSync('node', [scriptPath, ...check()], { encoding: 'utf8', env });
  ok('e2e: gh failing exits 1 with an error line', bad.status === 1 && JSON.parse(bad.stdout.trim()).status === 'error');
  ok('e2e: usage error exits 2', spawnSync('node', [scriptPath, '--bogus'], { encoding: 'utf8' }).status === 2);
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`revisit-lock.test.js: ${passed} checks passed`);
