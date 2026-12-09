## The Tickets

Each ticket is a child issue. Its **title carries the type icon** (see below); the body stays lean, one Question, one deliverable (see **Ticket grain** below):

```markdown
Title: 🐛 <clear, specific title>

**Parent:** [<map name>](link)
<!-- map tickets only; a trailhead:whiteboard ticket omits the Parent line entirely -->

## Question
<the decision, investigation, or build goal this ticket resolves>

## Blocked by
<!-- names+links of tickets that must close first; empty → write "nothing (on the frontier)" -->
```

The answer isn't in the body: it's recorded on resolution as a comment. Assets created while resolving a ticket are linked from the issue, not pasted in.

**Ticket grain.** A `build` ticket is **one deliverable the user can try on its own**: in an app made of screens, **one screen** with all its states and the functions it shows; otherwise **one feature**, end to end. That is also the grain of its acceptance: one UAT per ticket, on that screen or that feature, so screens are accepted as they land, never all at the end. Three consequences:
- **Size is not measured in context.** Every ticket repeats the same fixed cycle (plan, plan review, execute, verify, acceptance), so cutting one deliverable into pieces multiplies that cost without making anything testable sooner. A long build stays one ticket: the executor runs in as many spawns as it needs (a `partial` report is re-spawned), and when the session itself runs long, pause and resume the ticket in a new session rather than splitting it.
- **Never cut a deliverable by layer or by function.** Not a screen into its data, store, view and refresh, not a screen into its buttons and panels, not a feature into its back end and its front end: none of those pieces can be accepted alone.
- **Split only into deliverables.** A ticket splits only when it really holds several of them (two screens, a screen plus a feature that stands apart), each one shippable and testable on its own. A ticket born from a split is never split again unless the user asks for it.

A `decision`, `research`, `prototype` or `task` ticket keeps its own grain: one answerable Question.

**Visual style.** Tasteful icons for scannability, never at the cost of the lean body. The **type icon** prefixes the ticket title and appears wherever tickets are listed (`/trailhead:map`, inbox):

| Type | Icon | | Map section | Icon |
|---|---|---|---|---|
| `decision` | 🧭 | | Destination | 🎯 |
| `research` | 🔬 | | Notes | 🗒️ |
| `prototype` | 🎨 | | Decisions so far | ✅ |
| `build` | 🔨 | | Not yet specified | 🌫️ |
| `bug` | 🐛 | | Out of scope | 🚫 |
| `task` | 🔧 | | | |

The map issue title is prefixed 🗺, and the three repo anchors carry their own title prefix too, so they stand apart at a glance in the pinned list and in search: **codebase 🧱, conventions 📜, dashboard 📊**. Keep the icons stable and don't add others: they're anchors, not decoration.

