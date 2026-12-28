#!/usr/bin/env node
// Tests for codex-projection.js. Run: node codex-projection.test.js
// No framework: plain asserts, mirrors the style of host-descriptor.test.js.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  codexLayout,
  convertToCodex,
  codexSkillAdapterHeader,
  injectCodexAdapterHeader,
  codexAgentsYaml,
  codexAgentToml,
  codexAgentTomlPlan,
  codexVerbSkillContent,
  codexVerbSkillAgentsYaml,
  codexVerbSkillPlan,
  CODEX_MOD_ONLY_VERBS,
  codexHookEntries,
  enableCodexHooksFeature,
  enableCodexMultiAgentV2Feature,
} = require('./codex-projection.js');

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

// --- convertToCodex: command surface ---
ok('convertToCodex rewrites /trailhead:work to $trailhead work', convertToCodex('/trailhead:work') === '$trailhead work');
ok('convertToCodex rewrites bare /trailhead to $trailhead', (() => {
  const out = convertToCodex('run /trailhead now');
  return out.includes('$trailhead') && !out.includes('/trailhead ');
})());
ok('convertToCodex leaves bare labels untouched', convertToCodex('label trailhead:build stays').includes('trailhead:build'));
// Regression: the bare-command rule must NOT eat `/trailhead` inside a path
// segment (a \b boundary before `/` or `-` used to corrupt these).
ok('convertToCodex preserves a /trailhead/ path segment',
  convertToCodex('read ~/.codex/skills/trailhead/references/foo.md').includes('/skills/trailhead/references/'));
ok('convertToCodex preserves a /trailhead- filename',
  convertToCodex('copy templates/trailhead-commit-msg here').includes('templates/trailhead-commit-msg'));

// --- convertToCodex: /clear -> /new ---
ok('convertToCodex rewrites /clear to /new', (() => {
  const out = convertToCodex('run `/clear` now');
  return out.includes('/new') && !out.includes('/clear');
})());

// --- convertToCodex: paths ---
ok('convertToCodex rewrites ~/.claude/foo', convertToCodex('~/.claude/foo') === '${CODEX_HOME:-~/.codex}/foo');
ok('convertToCodex rewrites $HOME/.claude', convertToCodex('$HOME/.claude') === '${CODEX_HOME:-$HOME/.codex}');
ok('convertToCodex rewrites bare .claude/', convertToCodex('see .claude/skills/').includes('.codex/skills/'));

// --- convertToCodex: plugin root ---
ok('convertToCodex rewrites CLAUDE_PLUGIN_ROOT', convertToCodex('${CLAUDE_PLUGIN_ROOT}/templates') === '${CODEX_HOME:-~/.codex}/skills/trailhead/templates');

// --- codexLayout ---
const layout = codexLayout('/c');
ok('codexLayout skillDir', layout.skillDir === '/c/skills/trailhead');
ok('codexLayout skillMain', layout.skillMain === '/c/skills/trailhead/SKILL.md');
ok('codexLayout versionFile', layout.versionFile === '/c/skills/trailhead/VERSION');
ok('codexLayout templatesDir', layout.templatesDir === '/c/skills/trailhead/templates');
ok('codexLayout agentsYaml', layout.agentsYaml === '/c/skills/trailhead/agents/openai.yaml');
ok('codexLayout hooksScriptsDir', layout.hooksScriptsDir === '/c/skills/trailhead/hooks');
ok('codexLayout hooksJson', layout.hooksJson === '/c/hooks.json');
ok('codexLayout configToml', layout.configToml === '/c/config.toml');
ok('codexLayout codexAgentsDir', layout.codexAgentsDir === '/c/agents');

// --- codexSkillAdapterHeader ---
const header = codexSkillAdapterHeader();
ok('codexSkillAdapterHeader has adapter tag', header.includes('<codex_skill_adapter>'));
ok('codexSkillAdapterHeader §I notes a new skill applies from the next session', header.includes('## I. Skill discovery') && header.includes('applies from the next session') && header.includes('restart Codex'));
ok('codexSkillAdapterHeader mentions request_user_input', header.includes('request_user_input'));
ok('codexSkillAdapterHeader §C states request_user_input only works in Plan Mode, a permanent constraint since trailhead runs in Default mode',
  header.includes('only works in **Plan Mode**') && header.includes('Default mode') && header.includes('permanent, known constraint'));
ok('codexSkillAdapterHeader §C makes the plain-text numbered list the guaranteed default path, not a rare exception',
  header.includes('guaranteed default path') && header.includes('not a rare exception'));
ok('codexSkillAdapterHeader §C closes the loop: the user\'s next message resolves the pending question by number typed or label text',
  header.includes("user's **next message**") && header.includes('label text') && header.includes('number typed'));
ok('codexSkillAdapterHeader §C uses the real AskUserQuestion {label, description} option shape, not a fictional per-option id',
  header.includes('{label, description}') && !header.includes('{id, label}'));
ok('codexSkillAdapterHeader §C never silently picks a default and proceeds',
  header.includes('Never silently pick a default and proceed'));
ok('codexSkillAdapterHeader §C honours choices.md delegate/defer affordances as numbered options under the 4-option cap',
  header.includes('_shared/choices.md') && header.includes('4-option cap'));
ok('codexSkillAdapterHeader mentions $trailhead <verb> form', header.includes('$trailhead <verb>'));
ok('codexSkillAdapterHeader does not mention the legacy hyphen form', !header.includes('/trailhead-<verb>'));
ok('codexSkillAdapterHeader §D describes native multi_agent spawning',
  header.includes('spawn_agent') && header.includes('multi_agent'));
ok('codexSkillAdapterHeader §D says subagents inherit the one session model',
  header.includes('inherit the one session model'));
ok('codexSkillAdapterHeader §D dispatches by agent_type under multi_agent_v2',
  header.includes('agent_type') && header.includes('multi_agent_v2'));
ok('codexSkillAdapterHeader §D detects the registry by spawn_agent schema introspection',
  header.includes('spawn_agent') && header.includes('schema'));
ok('codexSkillAdapterHeader §D no longer calls per-subagent model pinning deferred',
  !header.includes('deferred'));
ok('codexSkillAdapterHeader §D pins the exact agent_type dispatch call shape',
  header.includes('spawn_agent(agent_type="trailhead-<technique>"'));
ok('codexSkillAdapterHeader §D passes fork_turns="none" (v2) and fork_context=false (v1) on every spawn',
  header.includes('fork_turns="none"') && header.includes('fork_context=false'));
ok('codexSkillAdapterHeader §D pins the full v2 call shape with fork_turns="none"',
  header.includes('spawn_agent(agent_type="trailhead-<technique>", fork_turns="none"'));
ok('codexSkillAdapterHeader §D keys the no-fork rule on the context parameter, not on agent_type',
  header.includes('key it on the context parameter the schema shows, not on whether `agent_type` is present'));
ok('codexSkillAdapterHeader §D passes neither fork parameter when the schema exposes neither',
  header.includes('exposes neither') && header.includes('pass neither'));
ok('codexSkillAdapterHeader §D says a fork_context-only schema takes fork_context=false in the agent_type call',
  header.includes('v2 shape') && header.includes('takes `fork_context=false` instead'));
ok('codexSkillAdapterHeader §D no longer claims a subagent is unconditionally FRESH',
  !header.includes('A subagent runs as a FRESH session'));
ok('codexSkillAdapterHeader §D keeps the base spawn_agent v1 fallback path',
  header.includes('base multi_agent v1') && header.includes('inherit the one session model'));
ok('codexSkillAdapterHeader §D says all 9 committed agents, names trailhead-grill, and runs an unpinned grill inline',
  header.includes('all 9 committed') && header.includes('trailhead-grill') && /unpinned or session-equal grill runs inline/.test(header));
ok('codexSkillAdapterHeader §D warns against a single blocking wait_agent with a poll loop',
  header.includes('bounded wait') && header.includes('poll'));
ok('codexSkillAdapterHeader §D offers a background-job fallback for a stalling review',
  header.includes('background job'));
ok('codexSkillAdapterHeader §D makes background+poll the hard cross-host default for reviews',
  header.includes('always run this way') && header.includes('hard cross-host default'));
ok('codexSkillAdapterHeader §F mentions real Codex hooks', header.includes('real Codex hooks'));
ok('codexSkillAdapterHeader §F lists mockup-link-stop as a Stop hook', header.includes('mockup-link-stop as a `Stop` hook'));
ok('codexSkillAdapterHeader §F no longer says Codex has no hook bus', !header.includes('Codex has no hook bus'));
ok('codexSkillAdapterHeader §F does not list search-guard among the projected PreToolUse guards',
  !header.includes('search-guard and body-guard') && !header.includes('search-guard, body-guard'));
ok('codexSkillAdapterHeader §F explains search-guard is Claude-Code-specific and not projected to Codex',
  header.includes('search-guard') && header.includes('not projected to Codex'));
ok('codexSkillAdapterHeader §H maps plan-review external-CLI Bash timeout/background onto Codex shell',
  header.includes('## H.') && header.includes('Cross-AI plan review') && header.includes('run_in_background') && header.includes('shell/exec'));
ok('codexSkillAdapterHeader §I names the skill-discovery helper with --host-search no and the Codex-home config (#426)',
  header.includes('## I.') && header.includes('trailhead-skill-discovery.js') && header.includes('--host-search no') &&
  header.includes('skills.search') && header.includes('Codex home') && header.includes('only its `cli` source applies'));
ok('codexSkillAdapterHeader §H distinguishes the external-CLI shell path from the §D subagent path',
  header.includes('external-CLI') && header.includes('not a spawned Codex subagent'));
ok('codexSkillAdapterHeader §H makes backgrounding reviewers the default',
  header.includes('the default is to background the reviewers'));
ok('codexSkillAdapterHeader §H closes reviewer stdin to avoid the EOF hang',
  header.includes('/dev/null') && header.toLowerCase().includes('stdin'));
ok('codexSkillAdapterHeader §H bounds every reviewer call through the run subcommand (#368)',
  header.includes('trailhead-plan-review-rounds.js run --output') && header.includes('timeout_ms') && header.includes('above the helper') &&
  header.includes('a `timeout` skips the `overflow` check') && header.includes('timeout -k 10 600') &&
  header.includes('not evidence of a stdin hang') && !header.includes('0% CPU'));

// --- codexVerbSkillContent (#46) ---
ok('codexVerbSkillContent: SKILL.md frontmatter is at byte 0 with name+description', (() => {
  const out = codexVerbSkillContent({ verb: 'work', description: 'Work the next frontier ticket' });
  return out.startsWith('---\nname: trailhead-work\n') && out.includes('description: "Work the next frontier ticket"');
})());
ok('codexVerbSkillContent: body delegates to $trailhead <verb>', (() => {
  const out = codexVerbSkillContent({ verb: 'work', description: 'x' });
  return out.includes('`$trailhead work`') && out.includes('single source of truth');
})());
ok('codexVerbSkillContent: falls back to a description when none given', (() => {
  const out = codexVerbSkillContent({ verb: 'update' });
  return out.includes('description: "trailhead update"');
})());
ok('codexVerbSkillContent: YAML-quotes a description with a colon/quote', (() => {
  const out = codexVerbSkillContent({ verb: 'bug', description: 'Capture a bug: "regression"' });
  return out.includes('description: "Capture a bug: \\"regression\\""');
})());

// --- codexVerbSkillAgentsYaml (#46) ---
ok('codexVerbSkillAgentsYaml: explicit-only invocation, no auto-trigger', (() => {
  const out = codexVerbSkillAgentsYaml({ verb: 'work', description: 'x' });
  return out.includes('allow_implicit_invocation: false') && out.includes('display_name: "Trailhead: work"');
})());

// --- codexVerbSkillPlan (#46) ---
ok('codexVerbSkillPlan: one skills/trailhead-<verb>/ dir per verb (SKILL.md + openai.yaml)', (() => {
  const plan = codexVerbSkillPlan('/c', [{ verb: 'work' }, { verb: 'bug' }]);
  return plan.dirs.length === 2 &&
    plan.dirs.includes('/c/skills/trailhead-work') &&
    plan.writes.some((w) => w.path === '/c/skills/trailhead-work/SKILL.md') &&
    plan.writes.some((w) => w.path === '/c/skills/trailhead-work/agents/openai.yaml') &&
    plan.writes.some((w) => w.path === '/c/skills/trailhead-bug/SKILL.md');
})());
ok('codexVerbSkillPlan: never emits a bare trailhead skill ($trailhead already is smart entry)', (() => {
  const plan = codexVerbSkillPlan('/c', [{ verb: 'work' }]);
  return !plan.dirs.includes('/c/skills/trailhead') && !plan.writes.some((w) => w.path === '/c/skills/trailhead/SKILL.md');
})());
ok('codexVerbSkillPlan: accepts a bare-string verb and skips empty/invalid', (() => {
  const plan = codexVerbSkillPlan('/c', [{ verb: '' }, { verb: null }, 'work']);
  return plan.dirs.length === 1 && plan.dirs[0] === '/c/skills/trailhead-work';
})());
ok('codexVerbSkillPlan: null verbs yields nothing', codexVerbSkillPlan('/c', null).dirs.length === 0 && codexVerbSkillPlan('/c').dirs.length === 0);

// #208: a verb only the Claude Code mod answers (the map panel) has no Codex projection.
ok('CODEX_MOD_ONLY_VERBS names exactly the panel verb', Array.isArray(CODEX_MOD_ONLY_VERBS) && CODEX_MOD_ONLY_VERBS.length === 1 && CODEX_MOD_ONLY_VERBS[0] === 'panel');
ok('codexVerbSkillPlan: never projects a mod-only verb, object or bare string', (() => {
  const plan = codexVerbSkillPlan('/c', [{ verb: 'panel', description: 'x' }, 'panel', { verb: 'map' }]);
  return plan.dirs.length === 1 && plan.dirs[0] === '/c/skills/trailhead-map' && !plan.writes.some((w) => /panel/.test(w.path));
})());

// --- codexHookEntries ---
const entries = codexHookEntries('/h');
ok('codexHookEntries returns 5 entries', Array.isArray(entries) && entries.length === 5);
const bashEntries = entries.filter((e) => e.event === 'PreToolUse' && e.matcher === 'Bash');
ok('codexHookEntries: exactly one PreToolUse/Bash registration', bashEntries.length === 1);
ok('codexHookEntries: the Bash entry is the merged hook with exactly --guards=commit,secret,install,body,labels,test,outward,facet',
  bashEntries[0].command === 'node "/h/trailhead-bash-guards.js" --guards=commit,secret,install,body,labels,test,outward,facet');
ok('codexHookEntries: no per-guard script is registered on its own', entries.every((e) =>
  !/trailhead-(commit|secret|install|search|body|test)-guard\.js/.test(e.command)));
ok('codexHookEntries: secret-read-guard is PreToolUse/Read|Bash', entries.some((e) =>
  e.event === 'PreToolUse' && e.matcher === 'Read|Bash' && e.command.includes('trailhead-secret-read-guard.js')));
ok('codexHookEntries: injection-scanner is PostToolUse/Bash', entries.some((e) =>
  e.event === 'PostToolUse' && e.matcher === 'Bash' && e.command.includes('trailhead-issue-injection-scanner.js')));
ok('codexHookEntries: mockup-link-stop is Stop', entries.some((e) =>
  e.event === 'Stop' && e.command.includes('trailhead-mockup-link-stop.js')));
ok('codexHookEntries: check-update is SessionStart', entries.some((e) =>
  e.event === 'SessionStart' && e.command.includes('trailhead-check-update.js')));

// --- enableCodexHooksFeature ---
ok('enableCodexHooksFeature(empty) appends [features] table with hooks = true', (() => {
  const out = enableCodexHooksFeature('');
  return typeof out === 'string' && out.includes('[features]') && out.includes('hooks = true');
})());
ok('enableCodexHooksFeature: already enabled -> null', enableCodexHooksFeature('[features]\nhooks = true\n') === null);
ok('enableCodexHooksFeature: inserts hooks = true into existing [features]', (() => {
  const out = enableCodexHooksFeature('[features]\nfoo = 1\n');
  return typeof out === 'string' && out.includes('hooks = true') && (out.match(/\[features\]/g) || []).length === 1;
})());
ok('enableCodexHooksFeature: flips hooks = false to true', (() => {
  const out = enableCodexHooksFeature('[features]\nhooks = false\n');
  return typeof out === 'string' && out.includes('hooks = true') && !out.includes('hooks = false');
})());
ok('enableCodexHooksFeature: appends [features] table when none exists', (() => {
  const out = enableCodexHooksFeature('[other]\nk = 1\n');
  return typeof out === 'string' && out.includes('[other]') && out.includes('[features]') && out.includes('hooks = true');
})());
ok('enableCodexHooksFeature: dotted top-level form already true -> null', enableCodexHooksFeature('features.hooks = true\n') === null);

// --- codexAgentToml ---
ok('codexAgentToml with effort includes model + model_reasoning_effort + developer_instructions block', (() => {
  const out = codexAgentToml({
    name: 'trailhead-execute',
    description: 'desc',
    developerInstructions: 'do the thing',
    model: 'gpt-5.6-sol',
    effort: 'high',
  });
  return out.includes('name = "trailhead-execute"') &&
    out.includes('model = "gpt-5.6-sol"') &&
    out.includes('model_reasoning_effort = "high"') &&
    out.includes("developer_instructions = '''") &&
    out.includes('do the thing');
})());
ok('codexAgentToml without effort omits model_reasoning_effort', (() => {
  const out = codexAgentToml({
    name: 'trailhead-plan',
    description: 'desc',
    developerInstructions: 'plan the thing',
    model: 'gpt-5.6-terra',
    effort: null,
  });
  return out.includes('model = "gpt-5.6-terra"') && !out.includes('model_reasoning_effort');
})());
ok('codexAgentToml with no model emits a pin-less TOML (no model line, no effort line, keeps the rest)', (() => {
  const out = codexAgentToml({
    name: 'trailhead-fix',
    description: 'desc',
    developerInstructions: 'fix the thing',
    model: null,
    effort: null,
  });
  return out.includes('name = "trailhead-fix"') &&
    out.includes('description = "desc"') &&
    !/^model = /m.test(out) &&
    !out.includes('model_reasoning_effort') &&
    out.includes("developer_instructions = '''") &&
    out.includes('fix the thing');
})());

ok('codexAgentToml escapes a " and \\ in name/description so the TOML stays valid', (() => {
  const out = codexAgentToml({
    name: 'trailhead-plan',
    description: 'has a "quote" and a back\\slash',
    developerInstructions: 'body',
    model: null,
    effort: null,
  });
  // The emitted basic string must carry escaped forms, never a raw " that
  // would prematurely close the TOML string.
  return out.includes('description = "has a \\"quote\\" and a back\\\\slash"');
})());

// --- codexAgentTomlPlan ---
// 8-entry stub agentDefs mirroring the real plugins/trailhead/agents/*.md
// sources: 7 keyed techniques (plan/execute/research/review/debug/codebase-map/grill,
// whose filenames derive from trailhead-executor -> execute and
// trailhead-code-review -> review) + fix, which tracks the execute pin.
const STUB_AGENT_DEFS = [
  { name: 'trailhead-plan', description: 'plan desc', tools: 'Read', body: 'Plan body.' },
  { name: 'trailhead-executor', description: 'execute desc', tools: 'Read, Write', body: 'Execute body.' },
  { name: 'trailhead-research', description: 'research desc', tools: 'Read', body: 'Research body.' },
  { name: 'trailhead-code-review', description: 'review desc', tools: 'Read', body: 'Review body.' },
  { name: 'trailhead-debug', description: 'debug desc', tools: 'Read', body: 'Debug body.' },
  { name: 'trailhead-fix', description: 'fix desc', tools: 'Read, Write', body: 'Fix body.' },
  { name: 'trailhead-codebase-map', description: 'map desc', tools: 'Read', body: 'Map body.' },
  { name: 'trailhead-grill', description: 'grill desc', tools: 'Read', body: 'Grill body.' },
];

ok('codexAgentTomlPlan: 8 agentDefs -> 8 writes with only execute (and fix, which tracks it) carrying a model', (() => {
  const plan = codexAgentTomlPlan('/c', { execute: 'gpt-5.6-terra' }, STUB_AGENT_DEFS);
  if (plan.writes.length !== 8) return false;
  const byName = Object.fromEntries(plan.writes.map((w) => [w.name, w]));
  const execute = byName['trailhead-execute'];
  if (!execute || execute.path !== '/c/agents/trailhead-execute.toml') return false;
  if (!execute.content.includes('model = "gpt-5.6-terra"')) return false;
  const fix = byName['trailhead-fix'];
  if (!fix || !fix.content.includes('model = "gpt-5.6-terra"')) return false;
  const others = plan.writes.filter((w) => w.name !== 'trailhead-execute' && w.name !== 'trailhead-fix');
  return others.length === 6 && others.every((w) => !/^model = /m.test(w.content));
})());

ok('codexAgentTomlPlan: models.codex.grill pins trailhead-grill.toml; unset leaves it pin-less', (() => {
  const pinned = codexAgentTomlPlan('/c', { grill: 'gpt-5.6-sol' }, STUB_AGENT_DEFS).writes.find((w) => w.name === 'trailhead-grill');
  const unset = codexAgentTomlPlan('/c', {}, STUB_AGENT_DEFS).writes.find((w) => w.name === 'trailhead-grill');
  return pinned && pinned.path === '/c/agents/trailhead-grill.toml' && pinned.content.includes('model = "gpt-5.6-sol"') &&
    unset && !/^model = /m.test(unset.content);
})());

ok('codexAgentTomlPlan: an unset models.codex.grill follows models.codex.plan; a set grill wins', (() => {
  const find = (m) => codexAgentTomlPlan('/c', m, STUB_AGENT_DEFS).writes.find((w) => w.name === 'trailhead-grill');
  const follow = find({ plan: { model: 'gpt-5.6-sol', effort: 'high' } });
  const own = find({ plan: 'gpt-5.6-sol', grill: 'gpt-5.6-terra' });
  const none = find({ execute: 'gpt-5.6-sol' });
  const plan = codexAgentTomlPlan('/c', { plan: 'gpt-5.6-sol' }, STUB_AGENT_DEFS).writes.find((w) => w.name === 'trailhead-plan');
  return follow.content.includes('model = "gpt-5.6-sol"') && follow.content.includes('model_reasoning_effort = "high"') &&
    own.content.includes('model = "gpt-5.6-terra"') && !/^model = /m.test(none.content) && plan.content.includes('model = "gpt-5.6-sol"');
})());

ok('codexAgentTomlPlan: a literal inherit session is pin-less for every key, and grill follows it', (() => {
  const find = (m, n) => codexAgentTomlPlan('/c', m, STUB_AGENT_DEFS).writes.find((w) => w.name === n);
  const pinned = (w) => /^model = /m.test(w.content);
  const a = { plan: 'inherit session' };
  const b = { plan: 'gpt-5.6-sol', grill: 'inherit session' };
  const c = { execute: ' Inherit Session ', research: { model: 'inherit session', effort: 'high' } };
  return !pinned(find(a, 'trailhead-plan')) && !pinned(find(a, 'trailhead-grill')) &&
    !pinned(find(b, 'trailhead-grill')) && find(b, 'trailhead-plan').content.includes('model = "gpt-5.6-sol"') &&
    !pinned(find(c, 'trailhead-execute')) && !pinned(find(c, 'trailhead-research')) &&
    !find(c, 'trailhead-research').content.includes('model_reasoning_effort');
})());

ok('codexAgentTomlPlan: trailhead-fix carries the execute pin (not a fix key); trailhead-codebase-map pins on codebase-map', (() => {
  const plan = codexAgentTomlPlan('/c', { execute: { model: 'gpt-5.6-sol', effort: 'high' }, fix: 'gpt-5.6-luna', 'codebase-map': 'gpt-5.6-terra' }, STUB_AGENT_DEFS);
  const byName = Object.fromEntries(plan.writes.map((w) => [w.name, w]));
  const fix = byName['trailhead-fix'];
  const map = byName['trailhead-codebase-map'];
  return fix && map &&
    fix.path === '/c/agents/trailhead-fix.toml' && fix.content.includes('model = "gpt-5.6-sol"') &&
    fix.content.includes('model_reasoning_effort = "high"') && !fix.content.includes('gpt-5.6-luna') &&
    map.path === '/c/agents/trailhead-codebase-map.toml' && map.content.includes('model = "gpt-5.6-terra"');
})());

ok('codexAgentTomlPlan: trailhead-fix is pin-less when execute is unset or inherit session', (() => {
  const find = (m) => codexAgentTomlPlan('/c', m, STUB_AGENT_DEFS).writes.find((w) => w.name === 'trailhead-fix');
  return ![{}, { plan: 'gpt-5.6-sol' }, { execute: 'inherit session' }, { execute: { model: ' Inherit Session ', effort: 'high' } }]
    .some((m) => /^model = /m.test(find(m).content) || find(m).content.includes('model_reasoning_effort'));
})());

ok('codexAgentTomlPlan: empty models object -> 8 pin-less writes (not zero)', (() => {
  const plan = codexAgentTomlPlan('/c', {}, STUB_AGENT_DEFS);
  return plan.writes.length === 8 && plan.writes.every((w) => !/^model = /m.test(w.content));
})());

ok('codexAgentTomlPlan: null models -> 8 pin-less writes (not zero)', (() => {
  const plan = codexAgentTomlPlan('/c', null, STUB_AGENT_DEFS);
  return plan.writes.length === 8 && plan.writes.every((w) => !/^model = /m.test(w.content));
})());

ok('codexAgentTomlPlan: object model value on the execute key carries model + model_reasoning_effort', (() => {
  const plan = codexAgentTomlPlan('/c', { execute: { model: 'gpt-5.6-sol', effort: 'high' } }, STUB_AGENT_DEFS);
  const execute = plan.writes.find((w) => w.name === 'trailhead-execute');
  return execute.content.includes('model = "gpt-5.6-sol"') && execute.content.includes('model_reasoning_effort = "high"');
})());

ok('codexAgentTomlPlan: a keyed key whose object value has no model stays pin-less', (() => {
  const plan = codexAgentTomlPlan('/c', { execute: { effort: 'high' } }, STUB_AGENT_DEFS);
  const execute = plan.writes.find((w) => w.name === 'trailhead-execute');
  return plan.writes.length === 8 && !/^model = /m.test(execute.content) && !execute.content.includes('model_reasoning_effort');
})());

ok('codexAgentTomlPlan: description is routed through convertToCodex (host paths rewritten)', (() => {
  const defs = [{ name: 'trailhead-plan', description: 'see ~/.claude/skills', tools: 'Read', body: 'b' }];
  const plan = codexAgentTomlPlan('/c', {}, defs);
  return plan.writes[0].content.includes('description = "see ${CODEX_HOME:-~/.codex}/skills"');
})());

ok('codexAgentTomlPlan: a missing description renders as an empty string, not "undefined"', (() => {
  const defs = [{ name: 'trailhead-plan', tools: 'Read', body: 'b' }];
  const plan = codexAgentTomlPlan('/c', {}, defs);
  return plan.writes[0].content.includes('description = ""') && !plan.writes[0].content.includes('description = "undefined"');
})());

ok('codexAgentTomlPlan: empty/undefined agentDefs -> no writes (installer then leaves multi_agent_v2 off)', (() => {
  return codexAgentTomlPlan('/c', {}, []).writes.length === 0 &&
    codexAgentTomlPlan('/c', {}).writes.length === 0 &&
    codexAgentTomlPlan('/c', {}, null).writes.length === 0;
})());

// --- enableCodexMultiAgentV2Feature ---
ok('enableCodexMultiAgentV2Feature: dotted form already true -> null',
  enableCodexMultiAgentV2Feature('features.multi_agent_v2 = true\n') === null);
ok('enableCodexMultiAgentV2Feature: inserts into existing [features] table', (() => {
  const out = enableCodexMultiAgentV2Feature('[features]\nfoo = 1\n');
  return typeof out === 'string' && out.includes('multi_agent_v2 = true') && (out.match(/\[features\]/g) || []).length === 1;
})());
ok('enableCodexMultiAgentV2Feature: appends a table when none exists', (() => {
  const out = enableCodexMultiAgentV2Feature('[other]\nk = 1\n');
  return typeof out === 'string' && out.includes('[other]') && out.includes('[features]') && out.includes('multi_agent_v2 = true');
})());
ok('enableCodexMultiAgentV2Feature: foreign explicit value is unsafe',
  (() => {
    const out = enableCodexMultiAgentV2Feature('features.multi_agent_v2 = "x"\n');
    return out && out.unsafe === true;
  })());

// --- enableCodexHooksFeature regression (still works after generalisation) ---
ok('enableCodexHooksFeature regression: still yields hooks = true', (() => {
  const out = enableCodexHooksFeature('[features]\nfoo = 1\n');
  return typeof out === 'string' && out.includes('hooks = true');
})());

// --- injectCodexAdapterHeader (frontmatter stays at the top: #40) ---
// A realistic converted SKILL.md: YAML frontmatter first, then body.
const skillMain = '---\nname: trailhead\ndescription: "chart & work a map"\nargument-hint: "[work] [ticket]"\n---\n\nA loose idea has arrived.\n';
const injected = injectCodexAdapterHeader(skillMain);
ok('injectCodexAdapterHeader keeps the projected SKILL.md starting with ---', injected.startsWith('---\n'));
ok('injectCodexAdapterHeader keeps the frontmatter before the adapter header',
  injected.indexOf('name: trailhead') < injected.indexOf('<codex_skill_adapter>'));
ok('injectCodexAdapterHeader still injects the adapter header', injected.includes('<codex_skill_adapter>'));
ok('injectCodexAdapterHeader preserves the body', injected.includes('A loose idea has arrived.'));
ok('injectCodexAdapterHeader places the header after the closing --- of the frontmatter',
  injected.indexOf('<codex_skill_adapter>') > injected.indexOf('\n---\n'));
// Fallback: no frontmatter -> header still prepended (nothing to protect).
ok('injectCodexAdapterHeader falls back to prepend when there is no frontmatter', (() => {
  const out = injectCodexAdapterHeader('just a body, no frontmatter\n');
  return out.startsWith('<codex_skill_adapter>') && out.includes('just a body');
})());

// --- codexAgentsYaml ---
const agentsYaml = codexAgentsYaml();
ok('codexAgentsYaml disallows implicit invocation', agentsYaml.includes('allow_implicit_invocation: false'));
ok('codexAgentsYaml mentions $trailhead', agentsYaml.includes('$trailhead'));
ok('codexAgentsYaml has the display name', agentsYaml.includes('display_name: "Trailhead"'));

// --- host command forms anchor (#170) ---
// The source load-first.md must carry a standing rule that anchors every
// runtime-generated command (handoff, capture confirmation, etc.) to THIS
// host's command forms, symmetric to the Codex adapter header's own anchor
// (§A above). Regression for #170: without it, Codex vocabulary salient in
// this repo's own source (the projection code and its tests) can bleed into
// a Claude Code session's runtime prose.
const loadFirstPath = path.join(__dirname, '../../plugins/trailhead/skills/_shared/load-first.md');
const loadFirstSrc = fs.readFileSync(loadFirstPath, 'utf8');

ok('load-first.md carries the host-command-forms anchor',
  loadFirstSrc.includes('Host command forms') &&
  loadFirstSrc.includes('/trailhead:work') &&
  loadFirstSrc.includes('/clear'));

ok('host-command-forms anchor is projection-safe (no literal Codex tokens in source)',
  !loadFirstSrc.includes('$trailhead') && !/\/new\b/.test(loadFirstSrc));

ok('convertToCodex projects the anchor positives to Codex forms', (() => {
  const out = convertToCodex(loadFirstSrc);
  return out.includes('$trailhead work') && out.includes('/new') &&
    !out.includes('/trailhead:work') && !out.includes('/clear');
})());

// #205: the work state helper and its session env var survive the projection;
// the projected work skill and handoff carry the set/clear calls.
ok('convertToCodex keeps the trailhead-work-state.js filename',
  convertToCodex('node <templates>/trailhead-work-state.js set').includes('<templates>/trailhead-work-state.js set'));
// #253: the Resolve bookkeeping helper filenames survive the projection.
ok('convertToCodex keeps the trailhead-issue-body.js filename',
  convertToCodex('node <templates>/trailhead-issue-body.js append --issue 1').includes('<templates>/trailhead-issue-body.js append'));
ok('convertToCodex keeps the trailhead-dashboard.js filename',
  convertToCodex('node <templates>/trailhead-dashboard.js --dry-run').includes('<templates>/trailhead-dashboard.js --dry-run'));
ok('convertToCodex keeps CLAUDE_CODE_SESSION_ID intact',
  convertToCodex('session from CLAUDE_CODE_SESSION_ID when set').includes('CLAUDE_CODE_SESSION_ID'));
{
  const skillsDir = path.join(__dirname, '../../plugins/trailhead/skills');
  const workSkill = convertToCodex(fs.readFileSync(path.join(skillsDir, 'trailhead-work', 'SKILL.md'), 'utf8'));
  ok('projected work skill carries the work-start set call',
    workSkill.includes('trailhead-work-state.js set --repo <working-root> --map <n> --ticket <n> --title "<title>" --step discuss'));
  // #234: the scope confirm menu call-site and the adapter's numbered-list rule both reach Codex.
  const workInjected = injectCodexAdapterHeader(workSkill);
  ok('projected work skill carries the step 3 scope-confirm menu call-site',
    /AskUserQuestion[\s\S]{0,300}\*\*Proceed\*\*/.test(workInjected));
  ok('projected work skill carries the adapter AskUserQuestion -> numbered list rule',
    workInjected.includes('## C. AskUserQuestion -> plain-text numbered list'));
  const handoff = convertToCodex(fs.readFileSync(path.join(skillsDir, '_shared', 'session-handoff.md'), 'utf8'));
  ok('projected session handoff carries the work state clear call',
    handoff.includes('trailhead-work-state.js clear --repo <working-root>'));
  const teamwork = convertToCodex(fs.readFileSync(path.join(skillsDir, '_shared', 'teamwork.md'), 'utf8'));
  ok('projected teamwork carries the step change call',
    teamwork.includes('trailhead-work-state.js set --repo <working-root> --step <step>'));
  ok('projected teamwork carries the autoDone counter flag',
    teamwork.includes('--auto true --auto-done <n>'));
  const autoRef = convertToCodex(fs.readFileSync(path.join(skillsDir, 'trailhead-work', 'references', 'auto.md'), 'utf8'));
  ok('projected auto reference carries the autoDone counter flag',
    autoRef.includes('--auto true --auto-done <n>'));
}

// #319: l'espansione CLAUDE_CONFIG_DIR diventa CODEX_HOME, mai un ibrido che punta alla config di Claude.
{
  const a = convertToCodex('${CLAUDE_CONFIG_DIR:-~/.claude}/trailhead/templates/x');
  const b = convertToCodex('${CLAUDE_CONFIG_DIR:-$HOME/.claude}/hooks/y');
  ok('convertToCodex maps the ~ config-dir expansion to CODEX_HOME', a === '${CODEX_HOME:-~/.codex}/trailhead/templates/x');
  ok('convertToCodex maps the $HOME config-dir expansion to CODEX_HOME', b === '${CODEX_HOME:-$HOME/.codex}/hooks/y');
  ok('convertToCodex leaves no CLAUDE_CONFIG_DIR behind', !/CLAUDE_CONFIG_DIR/.test(a + b));
  const c = convertToCodex('config dir = `$CLAUDE_CONFIG_DIR` or `~/.claude`; `${CLAUDE_CONFIG_DIR}/x`');
  ok('convertToCodex maps the bare config-dir forms to CODEX_HOME',
    c === 'config dir = `$CODEX_HOME` or `${CODEX_HOME:-~/.codex}`; `${CODEX_HOME}/x`');
  ok('convertToCodex leaves a longer variable name untouched',
    convertToCodex('$CLAUDE_CONFIG_DIRX') === '$CLAUDE_CONFIG_DIRX');

  // Ogni .md reale proiettato non deve contenere CLAUDE_CONFIG_DIR.
  const root = path.join(__dirname, '../../plugins/trailhead');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.md') ? [path.join(d, e.name)] : []);
  const files = ['skills', 'agents', 'commands'].flatMap((n) => walk(path.join(root, n)));
  const leaks = files.filter((f) => /CLAUDE_CONFIG_DIR/.test(convertToCodex(fs.readFileSync(f, 'utf8'))));
  ok('real plugin .md files were found', files.length > 0);
  ok('no projected plugin .md keeps CLAUDE_CONFIG_DIR: ' + leaks.join(', '), leaks.length === 0);
}

// #248: the shared boundary blocks survive the Codex projection of every real agent.
{
  const { parseSource } = require('../../scripts/sync-agent-blocks.js');
  const shared = parseSource(fs.readFileSync(path.join(__dirname, '../../scripts/agent-blocks.md'), 'utf8'));
  const agentsDir = path.join(__dirname, '../../plugins/trailhead/agents');
  const files = fs.readdirSync(agentsDir).filter((f) => /^trailhead-.*\.md$/.test(f));
  ok('projection boundaries: found the nine real agents', files.length === 9);
  ok('projection boundaries: source has common and implementing blocks', !!shared.common && !!shared.implementing);
  // #249: every agent's projected TOML carries exactly its family block, whole.
  const familyOf = {
    'trailhead-verify': 'reviewing', 'trailhead-code-review': 'reviewing',
    'trailhead-executor': 'implementing', 'trailhead-fix': 'implementing',
    'trailhead-debug': 'investigating', 'trailhead-research': 'investigating', 'trailhead-codebase-map': 'investigating',
    'trailhead-plan': 'plan', 'trailhead-grill': 'grilling',
  };
  const families = ['reviewing', 'implementing', 'investigating', 'plan', 'grilling'];
  ok('projection boundaries: source has every family block', families.every((f) => !!shared[f]));
  for (const f of files) {
    const name = f.slice(0, -3);
    const body = fs.readFileSync(path.join(agentsDir, f), 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/, '');
    const out = codexAgentToml({ name, description: 'd', developerInstructions: body, model: null, effort: null });
    ok(`${name}: projection carries the whole common block`, !!shared.common && out.includes(shared.common));
    ok(`${name}: has a family`, families.includes(familyOf[name]));
    for (const fam of families) {
      ok(`${name}: projection ${familyOf[name] === fam ? 'carries the whole' : 'omits the'} ${fam} block`,
        !!shared[fam] && out.includes(shared[fam]) === (familyOf[name] === fam));
    }
  }
}

// Un CODEX_HOME diverso da ~/.codex: ogni percorso della home di Codex lo segue, riscritto una volta sola.
{
  ok('convertToCodex names a literal Codex home through CODEX_HOME',
    convertToCodex('`~/.codex/skills/trailhead/templates/`') === '`${CODEX_HOME:-~/.codex}/skills/trailhead/templates/`');
  ok('convertToCodex leaves an existing CODEX_HOME expansion as it is',
    convertToCodex('${CODEX_HOME:-~/.codex}/agents/x.toml') === '${CODEX_HOME:-~/.codex}/agents/x.toml');
  ok('convertToCodex rewrites its own output only once',
    convertToCodex(convertToCodex('${CLAUDE_CONFIG_DIR:-~/.claude}/a ~/.claude/b ${CLAUDE_PLUGIN_ROOT}/c'))
      === '${CODEX_HOME:-~/.codex}/a ${CODEX_HOME:-~/.codex}/b ${CODEX_HOME:-~/.codex}/skills/trailhead/c');
  ok('convertToCodex keeps a look-alike home file name whole',
    convertToCodex('~/.claude.json and ~/.codexrc') === '~/.claude.json and ~/.codexrc');
  ok('convertToCodex keeps a project-level .claude/ relative',
    convertToCodex('see .claude/settings.json') === 'see .codex/settings.json');

  // Il testo proiettato non nomina mai la home di Codex come percorso fisso.
  const root = path.join(__dirname, '../../plugins/trailhead');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.md') ? [path.join(d, e.name)] : []);
  const files = ['skills', 'agents', 'commands'].flatMap((n) => walk(path.join(root, n)));
  const fixed = files.filter((f) => /(?<!:-)(~|\$HOME)\/\.codex(?![\w.-])/.test(convertToCodex(fs.readFileSync(f, 'utf8'))));
  ok(`no projected .md names the Codex home as a fixed path (${fixed.map((f) => path.relative(root, f)).join(', ')})`, fixed.length === 0);

  ok('codexSkillAdapterHeader names the Codex home through CODEX_HOME',
    !/(?<!:-)~\/\.codex\//.test(codexSkillAdapterHeader()));
  const toml = codexAgentTomlPlan('/c', {}, STUB_AGENT_DEFS).writes[0].content;
  ok('codexAgentTomlPlan names the skill dir through CODEX_HOME', toml.includes('${CODEX_HOME:-~/.codex}/skills/trailhead'));
}

console.log(`✓ codex-projection: ${passed} assertions passed`);
