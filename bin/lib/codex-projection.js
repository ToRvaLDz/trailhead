'use strict';
// codex-projection.js: pure host-native artifact projection for Codex CLI.
//
// trailhead ships one engine, written for Claude Code. This module is the
// single place that knows how to turn that Claude-native prose into
// Codex-native artifacts: the native-skill layout Codex expects things
// placed at (skills/trailhead/), the deterministic text rewrites that swap
// Claude's command surface/paths for Codex's, the adapter header prepended
// to the projected SKILL.md, and the agents/openai.yaml UI metadata that
// registers the skill for explicit-only invocation (`$trailhead <verb>`).
//
// Pure module: no fs/process access here. The installer (bin/trailhead.js)
// does all the I/O and calls into these functions.

const path = require('path');

// --- codexLayout --------------------------------------------------------
// Absolute paths for every artifact this module projects, rooted at a given
// Codex config dir (normally $CODEX_HOME or ~/.codex, resolved upstream by
// host-descriptor's configDirFor).
function codexLayout(codexHome) {
  const skillsRoot = path.join(codexHome, 'skills');
  const skillDir = path.join(skillsRoot, 'trailhead');
  return {
    skillsRoot,
    skillDir,
    skillMain: path.join(skillDir, 'SKILL.md'),
    referencesDir: path.join(skillDir, 'references'),
    agentsDir: path.join(skillDir, 'agents'),
    agentsYaml: path.join(skillDir, 'agents', 'openai.yaml'),
    // The REAL Codex custom-agent dir, rooted at the codex HOME (distinct
    // from the skill-local agentsDir/agentsYaml above, which hold the
    // openai.yaml UI metadata). This is where trailhead-<technique>.toml
    // model pins land so Codex's native multi_agent_v2 registry finds them.
    codexAgentsDir: path.join(codexHome, 'agents'),
    templatesDir: path.join(skillDir, 'templates'),
    versionFile: path.join(skillDir, 'VERSION'),
    hooksScriptsDir: path.join(skillDir, 'hooks'),
    hooksJson: path.join(codexHome, 'hooks.json'),
    configToml: path.join(codexHome, 'config.toml'),
    // Active Codex prompts dir: holds the #41 discoverability shims
    // (trailhead.md smart entry + one trailhead-<verb>.md per verb). The
    // install/uninstall sweep also migrates the pre-#25 layout out of it.
    promptsDir: path.join(codexHome, 'prompts'),
    legacyEngineDir: path.join(codexHome, 'trailhead'),
  };
}

// --- convertToCodex ------------------------------------------------------
// Deterministic text rewrites, Claude-native markdown in, Codex-native
// markdown out. Order matters: the anchored path forms must run before the
// bare form (`.claude/`), and the command-surface rewrite is slash-anchored
// so bare GitHub labels like `trailhead:build` (no leading slash) never get
// touched, only the `/trailhead:<verb>` / `/trailhead` command surface does.
// Le forme di percorso riscritte da convertToCodex, nell'ordine in cui vanno provate in ogni posizione.
const CONFIG_PATHS = new RegExp([
  /\$\{CLAUDE_CONFIG_DIR:-(~|\$HOME)\/\.claude\}/.source,
  /\$\{CLAUDE_CONFIG_DIR\}/.source,
  /\$CLAUDE_CONFIG_DIR(?!\w)/.source,
  /\$\{CLAUDE_PLUGIN_ROOT\}/.source,
  /\$\{CODEX_HOME[^}]*\}/.source,
  /(~|\$HOME)\/\.(?:claude|codex)(?![\w.-])/.source,
  /(?<![A-Za-z0-9_\-.\/~$])\.claude\//.source,
].join('|'), 'g');

function convertToCodex(md) {
  let out = md;

  // 1. Command surface: /trailhead:<verb> -> $trailhead <verb>; bare
  // /trailhead -> $trailhead. Slash-anchored so bare labels like
  // `trailhead:build` (no leading slash) survive. The colon rule MUST run
  // before the bare rule. The bare rule uses a negative lookahead, NOT \b:
  // \b treats the boundary before `/` and `-` as a word edge, so `\b` would
  // wrongly eat `/trailhead` inside PATH segments (`skills/trailhead/...`,
  // `templates/trailhead-commit-msg`). Excluding `/`, `-`, `:` and word
  // chars converts only the standalone `/trailhead` command, never a path.
  out = out.replace(/\/trailhead:/g, '$trailhead ');
  out = out.replace(/\/trailhead(?![\w:/-])/g, '$trailhead');

  // 2. Claude's /clear -> Codex's /new.
  out = out.replace(/\/clear\b/g, '/new');

  // 3. Percorsi della config e della home in un solo passaggio: un'alternativa per forma, la prima che
  // combacia vince e il suo risultato non viene più riletto (`~/.codex` dentro `${CODEX_HOME:-~/.codex}`
  // non viene riscritto di nuovo). La home di Codex segue sempre CODEX_HOME, mai un `~/.codex` fisso.
  out = out.replace(CONFIG_PATHS, (m, home, homePrefix) => {
    if (m.startsWith('${CLAUDE_CONFIG_DIR:-')) return `\${CODEX_HOME:-${home}/.codex}`;
    if (m === '${CLAUDE_CONFIG_DIR}') return '${CODEX_HOME}';
    if (m === '$CLAUDE_CONFIG_DIR') return '$CODEX_HOME';
    if (m === '${CLAUDE_PLUGIN_ROOT}') return '${CODEX_HOME:-~/.codex}/skills/trailhead';
    if (m.startsWith('${CODEX_HOME')) return m;
    if (homePrefix !== undefined) return `\${CODEX_HOME:-${homePrefix}/.codex}`;
    return '.codex/';
  });

  return out;
}

// --- codexSkillAdapterHeader ---------------------------------------------
// Prepended (plus a blank line) to the converted SKILL.md so a Codex session
// reading the engine gets the host-mapping rules before the engine body.
function codexSkillAdapterHeader() {
  return `<codex_skill_adapter>
This trailhead engine is running on **Codex CLI**, not Claude Code. The installer projected it here; apply these host mappings as you follow the engine below.

## A. Commands
trailhead is a native Codex skill. Invoke it as \`$trailhead <verb>\` (e.g. \`$trailhead work\`, \`$trailhead new "idea"\`); bare \`$trailhead\` is smart entry. Never \`/trailhead:<verb>\` (that is the Claude Code surface). Whatever you type after the verb is the arguments. For discoverability the installer also projects one thin skill per verb (\`$trailhead-work\`, \`$trailhead-bug\`, …) that just delegates to \`$trailhead <verb>\`, so the verbs surface in the \`$\`-menu; \`$trailhead <verb>\` stays the canonical form and this SKILL.md the single source of truth. (Codex custom prompts under \`\${CODEX_HOME:-~/.codex}/prompts/\` are deliberately NOT used: they do not surface as slash commands.)

## B. This IS the skill; the engine is split across sibling skill dirs
Codex loaded this SKILL.md because you invoked \`$trailhead\` (or a \`$trailhead-<verb>\` / \`$trailhead-<cluster>\` entry); there is no separate Skill tool to call. The engine is split across sibling skill dirs under \`\${CODEX_HOME:-~/.codex}/skills/\`: the dispatcher (\`trailhead/\`), five cluster skills (\`trailhead-chart/\`, \`trailhead-work/\`, \`trailhead-view/\`, \`trailhead-capture/\`, \`trailhead-manage/\`), and the shared core (\`_shared/\`, no SKILL.md). Resolve every referenced file **relative to the SKILL.md you are currently in** into an absolute path, then read it with a single \`cat <absolute path>\` or the file-read tool (never \`cd\` into a skills dir and then read a relative path): a \`references/*.md\` from this skill's own dir, and the shared core (\`../_shared/*.md\`, or \`../../_shared/*.md\` from a \`references/\` file) from the sibling \`_shared/\` dir. Where the dispatcher's routing says "call the Skill tool with skill name \`trailhead-<cluster>\` and arguments \`<verb> <rest>\`", there is no Skill tool on Codex: **Read \`../trailhead-<cluster>/SKILL.md\` (the sibling dir) and follow it**, treating \`<verb> <rest>\` as its arguments.

## C. AskUserQuestion -> plain-text numbered list (the guaranteed path on Codex)
Codex's \`request_user_input\` tool only works in **Plan Mode** (Codex's collaboration mode with a plan-review step). trailhead skills run in Codex's **Default mode**: the installer never enables \`collaboration_modes\` / Plan Mode, so \`request_user_input\` is unavailable here. This is a **permanent, known constraint** of running trailhead on Codex, not a conditional "if unavailable" case.

Where the engine uses \`AskUserQuestion\`, pose the choice as a **plain-text numbered list**: on Codex this is the **guaranteed default path**, not a rare exception. Render the \`header\` and \`question\` as plain text, then one numbered line per option carrying its \`label\` (and its \`description\`): that is the \`{label, description}\` shape the engine's \`AskUserQuestion\` call-sites use, so nothing is lost in the projection. Codex has no \`multiSelect\`: for a multi-select question ask for comma-separated numbers instead of sequential single-selects. Follow \`_shared/choices.md\`'s own rules for what belongs in the list: when the call-site offers the delegate ("let the agent pick") and/or defer affordances, add them as their own numbered options under the same 4-option cap (fill real options plus applicable affordances up to 4, then push whatever does not fit into one prose line right after the list), so the numbering never diverges from what the engine intends. (You may still attempt \`request_user_input\` once first, since the call is cheap and would work if Plan Mode is ever active; treat any error or non-response from it as expected and fall through to the numbered list without waiting on it.)

After presenting the numbered list, STOP and wait: the user's **next message** is the answer to this pending question, not a fresh unrelated turn. Resolve it by matching either the **number typed** (e.g. "2") or the option's **label text** back onto that option, then continue the engine exactly as it would from a native \`AskUserQuestion\` response (e.g. write the chosen config value, or proceed down the chosen branch). If the reply matches no option, ask again rather than guessing. Never silently pick a default and proceed.

## D. Subagents (native multi_agent)
Codex has a subagent toolkit: the multi_agent tools (\`spawn_agent\`, \`send_input\`, \`wait_agent\`, \`resume_agent\`, \`close_agent\`), stable and on by default on supported Codex (the installer gates on the floor that guarantees them). Where the engine delegates to a subagent (research, codebase-map, review, plan, execute, debug, grill), spawn a real Codex subagent with these tools and the technique's own protocol (each technique carries its full protocol in-prompt, so no specialised agent is needed; pass the ticket's \`Scope:\` when relevant). The Claude-only Explore-vs-general-purpose split does not apply: Codex has one subagent kind. Every engine subagent must start FRESH (the task prompt only, not this conversation): the spawn turns forking off, because without that \`multi_agent_v2\` defaults \`fork_turns\` to \`all\`, a full-history fork that inherits this conversation and ignores the model/effort override. So **every** \`spawn_agent\` (engine agents, the base v1 fallback, and generic spawns such as research or the codebase-map readers) passes \`fork_turns="none"\` when the visible schema exposes \`fork_turns\` (v2), or \`fork_context=false\` when it exposes \`fork_context\` (v1), and neither when the schema exposes neither (no fork option, so pass neither); key it on the context parameter the schema shows, not on whether \`agent_type\` is present. Run independent ones in parallel (e.g. the codebase-map readers) and \`wait_agent\` on them.

**Never surrender the session to one open-ended \`wait_agent\`; poll instead.** \`wait_agent\` blocks until the subagent returns, so a single unconditional \`wait_agent\` on a long or stalling subagent freezes the whole session with nothing to check: this is the review / plan-review hang. Collect every delegated subagent through a **bounded wait in a poll loop**, not one open-ended blocking call. Give \`wait_agent\` a short timeout (30 to 60s); on each timeout, report a one-line "still running" progress note and loop again, so the session stays responsive and can be checked or interrupted between polls. The two **review** steps, **Code review** and **Cross-AI plan review**, always run this way: backgrounding and polling them (never a blind \`wait_agent\`) is the engine's hard cross-host default, not merely the case where it matters most. They are also the longest quiet activities in the cycle (a full-diff adversarial review, or an external CLI) and the ones most often seen to hang. If your Codex build's \`wait_agent\` exposes no timeout, poll the agent's status/output at intervals instead of blocking, or run the review as a **background job** and check back on it at intervals; the rule is the same either way. When several subagents run in parallel, poll them as a set, a bounded wait cycling across the outstanding handles, reporting which are still running.

**Per-technique agent registry (\`agent_type\` dispatch).** The installer always projects all 9 committed trailhead agents as \`\${CODEX_HOME:-~/.codex}/agents/trailhead-<technique>.toml\` (one per technique) and enables \`features.multi_agent_v2\`, so Codex always exposes a per-technique agent registry. A TOML whose technique has a \`models.codex.<key>\` pin set carries that OpenAI model (plus its reasoning effort); every other TOML (an unpinned keyed technique, or fix with execute unset) is pin-less and its subagent inherits the session model. Detect the registry at runtime by introspecting the visible \`spawn_agent\` tool schema (GSD-style, never a config read): if its parameters expose an \`agent_type\` field, spawn each delegated activity as \`spawn_agent(agent_type="trailhead-<technique>", fork_turns="none", reasoning_effort=…)\` (the v2 shape: a schema exposing only \`fork_context\` takes \`fork_context=false\` instead of \`fork_turns="none"\`) (\`trailhead-plan\` for the Plan step, \`trailhead-execute\` for Execute, likewise research/review/debug/verify \`trailhead-codebase-map\` for the Codebase-map step and \`trailhead-grill\` for a Grilling round, plus \`trailhead-fix\` for the Fix step, which tracks the Execute pin), which routes it onto that technique's pinned model when one is set, or the session model otherwise. An unpinned or session-equal grill runs inline in the main session (no spawn): the main session stays the HITL orchestrator and asks the user itself. If the \`spawn_agent\` schema exposes NO \`agent_type\` field at all (a Codex build with only base multi_agent v1), spawn with base \`spawn_agent\` (still with \`fork_context=false\`, or \`fork_turns="none"\` if that is what the schema exposes) and the subagents inherit the one session model. Trust the tool surface you actually see and degrade gracefully: \`multi_agent_v2\` is still under development upstream, so v1 stays a supported runtime.

\`config.models.*\` (Claude model ids) still cannot take effect here regardless: Codex's subagent model registry is OpenAI-only, so a Claude id cannot run and those keys collapse to the session model. The honoured namespace on Codex is \`models.codex.*\` (above); the one-time models-collapse notice still applies while a stray \`models.*\` is set and \`models.codex.*\` is empty.

## E. Handoff
The engine's \`/clear\` is Codex's \`/new\` (start a fresh session). Command references in a handoff use the skill form (\`$trailhead work <n>\`).

## F. Lifecycle hooks (native Codex hooks)
Codex has a hook bus, so trailhead's guardrails run as **real Codex hooks**, not degraded prose. The installer registers them in \`\${CODEX_HOME:-~/.codex}/hooks.json\`: commit-guard, secret-guard, install-guard, body-guard, labels-guard, test-guard, outward-guard and facet-guard as \`PreToolUse\` (matcher \`Bash\`) hooks that can veto the command before it runs (the eight run in one process, a single \`trailhead-bash-guards.js --guards=commit,secret,install,body,labels,test,outward,facet\` registration, so a Bash call pays one start-up instead of eight; outward-guard holds a release, publish or tag-push command while the session ticket is closed, superseded, paused or out of scope; facet-guard holds \`gh issue close\` of a build or bug ticket until its codebase facet check has run), secret-read-guard as a \`PreToolUse\` (matcher \`Read|Bash\`) hook that denies reads of \`.env\`/\`.env.*\`/\`.secrets\`, the injection-scanner as a \`PostToolUse\` (matcher \`Bash\`) advisory, mockup-link-stop as a \`Stop\` hook (when your final reply asks to approve a mockup without carrying its link, it continues the turn so you rewrite the ask with the URL or file path in the prose), and check-update as a \`SessionStart\` hook. On Codex, file reads happen through shell commands rather than a native Read-tool event, so the secret-read guard's enforcement here runs via its **Bash** arm (protection is not lost); the \`Read\` half of its matcher is a Claude-Code-native path, registered on Codex too only so it fires without changes if a future Codex version adds an equivalent event. search-guard is Claude-Code-specific (it only prevents arming Claude's \`Read()\` deny rule under bypass permissions, a mechanism Codex lacks), so it is not projected to Codex at all. They use the same wire format they use on Claude Code (JSON on stdin, a \`decision\`/\`permissionDecision\` verdict on stdout), which Codex accepts. The host-independent git \`commit-msg\` hook is still installed at repo first-use as well (defence in depth), exactly as on Claude. Codex gates hooks behind \`features.hooks = true\` and reviews them for trust on first start: the installer enables the flag, and Codex will ask you to trust trailhead's hooks the next time it starts.

## G. Design / UI mockups: artifacts -> stitch offer, else local disk
The \`artifacts\` mockup mode (a Design canvas Artifact built with Claude Code's \`Artifact\` tool; the legacy \`claude.ai/design\` value means the same) does not exist on Codex: there is no \`Artifact\` tool here. When \`config.design\` names it, follow the Prototype technique's fallback: **offer once to switch this project to \`design: stitch\`** (the Google Stitch MCP runs on Codex too), and only on decline produce a throwaway static HTML mockup next to the code (\`disk\`), link it from the ticket, and say why. Never try to create or edit an Artifact on Codex. \`config.design.approval\` still applies unchanged: \`explicit\` waits for the user's go-ahead before any UI code, \`auto\` surfaces the mockup and proceeds.

## H. Shell timeouts & background jobs (plan-review's external CLIs)
The **Cross-AI plan review** technique invokes each external reviewer CLI (\`codex exec\`, \`qwen -p\`, …) through Claude Code's **Bash tool**, and tells the engine to beat that tool's ~2-minute default cut by setting its \`timeout\` parameter to the 10-minute max, or launching the call with \`run_in_background: true\` and collecting it later. Those are Claude Bash-tool knobs with no Codex equivalent, so map the *intent* onto Codex's own shell/exec tool. Reviews never block the session (the engine's hard cross-host default), so **the default is to background the reviewers** and collect them by polling, never block on them: launch each through the plan-review **\`run\` subcommand** (\`node <templates>/trailhead-plan-review-rounds.js run --output <dir>/<cli>.out -- <the CLI's headless command>\`), backgrounded with a trailing \`&\` (or your shell tool's background form) and the helper's one JSON line sent to a file (\`… run --output out.txt -- codex exec … "<prompt>" > run.json &\`), then poll/collect when it finishes, so several reviewers run in parallel instead of serially eating the wall-clock; or wrap each \`run\` invocation in a §D subagent so the long-running call sits behind the multi_agent poll loop. The helper is what bounds the call (a 600-second wall-clock deadline, SIGTERM then SIGKILL to the reviewer's process group); nothing else on Codex limits a backgrounded call. Where a reviewer must run synchronously instead, it still goes through \`run\`, and the call gets its **own long timeout** (the \`timeout_ms\` / equivalent on Codex's shell/exec tool, set above the helper's deadline, never the short default), so the helper rather than the tool ends it. Either way plan-review's own rule is unchanged: branch on the JSON \`status\` (a \`timeout\` skips the \`overflow\` check), retry once, then drop a still-slow reviewer, recorded as skipped, rather than let it wedge the build; a reviewer is never reported as "still running" past the bound. **Stdin must be closed on every reviewer call**: \`codex exec\` also reads prompt input from stdin, so a call that inherits an open or attached stdin may wait for EOF (passing the prompt as an argument does not exempt it). The \`run\` helper closes it; the raw fallback (\`timeout -k 10 600 <cmd> < /dev/null > out.txt 2>&1\`, used only when the helper is missing, exits non-zero with no JSON line, or prints non-JSON output; a \`status: error\` JSON line is handled by the \`failed\`/\`error\` branch instead) appends \`< /dev/null\` itself. The line "Reading additional input from stdin..." is not evidence of a stdin hang (codex-cli prints it with stdin already closed), so never diagnose a stall from it. This is the external-CLI **shell** path; §D covers the separate **subagent** (\`wait_agent\`) path, and the two are distinct (an external reviewer CLI is a plain shell call, not a spawned Codex subagent).

## I. Skill discovery (\`skills.search\`)
Codex has no built-in skill/plugin search tool, so the skill-discovery helper (\`trailhead-skill-discovery.js\`) is always called with \`--host-search no\` and only its \`cli\` source applies: the \`skills\` CLI when it is already installed (never installed or downloaded for the search). \`skills.search: auto | off\` is honoured identically: the helper reads the global config from the Codex home. A failed or timed-out search is skipped silently, and a declined skill stays in \`.trailhead/skills-declined.json\`. A skill installed during a session is not usable in that session: it applies from the next session, so restart Codex to load it.
</codex_skill_adapter>`;
}

// --- injectCodexAdapterHeader --------------------------------------------
// Insert the adapter header into an already-converted SKILL.md so it sits
// AFTER the YAML frontmatter, never above it. Codex registers a skill from the
// frontmatter (`name:` / `description:`) only when it is the very first bytes
// of SKILL.md; a header prepended above `---` pushes the frontmatter off the
// top and the skill never registers (#40). Splits the leading `---...---`
// block off and reassembles frontmatter + header + body. With no frontmatter
// present, falls back to a plain prepend (nothing to protect).
function injectCodexAdapterHeader(converted) {
  const header = codexSkillAdapterHeader();
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/.exec(converted);
  if (!m) return header + '\n\n' + converted;
  const frontmatter = m[0];
  const body = converted.slice(frontmatter.length);
  return frontmatter.replace(/\s+$/, '') + '\n\n' + header + '\n\n' + body.replace(/^\s+/, '');
}

// --- codexAgentsYaml -------------------------------------------------------
// UI metadata for the native-skill surface: display name, short description,
// a default prompt shown before invocation, and explicit-only invocation
// (no auto-trigger on unrelated turns).
function codexAgentsYaml() {
  return `interface:
  display_name: "Trailhead"
  short_description: "Chart & work a project as decision tickets"
  default_prompt: "Use $trailhead to chart a new map, or $trailhead work to take the next ticket."
policy:
  allow_implicit_invocation: false
`;
}

// --- codexClusterAgentsYaml ------------------------------------------------
// UI metadata for a projected cluster skill (trailhead-chart, trailhead-work,
// ...): a display name + explicit-only invocation, so a cluster never
// auto-loads into an unrelated turn. Mirrors codexAgentsYaml's shape.
function codexClusterAgentsYaml(cluster) {
  const short = String(cluster).replace(/^trailhead-/, '');
  return `interface:
  display_name: ${yamlQuote(`Trailhead: ${short}`)}
  short_description: ${yamlQuote(`trailhead ${short} cluster`)}
  default_prompt: ${yamlQuote(`Run $${cluster}`)}
policy:
  allow_implicit_invocation: false
`;
}

// --- CODEX_AGENT_NAME_ALIASES / codexTechniqueKey ---------------------------
// The 8 committed agent sources (plugins/trailhead/agents/trailhead-*.md) are
// keyed by their trailhead-<name>.md filename stem. Two of those stems don't
// match the models.codex.<key> pin namespace, so alias them; every other
// agent's key is just its name with the trailhead- prefix stripped.
const CODEX_AGENT_NAME_ALIASES = Object.freeze({
  'trailhead-executor': 'execute',
  'trailhead-code-review': 'review',
});

function codexTechniqueKey(name) {
  return CODEX_AGENT_NAME_ALIASES[name] || String(name).replace(/^trailhead-/, '');
}

// --- MODEL_KEYS --------------------------------------------------------------
// The 8 pinnable technique keys, mirroring the models.codex.* namespace. The
// other committed agent (fix) has no pin key of its own: it tracks execute.
// Riconoscimento condiviso di "inherit session" (stesso del router, hooks/lib); modulo senza dipendenze, la proiezione resta pura.
const { isInheritSession } = require('../../plugins/trailhead/hooks/lib/inherit-session.js');
const MODEL_KEYS = new Set(['plan', 'execute', 'research', 'review', 'debug', 'verify', 'codebase-map', 'grill']);

// --- codexAgentToml ---------------------------------------------------------
// Render one Codex custom-agent TOML. When `model` is empty/absent, the TOML
// is pin-less: no `model =` line (and so no model_reasoning_effort either),
// so the subagent inherits the session model. When `model` is present,
// model_reasoning_effort is emitted only when effort is a non-empty string.
// developer_instructions is a TOML multi-line literal block ('''...'''); a
// stray ''' inside the text (none of ours has one, but be safe) is
// neutralised so it can't close the block early. The basic-string fields
// (name/description/model/effort) are escaped so a stray " or \ in a source
// value (description comes from the agent .md frontmatter) can't break the TOML.
function tomlBasicString(s) {
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

function codexAgentToml({ name, description, developerInstructions, model, effort }) {
  const safeInstructions = String(developerInstructions).split("'''").join("''");
  const lines = [
    `name = "${tomlBasicString(name)}"`,
    `description = "${tomlBasicString(description)}"`,
  ];
  if (typeof model === 'string' && model.trim() !== '') {
    lines.push(`model = "${tomlBasicString(model)}"`);
    if (typeof effort === 'string' && effort.trim() !== '') {
      lines.push(`model_reasoning_effort = "${tomlBasicString(effort)}"`);
    }
  }
  lines.push(`developer_instructions = '''\n${safeInstructions}\n'''`);
  return lines.join('\n') + '\n';
}

// --- codexAgentTomlPlan ------------------------------------------------------
// Given the resolved models.codex config (a plain object like
// { plan: "gpt-6.1-terra", execute: { model: "gpt-6.2-sol", effort: "high" } },
// or null/undefined/{}) and `agentDefs` (the array from the installer's
// readAgentDefs(): every committed plugins/trailhead/agents/trailhead-*.md,
// each { name, description, tools, body }), return the set of
// trailhead-<technique>.toml writes the installer should make: ONE per agent,
// uniformly (all 9 project, always). A keyed agent (plan/execute/research/
// review/debug/verify/codebase-map/grill) carries its models.codex.<key> pin when set, else is
// pin-less; fix has no key and carries the models.codex.execute pin (same
// string/object/effort/inherit-session handling), so no agent is keyless.
// Iterates agentDefs in the given order (readAgentDefs sorts by name) so the
// write order is deterministic.
function codexAgentTomlPlan(codexHome, codexModels, agentDefs) {
  const models = codexModels && typeof codexModels === 'object' ? codexModels : {};
  const dir = codexLayout(codexHome).codexAgentsDir;
  const defs = Array.isArray(agentDefs) ? agentDefs : [];
  const writes = [];

  for (const def of defs) {
    const key = codexTechniqueKey(def.name);
    const name = `trailhead-${key}`;
    const filePath = path.join(dir, `${name}.toml`);

    let model = null;
    let effort = null;
    // grill non impostato segue models.codex.plan (come model-route.js).
    // fix non ha chiave propria: segue models.codex.execute (come model-route.js).
    let pinKey = key === 'grill' && (models.grill == null || (typeof models.grill === 'string' && models.grill.trim() === '')) ? 'plan' : key;
    if (key === 'fix') pinKey = 'execute';
    if ((MODEL_KEYS.has(key) || key === 'fix') && models[pinKey] != null) {
      const raw = models[pinKey];
      // "inherit session" e' il default Codex documentato: nessun pin.
      const isInherit = isInheritSession;
      if (typeof raw === 'string') {
        if (raw.trim() !== '' && !isInherit(raw)) model = raw;
      } else if (typeof raw === 'object') {
        const m = typeof raw.model === 'string' ? raw.model : '';
        if (m.trim() !== '' && !isInherit(m)) {
          model = m;
          effort = typeof raw.effort === 'string' ? raw.effort : null;
        }
      }
    }

    const lead = 'You are running on Codex CLI; the trailhead skill lives at ${CODEX_HOME:-~/.codex}/skills/trailhead.\n\n';
    const developerInstructions = lead + convertToCodex(String(def.body || '')).trim();

    const content = codexAgentToml({
      name,
      // Route the description through convertToCodex too (like the body), and
      // default a missing frontmatter description to '' rather than "undefined".
      description: convertToCodex(String(def.description || '')),
      developerInstructions,
      model,
      effort,
    });
    writes.push({ technique: key, name, path: filePath, content });
  }

  return { writes };
}

// --- CODEX_SMART_ENTRY -----------------------------------------------------
// Discoverability metadata for the bare `/trailhead` smart-entry prompt (the
// one shim with no corresponding commands/*.md file).
// --- yamlQuote -------------------------------------------------------------
// Double-quote a scalar for a YAML frontmatter value, escaping the two chars
// that matter inside a double-quoted YAML string (backslash and double-quote).
function yamlQuote(s) {
  return `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

// --- codexVerbSkillContent -------------------------------------------------
// One thin per-verb Codex SKILL.md: frontmatter (name + description, the two
// fields Codex registers a skill from, so they sit at byte 0) over a single
// delegating instruction to `$trailhead <verb>`. This is the GSD approach
// (each command projected as its own skill), because ~/.codex/prompts/ shims
// do not surface as slash commands on Codex (#46). No engine logic lives here;
// the canonical `$trailhead` skill stays the single source of truth.
function codexVerbSkillContent({ verb, description } = {}) {
  const v = String(verb == null ? '' : verb).trim();
  const desc = (description && String(description).trim())
    || `trailhead ${v}`;
  const fm = `---\nname: trailhead-${v}\ndescription: ${yamlQuote(desc)}\n---\n\n`;
  const body = `This is a thin discoverability entry for trailhead's **${v}** action on Codex. Run \`$trailhead ${v}\`, passing along whatever arguments you were given, and follow the \`$trailhead\` skill's instructions. The \`$trailhead\` skill is the single source of truth; do not re-implement its behaviour here.\n`;
  return fm + body;
}

// --- codexVerbSkillAgentsYaml ----------------------------------------------
// The per-verb skill's openai.yaml: UI metadata plus explicit-only invocation,
// so the 20-odd verb skills are invocable as `$trailhead-<verb>` but never
// auto-loaded into an unrelated turn's context (which would bloat it).
function codexVerbSkillAgentsYaml({ verb, description } = {}) {
  const v = String(verb == null ? '' : verb).trim();
  const desc = (description && String(description).trim()) || `trailhead ${v}`;
  const short = desc.length > 180 ? `${desc.slice(0, 177)}...` : desc;
  return `interface:
  display_name: ${yamlQuote(`Trailhead: ${v}`)}
  short_description: ${yamlQuote(short)}
  default_prompt: ${yamlQuote(`Run $trailhead-${v}`)}
policy:
  allow_implicit_invocation: false
`;
}

// --- CODEX_MOD_ONLY_VERBS --------------------------------------------------
// Verbs only the Claude Code mod answers (commands/<verb>.md exists for the
// namespaced command, but nothing on Codex can draw it): never projected.
const CODEX_MOD_ONLY_VERBS = ['panel'];

// --- codexVerbSkillPlan ----------------------------------------------------
// Given the resolved verb list (each { verb, description? }, or a bare string
// verb; normally read from plugins/trailhead/commands/*.md by the installer),
// return the per-verb skill writes: for each verb a skills/trailhead-<verb>/
// dir with SKILL.md + agents/openai.yaml. No bare-smart-entry skill is emitted:
// the canonical `$trailhead` skill already IS smart entry. Skips empty/invalid
// verbs. Mirrors codexAgentTomlPlan's shape. `dirs` lists every skill dir it
// writes into, for the installer's ensure()/sweep.
function codexVerbSkillPlan(codexHome, verbs) {
  const skillsRoot = codexLayout(codexHome).skillsRoot;
  const list = Array.isArray(verbs) ? verbs : [];
  const writes = [];
  const dirs = [];
  for (const entry of list) {
    const v = entry && typeof entry === 'object' ? entry.verb : entry;
    if (v == null || String(v).trim() === '') continue;
    const verb = String(v).trim();
    if (CODEX_MOD_ONLY_VERBS.includes(verb)) continue;
    const description = entry && typeof entry === 'object' ? entry.description : undefined;
    const skillDir = path.join(skillsRoot, `trailhead-${verb}`);
    dirs.push(skillDir);
    writes.push({
      verb,
      path: path.join(skillDir, 'SKILL.md'),
      content: codexVerbSkillContent({ verb, description }),
    });
    writes.push({
      verb,
      path: path.join(skillDir, 'agents', 'openai.yaml'),
      content: codexVerbSkillAgentsYaml({ verb, description }),
    });
  }
  return { writes, dirs };
}

// --- codexHookEntries -----------------------------------------------------
// The guardrail hooks trailhead registers on Codex, as {event, matcher,
// command} records. Commands run the copied hook scripts under hooksScriptsDir
// via node, matching Claude's `node "<path>"` form. The eight Bash guards
// (commit, secret, install, body, labels, test, outward, facet) are ONE registration, the merged
// trailhead-bash-guards.js with `--guards=commit,secret,install,body,labels,test,outward,facet` (a single
// node process per Bash call); secret-read is a separate PreToolUse hook. All
// PreToolUse guards can veto; the injection-scanner
// is a PostToolUse advisory; check-update runs at SessionStart. Reused by the
// installer, which merges them into ~/.codex/hooks.json (same shape as
// Claude's settings.json hooks block).
// search-guard is deliberately NOT projected here: it is Claude-Code-specific
// (its only job is to stop a `cd <dir> && grep <relative>` shell shape from
// arming Claude's `Read()` deny rule under bypass permissions), a permission
// mechanism Codex does not have.
function codexHookEntries(hooksScriptsDir) {
  const cmd = (name) => `node "${path.join(hooksScriptsDir, name)}"`;
  return [
    { event: 'PreToolUse', matcher: 'Bash', command: `${cmd('trailhead-bash-guards.js')} --guards=commit,secret,install,body,labels,test,outward,facet` },
    { event: 'PreToolUse', matcher: 'Read|Bash', command: cmd('trailhead-secret-read-guard.js') },
    { event: 'PostToolUse', matcher: 'Bash', command: cmd('trailhead-issue-injection-scanner.js') },
    { event: 'Stop', matcher: '', command: cmd('trailhead-mockup-link-stop.js') },
    { event: 'SessionStart', matcher: '', command: cmd('trailhead-check-update.js') },
  ];
}

// --- enableCodexFeatureFlag -------------------------------------------------
// Codex gates a lifecycle feature behind `features.<flag> = true` in
// config.toml. Given the current config.toml text (or '' when absent) and the
// flag name, return the updated text that enables it, or `null` when it is
// already enabled, or `{ unsafe: true }` when the file can't be edited safely
// (the caller then prints a manual instruction rather than risk corrupting the
// user's config). Conservative and idempotent: it only appends a fresh table,
// inserts the single key into an existing [features] table, or flips an
// explicit `<flag> = false`; anything ambiguous is left alone.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function enableCodexFeatureFlag(tomlText, flag) {
  const text = typeof tomlText === 'string' ? tomlText : '';
  const flagRe = esc(flag);
  // Dotted top-level form: features.<flag> = <x>
  if (new RegExp(`^\\s*features\\.${flagRe}\\s*=\\s*true\\s*(#.*)?$`, 'm').test(text)) return null;
  if (new RegExp(`^\\s*features\\.${flagRe}\\s*=`, 'm').test(text)) return { unsafe: true }; // set to something we won't touch
  const featHeader = /^[ \t]*\[features\][ \t]*(#.*)?$/m;
  const m = featHeader.exec(text);
  if (m) {
    const bodyStart = m.index + m[0].length;
    const rest = text.slice(bodyStart);
    const nextRel = rest.search(/^[ \t]*\[[^\]]+\][ \t]*(#.*)?$/m);
    const bodyEnd = nextRel === -1 ? text.length : bodyStart + nextRel;
    const body = text.slice(bodyStart, bodyEnd);
    if (new RegExp(`^\\s*${flagRe}\\s*=\\s*true\\s*(#.*)?$`, 'm').test(body)) return null;
    if (new RegExp(`^\\s*${flagRe}\\s*=\\s*false\\s*(#.*)?$`, 'm').test(body)) {
      const newBody = body.replace(new RegExp(`^([ \\t]*${flagRe}[ \\t]*=[ \\t]*)false([ \\t]*(#.*)?)$`, 'm'), '$1true$2');
      return text.slice(0, bodyStart) + newBody + text.slice(bodyEnd);
    }
    if (new RegExp(`^\\s*${flagRe}\\s*=`, 'm').test(body)) return { unsafe: true };
    return text.slice(0, bodyStart) + `\n${flag} = true` + text.slice(bodyStart);
  }
  // No [features] table at all: append one.
  const prefix = text.length === 0 ? '' : (text.endsWith('\n') ? '' : '\n');
  const gap = text.length === 0 ? '' : '\n';
  return text + prefix + gap + `[features]\n${flag} = true\n`;
}

// --- enableCodexHooksFeature ----------------------------------------------
// Codex gates the hook bus behind `features.hooks = true` in config.toml.
function enableCodexHooksFeature(tomlText) {
  return enableCodexFeatureFlag(tomlText, 'hooks');
}

// --- enableCodexMultiAgentV2Feature -----------------------------------------
// Codex gates per-subagent model pinning (the agents/*.toml registry) behind
// `features.multi_agent_v2 = true` in config.toml.
function enableCodexMultiAgentV2Feature(tomlText) {
  return enableCodexFeatureFlag(tomlText, 'multi_agent_v2');
}

module.exports = {
  codexLayout,
  convertToCodex,
  codexSkillAdapterHeader,
  injectCodexAdapterHeader,
  codexAgentsYaml,
  codexClusterAgentsYaml,
  codexAgentToml,
  codexAgentTomlPlan,
  MODEL_KEYS,
  codexVerbSkillContent,
  codexVerbSkillAgentsYaml,
  codexVerbSkillPlan,
  CODEX_MOD_ONLY_VERBS,
  codexHookEntries,
  enableCodexFeatureFlag,
  enableCodexHooksFeature,
  enableCodexMultiAgentV2Feature,
};
