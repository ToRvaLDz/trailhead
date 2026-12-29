#!/usr/bin/env node
// Docs test for #426 and #427: the skills.search key row and note, the Skill discovery setup step
// (before Statusline), the Codex adapter line, the shared protocol file and the engine call sites
// that point at it. Run: node skill-discovery-docs.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { codexSkillAdapterHeader } = require('./lib/codex-projection.js');
const { readDoc } = require('./lib/split-blocks.js');

const root = path.join(__dirname, '..');
const ref = readDoc(path.join(root, 'plugins', 'trailhead', 'skills', '_shared', 'configuration-reference.md'));

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

ok('key table row', /\| `skills\.search` \| \*\*`auto`\*\* \\\| `off` \|/.test(ref));
ok('note paragraph', ref.includes('**skills.search.**'));
for (const needle of [
  'trailhead-skill-discovery.js',
  '--host-search yes',
  'npx --no skills',
  '.trailhead/skills-declined.json',
  'never blocks the work',
  'only when it is already installed',
]) ok(`note carries: ${needle}`, ref.includes(needle));

const skillStep = ref.indexOf('10. **🔎 Skill discovery**');
const statusStep = ref.indexOf('11. **📊 Statusline**');
ok('setup step Skill discovery exists', skillStep !== -1);
ok('Statusline renumbered to 11 and comes after', statusStep > skillStep);
ok('no stale step 10 Statusline', !ref.includes('10. **📊 Statusline**'));
ok('setup step offers Auto and Off', /🤖 Auto/.test(ref.slice(skillStep, statusStep)) && /🔕 Off/.test(ref.slice(skillStep, statusStep)));
ok('reference has no em-dash', !ref.includes('\u2014'));

const header = codexSkillAdapterHeader();
ok('Codex adapter section I', header.includes('## I. Skill discovery'));
ok('Codex adapter passes --host-search no', header.includes('--host-search no'));

// --- #427: the shared protocol and its call sites ---
const read = (...rel) => readDoc(path.join(root, ...rel));
const EM = String.fromCharCode(0x2014);
const skillsDir = ['plugins', 'trailhead', 'skills'];
const proto = read(...skillsDir, '_shared', 'skill-discovery.md');
for (const needle of [
  'destination plus the area names',
  "duplicating trailhead's own engine",
  'bounded by those rules',
  'adds no judgement of its own',
  "ticket's `## Question`",
  '[{"id","name","description","source"}]',
  'mktemp -d',
  '<dir>/host.json',
  'filter --repo <project root> --query <q> --file',
  'skills add <owner/repo> --skill <skill> --agent <claude-code|codex> -y',
  'npx --no',
  'npm_config_offline=true',
  'Pass no `-g`',
  'one `AskUserQuestion` question per match',
  'install, not now, never',
  'decline --repo <project root> --id <id>',
  'never install and never ask',
  '`SKILLS` comment',
  'map issue for a charting search',
  'run-end summary',
  'applies from the next session',
  '/reload-skills',
  'never rely on a just-installed skill',
  'Skipped',
  'Never',
]) ok(`protocol carries: ${needle}`, proto.includes(needle));
ok('protocol excludes decision/research/prototype/task', /Never\*\* for `decision`, `research`, `prototype` or `task`/.test(proto));
ok('protocol names the lean skip', proto.includes('accepted `lean` skip'));
ok('protocol has no em-dash', !proto.includes(EM));

const POINTER = 'skill-discovery.md';
const charting = read(...skillsDir, 'trailhead-chart', 'references', 'charting.md');
const step6 = charting.slice(charting.indexOf('6. **Look for a skill'), charting.indexOf('**Next-step block'));
ok('charting step 6 points at the protocol', step6.includes(`../../_shared/${POINTER}`));
ok('charting step 6 keeps the config offer', step6.includes('First-time config offer'));
ok('chart SKILL.md summary points at the protocol', read(...skillsDir, 'trailhead-chart', 'SKILL.md').includes(`../_shared/${POINTER}`));

const engines = read(...skillsDir, 'trailhead-work', 'references', 'ticket-engines.md');
const buildAt = engines.indexOf('## `build`');
const bugAt = engines.indexOf('## `bug`');
ok('engines has build and bug sections', buildAt !== -1 && bugAt > buildAt);
const buildSec = engines.slice(buildAt, bugAt);
const bugSec = engines.slice(bugAt, engines.indexOf('## `task`'));
const plan = buildSec.slice(buildSec.indexOf('2. **Plan**'), buildSec.indexOf('4. **Verify**'));
ok('build Plan starts with the skill search', plan.startsWith('2. **Plan**: **First, route it.** Before the planner is spawned') && plan.includes('look for a skill') && plan.includes(`../../_shared/${POINTER}`));
ok('build size-triage skips the skill search', buildSec.slice(0, buildSec.indexOf('2. **Plan**')).includes('the skill search'));
ok('build lean exception skips the skill search', plan.includes('skip the skill search and Cross-AI plan review'));
const fix = bugSec.slice(bugSec.indexOf('3. **Fix**'), bugSec.indexOf('4. **Verify**'));
ok('bug Fix looks for a skill after DIAGNOSIS', fix.includes('after the confirmed `DIAGNOSIS`') && fix.includes(`../../_shared/${POINTER}`));
ok('bug size-triage skips the skill search', bugSec.slice(0, bugSec.indexOf('1. **Repro**')).includes('the skill search'));
const decisionAt = engines.indexOf('## `decision`');
ok('decision, research and prototype engines do not call the skill search',
  !engines.slice(decisionAt, buildAt).includes(POINTER));
ok('task engine does not call the skill search', !engines.slice(engines.indexOf('## `task`')).includes(POINTER));

const auto = read(...skillsDir, 'trailhead-work', 'references', 'auto.md');
const boundary = auto.slice(auto.indexOf('## The advisory boundary'), auto.indexOf('## ', auto.indexOf('## The advisory boundary') + 5));
ok('auto advisory boundary points at the protocol', boundary.includes(POINTER) && boundary.includes('never installs'));
const summary = auto.slice(auto.indexOf('## Run-end summary'));
ok('auto run-end summary lists skills suggested', summary.includes('**skills suggested**') && summary.includes(POINTER) && summary.includes('`SKILLS` comment'));

ok('config reference points at the protocol', ref.includes('`skill-discovery.md`') && ref.includes('never installs'));
ok('Codex adapter has the next-session note', header.includes('applies from the next session') && header.includes('restart Codex'));
for (const f of [
  ['plugins', 'trailhead', 'skills', 'trailhead-work', 'references', 'auto.md'],
  ['plugins', 'trailhead', 'skills', 'trailhead-work', 'references', 'ticket-engines.md'],
  ['plugins', 'trailhead', 'skills', 'trailhead-chart', 'references', 'charting.md'],
  ['plugins', 'trailhead', 'skills', 'trailhead-chart', 'SKILL.md'],
  ['bin', 'lib', 'codex-projection.js'],
]) ok(`no em-dash in ${f[f.length - 1]}`, !read(...f).includes(EM));

// --- #427 docs: README pair and site pages ---
const D = ['site', 'src', 'content', 'docs', 'docs'];
const readme = read('README.md');
const readmeIt = read('README.it.md');
ok('README mentions skill suggestions', /suggest an installable skill/.test(readme));
ok('README.it mentions skill suggestions', /suggerire una skill installabile/.test(readmeIt));
const cfgSite = read(...D, 'configuration.mdx');
ok('site configuration has the skills.search row before code_review.rounds',
  cfgSite.indexOf('| `skills.search` |') !== -1 && cfgSite.indexOf('| `skills.search` |') < cfgSite.indexOf('| `code_review.rounds` |'));
ok('site guided-setup list names skill discovery', cfgSite.includes('plan review, skill discovery, statusline'));
const wf = read(...D, 'workflow.md');
ok('site workflow has a Skill discovery section', wf.includes('### Skill discovery') && wf.includes('`SKILLS` comment'));
ok('site chart page mentions the skill search', read(...D, 'commands', 'chart.md').includes('/docs/workflow#skill-discovery'));
for (const f of [['README.md'], ['README.it.md'], [...D, 'configuration.mdx'], [...D, 'workflow.md'], [...D, 'commands', 'chart.md']])
  ok(`no em-dash in ${f[f.length - 1]}`, !read(...f).includes(EM));

// The canonical lean offer (effort) names the skill search as skippable, gated on skills.search.
ok('effort offer lists the skill search', /steps it may offer to skip are the \*\*skill search\*\* \(only under `skills\.search: auto`/.test(ref));
ok('effort offer drops the skill search under off', ref.includes('or the skill search when `skills.search: off`'));

console.log(`skill-discovery-docs.test.js: ${passed} checks passed`);
