---
title: Ticket types
description: The six ticket types, their engines, the rules of thumb, and how trailhead frames forced choices.
---

Each ticket carries a type label; each type has its own way of being resolved. Each type has its own inline engine: no external skill is invoked.

| Type | Produces | Mode | Engine |
|---|---|---|---|
| `decision` | a choice | HITL | diverge the options if unclear, then grill to converge on one |
| `research` | a fact | AFK | a subagent on a throwaway branch (the only type run in parallel) |
| `prototype` | an approved direction | HITL | a rough throwaway artifact to react to; UI screens go through this (disk, an Artifacts canvas or Stitch, see [Design mockups](/docs/design)) before UI code |
| `build` | working code | HITL/AFK | `discuss → plan → execute → verify`: atomic commits, TDD at seams, a mockup first for user-facing UI (gated by `design.approval`), code review + [acceptance testing](/docs/acceptance-testing) (asks who drives, AI or human, or skip to waive it, then browser-drive or conversational step-by-step UAT) |
| `bug` | corrected code | HITL/AFK | `repro → diagnose → fix → verify`; a defect in closed work is a *new* ticket (`Regression of:`), not a reopen |
| `task` | an external state change | HITL/AFK | manual work that unblocks a decision (provision access, move data, sign up) |

For a `build` or a `bug`, the code review also checks the tests that existed before the ticket. If the ticket loosened, skipped or deleted one and neither the ticket nor the plan says why, the review reports it, and it blocks the ticket when that behaviour was not meant to change.

It also reports files the ticket changed that its plan never named, unless the plan needed the change, and type or lint checks that were silenced instead of fixed (a new `@ts-ignore`, an `eslint-disable`, a rule turned off), unless the ticket, the plan or a concrete limit of a tool explains it.

When an existing test goes red because it is out of date, the agent does not bend the code to it: if a recorded decision or an earlier deliberate change contradicts the test, it stops and you decide whether to update the test or fix the code.

It also compares the files the ticket changed with the ones its plan named. A file the plan never mentioned is reported, unless the plan needed that change or a project convention explains it, and it blocks the ticket when it changes behaviour nobody asked to change.

## Two rules of thumb

- Build tickets never auto-grill: on blocking ambiguity the skill stops and asks.
- Brainstorming (divergence) lives in charting, in `ticket`'s micro-charting, and in a `decision`'s option phase, never in the grilling itself, which only converges.

When trailhead puts a forced choice to you, an advisory one (not a decision that shapes the map) may also offer "let the agent pick (with rationale, then confirm)", and any choice may offer "defer this decision", which parks it as a blocked `decision` ticket or a `seed` until its prerequisite resolves.

Next: [Commands](/docs/commands) for the verbs that drive each type, or [Core concepts](/docs/concepts) for the map/ticket/frontier vocabulary these engines operate on.
