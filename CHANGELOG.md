# Changelog

All notable changes to trailhead are recorded here. This project follows [Semantic Versioning](https://semver.org).

## Unreleased

### Added
- **The audit looks up outside revisit conditions, if you say so (#457).** It now lists the `Revisit if:` conditions it cannot judge from the code or the tracker, split into those a public page can answer and those only you can. It offers one online lookup for the former, showing the exact questions first, and records each result with its link in a comment on the dashboard issue, so the next audit shows when it was last checked. A decision can note where to look, with `(check: <link>)`.

### Changed
- **The default Codex models move to the current generation (#463).** They are now `gpt-6.2-sol` (strong, `high`), `gpt-6.1-terra` (standard, `medium`) and `gpt-6-luna` (fast, `low`). With a ChatGPT account, Codex refused `gpt-5.6-sol` and, on CLI 0.164.0, `gpt-5.6-terra`; `gpt-5.6-luna` still answers but is legacy. `gpt-6.2-sol` needs an up-to-date Codex CLI: 0.164.0 refuses it with a message that blames the account ("not supported when using Codex with a ChatGPT account"), and 0.180.0 answers. If your config pins an old default you are offered the update, with its effort kept; after updating a Codex pin, re-run the installer for Codex. Other pins are left alone. If you earlier chose to keep older pins, Claude ones included, you are asked once more.

### Fixed
- **Picking per key on Codex no longer skips old Claude pins (#465).** The config menu there does not ask the Claude keys, and once you had answered the offer was not made again on either host, so those pins stayed old. Now you are asked about each one before that: the new default, another Claude id, or keep it.
- **A cut or partial read can no longer hide a rule in the skill files (#461).** The 45 lines over 2000 characters are split into short sub-bullets and paragraphs, with no rule added, dropped or reworded, and steps with several gates now open by listing them. A test keeps every skill line within the limit.
- **Picking per key on Claude Code no longer skips old Codex pins (#464).** The config menu there does not ask the Codex keys, and once you had answered the offer was not made again, so those pins stayed old. Now you are asked about each one before that: the new default, another id, or keep it. If you change any, re-run the installer for Codex.
- **A facet's date no longer moves over changes nobody looked at (#460).** Patching or restamping a codebase facet moved its date over every file it cites, also those changed since the old date that nobody had read, and the audit then reported it as current. Each of those files now needs a short reason on the `Codebase:` line of the resolution comment ("version bump only" is enough), and the ticket stays held until it has one. The first facet check lists the files before anything is patched, so run it first. A facet another ticket moved in the meantime is named with `moved by #<n>`. A plain check no longer clears a pending facet: only the check of the comment does.
- **A ticket no longer closes without its codebase facet check (#459).** The rule was only written text, and a session that read the step cut short never saw it. A new facet guard holds `gh issue close` of a `build` or `bug` ticket whose check never ran, is older than its commits or left facets pending, and the two Resolve steps are now split into short lines so no part of them is cut off. On a host without hooks the written step stays the only path.
- **Checking or deleting a secret file no longer loses the whole command (#454).** `test` (also `[` / `[[`), `rm`, `touch` and `chmod` may now name a secret file, also inside a longer command: none of them prints its content. Recursive `rm` stays blocked. Two reads that got through are now blocked: `cat<.env`, with `<` glued to the word before it, and `git check-ignore --stdin < .env`.
- **A secret file named by a glob, braces or a variable is blocked (#455).** `head .env*`, `cat .env{,.local}` and `f=.env; cat "$f"` used to get through: the secret-read guard now asks you to write the file name plainly, also behind a wrapper such as `timeout 5 bash -c '...'`. `ls -la .env*`, `find . -name ".env*"` (the bare verbs only, not `sudo ls`), quoted patterns and checks such as `test -f "$f"` still pass. Some harmless commands are blocked as well, for example `cp .env{.example,}` (write `cp .env.example .env`).
- **The installer no longer wipes a settings file it cannot read (#456).** With a syntax error in `settings.json` or `hooks.json`, or a `config.toml` it had no permission to read, install, update and uninstall replaced the file and lost your settings. Now they stop before changing anything and name the file to fix.
- **A dropped ticket no longer hides a revisit condition (#458).** The audit reported a closed decision as already tracked when the ticket revisiting it had been superseded, ruled out of scope, or closed as not planned or as a duplicate. Now it ignores that ticket, checks the condition again and can propose the revisit.

## 0.27.0 (2026-12-24)

### Why
A map's tickets now follow a more accurate order of execution, and you can change it just by saying so. Picking up a paused ticket is safer too: trailhead checks what changed in the meantime and does not repeat what already failed.

### Added
- **Tickets in a more accurate working order (#450).** Each map now keeps an order of execution, separate from the issue numbers. A new map creates its tickets in the order they should be worked. When a ticket joins a map later, trailhead compares it with the open ones and, if it should be done before some of them, proposes its place with the reason; otherwise it goes last. The map, the panel, the recommended ticket and `/trailhead:auto` all follow the order.
- **`/trailhead:reorder [map]`.** If the order is not right, trailhead proposes a complete one with the reason for each change, and writes it only on your yes. Without a map number it asks which map when several are open. To move a single ticket just say `put #450 before #412` (`after` and `first` work too), or name several: `put #450 and #451 before #412`. An order that puts a ticket ahead of its open blocker is refused, naming the blocker.
- **A resume checks what landed since the pause (#446).** The checkpoint records the commit the work stood on. If later commits touched the files of the plan, trailhead says which ones, and plans again when the next step no longer holds. Checkpoints written before this version skip the check and say so.
- **Failed attempts are remembered (#448).** The executor and fix agents report the approaches they tried and dropped, with the evidence. They stay on the ticket and in the pause checkpoint, so the next agent or session does not retry them without a new reason.
- **Silenced checks are reported (#449).** The code review reports each new `@ts-ignore`, `eslint-disable`, `# noqa` and the like, and each check turned down in its config, unless the ticket, the plan or a concrete limit of a tool explains it. It is Critical when the silenced error points at a real bug.

### Changed
- **An outdated test stops the work instead of bending the code (#447).** When a recorded decision or an earlier deliberate change contradicts an existing test, the agent reports it and you decide whether to update the test or fix the code. No earlier commit is undone just to turn a test green. An autonomous run parks the ticket for you.

### Fixed
- **Tickets whose code lives in a submodule.** The codebase check at the end of a ticket, the code review, the verify step and the audit now also find commits that name the ticket as `Refs: owner/repo#123`. Before, only `Refs: #123` counted.
- **False update notice.** The update check reads the version from the installed plugin files. It could announce a version you already had when Claude Code's own record was behind.

## 0.26.0 (2026-12-22)

### Why
You can now decide how hard each step thinks on Claude models, for example more on planning and review and less on the rest. Until now only Codex had this setting.

### Added
- **Reasoning effort per step on Claude Code.** A `models.*` key takes a bare model id or `{"model": "<id>", "effort": "<level>"}`, with `low`, `medium`, `high`, `xhigh` or `max`. An effort with no model keeps the step on its default model. `grill` follows the effort of `plan` until it has its own, and Fix follows `execute`. The Manual path of `/trailhead:config` asks for it. It needs Claude Code 2.1.292 or later.

### Changed
- **Pinned-model review.** It also recognises Claude keys written as `{model, effort}`, and updating one leaves its effort as it was.

With no effort set, nothing changes: Claude Code picks the level, and the High, Balanced and Low profiles set none. An unknown level never stops a step: it runs without the effort and trailhead warns you once.

## 0.25.0 (2026-12-22)

### Why
Anthropic released Claude Opus 5.6 and Sonnet 5.6 at the same prices as the 5.5 models, so trailhead now uses them by default. Claude Code is turning its advisor off from 2027-01-05, so trailhead no longer recommends it. The review also points out files a ticket changed that its plan never mentioned.

### Changed
- **Opus 5.6 and Sonnet 5.6 by default.** The strong model tier now resolves to `claude-opus-5-6` and the standard tier to `claude-sonnet-5-6`. The High, Balanced and Low profiles assign the same tiers as before, and Haiku 5.5 and the Codex models are unchanged. A config that pins an older default gets the pinned-model review offer, and the Manual menus offer the 5.6 and 5.5 versions, plus `claude-fable-5-2`.

### Added
- **Files outside the plan are reported (#445).** The code review lists the files a ticket's commits changed and reports those its plan never named, unless the plan needed that change or a project convention explains it. It is Critical when it changes behaviour the ticket did not ask to change. The executor declares such files in its report.

### Removed
- **Advisor pairing.** Claude Code has deprecated the advisor and turns it off from 2027-01-05. The Models step and the site no longer suggest it, and the executor, fix and debug agents no longer consult it. trailhead never changed your settings: if you set `advisorModel` yourself, you can remove it.

### Docs
- The README tables stack into one column, so they read well on a phone.

## 0.24.0 (2026-12-16)

### Why
You can run several sessions on one GitHub account without two of them working the same ticket. A green result is also harder to fake: the review catches a test that was weakened to pass, and checks run on freshly installed dependencies after a lockfile change.

### Added
- **Claim lock between your own sessions (#441).** A session that claims a ticket also takes a lock on it. A second session of the same account finds the lock, touches nothing and asks whether to leave the ticket or take it over. Pausing, parking or closing the ticket releases the lock, and a resumed autonomous run takes back only its own.
- **Lock on a revisited decision (#439, #442).** Reopening a closed decision locks it first, so two sessions cannot write two competing successors. Duplicates that already exist are both flagged for you to settle.
- **Weakened tests are reported (#443).** The code review lists the tests that existed before the ticket and that its commits changed, and reports each one loosened, skipped or deleted with no reason in the ticket or the plan. It is Critical when that behaviour was not meant to change. The executor reports every such test it touched.

### Changed
- **Dependencies reinstalled after a lockfile change (#438).** When a sync changes a lockfile, trailhead runs the project's own install before any check or test, and reports a failed install apart from a test failure. A check's result is the exit status of the command itself, never of a pipe into `tail` or `grep`.
- **A new ticket says where it landed.** Every report of a newly opened ticket names its map, or the whiteboard.

### Fixed
- **Secret-read guard (#435).** It now sees files behind upload operands (`curl -d @.env`, `-F f=@.env`), `env -S` payloads and `bash -lc` strings, and blocks launcher strings, scripts piped to a shell and expansions that reach a secret file.
- **Commit guard (#437, #444).** It reads clustered options (`-am`, `-qm`), checks commits behind `flock`, and no longer blocks a valid commit whose message comes from a shell variable or substitution.
- **Signed commits (#436).** The helpers no longer misread git output when `log.showSignature` is on.

### Docs
- The README badges count 25 commands and 12 guardrail hooks.

## 0.23.0 (2026-12-14)

### Why
After every ticket trailhead now tells you which one to take next and why, so you no longer have to ask. The pick follows what was just done and what is still open, not the order GitHub lists tickets in.

### Changed
- **Reasoned next-ticket recommendation.** The handoff, bare `/trailhead:work`, the map and whiteboard views and the close of `new`/`adopt` recommend one ticket with a one-line reason, ranked on the live tracker: the ticket the last one closed unblocked or continues, else the one that unblocks the most work, else a logical prerequisite, else the oldest as a declared tie-break. The other ready tickets stay listed as alternatives, and the ranking is recomputed after splits and new tickets.

### Docs
- The configuration page describes the per-ticket TDD gate under `tdd: seams`.

## 0.22.0 (2026-12-10)

### Why
Maps reach a finished screen or feature in fewer, larger tickets, and test-first runs only where it pays. A new command folds an over-split map back into deliverables, and a guard keeps bare Design canvas links out of tickets and questions.

### Added
- **`/trailhead:regroup`.** Proposes, one group at a time, merging the open unclaimed build tickets that make up one screen or feature into a single ticket, with the cycles it saves. On a yes it supersedes the originals (`Merged from:`) like the audit's groupable merge. It never runs under auto.
- **Per-ticket TDD gate under `tdd: seams` (the default).** The plan names test-first seams only for critical logic (pure logic, security, bug regressions, documented invariants). A UI, glue or config ticket carries `Seams: none (...)` with how it is verified instead and adds no new tests. No coverage target. The red is no longer committed on its own: one commit per behaviour, test and code together.
- **Canvas-link guard (#433).** A hook blocks bare Design canvas links in `gh` writes and in questions, so every link deep-links to the ticket's page or artboard.

### Changed
- **Ticket grain.** `split`, charting and captures size a ticket as one screen or one feature with one UAT, not one session's worth of work.

### Fixed
- **Mockup deep links everywhere (#433).** Every message and the ticket record link mockups to their page and artboards, not only the final report.

## 0.21.1 (2026-12-04)

### Why
The map panel now works on Windows: it no longer fails to start git and gh, compares checkout paths the way Windows writes them, and its tests pass there. A held panel press survives a plugin reload, and two guards close bypasses.

### Fixed
- **Panel on Windows (#401, #429, #431, #432).** Spawns no longer go through the POSIX `env`, so the panel stops reporting "gh not installed"; a failed spawn names the binary that failed. Root comparisons fold separators and drive-letter case (`C:\x` and `C:/x` are one checkout), path helpers split on both separators and keep Windows roots, and the git fallback accepts Windows toplevels, so sibling clones and auto-run slots are found again.
- **Mod test suite on Windows (#430).** The fakes map engine-resolved paths back to POSIX, so the suite runs green on Windows.
- **Held panel press across a reload (#405).** A press held while a queued `/reload-plugins` replaces the mod at turn end is kept and sent once, never read as a leftover, never lost to a reload that killed its sender.
- **Commit guard (#378).** `git commit` behind a separator, subshell or wrapper is checked; escaped-quote and `xargs -I` messages it cannot read fail open.
- **Secret-read guard (#377).** Input redirects with an fd prefix (`3<file`) are blocked like plain ones.
- **Mockup links open where the work is (#433).** Under `design: artifacts`, every reported mockup link deep-links to the ticket's page and to each artboard on the canvas, not to the bare canvas.

## 0.21.0 (2026-12-04)

### Why
trailhead now looks outside itself: it can suggest an existing agent skill when a map or a change needs one, and it shows how to pair a cheaper model with a stronger advisor. Steps pinned to the session model run in their own agent, which keeps the main context and its cost down.

### Added
- **Skill discovery (#426, #427, #428).** While charting and planning a build or bug, trailhead looks for an installable agent skill that fits the work: the host's built-in skill search first, then a `skills` CLI only if it is already installed (trailhead never installs one). A match is offered and installed only on a yes; a declined one is not proposed again (`.trailhead/skills-declined.json`), and a failed search never blocks the work. Skills that duplicate the engine (planning, ticket tracking, grilling, code review, debugging, TDD) are never suggested. On by default; `skills.search: off` turns it off, also from a new guided-setup step.
- **Advisor pairing (#379).** The executor, fix and debug agents consult an available advisor after two failed attempts at the same step and before their report, and carry on unchanged without one. The Models step and the site recommend `execute` on Sonnet with a Fable advisor, and explain that the advisor is session-wide, so it should be stronger than every step model: Fable, not Opus. Claude Code only.
- **New to Git and GitHub (#389).** Getting started explains repo, issue and commit in trailhead's terms and walks from a new account to a passing `gh auth status`.

### Changed
- **A step pinned to the session model runs in its own agent.** A `models.*` key that resolved to the session model used to run inline, so the planner's reads stayed in the main context and every later turn paid for them again. On Claude Code such a step now spawns its agent; only `inherit session` runs inline.
- **Gemini CLI removed from plan review.** Google replaced Gemini CLI with Antigravity CLI (`agy`), which stays in the roster. A `plan_review` list still naming `gemini` reports it as unknown.

### Fixed
- **Grilling options in full (#425).** The message that asks the question now carries every option in full, so a host that shows only the closing message (Claude Code desktop) never leaves you with labels alone.

### Docs
- **Installer from a checkout (#407).** CONTRIBUTING explains how to run the installer from inside a trailhead checkout.

## 0.20.0 (2026-11-27)

### Why
Decisions now carry their weight forward: what a decision binds reaches the plan and the verify of later work, a revisited decision is tracked end to end, and the codebase map stays true to the files a ticket touches. The guards close more bypasses, and trailhead can update itself from the map panel.

### Added
- **Decision binds (#386).** Each `Decisions so far` line opens with a `binds:` part. The PLAN lists the map decisions it must respect under `Constrained by:`, and Verify checks each one against the code; a violated one blocks the pass until the code changes or the decision is revisited.
- **Revisiting a decision (#384, #391, #392).** A decision records the options it ruled out and what would trigger a revisit. `ticket` and `work` ask whether a new decision revisits a closed one, and only a yes writes `Revisits:`. When the successor resolves, it replaces the older line in `Decisions so far`, leaves a `Revisited by:` comment on the older decision, and puts the builds on the older answer to you; `audit` classes a revisited decision as evolved.
- **Choices record (#387).** Executor and fix reports carry a required `choices:` field for every open point they settled on their own. The ticket keeps an append-only record of choices and deviations on its latest `EXECUTE` comment, and Verify checks each choice against the ticket and the map decisions.
- **Codebase facets cite their files (#394, #395, #396).** Each facet names 1 to 5 load-bearing files on a `Cites:` line. Plan reads only the facets citing the files the change touches, Resolve checks those facets before the close (patched or restamped with a reason), and `audit` offers a backfill for unstamped or uncited facets.
- **Outward guard (#393).** A release, package publish or tag push is blocked while the session's ticket is closed, superseded, paused or out of scope; plain `git push` and dry runs pass. Registered on Codex too.
- **Update from the map panel (#400).** When a newer trailhead is available, the panel shows an `update to X.Y.Z` button that runs `/trailhead:update`. Claude Code with the mod only.
- **Session title for every command.** `/trailhead:auto` titles the session at once (`auto · map #<n>`), and any other trailhead command titles a session with no ticket as `trailhead · <verb>`.

### Fixed
- **Pending human steps hold the close.** A step only a human can do (a store declaration, a legal review, an apply on production) is a verify claim: the code is integrated, but the ticket closes only once you confirm each step, else it is parked needs-you with the steps as a checklist.
- **Closed ticket as a destination (#406).** Before writing findings, notes or follow-ups onto an existing ticket or map, trailhead checks it is open; a closed one gets a new ticket carrying `Surfaced from:` and `Follows up:` instead.
- **Commit guard (#375).** It finds `git commit` behind git's global value options (`-C <dir>`, `-c key=value`, …).
- **Secret guards (#374, #376, #381).** `doas`, every `sudo` value flag and `env -S` payloads are peeled; a `jq` program is no longer read as a file; tracked placeholder files can be exempted with `secretRead.exempt` when the read is the whole command.
- **Update heads-up on Claude Code (#398).** Without the full trailhead statusline active, the session-start hook announces an available update itself, also from a subdirectory session.
- **Statusline (#382).** The auto-compact window env accepts `k`/`m` suffixes and ignores absurd digit runs.

### Docs
- The README is a short landing page; the full documentation lives on the site.

## 0.19.0 (2026-11-12)

### Why
The session now says which ticket it is on: the Claude Code mod renames it after the ticket and step in play, and a round of fixes keeps that title right when sessions share a checkout, change repo or work in a submodule clone.

### Added
- **Session title (#373).** With the mod, the session is renamed `#<n> · <step>: <title>` (for example `#373 · execute: Rename the session…`), updated on each prompt and at session start, never mid-turn. A title set by hand is kept until the step changes; a resolved ticket shows `#<n> ✓ closed` on the next prompt; a parallel `auto` run shows its run label. Claude Code only.

### Fixed
- **Shared state file (#373).** Another session's state taking over the shared `.trailhead/work-state.json` keeps this session's title instead of marking its ticket closed.
- **A `cd` into another repo (#373).** No state in another repo is no longer read as the ticket closing: `✓ closed` shows only when the state goes away in the repo the title was set in.
- **Starting a ticket (#373).** `/trailhead:work|resume|quick <n>`, the map panel's press included, titles the session at once (`#<n>: <title>`, with the panel row's title) instead of on the next prompt; the step joins on the following prompt.
- **Submodule clones (#373).** The work-state lookup also finds a ticket working in a clone of a superrepo's submodule (`../<submodule repo>-t<n>`, the `isolation: clone` layout for a path-bound app), so its status line and title show it in play.

## 0.18.1 (2026-11-09)

### Why
A small fix release: trailhead stops leaving its runtime files as untracked noise in a project, and the Codex install finds its helpers wherever `CODEX_HOME` points.

### Fixed
- **Runtime files out of git (#371).** Every file trailhead writes under `.trailhead/` is kept out of git by the directory's own `.trailhead/.gitignore` (everything but `config.json`), so a fresh project no longer shows them as untracked. Your root `.gitignore` is no longer edited, and a `.trailhead` path symlinked outside the project is refused.
- **Codex with a custom `CODEX_HOME` (#372).** The projected engine text points at `CODEX_HOME` instead of a fixed `~/.codex`, so the helpers are no longer skipped when Codex lives elsewhere.
- **Map panel write check (#370).** A load error in the mod's git-env module now fails its parity test instead of skipping it. A write verb inside quoted text still counts as a tracker write (one extra panel read); this is now documented.

## 0.18.0 (2026-11-05)

### Why
This release keeps heavy test suites from starving the machine: runs go through one machine-wide queue with a result cache, the engine runs the full suite once per ticket, and a new hook blocks the bare command. Reviews check more and prove more, the inbox can wait on a reporter, and a round of fixes keeps writes on the right repository and the right checkout, on forks, under inherited git variables and on Codex.

### Added
- **Machine-wide test queue (#362).** With `testing.full` set, the engine runs the suite through `trailhead-test-run.js`: at most `testing.maxParallel` heavy runs at once across every session and worktree, and a green result cached by tree, command and repository so identical code is not tested twice.
- **Test guard (#364).** A Bash call that runs the bare `testing.full` command is blocked, pointing at focused tests or the queue helper. trailhead now ships ten hooks.
- **Inbox needs-info (#354).** An issue waiting on its reporter is parked with the `trailhead:needs-info` label and its question posted first, leaves the queue, and comes back in its own inbox section with a timeout.
- **Wider code review (#352, #355, #359).** Review flags guards against states the stack cannot reach, checks CI/CD pipeline reliability when workflow files change, and lists the repo's standards files in the reviewer's brief.
- **Stamped codebase facets (#360).** Each facet of the codebase map carries the commit it is true at, and the audit reports the stale ones.
- **Plan and TDD evidence (#356, #357).** Every PLAN seam states what it catches and what it misses, and a forced mutation must be shown to have landed before its red is trusted.
- **Map panel sections.** Each section of the panel has its own colour, glyph and gutter.

### Changed
- **Full suite once per ticket (#363).** Execute and Fix run focused tests only; Verify runs the full suite once for the tree and records it, and reviewing agents read that record instead of running it again.
- **Plan review budget (#353).** A reviewer whose estimated prompt is over 65% of its context window is skipped and recorded in `PLAN-REVIEW`; `plan_review.context` overrides a reviewer CLI's window.
- **Bulk-created tickets (#361).** Tickets created together reference each other only by real issue numbers.
- **Inbox docs (#366).** The docs state that every inbox move needs an explicit yes.

### Fixed
- **Issue writes in a fork (#351).** A fork whose `gh` default is the parent is detected before the first tracker write, captures included, so a write no longer lands on the parent repository.
- **Inherited git variables (#349).** An inherited `GIT_DIR` and the other repo-location variables no longer steer the `git` and `gh` spawns of templates, hooks, the mod and the statusline to the wrong checkout.
- **Codex subagents (#350).** Every engine subagent on Codex is spawned with forking off, so it does not inherit the parent conversation.
- **Plan reviewer time limit (#368).** Every plan reviewer call runs through a bounded helper; the whole reviewer process group is stopped on a hang-up, and an argument list too long for launch is caught.
- **Grilling asks (#358, #365).** A yes always accepts the recommended answer, and the options asked about are shown in chat once instead of only on the ticket.
- **Map panel refresh (#326, #369).** A multi-line Bash tracker write refreshes the panel, and a heredoc body no longer counts as a write.
- **Map panel on a deleted checkout (#347).** The panel names the missing folder instead of saying `gh` is not installed, and re-pins to a live checkout.
- **Map panel on a new desktop session (#348).** `/trailhead:panel` as the first message of a desktop session opens the panel instead of closing the one just auto-opened, and a panel never drawn is never reported closed. A desktop session starts at its first message, so the panel still cannot appear before anything is typed.
- **Global config on Codex.** A Codex install or update no longer deletes `<codexHome>/trailhead/config.json`, and the test queue, test guard, plan review, inbox, base preflight, UAT setup and isolation copy read that file on Codex instead of `~/.claude`.
- **Needs-you mark.** A closed ticket drops the mark.

## 0.17.0 (2026-10-30)

### Why
This release lets automations open trailhead tickets: a scriptable capture helper and a composite GitHub Action give CI bots the same labels, trust check and dedupe a session gets. Grilling moves onto its own agent with a configurable model, every engine step is routed through one model helper, and a round of fixes from real usage keeps dependents, panels and moved checkouts in order.

### Added
- **Capture Action for CI bots (#334, #341).** `ToRvaLDz/trailhead/actions/capture@v0.17.0` opens a whiteboard or map ticket from a workflow (inputs map 1:1 to the helper flags, outputs `issue`, `url`, `status`), with a `dedupe-key` so a re-run returns the existing issue. Under `GITHUB_TOKEN` the post-create trust check retries the label events read and fails closed when no trailhead label can be verified.
- **Scriptable capture helper (#332).** `templates/trailhead-capture.js` opens a `bug`, `todo`, `seed` or `idea` from a script with the full wiring: trust check, dedupe key, secret scan, label read-back and native sub-issue edge, with a one-line JSON result and exit codes.
- **Trusted automation labellers (#333).** A session trusts tickets labelled by an automation or an allowlisted labeller, and the inbox triage lists the quarantined issues it did not trust.
- **Grilling on its own agent (#323, #324).** Grilling rounds run on the new `trailhead-grill` agent with the session as orchestrator, on the `models.grill` model (unset follows `models.plan`; on Codex the projected agent is pinned via `models.codex.grill`).
- **gh auth preflight (#328).** Session start flags an invalid `GITHUB_TOKEN`/`GH_TOKEN` shadowing the gh login, once, and reports a missing gh login after a 401.
- **Moved checkouts found by remote (#329).** A panel `work` or `resume` press whose pinned checkout moved finds it again by its origin remote, asking when several checkouts match.
- **Compact capture reference (#330).** Captures load a short reference instead of the full core; the dashboard helper gains `--update-only`, so a capture refreshes the dashboard but never creates one.
- **My in-progress tickets in the panel.** The map panel's In progress group lists the tickets you hold on every open map and on the whiteboard, each naming where it lives, and sits first under the maps list.

### Changed
- **Every engine step routed through one helper (#325).** `model-route.js` decides inline vs dispatch for each engine step, and the Codex `trailhead-fix` agent is pinned on the execute model.
- **Unset model keys use the Balanced default.** An unset `models.*` key no longer inherits the session model: a Sonnet session now plans on the Balanced default; inline runs only when the resolved model is the session's.
- **Grilling review proposes a fix per conflict.** Every combination of choices that does not work together carries its fix (or a reason none exists); accepting a risk is never the proposed fix.

### Fixed
- **Dependents unblock at every resolve (#322).** Resolving a whiteboard ticket, or any ticket through `work` or `quick`, now unblocks its dependents.
- **Map panel on a fresh session (#321).** The panel stays pending until a surface is attached instead of failing with no-surface.
- **Numbered lists in issue bodies (#331).** Removing an entry from a numbered list renumbers the rest and keeps loose-list spacing, style and continuation paragraphs.
- **Tickets surfaced mid-work.** They are routed to the current map, or to another open map when the topic is plainly its own, instead of silently falling back to the whiteboard.
- **Background agent reports without a prompt.** `trailhead-report-status.js --task-output` reads the report from the agent transcript itself, so checking it no longer needs a `bash -c` script and its permission prompt.

## 0.16.1 (2026-10-27)

### Why
A fix release. trailhead now honours a custom config directory everywhere (`CLAUDE_CONFIG_DIR` on Claude Code, the Codex home on Codex), Codex users get commands in their own form from runtime notices, and the secret-read guard and the report checker close gaps found in real use.

### Changed
- **Charting turns phrasable areas into tickets.** An area that can already be phrased as a ticket is charted as one instead of staying fog, and fog that becomes specifiable graduates in one batch.
- **A decision opens its build tickets before it closes.** The resolution names every ticket that carries the work (`Builds:`), and the audit flags a decision that built nothing without saying why.
- **Docs.** The README (en, it) and the site name the global config location per host, the Codex form of the model review offer and its ack location, and the secret-read guard's wider coverage; the auto docs separate the intro from the comparison with `work`.

### Fixed
- **Model review offer on Codex (#267).** The pinned model review named `/trailhead:config`, which does not exist on Codex; it now renders `$trailhead config` there and reads and acknowledges the global config under the Codex home. A static test fails on any new Claude command literal in runtime code that ships to Codex.
- **`CLAUDE_CONFIG_DIR` honoured everywhere (#318, #319, #320).** Template lookups on npm installs, the statusline install and its credential read, and the Codex projection of config-dir prose no longer assume `~/.claude`.
- **Secret-read guard (#316).** A nested shell (`bash -c`) or `eval` behind a command wrapper (`env`, `nice`, `timeout`, `nohup`, `sudo`, `stdbuf`, `time`, `setsid`, `doas`) next to a secret-looking path is blocked, and the `-f`/`--file` value of `grep`, `sed` and `awk` is checked as a file.
- **Report checker fails closed (#317).** A review reported `clean` or `met` while listing open findings, or with a Critical ledger line it cannot parse, is no longer accepted.
- **Map panel (#314, #315).** A closed ticket no longer shows as held with its dependents blocked, and a read in flight is no longer dropped when the pin moves within the same repo.

## 0.16.0 (2026-10-22)

### Why
This release turns `/trailhead:auto` into a run you can leave alone: it works tickets in up to four parallel slots, merges verified branches locally, parks what needs you and writes every record as it goes, so you come back to a report instead of a stalled session. Around it, the Claude Code map panel learns to follow the repo and the ticket in play wherever the session goes, and the guards close a few holes found in real use.

### Added
- **Parallel slots for the autonomous run (#283).** `/trailhead:auto` asks how many tickets to keep in flight (1 to 4, 2 proposed). Above one slot each ticket gets its own `trailhead/t<n>` worktree next to the checkout (an explicit `clone` stays a clone, a superrepo escalates to a clone), every engine step runs as a background agent for its slot, and a freed slot takes the next oldest ticket.
- **Run scope and oldest-first order (#280).** A run asks its scope first (one map, the whiteboard or everything, each with its frontier count; `/trailhead:auto <n>` skips the ask) and works the oldest workable ticket first, one map at a time by ascending number, the whiteboard last.
- **Local merge and unblocking (#286).** Under `git: main` a verified slot branch is merged into the local trunk (fast-forward, else a merge commit), one at a time after the stale-base check, never pushed; then the ticket resolves and its dependents unblock (`templates/trailhead-auto-merge.js`, `templates/trailhead-unblock.js`).
- **Merge tickets for unmerged branches (#287).** A conflicting slot branch is left untouched with its workspace, and the run opens or updates one needs-you merge ticket per map (or for the whiteboard) listing each branch, its conflicting files and a suggested merge order.
- **`trailhead:needs-you` (#282, #285).** A ticket whose next step needs you (a decision, fog, a safety-rail action such as a push or release, a stale-base stop, a failing UAT setup, a non-converging plan review) is parked at once with a `NEEDS YOU` comment and the new label, and the run moves on. Later runs skip it; a `work` or `quick` claim clears it. The map panel lists these tickets first, in a `Needs you` group.
- **External review rounds per run (#284).** A run asks how many cross-AI plan review rounds to allow (as configured, 1, 2, 3 or until convergence, hard ceiling 5); a plan whose blocking concerns survive is parked needs-you with the concerns quoted in full.
- **Records as it goes, UAT follow-ups (#281).** Every record (engine comments, commits, UAT follow-ups, `NEEDS YOU` comments, merge tickets, `PAUSED` checkpoints) lands on the tracker when it arises; human-only acceptance steps go to a UAT follow-up so the parent can resolve. Each run ends with a run report in chat, also posted on each touched map.
- **Run record survives compaction (#295).** The run's choices and its skip and unmerged lists are kept in the gitignored `.trailhead/auto-run.json` (`templates/trailhead-auto-run.js`), re-read after a compaction and offered for resume in a new session.
- **The run in the mod (#296).** The band and the status line show an autonomous run (`auto · <done> done · <n> in flight · <k> needs you · <p> paused`) and a resume hint after an interrupted run.
- **Holistic review before a grilling closes (#301).** Every grilling round reviews the whole set of choices before the final confirmation, proposing amendments where answers do not fit together. Each pick the agent offers is now stress-tested first, with its weak point stated, and inbox closes are gated on the user.
- **Cancel a queued ticket from the panel (#304).** A `work` or `resume` press during a running turn is held by the panel and can be cancelled before anything is sent.
- **Open-ticket total (#307).** The map panel and `/trailhead:map` show the open tickets across every open map plus the whiteboard.
- **Labels guard (#308).** A new guard blocks a `gh issue create` whose ticket label set is incomplete (`trailhead:ticket`, exactly one type, exactly one destination), so a ticket can no longer be born invisible to every map. Installed on Claude Code and Codex; trailhead now ships nine hooks.
- **Resume from the panel (#272).** Paused tickets get a `resume` button in the map pane.

### Changed
- **The autonomous run is introduced at the entry points (#288, #313).** The README (en, it), the landing page and Getting started present `/trailhead:auto`; its sections open with what it is for, when to use it over `/trailhead:work`, a run example, and a note on the main checkout a parallel run merges into.
- **The panel's work press moves into the pinned repo (#312).** A `work` or `resume` press from a session that drifted out of the pinned repo now starts the ticket there (`templates/trailhead-checkout-in.js`) instead of refusing.
- **Statusline context meter tracks real compaction (#266).** The meter now measures against Claude Code's auto-compact threshold (compaction window and overrides read from the environment and settings) instead of a fixed 80% of the window.
- **Fresh panel lists after a write (#277, #291).** Open tickets and UAT follow-ups are read through GraphQL instead of the lagging search index, so a ticket just opened or closed shows at once.
- **Singleton lookups fail closed (#274).** The dashboard, codebase and conventions lookups stop and name the duplicates instead of silently taking the first match.

### Fixed
- **Esc during an autonomous run (#300).** An interrupt writes nothing and leaves the same trace as a crash; the next `/trailhead:auto` writes the missing `PAUSED` checkpoint and resumes each ticket in its workspace.
- **Interactive work beside a parallel run (#303).** Another session's ticket marker no longer blocks a slot merge, and the band shows a live foreign session's ticket as in another session rather than orphaned.
- **Map panel repo and ticket tracking (#268, #269, #270, #271, #299, #305, #306).** The panel pins its repo instead of following the session cwd, finds the work state in an isolated worktree or clone, shows a work state set mid-session, recognises a repo created mid-session, keeps refreshing after a dropped timer, follows the whiteboard ticket in play, and `/trailhead:panel` shows a pane the auto-open left undrawn.
- **Secret-read guard gaps (#273, #275, #276).** Commands carried in command-valued git config (`-c`, `git config` writes) and backslash-escaped paths such as `cat \.env` are now caught.
- **Docs drift (#297).** The auto docs test and the three docs agree again on the never-picks-skip rule.

## 0.15.0 (2026-10-15)

### Why
This release comes from running the engine on real tickets: the engine agents now work inside hard boundaries and hand back reports the engine can read, the shell guards stop tripping on harmless commands while catching wrapped installs, and acceptance testing gets a stale-base preflight, a configurable setup step and a skip option. On Claude Code, the map panel learns about paused tickets, pending UAT, per-map counts and the whiteboard.

### Added
- **Dashboard view in the map panel (#264).** A `Whiteboard` row above the maps list, with its `N open / M` counts (name-only when they cannot be read), shows the repo index in place of a map: a link to the pinned `trailhead:dashboard` issue, every open map (a click opens it) and the whiteboard's open tickets as Frontier / In progress / Blocked with a `work` button per frontier ticket. `map` goes back, the mode survives `/clear`, and the old header `dashboard` button is gone.
- **Open and total counts per map in the panel (#260).** The maps list shows `N open / M` next to every map, read in one GraphQL call, and the whiteboard heading reads `Whiteboard · N open · M assigned`. A failed counts read falls back to names only, never an error.
- **`trailhead:uat` label and a UAT group in the panel (#261).** Pending UAT follow-ups carry the new `trailhead:uat` marker label (a marker, never a frontier filter) and show in the panel as their own UAT group with a `tests <parent> #<n>` line and a `work` button. A new `templates/trailhead-uat-backfill.js` tags existing follow-ups that have a `UAT of:` line, at first-use setup and once per clone at work-start.
- **Paused group and "this session" mark in the panel (#259).** `/trailhead:pause` now adds a `trailhead:paused` label, `/trailhead:resume` or a new claim removes it, and the panel lists such tickets under `Paused · n` with no `work` button. The ticket your own session is working is marked `▸` + `this session`, even when another session in the same checkout overwrites the shared work state file.
- **`isolation.copy` copies gitignored files into new workspaces (#242).** A worktree or clone created for a ticket now receives the gitignored files named in `isolation.copy` (for example `.env.local`) before any install, through `templates/trailhead-isolation-copy.js`. It never overwrites, rejects unsafe paths, and when the key is unset suggests candidates from tracked `*.example` / `*.sample` files and offers once to save the key.
- **Stale-base preflight with `preflight.checks` (#243).** Before UAT and before integration, `templates/trailhead-base-preflight.js` measures how far the working base is behind the trunk, syncs it, re-runs the tests and runs the commands listed in `preflight.checks` (for example a migration-timestamp check). It stops on a conflict or a failing check and fails closed on anything it cannot verify.
- **UAT setup from project config, `uat.setup` and `uat.accounts` (#252).** Acceptance testing now prepares the environment before the drive-mode ask, running the steps in `uat.setup` through `templates/trailhead-uat-setup.js`: a step whose `check` passes is skipped, a failure stops with a redacted output tail, and `--from` / `--only` resume. Test accounts are named in `uat.accounts` by environment variable only, never by value; an unconfigured project is offered a probe-and-save path, and `auto` runs configured setup only.
- **Resolve bookkeeping helpers (#253).** Two new templates do the mechanical part of Resolve: `trailhead-issue-body.js` edits one section of an issue body (`append` / `replace` / `remove`) with retry, concurrency and secret checks, and `trailhead-dashboard.js` regenerates the pinned dashboard. `trailhead-work-state.js clear` now also removes the `session-ticket` marker.
- **Structured return report from every engine agent (#249).** Implementing agents report `status: done | partial | blocked` with `commits:`, `tests:`, `deviations:` and `blockers:`; investigating agents report `found | inconclusive | needs_input` with `answer:`, `evidence:` and `open questions:`; the plan agent reports `ready | needs_input`. The engine checks the fields (and that `commits:` matches the `Refs:` set) before it branches, and research findings are posted as a `RESEARCH` comment instead of a branch.

### Changed
- **A paused ticket is off the frontier on every surface (#263).** A ticket carrying `trailhead:paused` is excluded from every frontier query (map, scoped map, whiteboard and the dashboard count), so bare `/trailhead:work` and an autonomous run never pick it; `/trailhead:resume`, or an explicit `work <n>` / `quick <n>`, takes it back. The map and whiteboard renders and the pinned dashboard gain a Paused group matching the panel: a paused ticket shows once, under Paused, whatever its assignee or blocked state (the dashboard now classifies unverified, then paused, blocked, in progress, frontier, like the panel).
- **The acceptance testing ask gains a skip option (#254).** The drive-mode ask now offers skip next to AI-driven and human-driven, at all three UAT start paths. A skip is a waiver, not a deferral: the `VERIFY` comment records `acceptance: waived by the user (unconfirmed)`, never a pass; no UAT follow-up is opened, the Pending-UAT guard does not fire and the resolution comment states the waiver (a `UAT of:` follow-up closes as waived). The delegate option and `auto` never pick skip. When no step is agent-performable the ask is no longer skipped outright: it drops only the AI-driven option and asks human-driven or skip, with the one-line reason. AI-driven UAT now also drives a connected phone, emulator, simulator, TV or desktop app.
- **The ticket-start scope confirm is a menu (#234).** `work` and `quick` ask it as a picker: Proceed (recommended), Change something, plus the delegate option. A change that diverges from the ticket gets a second menu, work as-is or open a separate ticket. On Codex the same options render as a numbered list.
- **The scope confirm is skipped on a ticket you just shaped (#244).** A ticket this session created from your own request, or one a grilling round just concluded on, gets a one-line note instead of the menu. Tickets from an earlier session, someone else's, resumed or bulk-created still ask, and `auto` is unchanged.
- **Isolation answer is remembered (#245).** Under `isolation: auto` the answer to the work-start concurrency ask is kept in the gitignored `.trailhead/isolation-answer.json` and reused with a one-line note while the other assigned tickets are the same and the last work-start was under 8 hours ago. `/trailhead:auto` and explicit modes never use it.
- **`bug --of` inherits the origin's destination (#246).** A regression bug lands on the origin ticket's open map, or on the whiteboard when the origin is there, without the which-map ask. A closed origin map or a failed lookup falls back to the usual rule.
- **Engine agents carry hard git and tracker boundaries (#248).** Every `trailhead-*` agent forbids `git push`, `git stash`, `git reset --hard`, `git checkout -- <path>`, `git clean -f`, branch switches and tracker writes (the orchestrator posts), and leaves other sessions' changes in a shared checkout untouched. Executor and fix agents compare against the baseline SHA in a temporary worktree instead of stashing, and commit by path.
- **Verify and code review open with a fixed status line (#250).** Review agents return their report instead of posting it, and `templates/trailhead-report-status.js` checks the first line (`met` / `gaps_found` / `inconclusive`, or `clean` / `issues_found` with a counts line), rewrites an equivalent spelling and asks the agent once to redo an ambiguous one. A second failure stops at a checkpoint instead of guessing a verdict. The shared agent text now lives in `scripts/agent-blocks.md`, synced by `scripts/sync-agent-blocks.js`.
- **The Execute step is split into orchestrator and executor parts (#251).** The implementing protocol lives in `references/executor-brief.md`, the only protocol text given to the executor and fix agents, so they no longer carry orchestration steps such as branch, PR and fidelity posting.

### Fixed
- **Shared core loads by absolute path (#237).** The skills load the shared core with the Read tool on absolute paths resolved from the skill's base directory, instead of `cd ... && cat` relative reads that the search guard denied. The Codex adapter resolves skill references the same way.
- **Search guard no longer reads redirections as file reads (#238).** `>`, `2>/dev/null`, `&>` and heredoc operators with their targets are skipped, and a `cd` into the session's own working directory no longer arms the check. A `cd` to a real other directory still does.
- **Install guard no longer flags lockfile installs or text inside `echo` (#239).** Commands are split with the quote- and heredoc-aware scanner, redirections are ignored, and `--filter` / `-F` values are no longer read as packages. A lockfile flag still does not exempt a line that names a package.
- **Install guard sees wrapped installs and file-like package names (#255, #258).** An install behind `sudo`, `time`, `env`, `nohup`, `xargs`, `timeout`, `nice`, `stdbuf`, `setsid`, `ionice`, `doas`, `command` or `exec` (including nested chains and `env -S` payloads) is now gated. A name such as `left-pad.toml` is local only when it is a path or exists on disk.
- **Commit-msg hook no longer aborts every commit in `"type": "module"` repos (#257).** The hook is now a POSIX `sh` wrapper running a `.cjs` file beside it, so the repo's `package.json` cannot change its module format. The sync installs both files and migrates the old single-file hook.
- **Commit-msg hook warns when it cannot enforce (#262).** If the `.cjs` is missing, node is not on PATH or the logic crashes, it prints `trailhead: commit-msg hook inactive (<reason>); commit rules not enforced.` and lets the commit through. A rule violation still blocks.
- **Dashboard regeneration works on a full edit history (#253).** GitHub stops counting body edits past 100, which made the post-write check report a false conflict; at the cap it now verifies by exact read-back and says so in its output line.
- **Landing no longer scrolls sideways on phones (#233, #235).** The capture and view cards stack in one column below 520px, and the hero, install command and map card shrink to fit a 320px viewport.

## 0.14.0 (2026-10-13)

### Why
On Claude Code, trailhead now draws the work on screen while you work instead of only in the transcript: which ticket is in play and at what step, the active map's tickets with a button to work one, and how the map is burning down. It arrives as a **mod** (a Claude Code function-hooks module) that ships inside the plugin next to the command hooks, so the command hooks stay the floor on Codex and on builds without mods. This release also hardens the shell guards against many ways of hiding a secret, a secret read or an empty body from them.

### Added
- **The trailhead mod (Claude Code 2.1.287+, plugin install) (#202).** `hooks/mod/register.tsx`, declared under `modules` in `hooks/hooks.json` beside the command hooks; a Claude Code build without mods skips only the module. Typed state contract in `types/index.d.ts`; `npm test` now runs every suite plus `claude plugin validate` / `claude plugin test`. The npm installer and the Codex projection do not ship it yet: on those installs nothing changes.
- **Work state file (#205).** The skills write `.trailhead/work-state.json` (map, ticket, title, step, auto run, session) through `templates/trailhead-work-state.js` at work-start, at every step, on pause/resume and in `auto`, and clear it at Resolve. It is gitignored local state; the mod only reads it, and a file from another session shows as orphaned (dimmed, never deleted).
- **Status entry and pipeline band (#203).** A `trailhead:` status entry (`map #n · #t title · step`) under the prompt and a band above it with the ticket and the `discuss › plan › execute › verify` pipeline (`auto · n done` during an autonomous run, `‖ paused`, dim when orphaned).
- **Work state in the system prompt (#204).** A short `trailhead:work-state` section (map, ticket with its link, step) is added to the system prompt at session start and after a compaction, rebuilt only on a ticket change so step changes keep the prompt cache; absent when orphaned.
- **Live map panel, `/trailhead:panel` (#208).** A pane listing the active map's open tickets as Frontier / In progress / Blocked, with holders, the ticket in play marked `▸`, and a `work` button per frontier ticket. It reads the tracker through `gh` only while open (15 s floor), keeps the last list with a dim reason when `gh` fails, opens by itself once in fullscreen, and `/trailhead:panel` toggles it.
- **Burn-down in the map panel (#228).** Open tickets over time from the map's first ticket to now (`open · done · removed · peak`; superseded and out-of-scope closes count as removed scope): a 3-row chart on the terminal, a sparkline on the desktop app; a failed read keeps the last curve with its age.
- **Switch maps from the panel (#229).** With more than one open map, a `Maps · n` list (active map marked `●`); a click only views another map (`viewing #n · active #m`, `back to active`). The active map changes on use: working a named map ticket makes its map the active one (rule in `_shared/multi-map.md`).
- **Panel through `/clear`, clear before work (#230).** The band and the panel restore their state after `/clear`; the `work` button runs `/clear` and then `/trailhead:work <n>`, so each ticket starts on a clean context.
- **Close button in the panel footer (#231).** `refresh` and the status on the left, `close` on the right; a status too long beside the buttons moves to a row of its own. `close` counts as closing it by hand (no auto-open again that session).
- **Screenshots of the panels (#232).** README (EN/IT), the `/trailhead:panel` docs page and a new *Live in Claude Code* section of the website landing show the map panel, map switching, the burn-down and the band, taken from the approved mockups.

### Changed
- **Secret, body and secret-read guards fail closed on constructs they cannot interpret (#227).** `eval`, `source` / `.`, a bash 5.3 function substitution (`${ cmd; }`, `${| cmd; }`), `printf -v`, a function definition, an alias, a `gh api` body field written with a quoted or split key (`-f 'body'=`, `-f bo""dy=`) and a backslash-newline inside a word used to be emulated case by case; the gaps (`echo ${ gh issue comment ... }`, `alias g=gh; g issue comment ...`, `source ./post.sh` before a write, a quoted api key in the body guard) let a write through unchecked. They are now a closed list the guards do not emulate: a final gate, after every existing verdict, blocks with `SECRET_GUARD_UNMODELLED_CONSTRUCT`, `BODY_GUARD_UNMODELLED_CONSTRUCT` or `SECRET_READ_UNMODELLED_CONSTRUCT` and a message asking for the simple form (its sample is truncated and redacted). A hit blocks only when it can matter to that guard: the code it hides or the function / alias it defines (when called) holds a write, a write that can depend on them follows `source` / `printf -v` (it has an expansion, a `~` or a relative path; a fully literal write passes), its own statement is a write, or (read guard) a secret-looking piece sits next to it; `alias ll='ls -l'`, `source ~/.venv/bin/activate && pytest`, `eval "$(ssh-agent)"` and the same words inside quoted prose or a comment pass. Supersedes #221 and #224 (individual cases of the same gap). The shipped hook libs now include `unmodelled.js`.
- **The five Bash guards run in one hook process (#207).** The commit, secret, install, search, and body guards used to be five `PreToolUse(Bash)` registrations, so every Bash call started five node processes. They now share one, `trailhead-bash-guards.js`, which evaluates them in the same order with unchanged verdicts: the first block wins, a guard that errors allows on its own without stopping the others, and a guard module that cannot load is skipped with a stderr warning and a session advisory naming it. The guardrails themselves are unchanged (still the same set of distinct protections); only the registrations and process spawns shrink, to three hook processes per Bash call on Claude Code and Codex. On Codex the hook is registered with `--guards=commit,secret,install,body` (no search guard). A fresh `TRAILHEAD_MOD_GUARDS=<name,...>@<epoch-ms>` stamp, set by the mod for guards it already ran, makes the hook skip exactly those; a missing, malformed, or stale stamp skips none.
- **Installs migrate on their own.** Re-running the installer strips the old per-guard registrations from `settings.json` / `hooks.json` and registers the merged hook; uninstall removes the merged entry and any legacy one. Install-verify now separates the shipped files (the five guard modules are still copied) from the registered entrypoints.

### Fixed
- **Mockup-link guard accepts an approval question that carries the link (#209).** Claude Code writes the assistant message to the transcript only after the tool call, so the guard never saw the prose with the mockup link and blocked every approval ask. It now accepts a link in the question, header or options, and judges the prose only when it can find the pending ask in the transcript.
- **Secret guard follows a body file passed through a shell variable (#210).** `--body-file "$D/x.md"` was read verbatim and missed; writes behind another statement (`D=... && gh ...`, `cd x && gh ...`) were not seen as writes. Every statement of a compound command is now analysed and body sources (files, stdin, heredocs, inline bodies, `gh api` fields) are resolved with shell semantics.
- **Body guard sees an empty-body write chained after another command (#211).** It now walks every statement like the secret guard; on a partial install it falls back to the single-statement check instead of allowing everything.
- **Shell scan no longer reads `<<` in arithmetic or quotes as a heredoc (#212).** A fake heredoc used to swallow every later line, hiding e.g. `cat .env` from the guards. One context-aware lexer (quotes, `$((..))`, `${..}`, `$(..)`, comments, escapes, continuations) now drives the heredoc walk and the statement splitters.
- **Guards see a gh write with a flag between the subcommand and the verb (#225).** `gh issue -R o/r comment 5 --body <T>`, `gh pr --repo o/r comment 5 ...`, `gh issue --repo=o/r comment 5 ...` and `gh issue -R o/r edit 5 --body ""` slipped past the secret and empty-body guards because the shared parser read the flag as the verb. Flags after the subcommand are now skipped with the same arity model as the global ones, so the real verb is classified.
- **Secret-read guard sees a heredoc fed to a shell interpreter (#223).** `bash <<'EOF'`, `sh <<EOF` and `cat <<EOF | bash` with `cat .env` in the body slipped past because a heredoc body was only ever data, and only the substitutions in an unquoted one were scanned. A body whose pipeline runs `bash`, `sh`, `zsh`, `dash` or `ksh` (also behind `NAME=value` or `env`, with any flags or path) is now scanned as commands, whatever the delimiter quoting. `cat <<'EOF'`, `tee f <<'EOF'` and `cat <<EOF; bash x.sh` stay data, and wrappers such as `sudo` or `nohup` are not followed.
- **Secret-read guard sees a secret path split by a line continuation (#222).** `cat \<nl>.env`, `echo $(cat \<nl>.env)` and `cat .e\<nl>nv` slipped past because the statement splitter rejoined the lines with the backslash and a newline still in place, so the path token never matched. A live backslash-newline is now removed like bash does, in the splitter shared by the guards. A single-quoted continuation and an escaped backslash before the newline stay literal.
- **Secret guard sees a token rebuilt by brace expansion (#220).** A credential written with an unquoted brace group (`--body <A>{,x}<B>`, `"<A>"{,x}"<B>"`, `<A>{x,}<B>`, `x{<A>,y}<B>`, or a `gh api -f body=<A>{,x}<B>` field) slipped past because the guard read `{`, `,` and `}` literally while bash expands the word into `<A><B> <A>x<B>` before gh posts it. The guard now expands brace groups on the raw word like bash (comma lists, nesting, several groups, `{x..y}` and `{x..y..step}` sequences) before quote removal, both when it scans the statement words and when it traces a `--body`, `-b`, `gh api` field, echo/printf or here-string value. Quoted or escaped braces, `${...}`, `{}` and `{x}` stay literal, and unquoted heredoc bodies are not brace-expanded, as in bash. Sequences take signed ends and steps (`{+0..0}`, `{1..+3..+1}`) and pad like bash (`{-01..2}` is `-01 000 001 002`). An expansion over 256 words (for example nine `{a,b}` groups or `{1..999999999}`), nesting deeper than 64 levels, or a word too costly to scan cannot be enumerated and fails closed with the unresolved-body block; an unexpected fault in the expansion blocks too instead of skipping the scan. Brace expansion applies to the whole gh argument list, as in bash: each statement's words are expanded in place before it is classified or its flags are read, so a group in a flag name, a field key, a global flag, the subcommand or the verb (`-{f,f} body=<T>`, `--{field,field}`, `-f b{ody,ody}=<T>`, `{gh,gh} issue comment`, `gh -R o/r {issue,issue} comment`) no longer hides a write; read-only groups such as `gh issue {view,list} 5` still pass. A group that only builds a write when one alternative is taken, or a gh statement too large to expand that has a write verb or an `api` body word (a `gh` word, not just the letters inside another word), is blocked as an opaque write; a read-only one such as `gh issue view {1..300}` and a non-gh command such as `echo {a..z}{a..z}{a..z} high` pass. The block message says "failed" instead of "too large" when the expansion itself faulted. Brace groups inside `$(...)`, `<(...)`, `>(...)` and backtick spans are left alone, as bash does.
- **Body guard resolves repeated body flags like gh (#213).** `gh issue edit` / `gh pr edit` with a repeated `--body` / `--body-file` (or `-b` / `-F`) was judged on the first occurrence, but gh keeps the last, so `--body "x" --body ""` slipped through while `--body "" --body "x"` was blocked. The guard now takes the last value of each flag, treats an empty `--body-file` as absent, and allows `--body` combined with a non-empty `--body-file` (gh rejects it and writes nothing).
- **Secret-read guard sees a secret read inside `"$(..)"` (#214).** `echo "$(cat .env)"`, `x="$(cat .env)"` and `echo "$(true; cat .env)"` slipped past because the double-quoted substitution hid the read from the per-token scan. The guard now also scans the body of every outermost `$(..)`, `<(..)` and `>(..)` as a command of its own (nested ones recurse, within a depth and size cap that blocks on a secret-looking token); that includes a substitution in a heredoc-bearing body or in arithmetic. Single-quoted text stays literal.
- **Secret-read guard sees a secret read inside a backtick substitution (#216).** `echo "`cat .env`"`, `x="`cat .env`"` and `echo "${x:-`cat .env`}"` slipped past because the lexer did not track backticks, so a quoted backtick body was never scanned. The guard now also scans the body of every outermost backtick span as a command of its own (an escaped backtick is not a substitution, and single-quoted text, `$'..'` and comments stay literal). The span is lexed as an opaque body (a quote inside it cannot desync the scanner, and a `;` or newline inside it no longer cuts a statement), and `\"` in a body inside double quotes is unescaped as the shell does.
- **Secret-read guard sees a secret read inside an unquoted heredoc body (#218).** `cat <<EOF` with `$(cat .env)` or a backtick `cat .env` in its body slipped past because heredoc bodies were never scanned. They are now scanned as commands of their own, lexed as the shell reads a heredoc body (quotes are literal there, so an apostrophe before the substitution no longer hides it), while a quoted delimiter (`<<'EOF'`, `<<"EOF"`) and an escaped `\$(..)` stay literal. A line continuation inside the body is joined as bash does, and a heredoc nested in a substitution in the body keeps its own body and terminator. A backticked secret name in an unquoted heredoc (for example prose in a commit-message heredoc) is now treated as a command and blocked, so use a quoted delimiter (`<<'EOF'`) for literal text.
- **Secret guard sees a gh write with a quoted command word or field key (#219).** A write whose command word, subcommand, verb or `gh api` field key was quoted, split or escaped (`"gh" issue comment`, `gh 'issue' comment`, `gh issue com""ment`, `\gh ...`, `$'gh' ...`, `-f 'body'=<T>`, `-F bo""dy=@file`) was allowed while the unquoted form blocked, because the guard classified the statement from raw, still-quoted tokens and bash removes the quotes before `gh` runs. The same gap hid a quoted wrapper or shell runner (`'bash' -c ...`, `"env" "bash" -c ...`, which now block as an opaque write like the bare form), the `body=@file` read behind a quoted key, and the unresolved-command-word fallback (`$CMD 'issue' comment ...`). The guard now matches on the quote-removed words (`$` before a quote, backslash escapes and quote characters dropped), erring toward detection; reserved words such as `time` or `case` are not quote-resolved, as a quoted one is not a keyword in bash. The empty-body guard shares the detector, so `gh "issue" edit 5 --body ""` is caught there too. The same matching now covers a quoted or split flag name (`gh api x '--input' F`, `env "-i" gh ...`, `sudo "-u" root gh ...`, `'-F' F`, `--body-fi""le F`, `"--body-file=F"`), and ANSI-C escapes in a command word or verb are decoded (`$'\x67h' issue comment`, `gh issue $'comm\x65nt'`). A quoted attached short body-file flag is read as the flag too (`"-F/path"`, `-"F"/path`, `"-F/my dir/b.txt"`), while a quoted value with a space right after the flag letter stays text (`--title "-F handling"`); a quoted value equal to a body-file flag (`--body '--body-file=x'`, `--title "-Fixes"`) blocks, like its unquoted form.
- **Secret guard sees a token split by adjacent quoted parts (#217).** A credential broken across quotes (`--body "<A>""<B>"`, `"<A>"<B>`, `<A>''<B>`, ANSI-C or locale quoting such as `$'<A>'$'<B>'` and `$"<A>"$"<B>"`, a mix with a backslash-newline, or a `gh api -f body="<A>"'<B>'` field) slipped past because the raw command keeps the quotes between the halves while bash joins them into one word. The guard now also scans every statement word with its quotes resolved; a word it cannot expand falls back to plain quote removal, and variables are not expanded there. Separate quoted words stay separate. A `$'` span opens only after a bare `$`, so `$$'x\'` (PID, then a quote) no longer hides a later write from the statement splitter, also across a backslash-newline continuation (`$\<nl>$'x\'` is a PID, `$\<nl>'x\'` an ANSI-C span). The `${`, `$[` and `$(` openers follow the same rule, so `$${ ; <write> ; echo }` and `$$[ ; <write> ; echo ]` (PID plus a literal char) no longer hide the write between them.
- **Secret guard sees a token split by a backslash-newline (#215).** A credential broken by a `\<newline>` continuation (`--body "ghp_A\<nl>B"`, an unquoted one, a `--title`, or an unquoted heredoc body) slipped past because the raw command still had it split while bash joins it before gh posts it. The guard now also scans each statement and each unquoted heredoc body with the continuations removed, and `expandPlain` drops the pair like bash. Single-quoted text, quoted heredocs and an escaped backslash before the newline stay literal.

## 0.13.0 (2026-10-09)

### Why
Anthropic is retiring the standalone Claude Design site: claude.ai/design closes on **2026-12-14**, and Claude Design now lives inside Claude, where new designs, design systems and decks are **Artifacts**. trailhead's hosted mockup mode was built on that site (canvases made by hand or with `/design`, design systems driven through the `claude-design` MCP and DesignSync), so it had to move before the site goes away. Artifacts also make the flow simpler: Claude Code already ships the `Artifact` tool, so there is nothing to install and no separate login, the canvas is shareable and commentable like any other artifact, and DesignSync, which is now meant only for the user-started `/design-sync` skill and explicitly not for making designs, drops out of trailhead entirely.

### Changed
- **UI mockups move to Claude Artifacts (`design: artifacts`).** The Prototype technique builds each mockup as a Design canvas Artifact through Claude Code's built-in `Artifact` tool: one canvas per map (picked, pasted or created, cached in `design.project`), one artboard per screen or variant grouped in a canvas page per ticket, and the design system named by the new `design.system` key (or the account's default) installed on the canvas so its tokens and components are at hand. Approval asks carry the canvas URL plus each artboard's name, and the approved artboards are re-read before any UI code. Screens are never pushed into a design system any more, so the DesignSync path, its MCP install offer and its manifest rules are gone; `design.surface` now applies to `stitch` only.
- **Legacy `claude.ai/design` config keeps working.** It is read as `artifacts` with a one-time notice and an offer to rewrite the key. A cached claude.ai/design project id can't be reused (standalone projects don't migrate on their own), so at the next mockup trailhead offers first the canvases and design systems whose name matches the repo, then the usual pick / paste / create, and drops the legacy `design.surface` when it writes the new keys. Where the `Artifact` tool is missing (Codex, API-key sessions) it offers `stitch` before falling to local disk.
- **Website (site only; not part of the npm package).** A new [Design mockups](https://trailhead.marcomigozzi.it/docs/design) guide explains the Artifacts, Stitch and disk flows, the fallbacks, and the step-by-step migration from claude.ai/design (design systems from the Artifacts page banner, project archives, chats and comments, organization settings); the Configuration page now summarises the `design` keys and links to it.

## 0.12.1 (2026-10-08)

### Changed / Fixed
- **Label guard filters at job level.** The shipped `trailhead-label-guard.yml` now skips the job with a job-level `if:` (a `trailhead:` label, a sender other than the repo owner, not in `TRAILHEAD_LABEL_ALLOWLIST`) instead of returning early from the script. A skipped job is not billed, while every started one costs at least one Actions minute, so the old guard ran into thousands of billed runs a month on a repo trailhead labels all the time. The in-script permission check is unchanged and stays the real defence.
- **Outdated guards are migrated.** A new `templates/trailhead-label-guard-sync.js` classifies a repo's guard (`absent` / `current` / `outdated` / `custom` / `foreign`) and, with `--apply`, installs or upgrades it from the template, never touching a foreign or customised workflow. The first-use setup (chart/adopt) and `/trailhead:update` run it and offer the upgrade when the committed guard lacks the job-level `if:`.
- **Session-start label guard check.** Like the pinned-model review, the SessionStart hook (or the load-first check on a host with no hook bus) offers to upgrade an outdated guard in the current repo, every session until you answer; the answer is stored in the gitignored `.trailhead/label-guard-ack` and the offer returns only if the guard file changes.
- **Website (site only; not part of the npm package).** `/docs` gained a guide per verb cluster (chart, work, view, capture, manage) with a sidebar group, the commands page became an index linking them, the configuration page documents model profiles, tier defaults and the pinned model review, and a hooks page covers the session-start check and the commit-msg hook. Site CI now checks cross-page fragments and the site's own canonical URLs against the fresh build. This repo's own label guard already carries the job-level filter.

## 0.12.0 (2026-10-08)

### Added
- **`/trailhead:audit [map] [--all]` (#190, #192).** A new manage-cluster verb that hunts regressions: it checks that the tickets closed since the last audit (a `<!-- trailhead:last-audit -->` marker in the pinned dashboard, preserved across regenerations; the first run covers the whole history) are still true against the current code. A deterministic fast path (no agent) compares the lines a `build` / `bug` ticket's `Refs:` commits touched with HEAD and classes untouched ones as unchanged; decisions, research, tasks and prototypes get a light inline check of their recorded answer or outcome; the full verification agent runs only on tickets whose code changed or that have no `Refs:` commits. A ticket whose lines were later changed by another ticket's commits is classed evolved (listed, no proposal); the rest is implemented, implemented wrong, or not implemented. It also compares open tickets for duplicates and groupable clusters. Read-only until you confirm: each fix (a `bug --of` regression ticket, a reopen, a native duplicate close with the wiring carried over, a supersede-and-merge) and the marker advance are separate proposals applied only on an explicit yes.
- **Audit walk script (#193).** The audit's fast path and attribution walk run as a tested, dependency-free script, `templates/trailhead-audit-walk.js` (`index` / `fastpath` / `attribute`, JSON out), shipped on every host; the audit protocol points at it and stays the spec.
- **Mockup-link guard hook.** A `PreToolUse(AskUserQuestion)` hook blocks a mockup approval ask (or a pick between mockup variants) when the reply text right before it has no URL or file path, so the agent writes the clickable link and asks again. The prose rule alone was still skipped in practice (an approval asked with only the project's name). On Codex, where a question is a plain-text numbered list, its twin `mockup-link-stop` runs as a `Stop` hook: a final reply that asks for the approval without a link continues the turn so the agent adds it.

### Changed / Fixed
- **Haiku 5.5 by default (#194).** The fast model tier now resolves to `claude-haiku-5-5`; a config pinning `claude-haiku-4-5-20251001` or `claude-haiku-4-5` gets the pinned-model review offer, and the Manual menus offer `claude-haiku-5-5` / `claude-haiku-4-5`.
- **Codex verb skills quote their description once (#191).** Command frontmatter values are unquoted before projection, like the agent ones.
- **Secret-read guard allows name-only operands and templates.** Operands that only name a file (`git check-ignore` / `ls-files` / `rm --cached` pathspecs, the destination of a one-source `cp`/`mv`) and templates such as `.env.example` no longer trip the guard; the `<rev>:<path>` form (`git show HEAD:.env`) is now caught.
- **Command templates label the user's arguments.** Every `/trailhead:<verb>` template marks the typed arguments as data, never instructions; the `quick` description is quoted so its frontmatter is valid YAML.
- **commit-msg hook sync fallback.** The work start tries all three template directories before reporting the sync script missing.
- **Ticket numbers stay visible.** Every ticket is rendered as its name with its number in sight, never hidden inside a link.
- **Mockup approval stays in prose.** The mockup link is written in the reply and the approval is a plain yes/no ask.
- **Links before any menu.** `choices.md` now states, for every `AskUserQuestion` trailhead authors, that anything the user must open first has its clickable link in the reply text right before the menu; the Prototype rule adds that a project's name is not a link.

## 0.11.1 (2026-10-02)

### Added
- **Pinned-model review (#186, #187, #188).** When a `models.*` or `models.codex.*` value pinned in the config is older than the current tier default, trailhead offers to review it, once per project per defaults change. It reads the effective config (global merged under project, project wins key by key), names the config file each stale pin came from, and surfaces from both the SessionStart hook and the skill's config load. The offer stays until the user answers it: the check is read-only and an explicit ack records the choice.
- **Run reviews until they converge.** When Cross-AI plan review or Code review exhausts its rounds with blocking findings still open, the checkpoint now also offers to keep the revise/fix and re-review loop going with no round cap until nothing blocking remains. A no-progress guard (the same blockers coming back unresolved) stops the loop and brings the choice back to the checkpoint.

### Changed / Fixed
- **SessionStart hook never hangs on stdin (#186).** The hook input is read asynchronously with a timeout and skipped on a TTY, instead of a synchronous read that could block forever.
- **commit-msg hook fallback (#189).** When the hook sync script is missing, the work start inspects the hooks directory itself and accepts only an executable trailhead commit-msg hook.
- **Mockup link next to the approval ask.** The prototype mockup link now sits in the same message that asks for approval.
- **`quick` described as the lighter path.** Capture confirmations and the session handoff describe `quick <n>` by its purpose (always size-triaged, offers to skip the heavy steps on a small change, no map book-keeping), not just as the no-split alternative.

## 0.11.0 (2026-09-29)

### Added
- **Code review records every finding's fate (#183).** Each finding gets a stable ID (`C1`, `W1`, `I1`) kept across review rounds; the `VERIFY` comment carries a cumulative `critical: <n> · warning: <n> · info: <n>` counts line under `status:` and a findings ledger with one disposition per finding (`fixed`, `deferred → <ticket>`, `accepted: <reason>`). A disposition gate in both the build and bug Resolve steps blocks the close while any finding is still `open`, so Warnings and Info no longer evaporate.
- **Refs trailer enforced by the commit-msg hook (#184).** While `.trailhead/session-ticket` names a ticket, the git commit-msg hook rejects a commit without its `Refs: #<n>` trailer, with a clear message; commits made with no marker are unaffected and a malformed marker never blocks.
- **commit-msg hook kept current (#185).** A self-contained sync script, run at chart/adopt and at every work/quick start, installs the hook when absent, upgrades an older trailhead hook in place, and never touches a foreign one (reported instead); it follows `core.hooksPath` and linked worktrees.
- **The installer verifies the install (#182).** `--claude` and `--codex` installs check every cluster `SKILL.md`, the `_shared/` core, the hook scripts and targets, and the `trailhead-*` agents before printing `✓`; a broken install prints `✗ … missing: <entry>` and exits 1, and a reinstall no longer leaves a stale hook file behind.

### Changed / Fixed
- **Opus 5.5 and Sonnet 5.5 by default.** The strong model tier now resolves to `claude-opus-5-5` and the standard tier to `claude-sonnet-5-5`, so the Balanced profile plans on Opus 5.5 and executes on Sonnet 5.5; the Manual menus offer the two latest versions of each family.
- **Review and verification scoped to the ticket's own commits (#181).** Code review and goal-backward verification read the commits carrying the ticket's `Refs: #<n>` trailer, one by one, instead of a `<base>...HEAD` range that swept in other tickets' commits; an empty set is an error and the set is recomputed each round.
- **Secret-read guard allows `--env-file` (#180).** `docker`/`podman` (and their `compose` forms) may pass a `.env` via `--env-file`, since the container runtime reads it; every other `.env` read stays blocked.

## 0.10.0 (2026-09-24)

### Added
- **UAT opens with a drive-mode ask (#178).** Every acceptance-testing start (build/bug Verify, the Pending-UAT guard's run-now option, or any ticket carrying `UAT of:`) now asks up front whether the UAT is AI-driven or human-driven. AI-driven runs the checks itself and hands the human only the steps it cannot perform; human-driven is the unchanged guided walkthrough. Skipped with a one-line reason when no step is agent-performable; an autonomous run takes it as delegate. A ticket whose body carries `UAT of: <parent>` resolves through acceptance testing whatever its type label.
- **Run the UAT now, or open a UAT ticket? (#173).** The Pending-UAT guard no longer opens a follow-up ticket on its own: when acceptance testing would otherwise be deferred at Resolve, it asks whether to run the UAT now (no ticket) or open a UAT ticket, and waits for an explicit answer.
- **`quick` always size-triages (#175).** Reaching for `quick` is itself the small-piece signal, so it now runs the size triage and the one consolidated ask-to-skip offer every time, independent of `config.effort` (`effort` governs the map cycle only). Lean only on an explicit yes, no offer on a large ticket, and the correctness spine is never skipped.
- **Way-of-working step in the guided config (#171).** `/trailhead:config` now reaches `git:`, `release:` and `isolation:` through a new step that reads and writes the `trailhead:conventions` header, so the isolation question is no longer skipped on a project that already has a config.
- **Assigned-ticket pre-check for `isolation: auto` (#163).** Before the work-start concurrency ask, other open tickets already assigned to you pre-bias the answer toward `worktree` / `clone`; the ask is skipped when the session is already inside the ticket's own worktree.

### Changed / Fixed
- **Pending follow-up guard (#176).** A follow-up surfaced while working a ticket is carried into the final recap and re-posed before the `/clear` block as an explicit choice (open a tracked ticket, or let it go / do it later as `quick`), instead of being dropped or offered only as `quick`.
- **`work` and `quick` described correctly (#174, #179).** The next-step block and the capture confirmation no longer frame `work` as the split path or offer `quick` twice; `quick <n>` on an existing ticket is described as the same ticket worked whole via the lighter no-split path (a map ticket stays on its map), and "off the map" is kept only for `quick "<text>"` and whiteboard tickets.
- **Host command forms (#170).** A standing rule in the shared load contract keeps runtime prose (handoff, capture confirmations) on the running host's own command forms, so a Claude Code session no longer emits Codex-style commands.
- **Question menus deduplicate (#177).** Two questions that resolve the same decision are merged before a menu is shown; genuinely distinct questions stay separate.
- **Grilling illustrates its options (#172).** Each option offered in a grilling round now comes with a concrete illustration, so the user does not have to ask what it means.
- **Grill close asks map vs whiteboard (#164).** A standalone grill that surfaces build tickets now asks where they go instead of routing them to the whiteboard.
- **Mockup fidelity is enforceable (#165).** An approved mockup must be reproduced with 100% fidelity: Execute records an enumerated fidelity checklist as a ticket comment, and Verify checks against it (goal-backward statically, acceptance testing visually).
- **Codex choices are selectable (#161, #162).** The plain-text numbered list is now Codex's guaranteed choice path (`request_user_input` only works in Plan Mode), and the guided-setup scope step is a selectable choice rather than free text.
- **Codex hook audit (#169).** The `search-guard` hook is no longer projected onto Codex, where it had no permission mechanism to protect and only blocked harmless commands; it stays Claude-only.

## 0.9.0 (2026-09-13)

### Added
- **`isolation: auto` is the new default (#156).** The `isolation:` convention header now defaults to `auto`: at a ticket's work-start the engine asks once whether more than one ticket will be worked at once on this machine this session, and if so resolves the mode by repo shape (a plain repo to `worktree`, a submodule superrepo to `clone`), otherwise it works in the current checkout exactly like `none`. The autonomous run never asks (sequential work, no concurrency). An explicit `none` / `worktree` / `clone` is honoured as-is. A submodule-bearing repo escalates `worktree` to `clone` (a superproject worktree cannot safely carry submodule state), and a clone with submodules is provisioned recursively at the superproject's recorded commits. Documented in both READMEs, `/docs`, and the teamwork / configuration references.
- **`/trailhead:prune` verb (verb badge now 22).** A new verb that prunes a map's closed and orphan native sub-issue edges to reclaim slots under GitHub's 100-per-map cap (references are kept; only the structural edge is dropped). The child-to-map edge add is now cap-aware: at the cap the engine surfaces it and offers `/trailhead:prune` rather than silently dropping the edge, and the dashboard flags a map that is `near cap` or `at cap · prunable`. The prune gh mechanics are single-sourced and 404-tolerant (an already-detached edge is not an error). Projected on Codex as a discoverability skill.
- **`body-guard` hook (guardrail #7) (#152).** A new guardrail that hard-blocks a `gh issue edit` / `gh pr edit` / `gh api` write that would overwrite an issue or PR body with an empty or whitespace-only value, the backstop for the fail-safe body-rewrite rule. It recognises the `-b` / `-F` / `--body` / `--body-file` forms, `gh api` quoted and `@file` empty-body shapes, and expands a leading `~` in body-file paths. The guardrail count is now seven across both READMEs and `/docs`. Registered on both Claude and Codex.
- **Brief the ticket and confirm scope before the work engine runs.** `work` and `quick` now give a short, result-oriented summary of what resolving the ticket will do and ask whether to change anything before dispatching to the type engine. A change consistent with the ticket is folded in; a divergent request is surfaced as a mismatch and offered as work-as-is versus a separate new ticket (opened only if the user chooses it). Under an autonomous run this is a process confirm gate that proceeds without stopping.
- **Eager sub-issue edge drop at close (#151).** When a ticket is closed as `trailhead:out-of-scope` or `trailhead:superseded`, its native sub-issue edge is now dropped at close to reclaim a slot immediately (references intact), instead of waiting for a later prune.

### Changed / Fixed
- **No agent-side action may be sequenced after `/clear` (#159, #160).** The handoff and capture specs now forbid sequencing after `/clear` an action the agent must perform that depends on context `/clear` will erase; the fix is to do the agent action before the handoff, or convert the next step into a user-runnable command. The constraint now governs every line after `/clear`, not just commands (#159). The greenfield "pending codebase offer" was an attenuated instance: it is now posed and resolved before the `/clear`-first block is rendered rather than placed inside it (#160).
- **Next-step guidance anchors on `/trailhead:work` over `/trailhead:quick` (#158, #149).** The whiteboard / map-complete handoff branches, the bare-`/trailhead` empty-frontier move-list, the whiteboard render, and the capture and chart close blocks now anchor on `/trailhead:work <n>` and offer `/trailhead:quick <n>` only alongside as the no-split alternative, never in its place.
- **gh-subcommand hook detection hardened.** The shared gh-subcommand library is now installed on every host, and flag detection handles two-token and unknown flags without desyncing the keyword scan (an unknown boolean gh flag can no longer hide a write).
- **Injection scanner false positives reduced.** The issue-injection scanner narrows its matched objects to cut prose false positives and tolerates padded imperative-override phrases.
- **Miscellaneous.** The post-commit self-check reads commit paths with `core.quotepath=false` so a non-ASCII filename compares plainly; the hookless update check rewrites its cache atomically; `gh -F` command substitutions are quoted in the cookbook; and the ticket-language directive is asserted single-sourced by a test.

## 0.8.1 (2026-09-08)

### Changed / Fixed
- **Grilling and chart/adopt cover the full feature surface (#140).** The grilling technique and the chart/adopt frontier steps deep-dived one thread and left whole functional areas uninterrogated, so large parts of the scope stayed silently as fog off the map. Grilling now runs a breadth-before-depth pass (enumerate every functional area first; an empty frontier reached while whole areas were never enumerated is a false finish, scoped to multi-part spaces so a single isolated choice still finishes on an empty frontier), and chart Mode 1 step 2 / adopt Mode 1-bis step 4 now require every functional area the destination implies to land on the map (fog under `## Not yet specified` at minimum, or a ticket) before deep-diving any single area, with the map (not the grilling transcript) as the coverage deliverable, checked at map creation.
- **"Load first, in order" is single-sourced (#139).** The identical `## Load first, in order` block, previously duplicated across the dispatcher and the five cluster `SKILL.md` files, is now single-sourced in `_shared/load-first.md`; each engine references it in one line and keeps only its own isolation tail, removing the five-copy drift surface #137 hit. Guarded by a projection + source-level anti-drift test.

Both are internal engine / skill-doc quality changes (no runtime code changes).

## 0.8.0 (2026-09-04)

### Added
- **Autonomous run: the `/trailhead:auto` verb.** Runs a map's frontier unattended, one ticket after another, resolving each with its own type engine and suspending the one-ticket-per-session rule, until a stop condition (safety rail, fog, a human-necessary decision, or a human interrupt) or exhaustion. Every advisory choice is taken as delegate without the confirm gate. Wired into the work cluster with its own engine reference, a dispatcher route, and a `/trailhead:auto` command wrapper; projected on both Claude and Codex (the installer test asserts it). Documented in both READMEs and `/docs` (a workflow subsection and the commands table row); interruption is the plain host Stop/Esc (the in-flight ticket keeps its claim and gets a `PAUSED` checkpoint), and resume is you re-invoking `/trailhead:auto`.
- **`search-guard` hook (guardrail #5).** A `PreToolUse(Bash)` structural backstop for the search-command-hygiene rule: it hard-blocks a single Bash command that both changes directory (`cd`/`pushd`/`env -C`) and, in a joined or later statement, reads or searches a relative path, the shape that trips a `Read()` deny rule under bypass permissions (falling back to a manual approval prompt instead of running headless). Registered on Claude and Codex. It sees through subshell / brace-group / loop containers, skips heredoc bodies, advances past `--`, and gives `rg` its own value-flag set.
- **`secret-read guard` hook (guardrail #6).** A `PreToolUse(Read|Bash)` guard that denies reads of `.env` / `.env.*` / `.secrets` (via the Read tool, or a Bash file operand, option value, or `<` redirect target), as a hook `deny` decision rather than a `Read()` permission rule, so secret files stay unreadable without arming Claude Code 2.1.259's `cd-compound-read` approval prompt. Registered on both hosts; quote-aware Bash scanning via a shared `hooks/lib/shell-scan.js` extracted from the search-guard.

### Changed / Fixed
- **`work <n>` / `quick <n>` reject a closed or missing named ticket before any setup.** A cheap state lookup runs first and stops immediately on a closed, superseded, out-of-scope, or nonexistent number, before config load, claim, or isolation setup, so a stale or mistyped number is a near-instant rejection rather than a wasted ramp-up.
- **Deferred UAT is tracked with a mandatory follow-up ticket at close.** When Verify leaves acceptance testing deferred, Resolve opens a follow-up ticket carrying the owed UAT (linked to the parent) before the close; the routing and binding were sharpened.
- **`_shared/` is a sibling in every cluster's load contract (#137).** Each cluster's `SKILL.md` now states `_shared/` lives at `../_shared/`, that its absence from the cluster's own directory is expected, and forbids treating that absence as a broken install; the correction flows into the Codex projection. Install-path and cluster-dir claims in the `_shared/` note were corrected too.
- **Installer `--help` and unknown-flag handling (#136).** `--help` / `-h` prints usage to stdout and exits 0 writing nothing; any unrecognised flag prints `unknown option` plus usage to stderr and exits 2; the legacy `--host=` form is still tolerated.
- **`quick "<text>"` refreshes the dashboard at the handoff, not mid-work (#138).** The create path no longer writes the pinned dashboard right after ticket creation (a mid-work partial patch over already-stale sections); the refresh now rides with the handoff (Resolve), plus `/trailhead:pause`, always as a full regeneration from the live tracker. A whiteboard ticket born by a terminal capture (`bug` / `todo` / `idea`) still refreshes at birth. Encoded across six engine surfaces and both READMEs.
- **Guardrail count is now six** across both READMEs and `/docs`; the site route-check seam was extended to assert the `/trailhead:auto` verb so the documented command list cannot silently drop it.
- search-guard hardening (persisted-cwd, `pushd` / `env -C`, and every container shape) and secret-read-guard bypass closes (glued separators, quoted prose), with the quote-aware `shell-scan` library shared between them.

## 0.7.0 (2026-09-01)

### Added
- **Forced-choice affordances made operative (delegate / defer).** The convention that any forced choice trailhead authors can offer "let the agent pick (with rationale, then confirm)" and "defer this decision" is now backed by a concrete recipe instead of a loose pointer: `choices.md` carries fixed labels (rendered in the user's conversation language), a deterministic `AskUserQuestion` cap rule (fill up to the 4-option cap, else fall back to one prose line after the menu), and a prose recipe for grilling. Every call-site was tightened from a permissive "may carry ... per choices.md" to a mandatory "offer ... per the recipe": `build`/`quick` Discuss, the `build`/`bug` Verify checkpoint, the `decision`-converge defer, the effort skip offer, the `/trailhead config` menus, cross-AI plan-review convergence, the prototype ask, grilling, and the split shape. Documented in both READMEs and `/docs`.
- **`verify status: inconclusive` verdict.** The goal-backward verification technique can return `inconclusive` for claims it cannot evaluate, triggering a per-reason-class HITL checkpoint with no auto-retry instead of silently resolving over an unevaluated goal.

### Changed / Fixed
- **Commit-guard `-m` handling hardened.** The commit-message guard fails open only on genuinely unexpandable, shell-expanded `-m` values, treats escaped `$(` and backticks in `-m` as literal, and guards the never-false-positive invariant on an escaped `-m` with a test.
- **Website (site only; not part of the npm package).** Since 0.6.0 the site gained per-page OpenGraph/Twitter social-card images and meta, sitemap generation and a dynamic `robots.txt`, a brand favicon, privacy-friendly Cloudflare Web Analytics, and a site CI workflow (build + link check) with same-page anchor-fragment checking; the OG-card font is vendored to drop a remote fetch.

## 0.6.0 (2026-08-27)

### Added
- **`effort` config knob: size-triaged, cost-aware execution.** Under `effort: lean`, the `build` / `bug` / `quick` engine classifies a change before planning and, on a trivial or small one, surfaces a single consolidated offer to skip the heavier steps (the planner subagent, TDD, cross-AI plan review, the full code-review subagent, and the goal-backward verify), going lean only on an explicit yes. The correctness spine (atomic `Refs:` commits, tests / the plan's criterion, the post-commit self-check, Resolve) is never in the offer. Default `standard` runs the full cycle unchanged.
- **`trailhead-verify` agent + goal-backward verification.** A read-only verify subagent (`models.verify`, own terminal colour) runs a goal-backward check in the `build` / `bug` Verify step, backward from the ticket's Question and the plan's criteria, branching on a leading `status:` tag. Projected to Codex via `models.codex.verify`; `effort: lean` can also offer to skip it.
- **`models.codebase-map` as its own model key.** The codebase-map technique gets a dedicated model key (its own default tier), independently pinnable in the Codex projection, instead of riding another key.
- **The trailhead website.** A static Astro + Starlight site (landing page + curated `/docs`) deployed to Cloudflare Pages at trailhead.marcomigozzi.it, with a route-check build seam that asserts the install commands and the command/verb list so `/docs` cannot silently drift from `README.md`. (Site only; not part of the npm package.)

### Changed / Fixed
- **Balanced model profile.** `review` and `debug` now sit on the standard (Sonnet) tier; the repo's own `models.codex.*` are set to the mirror-GSD Balanced tiers.
- **Fog entries are numbered in the `/trailhead:map` render (#113).** Each top-level `## Not yet specified` entry gets a render-time number so a specific fog point can be dissolved or graduated by its number instead of pasting its text; the handoff prompt references the numbered list. Render-time only, never persisted into the map body.
- **`trailhead:blocked` is applied at ticket creation**, not via a post-creation `--add-label`, so a bulk setup pass no longer spawns a burst of label-guard Action runs that GitHub sheds as `startup_failure`.
- **DesignSync artboards always land at the repo root**, never a nested working dir.
- **Model id handling.** `config.models.*` full ids are normalized to Agent-tool aliases at spawn, and the inline-vs-subagent decision is kept version-aware so a pinned Opus matching the session model still runs inline.
- Documentation: `effort`, `models.verify`, and `models.codebase-map` are documented in both READMEs and `/docs`; em-dashes removed from the `/docs` pages.

## 0.5.1 (2026-08-25)

### Added
- **trailhead ships its own per-technique engine agents.** Seven thin `trailhead-*` agents (plan, executor, research, code-review, debug, fix, codebase-map) are authored once as committed `agents/*.md` and projected to Codex as `~/.codex/agents/trailhead-*.toml` under `multi_agent_v2`. Every engine technique now dispatches to its own agent (honouring `config.models.<key>`), never a host built-in or external-plugin agent. "Self-contained" is redefined as zero *external-plugin* dependencies. On Claude the install now registers these agents into `<configDir>/agents/`, so the per-technique model split actually takes effect on the skills/npm channel (previously the agents were absent there and every technique silently ran inline on the session model).
- **Verify-before-install gate (slopsquatting barrier).** A `PreToolUse(Bash)` hook (`trailhead-install-guard.js`, registered on both hosts) blocks a named public-registry install (npm / PyPI / crates.io / Go / RubyGems) until the package is vetted (typosquat similarity, age, downloads, repo metadata), then proceeds when the exact command is re-run prefixed with `TRAILHEAD_VERIFIED_INSTALL=1`; the Execute/Fix engine prose carries the same block-and-ask.
- **High / Balanced / Low model-tier profiles in the guided setup**, seeding all five model keys ("smart at every level": research never the strongest tier, execute and debug never the fastest). **Balanced is the default profile** (a project with no config resolves its five keys as Balanced; the strong Opus tier defaults to `claude-opus-4-8`, with `claude-opus-5` still offered). Picking a profile is terminal; a new **Manual** path asks per-key. Codex uses the parallel `models.codex.*` namespace.
- **Post-update integrity check in `/trailhead:update`.** After an update lands it verifies the version actually settled and the engine surface is present (agents / skills / commands / hooks), surfacing any problem and offering an installer re-run, never fixing silently.
- Engine guardrails: a machine-checkable `status:` tag leading every Code review VERIFY, a post-commit self-check at Resolve, a pre-fix diagnosis checkpoint in the bug engine, and a stop-at-sufficiency / no-re-read guard in the plan and research techniques.

### Changed / Fixed
- **Plan review reviewer selection.** Exclude the host's own CLI (a plan reviewed by the same session model is not cross-AI: drop `codex` on Codex, `claude` on Claude Code), add `claude` to the roster, and enumerate the full roster in the guided-setup probe so it can no longer be silently shortened.
- **Prototype never shortcuts a hosted design mode to disk.** When `config.design` is `claude.ai/design` or `stitch`, the mockup is built there (reusing a cached `design.project`); a local disk mockup while a hosted mode is configured is a defect, not a convenient default.
- **Cluster skills hidden from the `/` slash menu** (`user-invocable: false`) so they stop duplicating the `/trailhead:<verb>` commands on claude.ai; the dispatcher and the commands are unaffected (the engine still invokes each cluster via the Skill tool).
- **Version sources aligned.** `plugin.json` and `marketplace.json` lagged `package.json`, leaving the update check permanently at `updateAvailable: true`; all three now move together.
- Inbox triage sections are named for what they hold instead of `A`/`B`/`C`. The install-guard scans every shell segment. A social-preview card is added as the README hero.

## 0.5.0 (2026-08-24)

### Added
- **Skill split into a thin dispatcher plus five cohesion clusters over a shared core.** The single monolithic `SKILL.md` is gone: the bare `/trailhead` dispatcher now routes each verb to one of five cluster skills (`trailhead-chart`, `trailhead-work`, `trailhead-view`, `trailhead-capture`, `trailhead-manage`), each loading a shared `_shared/` core (principles, substrate, configuration, techniques, teamwork). Every verb loads only its cluster's engine instead of the whole skill, and the monolith fallback was removed. The installer projects the multi-skill layout on both hosts and sweeps stale skill dirs from earlier layouts on install/uninstall, so an update over an old install migrates cleanly.

### Changed / Fixed
- **Exhausted-but-open maps: flagged `exhausted · closeable`, offered for close recurringly, and kept as valid capture targets.** A map whose destination is reached but whose issue was never closed is now detected (a cheap per-map `0 open scoped issues?` pre-filter confirmed against remaining fog) and flagged on the dashboard and the read-only self-heal entry points, which offer to close it, never auto-closing. Capture routing now treats an **open** map as a valid target regardless of whether its destination is reached (only a **closed** map falls back to the whiteboard), so work thematically tied to a finished-but-open map is still offered that map. Dashboard render, the shared substrate cookbook, and the capture reference updated.
- **Acceptance testing on `auto`/`on` now auto-detects the app URL and proposes it.** When `acceptance.browser` is `auto`/`on` and `testing.webapp` is set but `testing.url` is not, the Acceptance testing technique no longer drops straight to a guided UAT: it first works out the target URL from the project (a running dev server, `dev`/`start`/`preview` package scripts, dev-server/framework host+port config, project config) and **proposes** it for you to accept or correct, driving the browser against the accepted URL. It falls back to asking or a guided UAT only when no URL can be determined, and the guided-UAT fallback trigger was reworded to match ("no target URL could be determined" rather than "no `testing.url`"). `acceptance-testing.md` and the configuration reference updated.
- **Session handoff: `/clear` always leads, and the next-step block surfaces more.** The handoff block must put `/clear` as its own first line and **never demote it to a trailing parenthetical** (a `/trailhead:work 29 (dopo /clear)` that a session produced is the bug: the reader runs the command before seeing the note). The block now offers `/trailhead:dashboard` beside `/trailhead:map` among the read-only views. When a map's frontier is empty, it gives **priority to `/trailhead:map` while fog remains** (fog is the map's own work to dissolve), and only once the map is genuinely complete (frontier empty and no fog left) surfaces open whiteboard tickets via `/trailhead:whiteboard` / `/trailhead:dashboard`. `session-handoff.md` updated.
- **`claude.ai/design` `canvas` mockups: keep a synced, legible screen index with per-screen links.** The Prototype technique's `canvas` surface produced an overview/index screen ad hoc and never maintained it: it missed screens added after it was first made, its tiles were too small to read, and screens were only reachable embedded in the index. `prototype.md` now documents the convention explicitly: when the canvas holds more than one screen, regenerate the index from the current screen set on every screen added (so it never falls behind), size its per-screen tiles large enough to read, and give each screen its own standalone artboard/file linkable on its own outside the index. The "Link the specific screen" step now requires linking **each** screen separately, not only the index. Canvas-surface scope only (`design-system` and Stitch already index natively); higher-level config/README docs unchanged.
- **Fix: the `claude.ai/design` `canvas` surface is not MCP-driven.** Earlier docs (from the canvas work) said the `canvas` surface was "a regular design (canvas) project driven by the full Claude Design MCP", with a "create a new one via the MCP" first-screen path and a `/p/<projectId>` link-back. That flow does not exist: the `claude-design` MCP (DesignSync) `create_project` only makes `PROJECT_TYPE_DESIGN_SYSTEM` projects, and the `/design` skill publishes a canvas as an **Artifact** (`claude.ai/code/artifact/<id>`), not a `/p/<id>` cloud project. The `canvas` surface is now documented correctly: the built-in `/design` skill (an Artifact) or a claude.ai/design project made by hand in the web app (paste its `/p/<id>`), with **no** MCP creation path. `design-system` (DesignSync) remains the only MCP-driven surface, so the one-time install offer and the missing-MCP fallback apply to it alone; `canvas` needs no MCP. Stitch's canvas surface (genuinely MCP-driven) is unchanged. Prototype and configuration references, `SKILL.md`, and both READMEs corrected.
- **Google Stitch added as a third design mockup mode (cross-host).** `config.design` now takes `stitch` alongside `disk` and `claude.ai/design`: the Google Stitch MCP (`https://stitch.googleapis.com/mcp`) is a standard HTTP MCP that runs on **both Claude Code and Codex**, so it's the cross-host hosted option that `claude.ai/design` (Claude only) can't be. Stitch honours the same `design.surface` (`canvas` = a Stitch project with generated screens; `design-system` = a Stitch design system) and the same one-time install offer. On **Codex**, where `claude.ai/design` isn't available, Prototype now **offers to switch to `stitch`** before degrading to disk, instead of silently going to disk. Prototype and configuration references (incl. the guided menu), `SKILL.md`, and both READMEs updated.
- **Offer to install the Claude Design MCP instead of silently falling back.** When `design: claude.ai/design` is configured but the surface's MCP isn't connected, the Prototype technique now surfaces the enable steps once (`claude mcp add ... claude-design`, then `/design-login`) and lets you install-and-retry or decline, rather than degrading to disk with no prompt. Declining (or a still-missing MCP) falls down the existing chain (full MCP -> DesignSync design-system -> disk) and doesn't re-offer that session. The offer is orthogonal to `design.approval` (an MCP can't be auto-installed), and Codex stays on the silent disk fallback (nothing to install). Prototype and configuration references, `SKILL.md`, and both READMEs updated.
- **`claude.ai/design` mockup mode broadened to the full Claude Design canvas.** The claude.ai/design path is Anthropic's **official Claude Design MCP** (`claude mcp add --scope user --transport http claude-design https://api.anthropic.com/v1/design/mcp`, auth `/design-login`), not a third-party dependency; the DesignSync `/design-sync` path trailhead already used is its design-system slice. Mockup mode is no longer limited to design-system projects: a new `design.surface` (**`canvas`** default | `design-system`) picks the surface. `canvas` uses the full MCP for a regular design (canvas) project, the natural home for a one-off screen to react to (editable on the canvas, exportable as a live prototype); `design-system` keeps the DesignSync path for a shared component library. Fallback chain: full MCP -> DesignSync design-system -> disk (disk on Codex, unchanged). **Back-compat:** a cached `design.project` with `design.surface` unset infers `design-system`, so existing projects keep their behaviour with no migration. `SKILL.md`, Prototype and configuration references, the guided setup menu, and both READMEs updated.
- **Existing installs migrate cleanly to the multi-skill layout.** The Claude install/uninstall path now sweeps every trailhead-owned skill dir (the dispatcher, `_shared`, and every `trailhead-*` cluster/verb) before laying the current set down, matching what the Codex path already did. An update over an old install (via `npx @marcomigozzi/trailhead@latest`, the `npm` channel of `/trailhead:update`) no longer leaves a stale skill dir from a prior layout (an old monolith, a removed cluster) dangling under `skills/`; a co-tenant plugin's own skill is left untouched. The sweep is now one shared `sweepTrailheadSkills()` helper used by both hosts' install and uninstall, so the two can't drift.

## 0.4.0 (2026-08-22)

### Added
- **Multi-host support: trailhead runs on Codex CLI from a single source.** The engine (`SKILL.md` + `references/` + everything on the Issues) is still authored once; the installer now projects host-native artifacts for the chosen host. `bin/trailhead.js --codex` (or `--claude`, or auto-detected) installs trailhead into Codex's config dir as a **native Codex skill** (`$CODEX_HOME/skills/trailhead/`, invoked `$trailhead`), alongside per-verb `/trailhead-<verb>` discoverability shims that thinly delegate to it. The four guardrails (commit, secret, injection, check-update) are registered as **native Codex hooks** in `hooks.json` (with `features.hooks` enabled), and the git `commit-msg` hook stays as host-independent defence in depth.
- **Host descriptor + graceful degradation.** A formal host descriptor (`bin/lib/host-descriptor.js`) drives the projection over three closed-vocabulary capability axes (`commandSurface`, `subagentToolkit`, `hookBus`) plus a degradation ladder, so a missing host primitive degrades rather than blocks. A hard `codex --version` floor gate (`>= 0.145.0`, fail-closed below, fail-open when unreadable) refuses to project onto an under-capable Codex. Runtime host detection never throws.
- **Per-technique subagent model pins on Codex (`models.codex.*`).** A parallel `models.codex.{plan,execute,research,review,debug}` namespace (OpenAI model ids, independent of the Claude `models.*`) is projected into `~/.codex/agents/trailhead-*.toml` and dispatched by `agent_type` under `multi_agent_v2`, degrading to the single session model when only base `multi_agent` is present. The Claude `models.*` keys still collapse on Codex (its subagent registry is OpenAI-only); a one-time notice points a Codex user toward `models.codex.*`. The Claude Code install path is unchanged.

### Changed / Fixed
- **Title icons for the pinned repo anchors.** The three permanent pinned issues now carry a title prefix like the map's 🗺, so they're distinct at a glance in the pinned list and in search: **codebase 🧱, conventions 📜, dashboard 📊**.
- **A capture's confirmation must lead with `/clear` when it points at working the ticket.** A `bug`/`todo`/… confirmation that ended with a bare "to work it: `/trailhead:work 45`" skipped the Session-handoff `/clear`-first rule. The rule now explicitly covers capture confirmations: a compact future-conditional one-liner is fine (a capture is not a resolution, so no full labelled block), but `/clear` before `/trailhead:work <n>` is non-negotiable.
- **Result-oriented output rule now names the executor/model leak explicitly.** The rule against narrating internal machinery already covered "which model ran a step", but was slipping on messages like "I'll hand this to an executor on `claude-sonnet-5` (per `models.execute`)". It now spells out that fan-out is invisible to the user: no `executor` role name, no model id, no `models.*` key: it's just "an agent".
- **Statusline shows the real project from a worktree/clone, with a `(WT)`/`(C)` tag.** The project name is now taken from the main repo (via `git-common-dir`), so a worktree no longer shows its own folder name (e.g. `wt-main`) in place of the project. When the session works in an isolated checkout, a compact tag sits next to the branch, `(WT)` for a linked worktree, `(C)` for a per-ticket clone (`../<repo>-t<n>`, whose `-t<n>` suffix is stripped from the shown project), and nothing on the original checkout.
- **The statusline's ticket line now shows for `quick` and resumed sessions too.** The `.trailhead/session-ticket` marker (what the statusline's second line reads) was only guaranteed by `work`. `quick` wrote it only under `isolation: worktree`/`clone`, so a `quick` task under `isolation: none` (the default: one checkout, working on `main`) left no marker and no `trailhead/t<n>` branch, so the statusline had nothing to show. And a resume after a released pause never re-wrote the marker it had removed. Both now write the marker in every isolation mode, matching `work`.
- **A new whiteboard ticket now refreshes the dashboard.** Creating a whiteboard ticket (`/trailhead:quick "<text>"` or a capture routed to the whiteboard), and resolving one, is now a **structural event** that rewrites the pinned `trailhead:dashboard`, so loose work shows up in its whiteboard section and count without waiting for a manual `/trailhead:dashboard`. Map tickets are unchanged (their native sub-issue progress bars already track them); the whiteboard has no such bar, so the dashboard is the only place its tickets show. Freshness rule, the dashboard/whiteboard/quick sections, and the capture reference all updated.

### Docs
- **Italian README.** Added `README.it.md`, a full Italian translation, reachable via an `English · Italiano` language switcher at the top of both READMEs. English stays the default.

## 0.3.0 (2026-08-21)

### Added
- **The whiteboard: map-less tickets.** Loose work that belongs to no map (a bug, a todo, a one-off task) now lives on the **whiteboard**: tickets labelled `trailhead:whiteboard`, with their own frontier, excluded from every map frontier. New `/trailhead:whiteboard` view. Ticket-producing captures (`todo`/`bug`/`seed`/sharp `idea`) ask, when a map is open, whether the ticket lands on the active map or the whiteboard.
- **`/trailhead:quick`: work one ticket whole, off the map.** `quick "<text>"` opens a whiteboard ticket and works it end to end now; `quick <n>` works an existing one. Runs the full discuss→plan→execute→verify engine, grills only if needed, never splits. Bare `/trailhead:quick` asks for the piece.
- **The dashboard: a pinned per-repo index.** A single `trailhead:dashboard` issue, pinned in the fixed 3rd slot (alongside codebase + conventions), indexes every open map (native progress bars), the whiteboard, and live counts. New `/trailhead:dashboard` regenerates and shows it. Read-only entry points (`/trailhead`, `/trailhead:map`, `/trailhead:whiteboard`) **self-heal** the pin, so a repo that adopted trailhead before the dashboard existed gets one on the next bare `/trailhead`.

### Changed / Fixed
- **Smart entry no longer dead-ends on an empty frontier.** When a map is complete-except-gated (everything left is gated or still fog), smart entry lays out the sensible next moves and surfaces `/trailhead:quick` as the off-map path, alongside `/trailhead:map`, `/trailhead:whiteboard`, `/trailhead:new`, and the captures.
- **Session handoff offers off-map work.** The handoff block may now offer `/trailhead:quick` after `/clear`, carrying its seed text when a concrete off-map piece is at hand. The free-text rule is restated by its real reason (a handoff command must be self-sufficient or safe to hand-type): `work` always takes a number, `:ticket` is never pre-filled (it needs the diverge-first framing), and `quick`'s forgiving seed text is the one argument allowed there.
- **`work <n>` can take a whiteboard ticket**; bare `work` stays on the map.
- **Ticket-language rule** now names `quick` explicitly: the `"<text>"` seed is chat-language input, but the ticket it opens is written in `config.ticket.language`.
- Technique subagents pinned to built-in agent types.
- **Command frontmatter fix.** Quoted the `description:` in `todo`/`adopt`/`seed` (each held an internal `: `, which YAML read as a nested mapping and rejected). All command frontmatter now parses.

### Docs
- README documents the whiteboard and quick; argument-hint, smart entry, and capture surfaces updated.

## 0.2.0 (2026-08-21)

### Added
- **Concurrent maps on one repo (park & switch).** A repo can carry more than one live map, each with its own scoped frontier, kept separate by a native GitHub **sub-issue** edge (structure/UI) plus a per-map **`trailhead:map-<n>` label** (the one-query key). An `.trailhead/active-map` marker picks which map a session works; park one and work another by pausing and switching.
- **Deferred vs out-of-scope.** Work that is not truly beyond the destination but waits on something outside the map is now **deferred**, not buried: it is captured as a real artifact (a `seed`, `idea`, or `todo`, asked, in this map or a future one), never a dead text line. Future-map work is a parked todo, **harvested** (todos and ideas) when the next map is charted.
- **Codebase issue lifecycle.** A greenfield map creates its `trailhead:codebase` issue once the repo has substantial code (not at chart), and the issue is **kept fresh incrementally at Resolve** when a ticket materially changes the map.
- **Clone-isolation gate.** Because `isolation: clone` is heavy, trailhead now asks first whether concurrent work on the same machine is planned, and skips the clone when a single ticket is being worked.

### Changed / Fixed
- **Ticket commits thread into their ticket** via a non-closing `Refs: #<n>` trailer (never `fixes`/`closes`, the ticket closes explicitly at Resolve).
- **First-time config offer** is an explicit "accept as-is vs `/trailhead:config`" choice, not an inline key-by-key interview.
- **Per-map label** lives on tickets only, never on the map issue itself.
- **`/trailhead:map`** stays read-only: it flags deferred out-of-scope lines and suggests `/trailhead:inbox`, which does the actual re-route (new inbox section for the sweep).
- **Cross-AI plan review** sets an explicit long Bash timeout (or runs in the background) so long reviewer CLIs are not cut at the 2-minute default.
- Sharper deferred detection (scope qualifiers like "for this slice", and the seed-gated-on-out-of-scope cross-check), gate-cascade re-routing, and an ask before closing a map that still holds deferred work.

### Docs
- README: what a map is vs a single work, the `idea` / `seed` / `todo` spectrum, and a team-collaboration overview under "Why trailhead exists".
- Attribution and inline references to external systems moved out of the source and kept in the README only.

## 0.1.0

Initial release: the decision map plus the discuss/plan/execute/verify engine, all on GitHub Issues, distributed as a Claude Code plugin and an npm installer.
