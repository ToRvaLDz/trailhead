# Skill discovery

The one protocol for the optional "is there an installable skill that fits this work?" search. It is written here once; the charting, `build` Plan, `bug` Fix and `auto` call sites each point at it in a sentence and never restate it. The helper behind it is `node <templates>/trailhead-skill-discovery.js` (`sources`, `find`, `filter`, `decline`); the `skills.search` key that switches it is in `configuration-reference.md`.

## When

- **Charting** (`new`, `adopt`): once per new map, against the destination plus the area names.
- **`build`**: once, at the start of the Plan step, against the ticket's `## Question`.
- **`bug`**: once, after the confirmed `DIAGNOSIS` and before Fix, against the ticket's `## Question` (the same query rule as `build`).
- **Never** for `decision`, `research`, `prototype` or `task`.
- **Skipped** under an accepted `lean` skip, so on the lean path of a small `quick`, `build` or `bug`.

## Sources

Run `node <templates>/trailhead-skill-discovery.js sources --repo <project root> --host-search yes|no`. Pass `yes` only when your own tool list has a built-in skill/plugin search; on Codex always `no`. `status: off`, or no source listed: say nothing and run nothing.

## Search

1. **Host search first** (its own tool). Normalise its results to a JSON array `[{"id","name","description","source"}]`: `id` is the host's own stable identifier of the skill or plugin (the decline key), `source` is its marketplace, repo or link (kept for presentation). Write it to `<dir>/host.json` in a private `mktemp -d` directory, run `filter --repo <project root> --query <q> --file <dir>/host.json`, and remove the directory on every path.
2. **Then the cli source**: `find --repo <project root> --query <q>`. Its matches carry an `id` of the form `owner/repo@skill` and a `url`.

On both sources the helper drops every skill its overlap rules identify as duplicating trailhead's own engine (planning, ticket tracking, spec-driven workflows, grilling, code review, debugging method, TDD), so the discovery never offers a competitor to the engine it runs inside. The claim is bounded by those rules: a duplicate they do not match passes, and the agent adds no judgement of its own on top.

The query is the destination plus the area names (charting) or the ticket's `## Question` (`build`, `bug`), cut to its keywords: never a secret, never a ticket number. A `skipped` or `error` result, a timeout or zero matches is silent and never blocks.

## Merge

Host matches first, then cli ones; drop a cli match that names the same skill as a host one (the same `owner/repo@skill`, or the same repo and name). Keep at most five in all and leave the rest unsaid.

## Present

One short block: each match with its name, its source (`owner/repo`, or its link) and one line on why it fits. Then one `AskUserQuestion` question per match (four per call, a fifth in a second call), each with three options: install, not now, never. The search is advisory, never a gate: the work goes on whatever the answer.

## Install

Only on an explicit yes.

- **A host result** goes through the host's own install card or tool.
- **A cli result** runs, in argv form, `skills add <owner/repo> --skill <skill> --agent <claude-code|codex> -y` for kind `binary`, or the same command after `npx --no` with `npm_config_offline=true` for kind `npx-cache`. The CLI itself is never downloaded; the skill's own repo is fetched, which the yes covers. Split `<owner/repo>` and `<skill>` from the helper's `id` at `@`. Pass no `-g`: the install is project scope, run with the working directory at the project root (the main checkout, never a ticket worktree or clone, so it outlives the ticket workspace).
- A failed install is one line; the work goes on.

## Decline memory

"Never" runs `decline --repo <project root> --id <id>`; the helper filters that id out of every later search. "Not now" records nothing.

## Same-session use

A skill installed mid-session is not usable in that session on either host (checked on Claude Code and on Codex CLI: a skill written to the skills directory during the run is not listed and not callable). After an install, tell the user it applies from the next session; the hosts document `/reload-skills` (or `/reload-plugins` for a plugin) on Claude Code and a restart on Codex as ways to load it sooner. The planner and the rest of this session never rely on a just-installed skill; only a skill that already shows in the agent's own available-skills list may be used now.

## Autonomous run (`auto`)

Search, but never install and never ask: installing is a state change for the human. Record the matches where they are found, in a short `SKILLS` comment (each match with its name, source and why it fits): on the ticket being planned (`build`, or `bug` after its `DIAGNOSIS`), or on the map issue for a charting search. The run-end summary lists them with a link to that comment, never as the only record.

## Never

A required skill, a download to detect or to search, an install without a yes, a secret in the query.
