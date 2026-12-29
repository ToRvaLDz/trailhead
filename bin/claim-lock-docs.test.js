#!/usr/bin/env node
// Docs test for #441: a ticket is locked when a session claims it. Every claim and release
// point names _shared/claim-lock.md and the section it follows, each checked on its own
// line or section (never one search over a whole file), and the canonical section states
// the rules a session follows mid-work.
// Plain asserts, no framework. Run: node bin/claim-lock-docs.test.js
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
// The one line of `text` that contains `needle` (exactly one must exist).
function lineWith(text, needle, name) {
  const hits = text.split('\n').filter((l) => l.includes(needle));
  assert.strictEqual(hits.length, 1, `${name}: expected one line containing ${needle}, found ${hits.length}`);
  return hits[0];
}
// The text of `s` between two markers.
function between(s, from, to, name) {
  const a = s.indexOf(from);
  const b = to ? s.indexOf(to, a + 1) : s.length;
  assert.ok(a >= 0 && b > a, `${name}: markers not found`);
  return s.slice(a, b);
}
// A pointer names claim-lock.md and, right after it, the bold section heading.
const points = (section, heading) => new RegExp(`claim-lock\\.md\`?, \\*\\*${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\*\\*`).test(section);

const shared = read('_shared/claim-lock.md');
const teamwork = read('_shared/teamwork.md');
const work = read('trailhead-work/SKILL.md');
// A Resolve step is a first line plus its gate sub-bullets (#459): read it back as one line.
const joinResolve = (src) => src.replace(/^5\. \*\*Resolve\*\*.*(?:\n +- .*)*/gm, (step) => step.replace(/\n +- /g, ' '));
const engines = joinResolve(read('trailhead-work/references/ticket-engines.md'));
const auto = read('trailhead-work/references/auto.md');
const substrate = read('_shared/substrate.md');
const commands = read('_shared/substrate-commands.md');
const choices = read('_shared/choices.md');

// --- the shared section ---------------------------------------------------------
for (const h of ['## Claiming', '## Held by another session', '## Resolve', '## Releasing', '## Autonomous runs', '## Limits', '## By hand, when the helper is missing']) {
  ok(`shared: heading ${h}`, shared.includes(h));
}
for (const s of ['`acquired`', '`mine`', '`held`', '`unlocked`', '`taken`', '`gone`', '`free`', '`released`', '`absent`', '`not-yours`']) {
  ok(`shared: status ${s}`, shared.includes(s));
}
ok('shared: names the helper', shared.includes('trailhead-claim-lock.js'));
ok('shared: never git push, never a plain PATCH, updateRefs', /never `git push`/.test(shared) && /never a plain ref `PATCH`/.test(shared) && shared.includes('`updateRefs`'));
ok('shared: no hand-written lock', /never write one by hand/.test(shared));
ok('shared: calls never use the env -u wrapper, only the orchestrating session', /never through the `env -u CLAUDE_CODE_SESSION_ID` wrapper/.test(shared) && /Only the orchestrating session/.test(shared));

const claiming = between(shared, '## Claiming', '## Held by another session', 'shared claiming');
ok('claiming: lock, then assignee, then the re-check', /\*\*lock, then assignee, then the re-check for another login\*\*/.test(claiming));
const heldRow = lineWith(claiming, '| `held` |', 'claiming held row');
ok('claiming: held stops before edit, label, marker, work state and the assignee', /before any edit, any label change, any marker or work-state write, and before the assignee is touched/.test(heldRow));
ok('claiming: a free lock on a ticket already assigned to @me goes on silently', /already assigned to `@me` whose lock was free[^|]*goes on silently/.test(claiming));
ok('claiming: a failed or stopped claim releases, unassigning only what this session added', /run `release` before stopping/.test(claiming) && /Unassign only when this session added the assignee/.test(claiming) && /A `mine` answer is not released after a failed assign/.test(claiming));
ok('claiming: unlocked goes on with the assignee alone and says so', /`unlocked`[^|]*\|[^|]*\|[^|]*assignee alone and say so/.test(claiming));
ok('claiming: every entry route and the AFK batch', claiming.includes('`work <n>`') && claiming.includes('`resume <n>`') && claiming.includes('bare `work`') && claiming.includes('`quick "<text>"`') && /one claim lock per ticket before its spawn|one lock per ticket before its spawn/.test(claiming) && /dropped from the batch and named/.test(claiming));

const heldSec = between(shared, '## Held by another session', '## Resolve', 'shared held');
ok('held: human-owned, no delegate option', /no delegate option/.test(heldSec) && /human-owned/.test(heldSec));
ok('held: the question says another of the user\'s sessions, since when, session id secondary', /another of the user's sessions has held #<n> since <when>/.test(heldSec) && /raw session id/.test(heldSec) && /small second detail/.test(heldSec));
ok('held: leave it never removes the assignee for the same account', /the assignee is never removed/.test(heldSec));
ok('held: takeover names the lock that was shown, no re-read and retry', /takeover --lock <the lock that was shown>/.test(heldSec) && /never re-reads the ref and retries/.test(heldSec));
ok('held: a lost takeover stops, no second question, no assignee change', /Lost after a yes/.test(heldSec) && /no second question, no assignee change/.test(heldSec) && /at most once/.test(heldSec));
ok('held: gone re-reads the ticket, takes once, no second question', /Re-read the ticket: closed means stop/.test(heldSec) && /run `take` once/.test(heldSec) && /without a second question/.test(heldSec));
ok('held: unlocked after a yes goes on with the assignee alone', /already said yes: go on with the assignee alone/.test(heldSec));
ok('held: an unreadable lock is retried once, then one question, never a dead end', /run `take` again once, silently/.test(heldSec) && /working it on the assignee alone/.test(heldSec) && /Never a dead end, and never a silent fallback/.test(heldSec));
ok('held: leave it to them against another login releases and unassigns', /different login[\s\S]{0,80}releases our lock and unassigns/.test(heldSec));
ok('held: the claim question is not delegable in choices.md', /claim collision/.test(choices));

const resolveSec = between(shared, '## Resolve', '## Releasing', 'shared resolve');
ok('resolve: check before the comment and before integrating, release after the close', /Before the resolution comment is posted and before anything is integrated, run `check`/.test(resolveSec) && /After the close, run `release`/.test(resolveSec));
ok('resolve: free re-reads the ticket (closed, paused, foreign engine comment)', /`free`[^\n]*closed, paused, or carrying an engine comment this session did not write/.test(resolveSec));
ok('resolve: held posts and integrates nothing', /`held`[^\n]*Post nothing, integrate nothing/.test(resolveSec));

const releasing = between(shared, '## Releasing', '## Autonomous runs', 'shared releasing');
for (const p of ['Resolve (after the close)', 'abandon', 'every pause', 'plain `park`', 'split or supersede', 'out of scope', '"leave it to them" against another login', 'scope busy, or declined at the brief']) {
  ok(`releasing: lists ${p}`, releasing.includes(p));
}
ok('releasing: not-yours deletes nothing and does not unassign', /`not-yours`[^\n]*do not unassign/.test(releasing));
ok('releasing: unclaim unassigns only on released or absent', /unassign only on `released` or `absent`/.test(releasing));
ok('releasing: every pause releases, check first, held posts nothing, release after the label', /every pause releases, whether or not it keeps the assignee/.test(releasing) && /[Rr]un `check` first: on `held` post no `PAUSED` comment and no label/.test(releasing) && /The release comes after the label/.test(releasing));
ok('releasing: resume takes the lock before removing the label', /take the lock[^\n]*before removing the `trailhead:paused` label/.test(releasing));
ok('releasing: plain park releases itself, keep-claim never touches the lock', /Plain `park`[^\n]*releases the lock itself/.test(releasing) && /`--keep-claim` never touches the lock/.test(releasing));

const autonomous = between(shared, '## Autonomous runs', '## Limits', 'shared autonomous');
ok('autonomous: never asks, never parks a held ticket', /never asks and never `park`s a ticket another session holds/.test(autonomous));
ok('autonomous: adopt after resume, before any takeover', /auto-run\.js adopt` before any takeover/.test(autonomous));
ok('autonomous: takeover only when the holder is listed before the run\'s own entry', /listed in the record's `holders` \*\*before the run's own entry\*\*/.test(autonomous) && /Any other holder means skip/.test(autonomous));
ok('autonomous: start fresh skips and names, unlocked goes on with the assignee', /After "start fresh"/.test(autonomous) && /`unlocked`, the run goes on with the assignee alone and says so in the run-end summary/.test(autonomous));
ok('autonomous: check before merge, release at close, pause and hand-back; own ref is bookkeeping', /before `trailhead-auto-merge.js merge`/.test(autonomous) && /at a failure-budget pause and at hand-back/.test(autonomous) && /bookkeeping, not a rail action/.test(autonomous));
ok('autonomous: run end names the holder of skipped tickets', /`check` each skipped ticket that has no `NEEDS YOU` or `PAUSED` comment/.test(autonomous));

const limits = between(shared, '## Limits', '## By hand', 'shared limits');
ok('limits: two terminals, taken over, older install, closed by hand', /same conversation opened in two terminals/.test(limits) && /taken over learns it at its next check/.test(limits) && /older install takes no lock/.test(limits) && /closed by hand leaves its ref/.test(limits));
const byHand = shared.slice(shared.indexOf('## By hand'));
ok('by hand: today\'s assignee-only claim, said in one line', /assignee alone/.test(byHand) && /say so in one line/.test(byHand));

// --- call sites: teamwork.md ----------------------------------------------------
const step1 = line(teamwork, '1. **Before claiming', 'teamwork');
ok('teamwork step 1: "already yours" depends on the lock answer', points(step1, 'Held by another session') && /once the claim lock \(step 2\) answers `acquired` or `mine`, proceed silently/.test(step1) && !/is \*\*already yours\*\*, so proceed silently/.test(step1));
ok('teamwork step 2: lock first, then assign', points(line(teamwork, '2. **Claim it**', 'teamwork'), 'Claiming') && /take the claim lock first, then assign/.test(line(teamwork, '2. **Claim it**', 'teamwork')));
ok('teamwork step 3: leave it to them releases the lock', points(lineWith(teamwork, 'Do exactly what the user chooses', 'teamwork'), 'Releasing'));
ok('teamwork step 4: unclaim releases first', points(line(teamwork, '4. **Unclaim if you stop.**', 'teamwork'), 'Releasing'));
const pause = (teamwork.match(/^- \*\*Pause\*\*.*$/m) || [''])[0];
const resume = (teamwork.match(/^- \*\*Resume\*\*.*$/m) || [''])[0];
ok('teamwork pause: checked, then released after the label', points(pause, 'Releasing') && /claim lock is checked before the comment and released after the label/.test(pause));
ok('teamwork resume: lock before the label is removed', points(resume, 'Claiming') && /Take the claim lock first[\s\S]{0,300}remove the label/.test(resume));
ok('teamwork split step 3: the original releases its lock', points(line(teamwork, '3. **Supersede the original**', 'teamwork'), 'Releasing'));

// --- call sites: trailhead-work/SKILL.md -----------------------------------------
const step2 = line(work, '2. Choose the ticket', 'work');
ok('work step 2: lock before the assignee, stop on held', points(step2, 'Claiming') && /Take the claim lock before the assignee/.test(step2));
ok('work step 3: a decline at the brief releases', points(line(work, '3. **Brief the ticket', 'work'), 'Releasing'));
ok('work step 5: check before the resolution, release after the close', points(line(work, '5. Record the resolution', 'work'), 'Resolve'));
ok('work step 6: a dropped ticket releases', points(line(work, '6. Add newly-surfaced tickets', 'work'), 'Releasing'));
ok('work quick: locks the ticket it creates', points(line(work, 'A streamlined way', 'work'), 'Claiming'));

// --- call sites: ticket-engines.md (sliced by engine) ----------------------------
const researchEngine = between(engines, '## `research`', '## `prototype`', 'engines research');
ok('engines research: one lock per ticket before the spawn', points(researchEngine, 'Claiming'));
const buildEngine = between(engines, '## `build`', '## `bug`', 'engines build');
const bugEngine = between(engines, '## `bug`', '## `task`', 'engines bug');
ok('engines build Resolve: check and release', points(line(buildEngine, '5. **Resolve**', 'engines build'), 'Resolve'));
ok('engines bug Resolve: check and release', points(line(bugEngine, '5. **Resolve**', 'engines bug'), 'Resolve'));
ok('engines: the lock comes before the Disposition gate in both Resolve steps', [buildEngine, bugEngine].every((e) => { const l = line(e, '5. **Resolve**', 'engines'); return l.indexOf('**Claim lock (before') >= 0 && l.indexOf('**Claim lock (before') < l.indexOf('**Disposition gate'); }));

// --- call sites: substrate ------------------------------------------------------
ok('substrate: the Claim row takes the lock first', points(line(substrate, '| Claim |', 'substrate'), 'Claiming'));
ok('commands: claim command', points(lineWith(commands, '# claim (first the claim lock', 'commands'), 'Claiming'));
ok('commands: resolve command', points(lineWith(commands, '# resolve (claim-lock.md', 'commands'), 'Resolve'));
ok('commands: eager edge drop releases', points(line(commands, '**Eager edge drop at close', 'commands'), 'Releasing'));
const park = line(commands, 'An autonomous run parks a ticket for the human', 'commands');
ok('commands: park checks the lock, answers held, releases before the unassign', points(park, 'Releasing') && park.includes('{"status":"held","issue","lock","holder","since"}') && /releases the lock just before the unassign/.test(park));

// --- call sites: auto.md --------------------------------------------------------
const adoptLine = lineWith(auto, 'trailhead-auto-run.js adopt', 'auto');
ok('auto: adopt after a resume answer, before any claim or takeover', points(adoptLine, 'Autonomous runs') && /before any claim or takeover/.test(adoptLine));
ok('auto: a resumed ticket takes its lock before any write', points(lineWith(auto, 'A resumed ticket takes its claim lock before any write', 'auto'), 'Autonomous runs'));
const collision = line(auto, '- **Human-necessary decision**', 'auto');
ok('auto: a session-held lock is the exception to a claim collision', points(collision, 'Autonomous runs') && /never asks and never parks it/.test(collision));
ok('auto: the claim in the loop takes the lock first', points(lineWith(auto, '**Take `next`** if it is auto-workable', 'auto'), 'Autonomous runs'));
ok('auto: check before merge', points(lineWith(auto, 'trailhead-auto-merge.js merge --repo', 'auto'), 'Autonomous runs'));
ok('auto: the budget pause releases', points(lineWith(auto, 'pauses the stuck ticket keeping its claim', 'auto'), 'Releasing'));
const handBack = lineWith(auto, 'rather than relying on memory for the locks it still holds', 'auto');
ok('auto: hand-back releases and the calls skip the env -u wrapper', points(handBack, 'Autonomous runs') && /never use the `env -u` wrapper/.test(handBack));
ok('auto: run end names the holders and an unlocked run', points(lineWith(auto, 'Before the summary, `check` each skipped ticket', 'auto'), 'Autonomous runs'));

// --- the follow-up rules --------------------------------------------------------
ok('teamwork step 1: a named ticket of the user\'s own account also waits on the lock', /work it once the lock answers `acquired` or `mine`/.test(step1) && !/just work it/.test(step1));
ok('resolve: a session that went on without a lock is not stopped by its own check, pause included', /not a change of hands, so go on/.test(resolveSec) && /same exception applies to the check before a pause/.test(resolveSec));
ok('autonomous: a skip writes nothing, and a takeover outcome is skip, re-read or go on', /a skip writes nothing \(no comment, no label, no unassign\)/.test(autonomous) && /`held` means skip and name the new holder/.test(autonomous) && /without any question/.test(autonomous));
const resumeQuestion = lineWith(auto, 'whether to resume that run with its recorded choices', 'auto');
ok('auto: the resume-or-fresh question says fresh leaves crashed tickets skipped', /starting fresh leaves the crashed run's claimed tickets skipped, not resumed/.test(resumeQuestion));
const quickBullet = line(work, '- **Same isolation setup as `work`.**', 'work');
ok('work quick isolation bullet: lock before the assignee, stop on held', points(quickBullet, 'Claiming') && /claim lock before the assignee/.test(quickBullet));

// --- park sessions, unreadable holders, hand-back -----------------------------------
ok('releasing: park takes --session, and without it marks nothing', /It takes the same `--session <id>`[^\n]*reads the run's own lock as another holder and marks nothing/.test(releasing));
ok('commands park: --session, the lock checked after the read and before the label, released before the unassign', /It takes `--session <id>`[^\n]*marks nothing/.test(park) && /reads the ticket, checks the claim lock[^\n]*ensures the label/.test(park) && /releases the claim lock, unassigns `@me`/.test(park));
ok('auto: the park command shows the optional --session', /trailhead-needs-you\.js park --issue <n> --reason <text> --repo <owner\/name> \[--session <id>\]/.test(auto));
ok('releasing: a second error with a lock means do not unassign, only one without falls back', /`error` that carries a `lock`[^|]*do not unassign[^|]*`error` without `lock` goes on/.test(releasing) && /second `error` that carries a `lock`, do not unassign[^\n]*only an `error` without `lock` falls back to unassigning/.test(releasing));
ok('autonomous: hand-back releases every open in-scope ticket still assigned, plus slots, not from memory', /does not rely on memory[^.]*every open ticket in the run's scope still assigned to the user, plus the slot tickets/.test(autonomous) && /`absent` and `not-yours` change nothing/.test(autonomous));
ok('auto: hand-back releases from the tracker, not memory', /run `release` on every open ticket in the run's scope still assigned to you, plus the slot tickets, rather than relying on memory/.test(handBack));

for (const [name, text] of [['claim-lock.md', shared], ['teamwork.md', teamwork], ['SKILL.md', work], ['ticket-engines.md', engines], ['auto.md', auto], ['substrate.md', substrate], ['substrate-commands.md', commands]]) {
  ok(`${name}: no em-dash`, !text.includes(EM));
}
console.log(`claim-lock-docs.test.js: ${passed} checks passed`);
