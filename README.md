<div align="center">

![trailhead](assets/social-preview.png)

🇬🇧 **English** · 🇮🇹 [Italiano](README.it.md)

[![website](https://img.shields.io/badge/website-trailhead.marcomigozzi.it-3C7A5A?style=flat-square)](https://trailhead.marcomigozzi.it) [![npm](https://img.shields.io/npm/v/@marcomigozzi/trailhead?style=flat-square&label=npm&color=CB3837)](https://www.npmjs.com/package/@marcomigozzi/trailhead) [![license](https://img.shields.io/github/license/ToRvaLDz/trailhead?style=flat-square&color=3C7A5A)](LICENSE) ![hosts](https://img.shields.io/badge/hosts-Claude%20Code%20%C2%B7%20Codex-1E2A54?style=flat-square) ![commands](https://img.shields.io/badge/commands-26%20verbs-0e8a16?style=flat-square) ![guardrails](https://img.shields.io/badge/guardrails-13%20hooks-e8710a?style=flat-square)

### Your coding agent is brilliant at one ticket.<br>trailhead gives it the whole project.

**Start and drive large projects as a map of tickets on GitHub Issues,<br>resolving one at a time until the way to the destination is clear.**

[**Documentation**](https://trailhead.marcomigozzi.it/docs/) · [Getting started](https://trailhead.marcomigozzi.it/docs/getting-started) · [Commands](https://trailhead.marcomigozzi.it/docs/commands) · [Changelog](CHANGELOG.md)

<br>

<img src="assets/readme/journey.svg" width="100%" alt="From a foggy idea, through a map of tickets on GitHub Issues, to a working app">

</div>

<br>

## 🧭 The problem it solves

A real project doesn't fit in one agent session. Ask for "the whole app" and you get a confident guess; split it yourself and you become the project manager, the memory and the glue.

<table>
<tr><th>😵 Without trailhead → 🗺️ With trailhead</th></tr>
<tr><td>😵 The agent <b>guesses</b> the big decisions and you find out three files later.<br>🗺️ Decisions are <b>tickets</b>: options laid out, then a grilling, one question at a time, until <b>you</b> choose.</td></tr>
<tr><td>😵 The plan lives in a chat that <b>ends</b>, or in local notes nobody else sees.<br>🗺️ The plan lives on <b>GitHub Issues</b>: the map, the discussion, the plan and the verification, visible to the whole team.</td></tr>
<tr><td>😵 Every session starts from <b>zero</b>: what was decided, what's left, what's next?<br>🗺️ The <b>frontier</b> says what's takeable now; <code>/trailhead:work</code> picks it up with all the context.</td></tr>
<tr><td>😵 Two agents in one checkout <b>overwrite</b> each other.<br>🗺️ Assigning a ticket <b>claims</b> it, and each concurrent session gets its own worktree or clone.</td></tr>
<tr><td>😵 "Done" means "<b>it compiled</b>".<br>🗺️ Done means <b>verified</b>: tests, adversarial review and acceptance before the ticket closes.</td></tr>
</table>

<br>

## ✨ What you get

- **🗺️ A map, not a list.** A big idea becomes one map issue with a child ticket for each decision, research question and piece of work. What you can't phrase yet waits in the **fog** until earlier answers clear it. Each map keeps a working order you change by saying so, for example *put #450 before #412*.
- **⚙️ The right engine per ticket.** A **decision** is grilled to a choice, **research** gathers a fact, a **build** is planned and built, a **bug** is reproduced before it's fixed.
- **🤖 Hand it a map, come back.** `/trailhead:auto` works a map unattended, in up to four parallel slots, and leaves a report, the tickets that need you, and commits to push.
- **👥 Built for teams.** Many people and agents share one frontier, one ticket each. Pause, resume or split a ticket, and run several maps side by side.
- **🎨 Mockups and acceptance.** See the screen before it's coded, and close a feature only after it was tried the way a user would.
- **🛡️ Self-contained, with guardrails.** Nothing else to install: trailhead ships its own engine agents and thirteen guardrail hooks, on Claude Code and Codex CLI. It can also suggest an installable skill that fits the work, never installing one without your yes.

<br>

## ⚙️ How a ticket gets built

Every build ticket walks the same disciplined cycle, and every step is a comment on the ticket, so the reasoning stays next to the work.

<img src="assets/readme/engine.svg" width="100%" alt="Discuss, plan, execute, verify">

<br>

## 🖥️ Live in Claude Code

The bundled mod puts the map beside the conversation: your tickets in progress, what needs you, and the frontier with a `work` button per ticket. A band above the prompt shows the ticket in play, and the session is named after it.

<img src="assets/screenshots/map-panel.png" width="560" alt="The map panel: open maps, in progress, needs you, the frontier with a work button per ticket, UAT, paused, blocked and the burn-down">

<img src="assets/screenshots/work-state-band.png" width="560" alt="The pipeline band above the prompt and the trailhead status entry under it">

- **📍 Always know where you are.** The band shows the ticket in play and its step: discuss, plan, execute, verify.
- **▶️ One click to start.** Each frontier ticket has a `work` button that clears the context and starts it.
- **📉 See it shrink.** The burn-down tracks the open tickets from the first one to the destination.

<br>

## 🚀 Get started

You need an authenticated [`gh` CLI](https://cli.github.com) and a GitHub repo. New to Git and GitHub? [Start here](https://trailhead.marcomigozzi.it/docs/getting-started#new-to-git-and-github).

```bash
# Claude Code plugin
/plugin marketplace add ToRvaLDz/trailhead
/plugin install trailhead@trailhead

# or with npm, for Claude Code or Codex CLI (Node 18+)
npx @marcomigozzi/trailhead
```

Then restart your agent and give it a destination:

```bash
/trailhead:new "a booking app for my climbing gym"   # chart a map from a loose idea
/trailhead:adopt                                     # or adopt an existing codebase
/trailhead:work                                      # work the next ticket on the frontier
```

On Codex the entry point is `$trailhead`. Every option is in [Getting started](https://trailhead.marcomigozzi.it/docs/getting-started).

<br>

## 📚 Learn more

- 🧠 [**Core concepts**](https://trailhead.marcomigozzi.it/docs/concepts): maps, frontier, fog, anchors
- 🔄 [**Workflow**](https://trailhead.marcomigozzi.it/docs/workflow): the lifecycle and a worked example
- ⌨️ [**Commands**](https://trailhead.marcomigozzi.it/docs/commands): all 26 verbs
- 👥 [**Working as a team**](https://trailhead.marcomigozzi.it/docs/teamwork): claiming, isolation, CI capture
- 🎨 [**Design mockups**](https://trailhead.marcomigozzi.it/docs/design): see it before it's built
- ⚙️ [**Configuration**](https://trailhead.marcomigozzi.it/docs/configuration): models, TDD, isolation

<br>

## 🙏 Acknowledgements

trailhead joins two ideas that each nail one half of the problem: a map of decisions to *start* a project, and a disciplined engine to *build* it. It is an original, self-contained methodology **inspired by** them. It does not copy or redistribute their code, and it invokes none of their skills; it reimplements the ideas as its own inline protocols:

- **[Matt Pocock](https://www.aihero.dev)**: for **Wayfinder**, whose map / frontier / fog-of-war model is the backbone of trailhead's planning half, and whose `grilling`, `domain-modeling`, `prototype`, `research`, and `tdd` skills shaped trailhead's inline techniques. See [`mattpocock/skills`](https://github.com/mattpocock/skills).
- **The [open-gsd](https://github.com/open-gsd/gsd-core) team**: for **GSD**, whose `discuss → plan → execute → verify` cycle, capture model, codebase mapping, and systematic debugging are the engine of trailhead's building half.

Thank you. If you like the ideas here, go star and use the originals: they go far deeper than trailhead's compact protocols.

<div align="center">
<br>

MIT © Marco Migozzi ([@ToRvaLDz](https://github.com/ToRvaLDz)) · [trailhead.marcomigozzi.it](https://trailhead.marcomigozzi.it)

</div>
