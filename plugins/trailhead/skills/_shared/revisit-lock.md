# Lock a decision before writing a Revisits line

The rule every writer, recorder and dropper of a `Revisits:` line points at. Two sessions can revisit the same closed decision at once, each finding nothing in its dedupe search, and write two successors. This section closes that window: a lock taken before the write, a re-check after it, a gate before the record, and a release when a successor is dropped. The matching rules (a line that starts with `Revisits:`, a URL beating a bare `#n`) and the skip list stay where the dedupe search defines them; the destination of a new ticket and the closed-target rule stay in `surfaced-scope.md`.

The helper owns the mechanics: `node <templates>/trailhead-revisit-lock.js <acquire|check|release> --repo <owner/name> --decision <n>`. It prints one JSON line, exits 0 on an answered status, 1 on an error and 2 on a usage error. It lists the issues through GraphQL, because the REST listing was measured to show a new issue only 1 to 12 seconds after its creation, and every call goes through `gh`: never `git push`. An `error` status is never read as "no duplicate".

## Writers: acquire, then write, then check
Before a `Revisits:` line is written (a new `decision` at creation, a line added at Diverge, the audit's Revisit proposal, a revisit opened from a violated constraint), and after the user's explicit pick, run `acquire --decision <old>`. It lists the tickets that already revisit the decision first, then takes a lock: a ref `refs/trailhead/revisits/<old>` on a commit that names the decision and the session. Go on on `acquired`; any other status goes as its row says. The helper takes the session from `--session <id>`, else from the host's session variables, both when both are set (a Codex started inside Claude Code is another session, not the same one). On a host with neither it prints an `anon:` id as `session`: pass it back with `--session` on a rerun, otherwise the rerun reads as another holder and costs one question.

| Status | Meaning | What you do |
|---|---|---|
| `tracked` | A valid successor exists. No lock is taken. Carries `successors`. | Name that ticket and stop, as the dedupe search does. With several, run `check --flag`. A resolved successor is the candidate: run `acquire` again on it, and the old decision keeps its lock. |
| `acquired` | The lock is ours. Carries `lock`, `session`, `listing`. | Write the line, then run `check` (see below). |
| `held` | The ref belongs to another commit. Carries `lock`, `holder`, `since`, `mine`, and the successors listed again. | A successor now exists: treat it as `tracked`. None: see **A lock with no successor**. |
| `unlocked` | Not locked: no write access, an empty repo, a server error. Carries `reason`. | An interactive session goes on with the re-check alone and says so. An autonomous run never goes on. |

A listing that failed does not stop the lock: the output carries `listing: "failed"`, and the re-check after the write is the backstop. On `held`, `listing: "failed"` means the successors are unknown, not absent: run `acquire` again before asking anything.

**After the write**, run `check --decision <old>`. `none` and `single` mean no duplicate. A write that left `none` did not land: look again before going on. `duplicate` and `duplicate-closed` go to **Duplicates**.

If the write fails after the lock was taken, run `release --lock <sha>` with the `lock` from `acquire`, so the lock does not outlive an attempt that wrote nothing.

## Duplicates: flag both tickets
`check` answers `none`, `single`, `duplicate` (several valid successors, at least one open), `duplicate-closed` (several, all closed) or `error`. Every answered status carries `successors: [{number, url, state, resolved, needsYou}]` and `keep`, the lowest number. A valid successor is open, or closed as completed, and carries neither `trailhead:superseded` nor `trailhead:out-of-scope`. A ticket closed with no recorded reason counts as completed. One closed as not planned or as a duplicate does not count.

`check --flag [--tracked-in <ticket>]` marks the duplicate and carries `flagged` (per ticket: `mark` is `needs-you` or `pointer`, `comment` and `label`) and `flagFailed`. It exits 1 when `flagFailed` is not empty: report each entry, never read it as flagged. The request to act always sits on an **open** ticket:

| Successors | The open ticket that carries the action | What each successor gets |
|---|---|---|
| Both open | Both | A `NEEDS YOU` comment and the `trailhead:needs-you` label on each |
| One open, one closed | The open one | Open: the comment and the label. Closed: the pointer |
| Both closed, `--tracked-in <ticket>` given | That ticket | The pointer on each |
| Both closed, no ticket given | None yet | Nothing is written |

Open tickets are marked with `trailhead-needs-you.js park --keep-claim`, so the claim of the session working them stays. The text depends only on the sorted ticket numbers, so both sessions write the same comment and propose the same ticket to keep. It names the proposed one and any successor already resolved. The helper re-reads the state just before each write: a ticket that closed in between goes in `flagFailed` with "state changed, run check again".

**The pointer is the one exception to the closed-target rule** (`surfaced-scope.md`, decided by the maintainer for this lock): a closed successor gets the single line `Duplicate revisit tracked in: <open ticket url>` and nothing else. It is posted only after the open ticket carries the action, and not again when the same line is already there.

**Both closed.** `check` writes nothing, so the session settles it with the user:
1. Look for an open ticket whose `Follows up:` line already names both successors (a plain paginated issue list). If there is one, go to step 4 with its number.
2. Ask whether to open a ticket to settle it (human-owned, no delegate option). On a no, nothing is written, and a later session or the audit asks again.
3. On a yes, open one ordinary `task` through `surfaced-scope.md`, never a `decision`, whose own revisit check would match the same question. Its body carries `Surfaced from:` (the ticket in play, or the old decision when there is none), `Follows up:` naming both closed successors, and the question: which of the two stands. No line in it starts with `Revisits:`, or the ticket would count as a third successor.
4. Run `check --flag --tracked-in <ticket>`. The helper posts the pointer on both closed successors.

## Settling a duplicate
The human settles it by working the open ticket. The one that does not stand is closed as a duplicate or not planned, or loses its `Revisits:` line, and then **Release** applies. Once the extra ticket is gone, run `trailhead-needs-you.js clear` on each ticket that stays open. The map line is then checked against **Complete a revisit** in the decision engine.

## Recorders: the gate before recording
The needs-you label alone is not durable, because a `work` or `quick` claim clears it. So a decision whose live body carries `Revisits:` runs `check --flag` after the final confirmation and before its resolution comment, and records only if all three hold: the status is `single`, the one successor is this ticket, and its `needsYou` is false. Anything else stops and asks. The same check runs at Diverge when the body already carries `Revisits:`, which covers a hand-written line and re-flags a mark that a claim cleared.

## Droppers: release
Whenever a ticket that carries a `Revisits:` line is dropped (closed as superseded, out of scope, or a duplicate, replaced by a split or a merge, or its line removed), run `release --decision <old> --dropped <ticket>` after the drop. The lock goes only when no other valid successor relies on it.

| Status | Meaning |
|---|---|
| `released` | We deleted the ref, and a second listing found no valid successor. |
| `absent` | There was no ref, or someone else deleted it first, and no valid successor remains. |
| `kept` | A valid successor relies on the lock, and the decision is locked. Carries `by`, `lock`, and `restored` when a deleted ref had to be put back. |
| `not-yours` | With `--lock`: the ref no longer points at that commit. Nothing is deleted. |
| `error` | A failed listing, read, delete or restore. Carries `reason`, and `restored` or `unprotected` when it failed after the delete. |

`kept` is the expected answer when the dropped ticket had a sibling that stays. `error` with `unprotected: true` means a successor exists and the lock could not be put back: tell the user, naming the successor (`by`). Later sessions are still stopped by the listing inside `acquire`, which answers `tracked`.

When a split or a merge replaces a successor, its `Revisits:` line moves to the one replacement that takes over the question, and the release then answers `kept`.

## A lock with no successor
`held` with no successor, and `mine: true`: this session's own earlier attempt, so go on. Otherwise ask the user (human-owned, no delegate option). The usual cause is another session still writing its ticket, so the ask shows `since` and the holder, and recommends **checking again** first. **Clear the lock** is the second option, offered only when `lock` is not null.

Only on an explicit yes to clearing, run `release --lock <lock from held>`, and run `acquire` again only if it answers `released` or `absent`. `kept` means a successor has been written: show it and stop. `not-yours` means the lock changed hands: ask again. `error` is reported and stops.

## Autonomous runs
**An autonomous run never writes a `Revisits:` line and never calls `acquire` or `release --lock`.** No status, `unlocked` included, ever means "go on" for a run. When the next step would need a `Revisits:` line (a matching closed decision at Diverge, or a violated constraint whose way out is a revisit), it parks the ticket needs-you, names the old decision and continues with the next ticket. It also parks on a `duplicate`. On `duplicate-closed` it opens nothing and writes nothing on the closed tickets: it records a pending follow-up and names the pair in the run-end summary.

## By hand, when the helper is missing
Without the helper there is no lock. Run the dedupe search (a plain, complete, paginated issue list for a body line starting with `Revisits:` that points at the decision), write, and search again; treat the lock as `unlocked`, so an interactive session says so and an autonomous run parks as above. In both searches only valid successors (**Duplicates**) count, so read the state, close reason and labels of each match. A REST or search listing can miss a ticket created in the last seconds: list through GraphQL (`gh api graphql`, `repository.issues`), or check again after a pause of a few seconds before reading an empty result as "no duplicate".
