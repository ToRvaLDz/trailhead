# Lock a ticket when a session claims it

The rule every claim, resume, pause, park, resolve and release of a ticket points at. Two sessions of one GitHub account share the same `@me` assignee, so the assignee cannot tell them apart and both would work the ticket. The lock can: the assignee keeps meaning "this ticket is yours", the lock means "a session is working on it now". It is a git ref `refs/trailhead/claims/<n>` on a commit that names the holding session, moved only through the API: never `git push`, and never a plain ref `PATCH`, which GitHub does not make atomic (two parallel takeovers both succeeded in 2 of 40 rounds). The takeover and the release use the GraphQL `updateRefs` mutation with the expected old SHA, which succeeds for one caller only. A hand-written lock would lose that guarantee, so never write one by hand.

The helper owns the mechanics: `node <templates>/trailhead-claim-lock.js <take|check|takeover|release> --ticket <n> --repo <owner/name> [--session <id>]` (`takeover` also takes `--lock <sha>`). It prints one JSON line, exits 0 on an answered status, 1 on an error and 2 on a usage error. Only the orchestrating session calls it, never a subagent, and never through the `env -u CLAUDE_CODE_SESSION_ID` wrapper (that wrapper is for slot work-state writes only): a wrapped call gets an `anon:` id and the session would find its own lock held by a stranger. On a host with no session id the helper prints an `anon:` id as `session`; pass it back with `--session` on every later call.

## Claiming
The order is fixed: **lock, then assignee, then the re-check for another login**. Run `take` first.

| Status | Meaning | What you do |
|---|---|---|
| `acquired` | The lock is ours, newly taken. Carries `lock`. | Assign yourself (`gh issue edit <n> --add-assignee @me`; no change when already assigned to `@me`), then the re-check of `teamwork.md`. A ticket already assigned to `@me` whose lock was free (the previous session is gone or paused) goes on silently. |
| `mine` | This session already holds it. | Same as `acquired`. |
| `held` | Another session holds it. Carries `lock`, `holder`, `since`, each null when unreadable. | Stop before any edit, any label change, any marker or work-state write, and before the assignee is touched. See **Held by another session**. |
| `unlocked` | No lock could be taken (no write access, a server error). Carries `reason`. | Go on with the assignee alone and say so in one line. |

A ticket assigned to a **different** login is still handled by the assignee rules of `teamwork.md`, after the lock.

If this attempt got `acquired` (or `taken`) and a later claim step fails or stops (the assign call fails, the re-check finds another login and the user leaves it, the scope is busy, the user declines at the brief), run `release` before stopping, so no lock outlives an attempt that did no work. Unassign only when this session added the assignee. A `mine` answer is not released after a failed assign: that lock predates the attempt.

Every route to a ticket takes the lock the same way: `work <n>`, `quick <n>` and `resume <n>` ask on `held`; bare `work` asks the same question and "leave it" takes the next frontier ticket; `quick "<text>"` locks the ticket it just created like any other. An AFK `research` batch takes one lock per ticket before its spawn, and a ticket that answers `held` is dropped from the batch and named, never asked.

## Held by another session
The question is human-owned: no delegate option (`choices.md`). Say in plain words that **another of the user's sessions has held #<n> since <when>** (from `since`), with the raw session id (`holder`) as a small second detail. Two options:
1. **Leave it.** Touch nothing. Against another session of the same account the assignee is never removed: both sessions share it, so removing it would strip the other one's claim. Take the next frontier ticket (bare `work`) or stop.
2. **Take it over.** Run `takeover --lock <the lock that was shown>`. It names that lock and never re-reads the ref and retries on the new tip, or every takeover would succeed.

| Takeover status | What you do |
|---|---|
| `taken` | The lock is ours. Go on with the assignee and the re-check. |
| `held` | **Lost after a yes.** Another session got there first. Stop and report the new holder: no second question, no assignee change. A new session is asked at most once. |
| `gone` | The old holder released first. Re-read the ticket: closed means stop. Open: run `take` once. `acquired` goes on without a second question; `held` is a lost takeover, as above. |
| `unlocked` | The user already said yes: go on with the assignee alone and say so in one line. A later check that still shows that same `lock` is not a change of hands. |

`held` with `lock` null (the lock exists but cannot be read): run `take` again once, silently. Still null: the single question offers leaving the ticket or working it on the assignee alone, said in one line. Never a dead end, and never a silent fallback, because someone does hold it.

"Leave it to them" against a **different login** (the collision of `teamwork.md`) is another case: it releases our lock and unassigns.

## Resolve
Before the resolution comment is posted and before anything is integrated, run `check`:
- `mine`: go on. After the close, run `release`.
- `free`: nobody holds the lock. Re-read the ticket: closed, paused, or carrying an engine comment this session did not write means stop and tell the user. Otherwise go on, then close.
- `held`: the ticket changed hands. Post nothing, integrate nothing, tell the user who holds it. The exception is a session that went on without a lock of its own (an `unlocked` takeover, or the assignee alone after a lock that could not be read): a `held` that still shows the lock it was shown, or one with `lock` null, is not a change of hands, so go on. The same exception applies to the check before a pause.
- `error`: run it once more; still an error, say so in one line and go on, as with `unlocked`.

## Releasing
Run `release` at every point where the session stops holding the ticket: Resolve (after the close), abandon, every pause, plain `park`, split or supersede, out of scope, "leave it to them" against another login, and a stop before work starts (scope busy, or declined at the brief).

| Status | What you do |
|---|---|
| `released`, `absent` | Done. |
| `not-yours` | The lock changed hands. Nothing was deleted: do not unassign, and tell the user. |
| `error` | Run it once more. Still failing: an `error` that carries a `lock` means the holder cannot be read and may be another session, so do not unassign and tell the user; an `error` without `lock` goes on, and says the lock may be left behind. |

- **Unclaim:** `release`, then unassign only on `released` or `absent`. After a second `error` that carries a `lock`, do not unassign (the holder cannot be read and may be another session) and tell the user; only an `error` without `lock` falls back to unassigning as today, saying the lock may be left behind.
- **Pause:** every pause releases, whether or not it keeps the assignee, so resuming asks nothing and a run can pick the ticket up. Run `check` first: on `held` post no `PAUSED` comment and no label. The release comes after the label.
- **Resume:** take the lock (see **Claiming**) before removing the `trailhead:paused` label.
- **Plain `park`** (`trailhead-needs-you.js`) checks and releases the lock itself and answers `held` without writing anything when another session holds it; `--keep-claim` never touches the lock. It takes the same `--session <id>`: on a host with no session id, a park without it reads the run's own lock as another holder and marks nothing.

## Autonomous runs
A run never asks and never `park`s a ticket another session holds, and a skip writes nothing (no comment, no label, no unassign). After the human answers "resume" to the run record question, run `trailhead-auto-run.js adopt` before any takeover. The run takes a lock over without asking only when its `holder` is listed in the record's `holders` **before the run's own entry**: that is a crashed run's own lock. Any other holder means skip. When such a takeover answers `held` (lost), `gone` or `unlocked`, `held` means skip and name the new holder, `gone` means re-read the ticket and `take` once, and `unlocked` means go on with the assignee alone, as in **Held by another session** but without any question. A skipped ticket joins the skip list and is named in the run-end summary. After "start fresh" the old locks are skipped and named, because the other run may still be alive. When `take` answers `unlocked`, the run goes on with the assignee alone and says so in the run-end summary. A run checks before `trailhead-auto-merge.js merge`, releases after the close, at a failure-budget pause and at hand-back, where it does not rely on memory: it runs `release` on every open ticket in the run's scope still assigned to the user, plus the slot tickets (safe, because `release` deletes only this session's own lock; `absent` and `not-yours` change nothing), and deleting its own lock ref is bookkeeping, not a rail action. At run end, `check` each skipped ticket that has no `NEEDS YOU` or `PAUSED` comment, to name its holder.

## Limits
The same conversation opened in two terminals is one session and is not told apart. A session that was taken over learns it at its next check (pause, park or Resolve). A session on an older install takes no lock. A ticket closed by hand leaves its ref: harmless, and it costs one question when the ticket is reopened by another session.

## By hand, when the helper is missing
Without the helper there is no lock: claim as before, with the assignee alone (`gh issue edit <n> --add-assignee @me`, then the re-check), and say so in one line.
