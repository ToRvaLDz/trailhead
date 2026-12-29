'use strict';
// Skill lines over 2000 characters are split into sub-bullets or paragraphs (#461).
// The docs tests assert on single lines, so they read the skill files through
// readDoc, which joins each split block back into its old single line.
// A block is listed here: renaming its first words, its last piece or its opening
// sentence in the skill file means updating this table too.
const fs = require('fs');
const path = require('path');

// Path under skills/ -> blocks in file order: `from` starts the first line,
// `to` starts the last piece, `opening` is the sentence the split added.
const SPLITS = {
  '_shared/configuration-reference.md': [
    { from: '**UAT setup.** `uat.setup` is an ordered', to: 'Write it nested' },
    { from: '**Two independent host facts govern this', to: 'On Codex the per-activity split' },
    { from: '**Pinned model review.** After an update', to: 'The check runs both' },
  ],
  '_shared/configuration.md': [
    { from: 'Load the effective config at the start o', to: 'The **keys, their values' },
  ],
  '_shared/out-of-scope.md': [
    { from: '*Out of scope* is for work ruled beyond ', to: 'It then **graduates' },
  ],
  '_shared/session-handoff.md': [
    { from: 'Name the next frontier ticket so the use', to: '**Describe `work` and `quick` correctly' },
    { from: '**If the frontier is empty**, that usual', to: '(The example is Italian;' },
    { from: '**Pending follow-up guard: re-pose it *b', to: 'Re-pose it **exactly once**' },
  ],
  '_shared/substrate-commands.md': [
    { from: '**Eager edge drop at close (superseded /', to: 'A ticket that carried a `Revisits:`' },
    { from: 'An autonomous run parks a ticket for the', to: 'Any failed or unparseable' },
  ],
  '_shared/teamwork.md': [
    { from: '- **`auto`** (default): resolve the mode', to: '`auto` is a **runtime',
      opening: 'Gates, in order: assigned-ticket pre-check, self-referential skip, remembered answer, the ask, resolution by repo shape.' },
    { from: '**Gitignored files in a new workspace.**', to: 'A resumed workspace' },
    { from: '- **Dependencies after a lockfile change', to: 'After the engine merges' },
    { from: '**Keeping the guard current (migration).', to: 'If the script is missing' },
    { from: '**The commit-msg git hook (host-independ', to: 'Report one result-oriented line:' },
  ],
  '_shared/techniques.md': [
    { from: '**Dispatch each technique to its trailhe', to: '**Never `cd` (or' },
    { from: '**Route every step through model-route.j', to: 'Two cases sit outside' },
  ],
  '_shared/techniques/acceptance-testing.md': [
    { from: '- **Pending UAT must stay tracked: a clo', to: '**Never close a user-facing' },
  ],
  '_shared/techniques/codebase-map.md': [
    { from: 'Give each agent read-only tools only (Re', to: 'Post the write-up' },
    { from: '**Keeping it fresh (incremental, not a r', to: 'A **full re-run**' },
  ],
  '_shared/techniques/grilling.md': [
    { from: '- **Holistic review before the final con', to: '**Format:**',
      opening: 'Gates, in order: report, fix for every non-working combination, the ask when something was found, re-confirmation, final play-back.' },
  ],
  '_shared/techniques/prototype.md': [
    { from: '**"Surface the mockup" means: put its li', to: 'A hook enforces this:' },
  ],
  '_shared/techniques/verify.md': [
    { from: '1. **Restate the goal.**', to: '**When the orchestrator passes',
      opening: "Parts, as written: ticket and `PLAN` criteria, required human steps, mockup fidelity, `PLAN` constraints, executor's choices." },
  ],
  'trailhead-capture/references/capture.md': [
    { from: '**Confirmation line.** Confirm the captu', to: 'Render the command' },
    { from: '**Map or whiteboard:** a capture that pr', to: '**When a capture creates' },
  ],
  'trailhead-chart/SKILL.md': [
    { from: 'Run a standalone **Grilling** (plus **Do', to: "**When the session's decision" },
  ],
  'trailhead-chart/references/charting.md': [
    { from: '3. **Create the map** (`trailhead:map`),', to: 'Finally, **ensure',
      opening: 'Gates, in order: coverage of every area, first-use repo setup, per-map label, active map, conventions, dashboard.' },
    { from: '4. **Create the tickets you can specify ', to: '**Ticket or fog.**',
      opening: 'Parts, as written: creation order, blocker wiring, cross-references, blocked label at creation, frontier sorting, ticket or fog.' },
    { from: "The tracker is the existing repo's (`gh`", to: 'Propose the values' },
  ],
  'trailhead-work/SKILL.md': [
    { from: '2. Choose the ticket.', to: 'If the ticket proves too big',
      opening: 'Parts, as written: pick, claim, isolation mode, scope check, session-ticket marker, commit-msg hook, UAT label backfill, needs-you sweep, isolated workspace, work state.' },
    { from: '- **First, resolve the effective isolati', to: 'If the header carries',
      opening: 'Parts, as written: assigned-ticket pre-check, remembered answer, the ask, resolution by repo shape, an explicit header.' },
    { from: '- **When the resolved mode is `worktree`', to: 'Set the workspace up silently',
      opening: 'Parts, as written: submodule escalation, `worktree` or `clone` setup, the gate a `clone` passes before cloning, the gitignored files copy.' },
    { from: '3. **Brief the ticket and confirm scope,', to: '**Under an autonomous run',
      opening: 'Parts, as written: the brief and its menu, a change held against the ticket, a deferred choice, the claim release on a decline, the autonomous run.' },
  ],
  'trailhead-work/references/auto.md': [
    { from: '2. **Resume an interrupted ticket first.', to: 'This is how an interrupted run',
      opening: 'Parts, as written: which tickets resume, the crash case, the missing checkpoint, where it resumes, an interrupted merge (runs before any resume), a slot ticket at `resolve`.' },
    { from: '**Under a `git: pr` convention the rail ', to: '**Isolation under a run:**' },
    { from: '**The Acceptance testing drive-mode ask ', to: 'Full protocol in' },
  ],
  'trailhead-work/references/ticket-engines.md': [
    { from: '1. **Diverge (the revisit check always; ', to: 'If a missing **fact**',
      opening: 'Gates, in order: revisit check, dedupe, the ask on a match, decision lock, option check.' },
    { from: '3. **Carry it into build.**', to: '**Never `gh issue close` a decision',
      opening: 'Gates, in order: a home for every piece of work, ticket grain, the split in the final confirmation, dispositions under `Revisits:`, the `Builds:` line, the close.' },
    { from: '4. **Complete a revisit.**', to: 'The record waits on',
      opening: 'Parts, as written: the map line swap, the `Revisited by:` comment, the order of the writes, the recorder gate (it comes before both).' },
    { from: '2. **Plan**:', to: '**The single exception:**',
      opening: 'Parts, as written: skill search and route, planner inputs, facet recheck, `PLAN` content, TDD gate, report check, plan review, undeclared-coupling check, sufficiency, coverage check, `Constrained by:`, `Codebase:`, pick stress-test, `lean` exception.' },
    { from: '- **Report (orchestrator).** Run the rep', to: 'Check `commits:` against',
      opening: 'Parts, as written: verdict, choices and deviations record, dropped approaches, fidelity and surfaced scope, `commits:` check.' },
    { from: '4. **Verify**: a `VERIFY` comment:', to: 'At a HITL checkpoint here',
      opening: 'Gates, in order: stale-base preflight and install, full test run and test record, Code review, Goal-backward verification, Acceptance testing, honest outcome.' },
    { from: '- **Report (orchestrator).** Run the rep', to: 'Check `commits:` against',
      opening: 'Parts, as written: verdict, choices and deviations record, dropped approaches, fidelity and surfaced scope, `commits:` check.' },
    { from: '4. **Verify**: a `VERIFY` comment:', to: 'At a HITL checkpoint here',
      opening: 'Gates, in order: stale-base preflight and install, full test run and test record, the repro, Code review, Goal-backward verification, Acceptance testing.' },
  ],
};

// Path under skills/ -> table rows whose tail became a paragraph below the table:
// `from` starts the row, `to` starts the paragraph, `pointer` is what the row got instead.
const ROWS = {
  '_shared/substrate.md': [
    { from: '| Blocking |', to: '**The three moves are one fact in three views',
      pointer: ' The **three moves are one fact in three views** rule is right below this table.' },
  ],
};

const bare = (line) => line.replace(/^\s*(?:- )?/, '');

function seek(lines, start, test, rel, what, text) {
  const at = lines.findIndex((line, i) => i >= start && test(line));
  if (at < 0) throw new Error(`split-blocks: ${rel}: ${what} not found: ${text}`);
  return at;
}

function joinBlock(rel, lines, start, { from, to, opening }) {
  const first = seek(lines, start, (l) => l.trimStart().startsWith(from), rel, 'from', from);
  const last = seek(lines, first + 1, (l) => bare(l).startsWith(to), rel, 'to', to);
  let head = lines[first];
  if (opening) {
    if (!head.endsWith(` ${opening}`)) throw new Error(`split-blocks: ${rel}: opening not found: ${opening}`);
    head = head.slice(0, -(opening.length + 1));
  }
  const pieces = lines.slice(first + 1, last + 1).filter((l) => l !== '').map(bare);
  const joined = [head, ...pieces].join(' ');
  return { lines: [...lines.slice(0, first), joined, ...lines.slice(last + 1)], next: first + 1 };
}

function joinRow(rel, lines, { from, to, pointer }) {
  const row = seek(lines, 0, (l) => l.startsWith(from), rel, 'row', from);
  const tail = seek(lines, row + 1, (l) => l.startsWith(to), rel, 'tail', to);
  const end = `${pointer} |`;
  if (!lines[row].endsWith(end)) throw new Error(`split-blocks: ${rel}: pointer not found: ${pointer}`);
  if (lines[tail - 1] !== '') throw new Error(`split-blocks: ${rel}: no blank line before: ${to}`);
  const joined = `${lines[row].slice(0, -end.length)} ${lines[tail]} |`;
  return [...lines.slice(0, row), joined, ...lines.slice(row + 1, tail - 1), ...lines.slice(tail + 1)];
}

function joinBlocks(rel, text, { splits = SPLITS, rows = ROWS } = {}) {
  const blocks = splits[rel] || [];
  const tails = rows[rel] || [];
  if (blocks.length === 0 && tails.length === 0) return text;
  const joined = blocks.reduce(
    (state, block) => joinBlock(rel, state.lines, state.next, block),
    { lines: text.split('\n'), next: 0 },
  );
  return tails.reduce((lines, row) => joinRow(rel, lines, row), joined.lines).join('\n');
}

function readDoc(file) {
  const text = fs.readFileSync(file, 'utf8');
  const parts = path.resolve(file).split(path.sep);
  const at = parts.lastIndexOf('skills');
  return at < 0 ? text : joinBlocks(parts.slice(at + 1).join('/'), text);
}

module.exports = { SPLITS, joinBlocks, readDoc };
