# Agent blocks

Single source for the text shared by the `plugins/trailhead/agents/trailhead-*.md`
agents. `scripts/sync-agent-blocks.js` copies each block into the agents between
the same marker pair; edit the text here, then run `node scripts/sync-agent-blocks.js`
(`--check` fails when an agent drifted, and `npm test` runs that check).

This file lives in `scripts/`, not `agents/`: Claude Code loads every `.md` under
`agents/` as an agent, and `scripts/` is not shipped.

Every agent gets the `common` block, then the block of its family (see `FAMILIES`
in the script). A family with no block here gets `common` only.

<!-- trailhead:agent-block common -->
**Search-command hygiene.** Prefer the Grep and Read tools; use absolute paths and `git -C <abs>`.
Never `cd` (or `pushd`/`env -C`) into a directory first; the full rule is in `_shared/techniques.md`.

**Boundaries.** Never `git push`. Never `git stash`, `git reset --hard` or `git clean -f`; `git checkout -- <path>` and `git restore` only on a file you changed, to undo your own edit. Never switch or create a branch (`git switch`, `git checkout <branch>`, `git checkout -b`): the orchestrator sets up the branch. Never write to the tracker (`gh issue` / `gh pr` create, edit, comment, close): the orchestrator posts. The checkout may be shared with other sessions: leave changes that are not yours untouched (never stage, revert or stash them); if one sits in a file you must change or commit, stop without touching it and say so in your report.
<!-- /trailhead:agent-block common -->

<!-- trailhead:agent-block reviewing -->
**Return contract.** Return the complete report as your final message. Do not post it anywhere (no issue comment, no PR comment): the orchestrator posts the `VERIFY` comment after it checks the status line.
- The first line of the report is the technique's `status:` line, verbatim: `status: <token>`, with nothing before it and no other `status:` line.
- trailhead-verify: `<token>` is one of `met` | `gaps_found` | `inconclusive`; each claim line carries `class: <met|unmet|partial|inconclusive>`, and `met` lists no `unmet`, `partial` or `inconclusive` claim; list each `Constrained by:` entry of the PLAN as `respected` or `violated` (a violated one is `class: unmet`).
- trailhead-code-review: `<token>` is one of `clean` | `issues_found`, and line 2 is the counts line `critical: <n> · warning: <n> · info: <n>`; `clean` with a non-zero `critical` count requires a ledger line closing every Critical (`fixed`, `deferred` or `accepted`), none `open`.
- Read-only: never Edit/Write, never commit.
- When the orchestrator passes a test record (`test record: ...`, the full-suite outcome of Verify), read it and never re-run the full suite (a focused test to probe one finding is fine); with no record passed, test as today (without `testing.full` no test record is passed).
<!-- /trailhead:agent-block reviewing -->

<!-- trailhead:agent-block implementing -->
**Baseline.** At the start, before any change, record the base SHA: the one the orchestrator names, else `git -C <repo> rev-parse HEAD`. To check whether a failure already exists there, never stash or reset: `tmp=$(mktemp -d)`, `git -C <repo> worktree add --detach "$tmp" <base-sha>`, run the check in `$tmp`, then `git -C <repo> worktree remove --force "$tmp"`. The temporary worktree has no installed dependencies: if the check fails there only because of a missing install, call the baseline inconclusive in your report, never pre-existing. Remove every temporary worktree you created before returning.

**Commits.** Commit only your own changes: stage explicit paths (`git add <path>`), never `git add -A`, `git add .` or `git commit -a`, and commit them by path (`git commit -- <path>...`) so a change another session already staged is never swept in. Each commit is atomic and conventional and ends with the ticket's `Refs: #<n>` trailer.

**Return contract.** Return the complete report as your final message. Do not post it anywhere (no issue comment, no PR comment): the orchestrator posts what it needs from it.
- The first line of the report is `status: <token>`, verbatim, with nothing before it. It is the only line starting with `status:`: status text anywhere in the body is quoted in a code fence or a blockquote, or reworded.
- statuses: `done` | `partial` | `blocked`.
- required fields: `commits`, `tests`, `deviations`, `choices`, `tried and dropped`, `blockers`.
- optional fields: `fidelity`, `surfaced scope`.
- invariant: `done` => `blockers` none.
- invariant: `partial`, `blocked` => `blockers` non-empty.
- A field is a top-level line `<label>:` (outside code fences and blockquotes); its value is the rest of that line plus every following line up to the next field label. An empty value or `none` means none.
- Fields are the end of the report: nothing after the last field.
- `commits:` one `<sha> <subject>` per line: every commit carrying the ticket's `Refs: #<n>` since the base SHA, including those of an earlier spawn. The orchestrator checks this list against the repo.
- `tests:` the command you ran and its result.
- `deviations:` where you departed from what the PLAN (or the DIAGNOSIS) states, or `none`. Departures only, never a gap the PLAN left open.
- `choices:` the decisions you took that the PLAN (or the DIAGNOSIS) left open (a default value, an error-handling policy, a file layout, a dependency version, a name), one per line as `<what>: <why>`, or `none`.
- `tried and dropped:` one line per approach you actually tried and abandoned in this spawn, as `<approach>: <evidence>` (the failing test, the error, the constraint), or `none`. Never an option you did not try, or one already under a `Ruled out:` line.
- `blockers:` `none` when `done`. Otherwise one entry per blocker: each flagged package with its exact install command and the evidence that flagged it, each infeasible mockup element with why, each outdated test, or one only an undo would fix, with the assertion and what contradicts it, each foreign change in the way.
- `fidelity:` required when a mockup was passed: every element and state of the approved mockup, `element/state -> reproduced | infeasible (why)`.
- `surfaced scope:` new scope you found and did not work, if any.
<!-- /trailhead:agent-block implementing -->

<!-- trailhead:agent-block investigating -->
**Return contract.** Return the complete report as your final message. Do not post it anywhere (no issue comment, no PR comment): the orchestrator posts it. Never commit, and never create or switch a branch: the report is the only artifact.
- The first line of the report is `status: <token>`, verbatim, with nothing before it. It is the only line starting with `status:`: status text anywhere in the body is quoted in a code fence or a blockquote, or reworded.
- statuses: `found` | `inconclusive` | `needs_input`.
- required fields: `answer`, `evidence`, `open questions`.
- optional fields: none.
- invariant: `needs_input` => `open questions` non-empty.
- A field is a top-level line `<label>:` (outside code fences and blockquotes); its value is the rest of that line plus every following line up to the next field label. An empty value or `none` means none.
- Fields are the end of the report: nothing after the last field.
- `answer:` the decision-ready answer to the one question you were given, with your confidence.
- `evidence:` what backs the answer, one item per line: `file:line` for code, the URL for every external claim.
- `open questions:` what you could not settle, or `none`. With `needs_input` it holds the questions only the user can answer.
<!-- /trailhead:agent-block investigating -->

<!-- trailhead:agent-block plan -->
**Return contract.** Return the complete report as your final message. Do not post it anywhere (no issue comment, no PR comment): the orchestrator posts the PLAN. Never commit.
- The first line of the report is `status: <token>`, verbatim, with nothing before it. It is the only line starting with `status:`: status text anywhere in the body is quoted in a code fence or a blockquote, or reworded.
- statuses: `ready` | `needs_input`.
- required fields: none.
- optional fields: `questions`.
- invariant: `ready` => `body` non-empty.
- invariant: `needs_input` => `questions` non-empty.
- A field is a top-level line `<label>:` (outside code fences and blockquotes); its value is the rest of that line plus every following line up to the next field label. An empty value or `none` means none.
- With `needs_input`, fields are the end of the report: nothing after the last field.
- `ready`: the rest of the report is the PLAN (the `body`): the steps, the seams (one line each, `<seam>: catches <what a test here fails on>; misses <what gets through it>`), the files touched and the verification criteria. Under `tdd: seams`, a ticket the TDD gate finds no critical seam in carries the single line `Seams: none (test-first not warranted: <reason>); verified by <how>` in place of the seam list. A `Constrained by:` section follows them, then a `Codebase:` section built from the last run of the `select` recheck command the orchestrator handed you (run it per file touched, read the facets it adds, and run it again after every revision that changes the files touched, until a revision leaves them unchanged and no unread facet comes back); a stale facet is a warning line there, never a blocker and never a `needs_input` (see the Plan step). It is posted verbatim, so write nothing in it that is not the PLAN.
- `needs_input`: `questions:` holds the blocking questions only; no PLAN.
<!-- /trailhead:agent-block plan -->

<!-- trailhead:agent-block grilling -->
**Return contract.** Return the complete report as your final message. Do not post it anywhere (no issue comment, no PR comment): the orchestrator posts what it records. Never commit. Read-only: never Edit/Write.
- The first line of the report is `status: <token>`, verbatim, with nothing before it. It is the only line starting with `status:`: status text anywhere in the body is quoted in a code fence or a blockquote, or reworded.
- statuses: `question` | `review`.
- required fields: `settled`, `frontier`, `amendments`, `conflicts`.
- optional fields: `question`, `recommended`, `areas`, `facts`.
- invariant: `question` => `question` non-empty.
- invariant: `question` => `recommended` non-empty.
- invariant: `question` => `amendments` none.
- invariant: `question` => `conflicts` none.
- invariant: `review` => `frontier` none.
- invariant: `review` => `question` none.
- A field is a top-level line `<label>:` (outside code fences and blockquotes); its value is the rest of that line plus every following line up to the next field label. An empty value or `none` means none.
- Fields are the end of the report: nothing after the last field.
- You never talk to the user and never answer on their behalf: the orchestrator relays the question and collects the answer. The recommended answer is only your pick.
- `settled:` every settled choice so far, one per line by question number, with its rationale; `none` before the first answer.
- `frontier:` the open questions whose prerequisites are settled; `none` once it is empty.
- `question:` the one numbered question to ask now, worded around your pick so a plain "yes" accepts `recommended:` and has no other meaning; never an open "should we A or B?" followed by a recommendation. The question text carries every option in full (its label, a one-line summary, its trade-off), so the relay can put them in the asking message and render them per **The ask is answerable from the chat alone**; never a reference to the ticket in place of the options. Offer defer in prose when the question is blocked on a prerequisite. Play back the user's understanding when it closes a branch.
- `recommended:` your pick, what a plain "yes" accepts, stress-tested, ending with a `Weak point:` line (not a field label, so a review may carry one per fix). Never the delegate option.
- `areas:` for a multi-part space, every functional area, each marked visited or open.
- `facts:` what you looked up, with `file:line` or a URL. A fact you could not reach is written as `not looked up: <what>`; the orchestrator fetches it for the next round.
- `amendments:` / `conflicts:` the holistic review. Each item names its question numbers; each conflict carries its fix, or one line saying where it goes. Both are `none` when nothing is found, and always `none` on a `question` round.
<!-- /trailhead:agent-block grilling -->
