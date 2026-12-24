# Working order of a map

Read this when a ticket enters a map, or when a map's tickets are reordered, split or regrouped. The mechanics are one helper, `node <templates>/trailhead-map-order.js` (`<templates>`: the three-dir lookup of **Work state file** in `teamwork.md`); pass `--repo <owner/name>`.

- **The order.** A map's working order is the native sub-issue position, its only source: nothing copies it into a body, a title or a label. It holds preferences; a real dependency stays a blocker (`Blocked by`). A new ticket goes last; a ticket with no position (no edge) goes last too, by number. Whiteboard tickets have none.
- **Reading it.** `show --map <n>` lists the map's open tickets in working order with their state, the `frontier` left to rank, the `heldBack` ones (a higher-numbered frontier ticket is ahead of them) and the `free` sub-issue slots.

## Placing a ticket that enters a map

Every ticket entering a map is created and wired first, so it is last. Then run `show` and compare numbers, titles and types only (a doubtful title may open that one ticket). Ask one question, only when there is a reason to move it: the proposed place and the reason, with "leave it last" as the other choice. Several tickets entering together get one scan and at most one question. Charting a new map needs no scan. Never propose a place ahead of the ticket's own blocker; when the reason is a real dependency, propose a blocker instead. An autonomous run never asks and never moves: it records the suggestion for its run-end summary.

## Moving on request

`move --map <n> --tickets <csv> (--before <m> | --after <m> | --first)`, for a request such as `put #450 before #412` (`--tickets 450 --before 412`) or `put #450 first` (before the first open ticket). The map is the one the tickets carry as `trailhead:map-<n>`. The tickets land right next to `<m>`, together and in the order given, also when they were already on that side of it: `--before` can move a ticket back and `--after` can move it up. The request is its own confirmation: run it, then show the new order right away. On Codex every skill is explicit-only, so a bare phrase is not caught in a fresh session: the user types `$trailhead put #450 before #412`.

- `moved`: show the order it returned.
- `blocked`: name the blocker it lists and ask whether it still holds. Nothing was written.
- `already`: the tickets are already in exactly that place and nothing was written. Say so, and offer a `Blocked by` if the other one must really wait for it.
- `no-slot`: the map is at the sub-issue cap; offer `/trailhead:prune`, then retry.
- an error: report its reason, with what it lists as already attached or moved.

## Split and regroup

Split children take the original's place: `move --tickets <children in the proposed order> --at <original>`. A merged ticket takes the highest place among its members: `move --tickets <merged> --at <members>`. The confirmation the user already gives shows the place. Run the move before any original's edge is dropped. This placement replaces the entry scan for split and merged tickets: ask no second question about their position. Mention any `aheadOfBlockers` it returns: a blocked ticket is skipped until its blocker closes.

## At the cap

Read `free` from `show` before a split, a regroup or a move. When it is not enough (each ticket with no edge yet needs a slot), offer `/trailhead:prune` first. If the user declines or it is still short, the confirmation warns that tickets with no position go last.

## Helper missing or failing

Say the order could not be read and rank by the signals alone. Never build the move by hand.
