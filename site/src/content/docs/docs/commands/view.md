---
title: "View commands"
description: "map, reorder, dashboard, whiteboard, and panel: the renders that show where the work stands."
---

The view verbs present state. They change nothing on the tracker, with a few exceptions noted per verb: the dashboard's create-and-pin self-heal, a map close that only happens on your explicit yes, and a reorder of a map's tickets that you ask for. No isolation workspace is set up for them. Back to the [command index](/docs/commands).

### /trailhead:map

Show the low-res map: destination, decisions, frontier, fog.

**Syntax**

```
/trailhead:map [map]
```

**Arguments**

- `map` (optional): a map number. `/trailhead:map <n>` shows that map and makes it the active one. Without it, trailhead uses the active map (`.trailhead/active-map`); with no active map and more than one open, it lists them and asks.

**What it does**

1. Makes sure the repo's pinned dashboard exists and is pinned (see `dashboard` below), creating or re-pinning it only if needed.
2. Renders the map by name, with the tickets of each state group in the map's working order and their numbers visible, and one line recalling the phrase that reorders them: Destination; Frontier (takeable now, each with its type, one marked as recommended with its reason, the rest listed as alternatives; whiteboard tickets and paused tickets are excluded); In progress (with who holds each); Paused (tickets set aside on a `PAUSED` checkpoint, with the holder if any; `/trailhead:resume <n>` takes one back); Blocked (with what each waits on, and an advisory line if the written `## Blocked by` differs from the native dependency); Decisions so far; Not yet specified and parked fog (each top-level fog entry numbered for that render so you can name one); Out of scope; and an inbox count.
3. Flags any Out of scope line that is really deferred (a gate, a "for now" qualifier, a feature wanted later) and suggests `/trailhead:inbox` to re-route it.
4. If the map is exhausted (no open tickets and no fog left), says so and asks whether to close the map issue. A yes closes it and refreshes the dashboard; a no leaves it open. It never closes unprompted.

**What it writes**

- Nothing on the map, except the map close when you say yes and a reorder you ask for (the tickets' sub-issue position, plus the sub-issue link of a ticket that had none). The fog numbers are a render-time handle and are never saved into the map body.
- The dashboard, only if it was missing (created and pinned) or unpinned (re-pinned); never a body rewrite on a render.
- With `<n>`, the local `.trailhead/active-map` marker.

**Example**

```
/trailhead:map
```

trailhead prints the destination, the frontier tickets you could take now, who holds what, the blocked ones, the settled decisions and the numbered fog.

### /trailhead:reorder

Propose a complete working order for a map's tickets, and apply it when you say yes.

**Syntax**

```
/trailhead:reorder [map]
```

**Arguments**

- `map` (optional): a map number. Without it, trailhead takes the only open map; when several are open it lists them and asks which one.

**What it does**

1. Reads the map's open tickets, their current order and their open blockers.
2. Works out a new order: a ticket after what it builds on, then what unblocks the most work. It keeps the current order where there is no reason to change it, and says so when no change is worth making.
3. Shows the complete order, with a reason for each ticket that changes place, and asks. You can correct it before saying yes.
4. Applies it and shows the result. An order that puts a ticket ahead of its own open blocker is never written.

**What it writes**

- Nothing without your yes. Then only the sub-issue position of the tickets out of place, plus the sub-issue link of a ticket that had none. The active map does not change, and `/trailhead:auto` never reorders.

**Example**

```
/trailhead:reorder 12
```

**Move a few tickets by saying it**

Each map has a working order, separate from the issue numbers: the order of its sub-issues on GitHub. A new map creates its tickets in the order they should be worked, and a ticket added later goes last unless trailhead proposes a better place. To move one, say it in the chat, with no command:

```
put #450 before #412
```

`after` works too, and `put #450 first` places it before the first open ticket. You can move several together, in the order you name them: `put #450 and #451 before #412`. On Codex the skills only run when named, so type `$trailhead put #450 before #412`. The request is its own confirmation, and the new order is shown right after.

The order holds preferences, not dependencies:

- A move that would put a ticket ahead of its own open blocker (or a blocker behind the ticket it blocks) is not done: trailhead names the blocker and asks whether it still holds.
- The ticket lands right next to the other one, even when it was already before or after it. When it is already in that exact place, nothing moves, and trailhead offers a `Blocked by` if the other one really has to wait.
- A map holds at most 100 sub-issues. When a move needs a free slot and there is none, trailhead offers `/trailhead:prune`.

The order also guides the recommendation: a ticket that has a higher-numbered ready ticket ahead of it in the order is not recommended until that one is taken. So an older ticket added to a map later counts as behind the others. When that changes the recommendation, trailhead says so and offers to move the ticket up. Whiteboard tickets have no working order.

### /trailhead:dashboard

Show the repo dashboard: the pinned index of every open map, the whiteboard, and live counts.

**Syntax**

```
/trailhead:dashboard
```

**Arguments**

None.

**What it does**

1. Finds the repo's `trailhead:dashboard` issue, creating and pinning it if missing (it takes the fixed third pinned slot beside the codebase and conventions issues).
2. Regenerates its body from the live tracker and shows it: a link to every open map (GitHub renders each map's progress bar natively), the whiteboard section (Frontier, In progress, Paused, Blocked and Unverified groups; a paused ticket shows once, under Paused, and is not counted in the whiteboard frontier), and counts such as the untriaged inbox size and the whiteboard frontier size.
3. Flags each open map that is exhausted but still open as `exhausted · closeable` and offers to close it, routing any deferred Out of scope line first. It flags a map near GitHub's 100 sub-issue cap as `near cap · <total>/100` (or `at cap`, with `· prunable` when closed edges can be reclaimed) and offers `/trailhead:prune`. Both are offers only, never automatic.

**What it writes**

- The pinned dashboard issue body, as a full regeneration (the on-demand refresh). A hidden `trailhead:last-audit` marker already in the body is preserved, since `/trailhead:audit` uses it.
- The dashboard otherwise refreshes on structural events (a map charted or exhausted, a whiteboard ticket born or resolved), not on every map ticket resolve.

**Example**

```
/trailhead:dashboard
```

trailhead refreshes the pinned index and shows two open maps, the whiteboard with three loose tickets, and a note that one map is `exhausted · closeable`, with an offer to close it.

### /trailhead:whiteboard

Show the whiteboard: loose, map-less tickets, their frontier and who holds each.

**Syntax**

```
/trailhead:whiteboard
```

**Arguments**

None.

**What it does**

1. Makes sure the pinned dashboard exists and is pinned (same self-heal as `map`).
2. Renders the whiteboard by name: Frontier (open, unassigned, unblocked, not paused `trailhead:whiteboard` tickets, each with its type, one marked as recommended with its reason), In progress (claimed tickets and who holds each), Paused (tickets set aside on a `PAUSED` checkpoint; `/trailhead:resume <n>` takes one back), and Blocked (with what each waits on). Unlike a map it has no destination, decisions or fog: it holds only loose work.
3. Pick a frontier ticket with `/trailhead:work <n>` (works it whole and can split) or `/trailhead:quick <n>` (no split).

**What it writes**

Nothing. It is a read-only render; the dashboard is touched only if it was missing or unpinned.

**Example**

```
/trailhead:whiteboard
```

trailhead lists, for example, a `todo` and a `bug` on the frontier, one ticket in progress under a teammate, and one blocked ticket with its blocker.

### /trailhead:panel

Open or close the live map panel: the active map's open tickets by state, refreshed as the work moves. Claude Code only: the panel is drawn by the trailhead mod (Claude Code 2.1.287+ with the trailhead plugin), so on Codex and in a session without the mod the command answers that the panel is not available.

![The map panel with each section in its own colour: open maps, in progress, needs you, the frontier and its work buttons, UAT, paused, blocked and the burn-down](../../../../assets/screenshots/map-panel.png)

**Syntax**

```
/trailhead:panel
```

**Arguments**

None.

**What it does**

1. Toggles the panel: it opens when closed (`Map panel opened.`) and closes when open (`Map panel closed.`). If the screen cannot place it yet, the panel stays open and the answer says so (`Map panel is open but not shown yet: it appears once the screen can place it.`). In the desktop app a session starts at its first message, so the panel cannot appear on a new session where nothing has been typed; `/trailhead:panel` as that first message opens it.
2. Shows the active map (`.trailhead/active-map`) as a link with its destination, then its open tickets grouped as In progress, Needs you, Frontier, UAT, Paused and Blocked (inside a group in the map's working order, then by number for a ticket with no position; if the order cannot be read the tickets still update, the rows keep the last order read or go by number, and a dim line says so), each with its count, its own glyph and colour, and a coloured gutter along its rows; In progress comes first, right under the maps list, and also lists your in-progress tickets of every other map and of the whiteboard. A ticket an autonomous run parked for you (it carries `trailhead:needs-you`) appears once, under Needs you (right after In progress), whatever its other state, with its `work` button or holder. A pending UAT follow-up (it carries `trailhead:uat`) appears once, under UAT (unless it also carries `trailhead:needs-you`), with a dim `tests <parent> #n` line naming the ticket it tests and its usual `work` button or holder. A paused ticket (it carries `trailhead:paused`) appears only under Paused (unless it also carries `trailhead:needs-you`), with its holder when assigned and no `work` button. A row is `#n title` (a link to the issue) and its type; every assigned row shows its holder as `@login`, and the ticket in play in this session is marked `▸` and says `this session` in place of its holder, even when another session shares the work-state file. A tracker ticket marked unverified is never listed, only counted in one amber line. With more than one open map, a `Maps · n` list sits under the header with the active map marked `●`; a click on another map only views it (`viewing #n · active #m`, with a `back to active` button). With no active map, the open maps are listed to view. A `Whiteboard` row above the maps list (shown even with a single map, its `N open / M` counts beside it, name-only when the counts cannot be read) switches to the dashboard view: a `Dashboard` title (a link to the pinned `trailhead:dashboard` issue), every open map as a button that opens it, and the whiteboard's open tickets grouped as In progress, Needs you, Frontier, UAT, Paused and Blocked with the same `work` buttons; `map` returns to the map shown before.

   ![The panel viewing another map, with the viewing header and the back to active button](../../../../assets/screenshots/map-panel-viewing.png)

3. Each Frontier row has a `work` button that clears the conversation (`/clear`) and then runs `/trailhead:work <n>`; while a turn is running it is queued behind it and the row shows `queued`. The session first moves into the map's checkout; if that folder was moved or renamed, trailhead finds it again by its `origin` remote (asking you to pick when several checkouts match) and says which one it now works in.
4. A Burn-down section at the bottom shows the map's open tickets over time, with the counts `open · done · removed · peak`: a chart on the terminal, a one-row sparkline on the desktop app. If the read fails it keeps the last curve and shows its age.

   ![The Burn-down section of the panel: the counts line and the chart](../../../../assets/screenshots/burndown.png)

5. Refreshes from the tracker on session start, turn end, a Bash `gh issue` write, the `refresh` button and a slow timer, never more than once every 15 seconds and never while the panel is closed. If `gh` fails it keeps the last list and shows one dim reason with the age of that list.
6. The footer has `refresh` and the status on the left and `close` on the right; a status too long to fit beside the buttons moves to a row of its own. `close` closes the panel like closing it by hand, so it never opens by itself again that session.
7. When the update check (the one that runs at session start) found a newer trailhead, an amber row above the footer shows an `update to X.Y.Z` button. A press runs `/trailhead:update` in the current conversation, held with a `cancel` button while a turn runs like a `work` press. The row then says the update was requested and that you need to reload plugins or restart Claude Code once it installs; it never says it is done.
8. In fullscreen, opens by itself once when a map is active; it never opens by itself on the main screen, and never again after you close it.

**Also on screen**

The same mod draws a pipeline band above the prompt (the ticket in play and its discuss › plan › execute › verify step) and a `trailhead:` status entry under it, whenever a ticket is in play.

![The pipeline band above the prompt and the trailhead status entry under it](../../../../assets/screenshots/work-state-band.png)

The mod also renames the session to show the ticket in play and its step, for example `#373 · execute: Rename the session…`. It updates only on a prompt or at session start, never mid-turn, and a title you set by hand is not overwritten until the step changes. A prompt that starts a ticket (`/trailhead:work <n>`, `resume`, `quick`, or a `work` press in the panel) titles it at once as `#<n>: <title>`, and the step joins on the next prompt. When the ticket is resolved, the next prompt in the same session shows `#373 ✓ closed`; Resolve asks for `/clear`, which starts a new session, so a session cleared right away keeps its last step title. `/trailhead:auto <n>` titles the session `auto · map #<n>` at once; during the run the title shows the run label (`auto · 1 done · 2 in flight`, plus `needs you` and `paused` counts), ahead of the ticket the session itself is working. Any other trailhead command titles a session with no ticket of its own as `trailhead · <verb>` (`trailhead · new: <text>`), and a plain session with no trailhead command is never renamed. Claude Code only; it needs the mod.

**What it writes**

Nothing. It only reads the tracker through `gh`; the only thing it runs is `/trailhead:work <n>` when you press `work`.

**Example**

```
/trailhead:panel
```

trailhead answers `Map panel opened.` and docks the panel beside the transcript, with the frontier tickets of the active map, who holds each in progress, and the blocked ones.

Next: [capture commands](/docs/commands/capture) for adding to the map or the whiteboard in one line. See also [Captures & the whiteboard](/docs/captures).
