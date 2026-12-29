#!/usr/bin/env node
// Docs test for #439: a closed decision is locked before a `Revisits:` line is written.
// Every writer, recorder and dropper points at _shared/revisit-lock.md, each checked on
// its own section (never one search over a whole file), and the maintainer's exception to
// the closed-target rule is stated the same way in both docs.
// Plain asserts, no framework. Run: node bin/revisit-lock-docs.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { readDoc } = require('./lib/split-blocks.js');

const root = path.resolve(__dirname, '..');
const SK = path.join(root, 'plugins', 'trailhead', 'skills');
const read = (rel) => readDoc(path.join(SK, rel));
let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };
const EM = String.fromCharCode(0x2014);

// The one line of `text` that starts with `prefix` (exactly one must exist).
function line(text, prefix, name) {
  const hits = text.split('\n').filter((l) => l.startsWith(prefix));
  assert.strictEqual(hits.length, 1, `${name}: expected one line starting ${prefix}, found ${hits.length}`);
  return hits[0];
}
// The text of `s` between two markers.
function between(s, from, to, name) {
  const a = s.indexOf(from);
  const b = s.indexOf(to, a + 1);
  assert.ok(a >= 0 && b > a, `${name}: markers not found`);
  return s.slice(a, b);
}
const points = (section, heading) => section.includes('revisit-lock.md') && section.includes(`(**${heading}**)`);

const shared = read('_shared/revisit-lock.md');
const chart = read('trailhead-chart/SKILL.md');
const inbox = read('trailhead-chart/references/inbox.md');
const engines = read('trailhead-work/references/ticket-engines.md');
const work = read('trailhead-work/SKILL.md');
const auto = read('trailhead-work/references/auto.md');
const audit = read('trailhead-manage/references/auditing.md');
const verify = read('_shared/techniques/verify.md');
const teamwork = read('_shared/teamwork.md');
const commands = read('_shared/substrate-commands.md');
const substrate = read('_shared/substrate.md');
const scope = read('_shared/surfaced-scope.md');

// --- the shared section ---------------------------------------------------------
for (const h of ['## Writers: acquire, then write, then check', '## Duplicates: flag both tickets', '## Recorders: the gate before recording', '## Droppers: release', '## A lock with no successor', '## Autonomous runs', '## By hand, when the helper is missing']) {
  ok(`shared: heading ${h}`, shared.includes(h));
}
for (const s of ['`tracked`', '`acquired`', '`held`', '`unlocked`', '`released`', '`absent`', '`kept`', '`not-yours`', '`duplicate-closed`', '`unprotected: true`']) {
  ok(`shared: status ${s}`, shared.includes(s));
}
ok('shared: names the helper', shared.includes('trailhead-revisit-lock.js'));
ok('shared: session identity joins both host ids and an anon id is passed back', /both when both are set/.test(shared) && /an `anon:` id as `session`/.test(shared) && /pass it back with `--session`/.test(shared));
ok('shared: the listing is GraphQL', /GraphQL/.test(shared) && !/lists the issues through REST/.test(shared));
ok('shared: an error is never "no duplicate"', /never read as "no duplicate"/.test(shared));
ok('shared: the park uses --keep-claim', shared.includes('park --keep-claim'));
ok('shared: the pointer line is exact', shared.includes('`Duplicate revisit tracked in: <open ticket url>`') && /nothing else/.test(shared));
ok('shared: the pointer follows the open ticket carrying the action', /posted only after the open ticket carries the action/.test(shared));
const both = between(shared, '**Both closed.**', '## Settling a duplicate', 'shared both-closed');
const order = ['Look for an open ticket', 'Ask whether to open', '`Surfaced from:`', '`Follows up:` naming both closed successors', 'No line in it starts with `Revisits:`', 'check --flag --tracked-in'].map((n) => both.indexOf(n));
ok('shared both-closed: look, ask, Surfaced from, Follows up, no Revisits line, then --tracked-in, in order', order.every((p, i) => p >= 0 && (i === 0 || p > order[i - 1])));
ok('shared both-closed: an ordinary task, never a decision', /ordinary `task` through `surfaced-scope.md`, never a `decision`/.test(both));
const gate = between(shared, '## Recorders', '## Droppers', 'shared gate');
ok('shared gate: single, this ticket, needsYou false', /`single`/.test(gate) && /this ticket/.test(gate) && /`needsYou` is false/.test(gate));
const held = between(shared, '## A lock with no successor', '## Autonomous runs', 'shared held');
ok('shared held: the ask shows since and the holder and recommends checking again', /`since`/.test(held) && /holder/.test(held) && /recommends \*\*checking again\*\*/.test(held));
ok('shared held: clearing only on an explicit yes', /Only on an explicit yes to clearing/.test(held));
const autonomous = between(shared, '## Autonomous runs', '## By hand', 'shared autonomous');
ok('shared autonomous: never writes the line, never acquire nor release --lock', /never writes a `Revisits:` line and never calls `acquire` or `release --lock`/.test(autonomous));
ok('shared autonomous: unlocked never means go on', /`unlocked` included/.test(autonomous));
ok('shared autonomous: duplicate-closed records a pending follow-up', /pending follow-up/.test(autonomous));
const byHand = shared.slice(shared.indexOf('## By hand'));
ok('shared by-hand: REST or search can miss a ticket of the last seconds', /REST or search listing can miss a ticket created in the last seconds/.test(byHand) && /GraphQL/.test(byHand) && /pause/.test(byHand));
ok('shared by-hand: no lock counts as unlocked', /treat the lock as `unlocked`/.test(byHand));

// --- writers --------------------------------------------------------------------
ok('writer: /trailhead:ticket revisit check', points(line(chart, '**Revisit check (a `decision` ticket).**', 'chart'), 'Writers'));
const diverge = between(line(engines, '1. **Diverge', 'engines'), 'Revisit check (always', 'Mapping the frontier', 'diverge');
ok('writer: decision engine Diverge, before Mapping the frontier', points(diverge, 'Writers'));
ok('writer: audit Revisit proposal', points(line(audit, '- **Revisit** →', 'audit'), 'Writers'));
ok('writer: verify routing (a violated constraint opens a revisit)', points(line(verify, '   **Routing.**', 'verify'), 'Writers'));

// --- recorders ------------------------------------------------------------------
ok('recorder: Converge', points(line(engines, '2. **Converge.**', 'engines'), 'Recorders'));
ok('recorder: Complete a revisit', points(line(engines, '4. **Complete a revisit.**', 'engines'), 'Recorders'));
ok('recorder: work Resolve step 5', points(line(work, '5. Record the resolution', 'work'), 'Recorders'));
ok('recorder: standalone grill', points(line(chart, 'Run a standalone **Grilling**', 'chart'), 'Recorders'));

// --- droppers -------------------------------------------------------------------
ok('dropper: eager edge drop', points(line(commands, '**Eager edge drop at close', 'commands'), 'Droppers'));
ok('dropper: split step 3', points(line(teamwork, '3. **Supersede the original**', 'teamwork'), 'Droppers'));
ok('dropper: audit Duplicate', points(line(audit, '- **Duplicate** →', 'audit'), 'Droppers'));
ok('dropper: audit Groupable', points(line(audit, '- **Groupable** →', 'audit'), 'Droppers'));
ok('dropper: work step 6', points(line(work, '6. Add newly-surfaced tickets', 'work'), 'Droppers'));
ok('dropper: inbox Out of scope', points(line(inbox, '- **Out of scope.**', 'inbox'), 'Droppers'));
ok('dropper: inbox Duplicate', points(line(inbox, '- **Duplicate.**', 'inbox'), 'Droppers'));

// --- the rest of the call sites -------------------------------------------------
const several = line(audit, '- **Several resolved successors of one decision**', 'audit');
ok('audit: several resolved successors, a proposal on an explicit yes, drift stays reported', /explicit yes/.test(several) && /drift/.test(several) && several.includes('--tracked-in') && several.includes('revisit-lock.md'));
const autoLine = line(auto, '- **Human-necessary decision**', 'auto');
ok('auto: restates the rule and points at the shared section', /never writes a `Revisits:` line and never calls `acquire` or `release --lock`/.test(autoLine) && autoLine.includes('revisit-lock.md'));
const needsYouLabel = line(substrate, '- **`trailhead:needs-you`**', 'substrate');
ok('substrate: needs-you also marks a duplicate revisit and keeps the claim', /duplicate revisit/.test(needsYouLabel) && /claim/.test(needsYouLabel) && needsYouLabel.includes('revisit-lock.md'));
const park = line(commands, 'An autonomous run parks a ticket for the human', 'commands');
ok('commands: park documents --keep-claim, closed ticket writes nothing', park.includes('--keep-claim') && /closed ticket writes nothing/.test(park) && park.includes('{"status":"closed","issue"}'));

// --- what counts as a successor (#458) ------------------------------------------
const dupes = between(shared, '## Duplicates: flag both tickets', '## Settling a duplicate', 'shared duplicates');
ok('successor: a close with no recorded reason counts', /closed with no recorded reason counts as completed/.test(dupes));
ok('successor by hand: only valid successors count, by the shared definition', /only valid successors \(\*\*Duplicates\*\*\) count/.test(byHand));
ok('successor by hand: reads state, close reason and labels of each match', /state, close reason and labels/.test(byHand));
const dedupe = line(audit, '2. **Search `Revisits:` first**', 'audit 4b');
ok('audit 4b: only a valid successor is already tracked', /a valid successor among the matches is reported as already tracked/.test(dedupe));
ok('audit 4b: says what is valid and points at the definition', /open, or closed as completed, and carries neither `trailhead:superseded` nor `trailhead:out-of-scope`/.test(dedupe) && points(dedupe, 'Duplicates'));
ok('audit 4b: a dropped ticket is ignored, nothing queued', /dropped ticket and is ignored/.test(dedupe) && /goes on to the buckets/.test(dedupe) && /not queued for `remove`/.test(dedupe));
ok('audit 4b: names the valid ticket when a dropped one also matches', /name the valid one/.test(dedupe));
ok('audit Revisit: same rule as step 4b', /only a valid successor counts, as in step 4b/.test(line(audit, '- **Revisit** →', 'audit')));

// --- the exception to the closed-target rule ------------------------------------
const POINTER = '`Duplicate revisit tracked in: <open ticket url>`';
const exception = line(scope, 'One exception, decided by the maintainer', 'scope');
ok('exception: surfaced-scope carries the exact pointer line', exception.includes(POINTER));
ok('exception: limited to "nothing else" and names revisit-lock.md', /nothing else/.test(exception) && exception.includes('revisit-lock.md'));
ok('exception: the general "do not write there" rule is still present', /\*\*Closed\*\* → do not write there/.test(scope));
ok('exception: the two docs agree', shared.includes(POINTER));

for (const [name, text] of [['revisit-lock.md', shared], ['surfaced-scope.md', scope], ['auditing.md', audit], ['auto.md', auto], ['substrate-commands.md', commands]]) {
  ok(`${name}: no em-dash`, !text.includes(EM));
}
console.log(`revisit-lock-docs.test.js: ${passed} checks passed`);
