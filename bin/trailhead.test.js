#!/usr/bin/env node
// Integration tests for trailhead.js (the installer). Run: node trailhead.test.js
// No framework: plain asserts, mirrors the style of host-descriptor.test.js.
// Drives the real CLI via child_process against fresh temp dirs, passing an
// explicit --codex/--claude flag (or a controlled $PATH for the auto-detect
// cases) plus --dir= so no TTY prompt can fire.
//
// Since #25, BOTH codex and claude installs produce <dir>/skills/trailhead/
// SKILL.md, so that path alone no longer tells them apart. Distinguish by:
// codex has NO commands/ dir and NO settings.json (still Claude-only), but
// (since #29) DOES have hooks.json + skills/trailhead/hooks/ + config.toml,
// and its SKILL.md STARTS WITH <codex_skill_adapter> plus a
// skills/trailhead/agents/openai.yaml; claude HAS commands/trailhead/,
// settings.json, hooks/, and its SKILL.md does NOT start with the adapter
// header.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { readDoc } = require('./lib/split-blocks.js');

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

const repoRoot = path.resolve(__dirname, '..');
const installerPath = path.join(repoRoot, 'bin', 'trailhead.js');
const tmpDirs = [];

function mktmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'th-'));
  tmpDirs.push(d);
  return d;
}

// process.execPath (not the bare 'node') so a test can hand a stripped-down
// $PATH to exercise the auto-detect branch without losing the node binary.
function runInstaller(extraArgs, opts = {}) {
  const env = opts.env ? { ...process.env, ...opts.env } : process.env;
  const cwd = opts.cwd || repoRoot;
  return execFileSync(process.execPath, [installerPath, ...extraArgs], { cwd, stdio: 'pipe', env });
}

// A dir holding an executable stub for each named host CLI, so detectInstalledHosts
// finds them when this dir is the whole $PATH.
function fakeBinDir(names) {
  const dir = mktmp();
  for (const name of names) {
    const p = path.join(dir, name);
    fs.writeFileSync(p, '#!/bin/sh\n');
    fs.chmodSync(p, 0o755);
  }
  return dir;
}

// #187: the pinned-model review's documented lib path (see load-first.md) is
// relative to a skills/_shared/ dir; assert it actually resolves on every
// install layout, survives realpathSync, and its check/ack CLI round-trips.
const MODEL_DEFAULTS_LIB_CANDIDATES = [
  '../../hooks/lib/model-defaults-review.js',
  '../trailhead/hooks/lib/model-defaults-review.js',
];
function assertModelDefaultsLibLayout(label, sharedDir) {
  // #323: model-route.js is resolved with the same two-path lookup (grilling.md).
  const routeResolved = MODEL_DEFAULTS_LIB_CANDIDATES
    .map((c) => path.join(sharedDir, c.replace('model-defaults-review.js', 'model-route.js')))
    .find((p) => fs.existsSync(p));
  ok(`${label}: documented model-route.js lib path resolves`, !!routeResolved);
  const resolved = MODEL_DEFAULTS_LIB_CANDIDATES
    .map((c) => path.join(sharedDir, c))
    .find((p) => fs.existsSync(p));
  ok(`${label}: documented model-defaults-review.js lib path resolves`, !!resolved);
  if (!resolved) return;
  ok(`${label}: resolved lib path still resolves after realpathSync`,
    fs.existsSync(fs.realpathSync(resolved)));

  const tmpProject = mktmp();
  fs.mkdirSync(path.join(tmpProject, '.trailhead'), { recursive: true });
  fs.writeFileSync(path.join(tmpProject, '.trailhead', 'config.json'),
    JSON.stringify({ models: { plan: 'claude-opus-4-8' } }));

  const noticeOut = String(execFileSync(process.execPath, [resolved, 'check', tmpProject], { encoding: 'utf8' }));
  ok(`${label}: CLI check prints a notice`, noticeOut.trim().length > 0 && noticeOut.includes('models.plan'));

  execFileSync(process.execPath, [resolved, 'ack', tmpProject], { encoding: 'utf8' });
  const afterAckOut = String(execFileSync(process.execPath, [resolved, 'check', tmpProject], { encoding: 'utf8' }));
  ok(`${label}: CLI check prints nothing after CLI ack`, afterAckOut === '');
}

// Source/plugin layout itself (not an installed copy), so drift is caught
// even before an install is exercised.
assertModelDefaultsLibLayout('source', path.join(repoRoot, 'plugins', 'trailhead', 'skills', '_shared'));

// --- codex install -----------------------------------------------------------
const codexDir = mktmp();
const codexInstallOut = String(runInstaller([`--codex`, `--dir=${codexDir}`]));

const skillMainPath = path.join(codexDir, 'skills', 'trailhead', 'SKILL.md');
ok('codex: SKILL.md exists', fs.existsSync(skillMainPath));
const skillMainContent = fs.readFileSync(skillMainPath, 'utf8');
// #40: the YAML frontmatter must stay at the very top (Codex only registers a
// skill when `name:`/`description:` are the first bytes); the adapter header is
// injected AFTER the frontmatter, not above it.
ok('codex: SKILL.md starts with the YAML frontmatter', skillMainContent.startsWith('---\n'));
ok('codex: SKILL.md frontmatter precedes the adapter header',
  skillMainContent.indexOf('name: trailhead') < skillMainContent.indexOf('<codex_skill_adapter>'));
ok('codex: SKILL.md still carries the adapter header', skillMainContent.includes('<codex_skill_adapter>'));
// The adapter header itself (mandated EXACT text) intentionally contrasts the
// $trailhead form with the old slash-namespace form ("Never /trailhead:<verb>"),
// so it legitimately contains that substring once. Scope the check to the
// converted engine body, after the header, which is where the command-surface
// rewrite actually applies.
const engineBody = skillMainContent.slice(skillMainContent.indexOf('</codex_skill_adapter>'));
ok('codex: SKILL.md engine body has no /trailhead: substring', !engineBody.includes('/trailhead:'));

ok('codex: _shared/techniques/grilling.md exists', fs.existsSync(path.join(codexDir, 'skills', '_shared', 'techniques', 'grilling.md')));

const agentsYamlPath = path.join(codexDir, 'skills', 'trailhead', 'agents', 'openai.yaml');
ok('codex: agents/openai.yaml exists', fs.existsSync(agentsYamlPath));
ok('codex: agents/openai.yaml disallows implicit invocation', fs.readFileSync(agentsYamlPath, 'utf8').includes('allow_implicit_invocation: false'));

const codexTemplate = path.join(codexDir, 'skills', 'trailhead', 'templates', 'trailhead-commit-msg');
ok('codex: commit-msg template projected', fs.existsSync(codexTemplate));
ok('codex: commit-msg template is verbatim (not converted)',
  fs.readFileSync(codexTemplate, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-commit-msg'), 'utf8'));

// #257: the hook logic ships as a .cjs beside the sh wrapper.
const codexCommitMsgCjs = path.join(codexDir, 'skills', 'trailhead', 'templates', 'trailhead-commit-msg.cjs');
ok('codex: commit-msg .cjs logic projected', fs.existsSync(codexCommitMsgCjs));
ok('codex: commit-msg .cjs logic is verbatim (not converted)',
  fs.readFileSync(codexCommitMsgCjs, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-commit-msg.cjs'), 'utf8'));

// #185: the commit-msg hook sync script ships wholesale with templates/ too.
const codexCommitMsgSync = path.join(codexDir, 'skills', 'trailhead', 'templates', 'trailhead-commit-msg-sync.js');
ok('codex: commit-msg-sync script projected', fs.existsSync(codexCommitMsgSync));
ok('codex: commit-msg-sync script is byte-identical to source',
  fs.readFileSync(codexCommitMsgSync, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-commit-msg-sync.js'), 'utf8'));
// #205: the work state helper rides in templates/ on Codex too, executable.
const codexWorkState = path.join(codexDir, 'skills', 'trailhead', 'templates', 'trailhead-work-state.js');
ok('codex: work-state helper projected', fs.existsSync(codexWorkState));
ok('codex: work-state helper is byte-identical to source',
  fs.readFileSync(codexWorkState, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-work-state.js'), 'utf8'));
ok('codex: work-state helper keeps its executable bit', (fs.statSync(codexWorkState).mode & 0o111) !== 0);
// #242: the isolation copy helper rides in templates/ on Codex too, executable.
const codexIsolationCopy = path.join(codexDir, 'skills', 'trailhead', 'templates', 'trailhead-isolation-copy.js');
ok('codex: isolation-copy helper projected', fs.existsSync(codexIsolationCopy));
ok('codex: isolation-copy helper is byte-identical to source',
  fs.readFileSync(codexIsolationCopy, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-isolation-copy.js'), 'utf8'));
ok('codex: isolation-copy helper keeps its executable bit', (fs.statSync(codexIsolationCopy).mode & 0o111) !== 0);
// #243: the stale-base preflight helper rides in templates/ on Codex too, executable.
const codexBasePreflight = path.join(codexDir, 'skills', 'trailhead', 'templates', 'trailhead-base-preflight.js');
ok('codex: base-preflight helper projected', fs.existsSync(codexBasePreflight));
ok('codex: base-preflight helper is byte-identical to source',
  fs.readFileSync(codexBasePreflight, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-base-preflight.js'), 'utf8'));
ok('codex: base-preflight helper keeps its executable bit', (fs.statSync(codexBasePreflight).mode & 0o111) !== 0);
// #252: the UAT setup helper rides in templates/ on Codex too, executable.
const codexUatSetup = path.join(codexDir, 'skills', 'trailhead', 'templates', 'trailhead-uat-setup.js');
ok('codex: uat-setup helper projected', fs.existsSync(codexUatSetup));
ok('codex: uat-setup helper is byte-identical to source',
  fs.readFileSync(codexUatSetup, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-uat-setup.js'), 'utf8'));
ok('codex: uat-setup helper keeps its executable bit', (fs.statSync(codexUatSetup).mode & 0o111) !== 0);
// Il sync del label guard (migrazione all'if a livello di job) viaggia con templates/.
const codexLabelGuardSync = path.join(codexDir, 'skills', 'trailhead', 'templates', 'trailhead-label-guard-sync.js');
ok('codex: label-guard-sync script is byte-identical to source', fs.existsSync(codexLabelGuardSync) &&
  fs.readFileSync(codexLabelGuardSync, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-label-guard-sync.js'), 'utf8'));
// #193: the audit fast path / attribution walk script rides in templates/ on Codex too.
const codexAuditWalk = path.join(codexDir, 'skills', 'trailhead', 'templates', 'trailhead-audit-walk.js');
ok('codex: audit-walk script projected', fs.existsSync(codexAuditWalk));
ok('codex: audit-walk script is byte-identical to source',
  fs.readFileSync(codexAuditWalk, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-audit-walk.js'), 'utf8'));
ok('codex: audit-walk script keeps its executable bit', (fs.statSync(codexAuditWalk).mode & 0o111) !== 0);

// #253: the Resolve bookkeeping helpers ride in templates/ on Codex too, executable,
// and find the secret-guard module from their installed location.
for (const helper of ['trailhead-issue-body.js', 'trailhead-dashboard.js']) {
  const projected = path.join(codexDir, 'skills', 'trailhead', 'templates', helper);
  ok(`codex: ${helper} projected`, fs.existsSync(projected));
  ok(`codex: ${helper} is byte-identical to source`,
    fs.readFileSync(projected, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', helper), 'utf8'));
  ok(`codex: ${helper} keeps its executable bit`, (fs.statSync(projected).mode & 0o111) !== 0);
}
ok('codex: the installed issue-body helper finds the secret guard',
  require(path.join(codexDir, 'skills', 'trailhead', 'templates', 'trailhead-issue-body.js')).loadGuard() !== null);

ok('codex: no commands dir', !fs.existsSync(path.join(codexDir, 'commands')));
ok('codex: no settings.json file', !fs.existsSync(path.join(codexDir, 'settings.json')));
// #46: per-verb discoverability now projects one Codex SKILL per verb
// (skills/trailhead-<verb>/), invocable as $trailhead-<verb>. The old
// ~/.codex/prompts/ shims never surfaced as slash commands on Codex.
// #46 per-verb discoverability skills. `work` collides with the work CLUSTER
// dir, so its discoverability is the cluster itself; use a non-colliding verb.
ok('codex: per-verb skills/trailhead-bug/SKILL.md exists', fs.existsSync(path.join(codexDir, 'skills', 'trailhead-bug', 'SKILL.md')));
ok('codex: trailhead-bug SKILL.md frontmatter is at byte 0', fs.readFileSync(path.join(codexDir, 'skills', 'trailhead-bug', 'SKILL.md'), 'utf8').startsWith('---\nname: trailhead-bug\n'));
// #208: /trailhead:panel is answered by the Claude Code mod only: no Codex skill for it.
ok('codex: no per-verb skill for the mod-only panel verb', !fs.existsSync(path.join(codexDir, 'skills', 'trailhead-panel')));
ok('codex: trailhead-bug skill delegates to $trailhead bug', fs.readFileSync(path.join(codexDir, 'skills', 'trailhead-bug', 'SKILL.md'), 'utf8').includes('$trailhead bug'));
// #190: audit verb projected per-verb on Codex, description from commands/audit.md.
const auditCmdSrc190 = fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'commands', 'audit.md'), 'utf8');
const codexAuditPath190 = path.join(codexDir, 'skills', 'trailhead-audit', 'SKILL.md');
const codexAuditSrc190 = fs.existsSync(codexAuditPath190) ? fs.readFileSync(codexAuditPath190, 'utf8') : '';
const auditDesc190 = (auditCmdSrc190.match(/^description: (.+)$/m) || [])[1] || '';
ok('codex: per-verb skills/trailhead-audit/SKILL.md exists', fs.existsSync(codexAuditPath190));
ok('codex: trailhead-audit SKILL.md frontmatter is at byte 0', codexAuditSrc190.startsWith('---\nname: trailhead-audit\n'));
ok('codex: trailhead-audit skill delegates to $trailhead audit', codexAuditSrc190.includes('$trailhead audit'));
ok('codex: trailhead-audit carries the description from commands/audit.md', auditDesc190.length > 0 && codexAuditSrc190.includes(auditDesc190.replace(/^"|"$/g, '')));
// #191: quoted frontmatter values in commands/*.md must not be double-quoted in the projection.
ok('codex: trailhead-audit description is quoted exactly once', /^description: "Audit /m.test(codexAuditSrc190) && !codexAuditSrc190.includes('\\"Audit'));
const codexAuditYamlPath191 = path.join(codexDir, 'skills', 'trailhead-audit', 'agents', 'openai.yaml');
const codexAuditYaml191 = fs.existsSync(codexAuditYamlPath191) ? fs.readFileSync(codexAuditYamlPath191, 'utf8') : '';
ok('codex: trailhead-audit openai.yaml short_description is not double-quoted', /short_description: "/.test(codexAuditYaml191) && !/short_description: "\\"/.test(codexAuditYaml191));
const doubleQuoted191 = fs.readdirSync(path.join(codexDir, 'skills'))
  .filter((d) => d.startsWith('trailhead-'))
  .map((d) => path.join(codexDir, 'skills', d, 'SKILL.md'))
  .filter((p) => fs.existsSync(p) && /^description: "\\"/m.test(fs.readFileSync(p, 'utf8')));
ok('codex: no per-verb SKILL.md has a double-quoted description', doubleQuoted191.length === 0);
ok('codex: per-verb skill is explicit-only', fs.readFileSync(path.join(codexDir, 'skills', 'trailhead-bug', 'agents', 'openai.yaml'), 'utf8').includes('allow_implicit_invocation: false'));
// auto is a plain verb skill too: no trailhead-auto CLUSTER dir exists, so it
// projects a thin per-verb skill exactly like bug/quick/pause.
ok('codex: per-verb skills/trailhead-auto/SKILL.md exists', fs.existsSync(path.join(codexDir, 'skills', 'trailhead-auto', 'SKILL.md')));
ok('codex: trailhead-auto SKILL.md frontmatter is at byte 0', fs.readFileSync(path.join(codexDir, 'skills', 'trailhead-auto', 'SKILL.md'), 'utf8').startsWith('---\nname: trailhead-auto\n'));
ok('codex: trailhead-auto skill delegates to $trailhead auto', fs.readFileSync(path.join(codexDir, 'skills', 'trailhead-auto', 'SKILL.md'), 'utf8').includes('$trailhead auto'));
// The trailhead-work dir is the WORK CLUSTER skill (not a thin verb delegator).
ok('codex: trailhead-work is the cluster skill (frontmatter name at byte 0)', fs.readFileSync(path.join(codexDir, 'skills', 'trailhead-work', 'SKILL.md'), 'utf8').startsWith('---\nname: trailhead-work\n'));
ok('codex: trailhead-work cluster carries the adapter header', fs.readFileSync(path.join(codexDir, 'skills', 'trailhead-work', 'SKILL.md'), 'utf8').includes('<codex_skill_adapter>'));
ok('codex: NO thin trailhead-work verb-delegator (cluster occupies the name)', !fs.readFileSync(path.join(codexDir, 'skills', 'trailhead-work', 'SKILL.md'), 'utf8').includes('This is a thin discoverability entry'));
ok('codex: no ~/.codex/prompts shims left (old mechanism dropped)', !fs.existsSync(path.join(codexDir, 'prompts', 'trailhead.md')) && !fs.existsSync(path.join(codexDir, 'prompts', 'trailhead-work.md')));

// The split ships all sibling engine skills so the ../_shared/ relative refs resolve.
ok('codex: _shared/ projected', fs.existsSync(path.join(codexDir, 'skills', '_shared', 'substrate.md')));
for (const cl of ['trailhead-chart', 'trailhead-work', 'trailhead-view', 'trailhead-capture', 'trailhead-manage']) {
  ok(`codex: cluster ${cl} SKILL.md projected`, fs.existsSync(path.join(codexDir, 'skills', cl, 'SKILL.md')));
  ok(`codex: cluster ${cl} carries the adapter header`, fs.readFileSync(path.join(codexDir, 'skills', cl, 'SKILL.md'), 'utf8').includes('<codex_skill_adapter>'));
  ok(`codex: cluster ${cl} frontmatter precedes the adapter header`, (() => { const c = fs.readFileSync(path.join(codexDir, 'skills', cl, 'SKILL.md'), 'utf8'); return c.startsWith('---\n') && c.indexOf('name:') < c.indexOf('<codex_skill_adapter>'); })());
  ok(`codex: cluster ${cl} agents/openai.yaml explicit-only`, fs.readFileSync(path.join(codexDir, 'skills', cl, 'agents', 'openai.yaml'), 'utf8').includes('allow_implicit_invocation: false'));
}
// A cluster's ../_shared/ reference target actually resolves as a sibling.
ok('codex: trailhead-work/../_shared/substrate.md resolves', fs.existsSync(path.join(codexDir, 'skills', 'trailhead-work', '..', '_shared', 'substrate.md')));

// --- #139: single-sourced "Load first, in order" shared section --------------
ok('codex: _shared/load-first.md projected', fs.existsSync(path.join(codexDir, 'skills', '_shared', 'load-first.md')));
for (const cl of ['trailhead', 'trailhead-chart', 'trailhead-work', 'trailhead-view', 'trailhead-capture', 'trailhead-manage']) {
  ok(`codex: ${cl}/../_shared/load-first.md resolves as a sibling`, fs.existsSync(path.join(codexDir, 'skills', cl, '..', '_shared', 'load-first.md')));
  // #330: the capture cluster loads the compact capture-core.md instead.
  const want = cl === 'trailhead-capture' ? '../_shared/capture-core.md' : '../_shared/load-first.md';
  ok(`codex: ${cl} SKILL.md references ${want}`, fs.readFileSync(path.join(codexDir, 'skills', cl, 'SKILL.md'), 'utf8').includes(want));
}
// Source-level anti-drift: the shared core-list signature line lives ONLY in
// _shared/load-first.md, never duplicated back into a cluster SKILL.md.
const sourceSkillsDir = path.join(__dirname, '..', 'plugins', 'trailhead', 'skills');
const loadFirstSignature = '`../_shared/principles.md`: refer by name';
const loadFirstSourcePath = path.join(sourceSkillsDir, '_shared', 'load-first.md');
ok('source: _shared/load-first.md carries the core-list signature line', readDoc(loadFirstSourcePath).includes(loadFirstSignature));
for (const cl of ['trailhead', 'trailhead-chart', 'trailhead-work', 'trailhead-view', 'trailhead-capture', 'trailhead-manage']) {
  ok(`source: ${cl}/SKILL.md does NOT duplicate the core-list signature line`, !readDoc(path.join(sourceSkillsDir, cl, 'SKILL.md')).includes(loadFirstSignature));
}

// --- #237: the shared core is loaded by ABSOLUTE path with the Read tool -----
const clusters237 = ['trailhead', 'trailhead-chart', 'trailhead-work', 'trailhead-view', 'trailhead-capture', 'trailhead-manage'];
const loadFirst237 = readDoc(loadFirstSourcePath);
for (const cl of clusters237) {
  const src = readDoc(path.join(sourceSkillsDir, cl, 'SKILL.md'));
  const start = src.indexOf('## Load first');
  const rest = src.slice(start + 3);
  const nextH = rest.search(/\n## /);
  const para = start < 0 ? '' : (nextH < 0 ? rest : rest.slice(0, nextH));
  ok(`#237: ${cl} Load first names the base directory`, /base directory/i.test(para));
  ok(`#237: ${cl} Load first requires an absolute path`, /absolute path/i.test(para));
  ok(`#237: ${cl} Load first requires the Read tool`, /Read tool/.test(para));
  ok(`#237: ${cl} Load first has no bare relative "read ../_shared/load-first.md"`, !/read `\.\.\/_shared\/load-first\.md`/i.test(para));
  ok(`#237: ${cl} SKILL.md has no shell read of a relative _shared/ path`, !/\b(cat|head|tail|sed\s+-n\s+\S+)\s+(\.\.\/)*_shared\//.test(src));
  ok(`#237: ${cl} SKILL.md has no cd-and-read compound`, !/\bcd\s+\S+\s*&&\s*(cat|head|tail|sed|grep)\b/.test(src));
}
ok('#237: load-first.md states the absolute-path rule with the Read tool', /absolute path/i.test(loadFirst237) && /Read tool/.test(loadFirst237));
ok('#237: load-first.md resolves <lib> and <templates> to absolute paths', loadFirst237.includes('`<lib>` (an absolute path') && loadFirst237.includes('`<templates>` (an absolute path)'));
ok('#237: load-first.md covers every other ../_shared/ or references/ path', loadFirst237.includes('references/') && /every other/i.test(loadFirst237));
ok('#237: load-first.md no longer says paths are relative to the cluster SKILL.md', !loadFirst237.includes('relative to the cluster `SKILL.md`') && !loadFirst237.includes('relative to the cluster SKILL.md that'));
ok('#237: load-first.md has no shell read of a relative _shared/ path', !/\b(cat|head|tail|sed\s+-n\s+\S+)\s+(\.\.\/)*_shared\//.test(loadFirst237) && !/\bcd\s+\S+\s*&&\s*(cat|head|tail|sed|grep)\b/.test(loadFirst237));

// --- #146: single-sourced ticket-language directive (anti-drift) -------------
// The standing ticket-language rule (write Issue prose + commit bodies in
// config.ticket.language, decoupled from the chat language) lives in ONE place,
// _shared/ticket-language.md; it is listed in the load contract's six-file core
// and REFERENCED (never restated) by the engine references. Mirrors the #139
// load-first invariant so the directive can't silently drift.
ok('codex: _shared/ticket-language.md projected', fs.existsSync(path.join(codexDir, 'skills', '_shared', 'ticket-language.md')));
for (const cl of ['trailhead', 'trailhead-chart', 'trailhead-work', 'trailhead-view', 'trailhead-capture', 'trailhead-manage']) {
  ok(`codex: ${cl}/../_shared/ticket-language.md resolves as a sibling`, fs.existsSync(path.join(codexDir, 'skills', cl, '..', '_shared', 'ticket-language.md')));
}
// #450: the working-order rule, its helper and the reorder route reach Codex with no
// projection change (_shared/ and templates/ are copied, SKILL.md converted).
ok('codex: _shared/map-order.md projected', fs.existsSync(path.join(codexDir, 'skills', '_shared', 'map-order.md')));
ok('codex: the map-order helper is byte-identical to its source',
  fs.readFileSync(path.join(codexDir, 'skills', 'trailhead', 'templates', 'trailhead-map-order.js'), 'utf8')
  === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-map-order.js'), 'utf8'));
for (const cl of ['trailhead', 'trailhead-view']) {
  const src = fs.readFileSync(path.join(codexDir, 'skills', cl, 'SKILL.md'), 'utf8');
  ok(`codex: ${cl} SKILL.md carries the reorder route`, /reorder a map's tickets/i.test(src) && src.includes('put #450 before #412'));
}
// The single source states the rule's substance: the canonical config key AND
// the decoupling clause (the heart of the rule), not merely a heading.
const ticketLangSourcePath = path.join(sourceSkillsDir, '_shared', 'ticket-language.md');
const ticketLangSource = readDoc(ticketLangSourcePath);
const ticketLangKey = '`config.ticket.language`';
const ticketLangDecoupling = '**independent of the language the agent converses in**';
ok('source: ticket-language.md states the rule (config.ticket.language + decoupling clause)',
  ticketLangSource.includes(ticketLangKey) && ticketLangSource.includes(ticketLangDecoupling));
// The load contract lists it in the six-file core (item 2), by path reference.
const loadFirstSource = readDoc(loadFirstSourcePath);
ok('source: load-first.md references ../_shared/ticket-language.md', loadFirstSource.includes('../_shared/ticket-language.md'));
// The engine references point AT the single source (path reference), not restate it.
const ticketLangAutoSource = readDoc(path.join(sourceSkillsDir, 'trailhead-work', 'references', 'auto.md'));
const ticketLangCaptureSource = readDoc(path.join(sourceSkillsDir, 'trailhead-capture', 'references', 'capture.md'));
ok('source: auto.md references ticket-language.md', ticketLangAutoSource.includes('ticket-language.md'));
// #330: capture.md points at the compact capture-core.md, which is drift-stamped against ticket-language.md.
ok('source: capture.md references capture-core.md for the ticket language', ticketLangCaptureSource.includes('ticket language rule in `capture-core.md`') && /<!-- core: ticket-language\.md \|/.test(readDoc(path.join(sourceSkillsDir, '_shared', 'capture-core.md'))));
// Source-level anti-drift: the substantive decoupling clause lives in EXACTLY
// one file across the whole skills tree, _shared/ticket-language.md. A global
// single-occurrence scan (not an enumerated per-file list) so any future doc
// that restates the verbatim directive is caught, including reachable
// shared-core references beyond the load contract and the two engine references
// (e.g. configuration-reference.md, choices.md). The legitimate paraphrases in
// configuration-reference.md/capture.md reword the rule and do not match this
// bolded verbatim clause, so they don't trip the scan.
const mdFilesUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const full = path.join(dir, e.name);
  return e.isDirectory() ? mdFilesUnder(full) : (e.name.endsWith('.md') ? [full] : []);
});
const ticketLangClauseFiles = mdFilesUnder(sourceSkillsDir).filter((f) => fs.readFileSync(f, 'utf8').includes(ticketLangDecoupling));
ok('source: ticket-language clause appears in exactly one skills-tree file', ticketLangClauseFiles.length === 1);
ok('source: that one file is _shared/ticket-language.md', ticketLangClauseFiles.length === 1 && path.basename(ticketLangClauseFiles[0]) === 'ticket-language.md');

// --- #147: chart's close anchors the next step to /trailhead:work -----------
// Source-level invariant: charting.md renders a codified next-step block at the
// chart/adopt close, led by /clear, anchored to /trailhead:work (the map-frontier
// verb) with /trailhead:quick only as the off-map alternative, single-sourced
// once in Mode 1 step 6 with Mode 1-bis reaching it via "As Mode 1, steps 4-6".
const chartingSource = readDoc(path.join(sourceSkillsDir, 'trailhead-chart', 'references', 'charting.md'));
ok('source: charting.md close carries a codified next-step block', /Next-step block \(the close of chart/.test(chartingSource));
// Structural: the rendered blockquote must LEAD with a standalone /clear bullet
// (guards the "never demote /clear to a trailing parenthetical" regression #147 exists for).
ok('source: charting.md next-step block leads with a standalone /clear bullet', /> \*\*Prossimo passo:\*\*\n> - `\/clear`/.test(chartingSource));
// Structural: /trailhead:work is the primary bullet, carrying the number (name in prose).
ok('source: charting.md next-step block makes /trailhead:work the primary move with the number', /`\/trailhead:work <numero>` per lavorare \*\*<nome/.test(chartingSource));
// Structural: /trailhead:quick is demoted to the last "in alternativa ... fuori mappa" bullet.
ok('source: charting.md next-step block demotes /trailhead:quick to the off-map alternative bullet', /> - in alternativa `\/trailhead:quick[^\n]*fuori mappa/.test(chartingSource));
ok('source: charting.md next-step block recommends one frontier ticket with its reason', chartingSource.includes('recommend one frontier ticket with its one-line reason'));
// Prossimo ticket consigliato: criterio unico in substrate.md, richiamato da handoff e work.
{
  const sharedDir = path.join(sourceSkillsDir, '_shared');
  const substrate = readDoc(path.join(sharedDir, 'substrate.md'));
  const handoff = readDoc(path.join(sharedDir, 'session-handoff.md'));
  const workSkill = readDoc(path.join(sourceSkillsDir, 'trailhead-work', 'SKILL.md'));
  ok('source: substrate.md defines the reasoned next-ticket ranking', substrate.includes('**Recommend the next ticket, reasoned.**'));
  ok('source: ranking orders continuity, unblock path, prerequisite, declared tie-break',
    /Continuity with what just closed[\s\S]*Unblock path[\s\S]*Logical prerequisite[\s\S]*No signal[\s\S]*lowest-numbered/.test(substrate));
  ok('source: ranking reads the last closed ticket from the tracker, not session memory', /never from session memory[\s\S]{0,120}survives a `\/clear`/.test(substrate));
  ok('source: ranking never uses the query order', substrate.includes('**never** the first the query returned'));
  ok('source: no surface still forbids recommending a single ticket', !/carries no priority|don't crown one/.test(substrate + handoff + workSkill));
  ok('source: handoff always recommends one ticket with its reason', handoff.includes('**Always recommend one ticket, with its reason in one line**'));
  ok('source: bare work takes the recommended ticket, not the first returned', workSkill.includes('Bare `work` takes the **recommended** ticket'));
}
ok('source: charting.md next-step block frames quick as the off-map alternative', chartingSource.includes('only as the off-map alternative'));
ok('source: charting.md single-sources the block via the "As Mode 1, steps 4-6" reference', /As Mode 1, steps 4[–-]6/.test(chartingSource));
const chartSkillSource = readDoc(path.join(sourceSkillsDir, 'trailhead-chart', 'SKILL.md'));
ok('source: trailhead-chart SKILL.md config-offer points at the next-step block', chartSkillSource.includes('next-step block') && chartSkillSource.includes('/trailhead:work'));

// --- #149: capture confirmation anchors the next step to /trailhead:work -----
// Source-level invariant, mirroring #147 for chart: capture.md's confirmation-line
// rule names /trailhead:work as the anchor (full engine, keeps the map record) and
// demotes /trailhead:quick to the off-map / no-split alternative, offered alongside,
// never in its place. Localized + ordered assertions (not broad substrings): the anchor
// clause precedes the quick-demotion clause within the Confirmation line. Targets the
// capture confirmation line specifically, NOT a blanket /trailhead:quick ban
// (session-handoff.md legitimately offers /trailhead:quick <n> for the next loose ticket).
const captureSource = readDoc(path.join(sourceSkillsDir, 'trailhead-capture', 'references', 'capture.md'));
ok('source: capture.md confirmation anchors the next step to /trailhead:work', /[Aa]nchor the next step to `\/trailhead:work <n>`, always/.test(captureSource));
ok('source: capture.md offers /trailhead:quick as the lighter alternative, after the work anchor',
  /[Aa]nchor the next step to `\/trailhead:work <n>`[\s\S]{0,400}`\/trailhead:quick <n>` is the \*\*lighter alternative\*\*/.test(captureSource));
ok('source: capture.md says quick is offered alongside work, never in its place', captureSource.includes('never in its place'));
ok('source: capture.md keeps /trailhead:work the anchor even for a whiteboard capture', /whiteboard[\s\S]{0,200}the anchor stays `\/trailhead:work <n>`/.test(captureSource));

// --- #246: `bug --of <ticket>` inherits the origin's destination ------------
// Source-level invariant: capture.md's `bug` bullet makes `--of` inherit the origin
// ticket's map (open) or the whiteboard without the which-map ask, checks the origin
// map's state before inheriting, falls back to the Map or whiteboard rule on a closed
// map / absent or contradictory labels, and names the inherited destination and the
// origin (each by name and number) in the confirmation line. The Map or whiteboard
// paragraph cross-references the exception (single source stays in the `bug` bullet).
const captureBugBullet = (captureSource.match(/^- \*\*`bug`\*\*.*$/m) || [''])[0];
const captureMapParagraph = (captureSource.match(/^\*\*Map or whiteboard:\*\*.*$/m) || [''])[0];
ok('source: capture.md `bug --of` inherits the origin destination instead of asking', /\*\*`--of` also inherits the origin's destination instead of asking/.test(captureBugBullet));
ok('source: capture.md `bug --of` lands on an OPEN origin map with no ask, and a closed one falls back',
  /\*\*open\*\* -> land on map `<n>`[\s\S]{0,120}no ask; \*\*closed\*\* -> fall back/.test(captureBugBullet));
ok('source: capture.md `bug --of` lands on the whiteboard for a whiteboard origin, no ask, with the dashboard refresh',
  /carries `trailhead:whiteboard`[\s\S]{0,80}land on the whiteboard, no ask \(dashboard refresh/.test(captureBugBullet));
ok('source: capture.md `bug --of` checks the origin map state (--json state) before inheriting', /gh issue view <n> --json state/.test(captureBugBullet));
ok('source: capture.md `bug --of` falls back to the Map or whiteboard rule on closed map, absent or contradictory labels',
  /[Ff]all back to the existing Map or whiteboard rule[\s\S]{0,600}closed[\s\S]{0,300}neither label[\s\S]{0,300}contradictory/.test(captureBugBullet));
ok('source: capture.md `bug --of` confirmation names the inherited destination and the origin, each by name and number',
  /[Cc]onfirmation line[\s\S]{0,300}inherited[\s\S]{0,200}by name and number[\s\S]{0,200}origin[\s\S]{0,100}by name and number/.test(captureBugBullet));
ok('source: capture.md Map or whiteboard paragraph cross-references the `bug --of` ask exception', /`bug --of`[\s\S]{0,200}skip/.test(captureMapParagraph));

// --- #179: `quick <n>` on a map ticket is never "off the map" ----------------
// Source-level invariant: `quick <n>` on an EXISTING ticket does not leave the
// map (it keeps its trailhead:map-<n> label and sub-issue edge, and dependent-
// unblocking still runs); "off the map" describes only `quick "<text>"`, which
// opens a NEW whiteboard ticket. capture.md, session-handoff.md, and
// trailhead-work/SKILL.md must no longer carry the old "that same work done
// off the map" phrasing, nor describe `quick <n>` itself as off the map.
const sessionHandoffSource = readDoc(path.join(sourceSkillsDir, '_shared', 'session-handoff.md'));
const workSkillSourceFor179 = readDoc(path.join(sourceSkillsDir, 'trailhead-work', 'SKILL.md'));
const offMapQuickN = /`?quick <n>`?[^.\n]{0,80}off the map/i;
// The explicit "never describe ... as off the map" clause legitimately puts
// `quick <n>` near "off the map" in the same sentence, so strip it before
// running the negative proximity check below.
const neverDescribeClause = /[Nn]ever describe `quick <n>`[^\n]*?off the map\.?/;
const sessionHandoffMinusClause = sessionHandoffSource.replace(neverDescribeClause, '');
ok('source: capture.md drops the old "that same work done off the map" phrasing', !captureSource.includes('that same work done off the map'));
ok('source: session-handoff.md drops the old "that same work done off the map" phrasing', !sessionHandoffSource.includes('that same work done off the map'));
ok('source: trailhead-work SKILL.md drops the old "that same work done off the map" phrasing', !workSkillSourceFor179.includes('that same work done off the map'));
ok('source: capture.md never describes quick <n> as off the map', !offMapQuickN.test(captureSource));
ok('source: session-handoff.md never describes quick <n> as off the map (outside the explicit never-clause)', !offMapQuickN.test(sessionHandoffMinusClause));
ok('source: trailhead-work SKILL.md never describes quick <n> as off the map', !offMapQuickN.test(workSkillSourceFor179));
ok('source: session-handoff.md explicitly says never to describe quick <n> on a map ticket as off the map',
  neverDescribeClause.test(sessionHandoffSource));
ok('source: capture.md says a map ticket stays on its map', /a map ticket stays on its map/.test(captureSource));
const ticketEnginesSourceFor179 = readDoc(path.join(sourceSkillsDir, 'trailhead-work', 'references', 'ticket-engines.md'));
ok('source: ticket-engines.md never labels quick generically as off-map', !/`quick`[^.\n]{0,40}off-map/.test(ticketEnginesSourceFor179));

// --- quick is the lighter path, never "just without splitting" --------------
// Source-level invariant: wherever a next-step suggestion characterizes quick,
// it names what quick is for (the lighter path: always size-triaged, offers to
// skip the heavy steps on a small change, no map book-keeping), with no-split
// as a side note. The old "only the no-split alternative" / "same work as
// work, without split" framing made agents tell users quick merely avoids
// splitting.
const dispatcherSourceForQuick = readDoc(path.join(sourceSkillsDir, 'trailhead', 'SKILL.md'));
ok('source: capture.md drops the "only the no-split alternative" framing', !/only\*\* the no-split alternative/.test(captureSource));
ok('source: session-handoff.md drops the "as the no-split alternative" framing', !sessionHandoffSource.includes('as the no-split alternative'));
ok('source: dispatcher SKILL.md drops the "as the no-split alternative" framing', !dispatcherSourceForQuick.includes('as the no-split alternative'));
ok('source: session-handoff.md example drops "lo stesso lavoro di `work`, senza split"', !sessionHandoffSource.includes('lo stesso lavoro di `work`, senza split'));
ok('source: capture.md says quick offers to skip the heavy steps on a small change', /quick <n>`[\s\S]{0,400}skip the heavy steps/.test(captureSource));
ok('source: capture.md forbids describing quick as merely avoiding a split', /never as merely "without splitting"/.test(captureSource));
ok('source: session-handoff.md forbids describing quick as merely avoiding a split', /never as merely "without splitting"/.test(sessionHandoffSource));
ok('source: session-handoff.md example renders quick as the lighter path', /> - oppure `\/trailhead:quick[^\n]*percorso leggero/.test(sessionHandoffSource));

// --- #181: scope code review and verify to the ticket's own commits ---------
// Source-level invariant: Code review and Goal-backward verification scope to
// the commits carrying this ticket's `Refs: #<n>` trailer (the "Ticket diff"
// rule), never a `<base>...HEAD` range, which under `git: main` sweeps in
// other tickets' interleaved commits. code-review.md is canonical; verify.md
// restates the same pinned command inline. Also a behavioral pin: run the
// extracted command against a scratch repo with decoys, an interleaved
// foreign commit, and a conflicting trunk-sync merge.
const codeReviewSourcePath181 = path.join(sourceSkillsDir, '_shared', 'techniques', 'code-review.md');
const codeReviewSource181 = readDoc(codeReviewSourcePath181);
const verifySourcePath181 = path.join(sourceSkillsDir, '_shared', 'techniques', 'verify.md');
const verifySource181 = readDoc(verifySourcePath181);
const techniquesSourcePath181 = path.join(sourceSkillsDir, '_shared', 'techniques.md');
const techniquesSource181 = readDoc(techniquesSourcePath181);
const ticketEnginesSource181 = readDoc(path.join(sourceSkillsDir, 'trailhead-work', 'references', 'ticket-engines.md'));

ok("code-review.md states the Ticket diff heading sentence",
  codeReviewSource181.includes("**Ticket diff: review the ticket's own commits, never a range.**"));
ok('code-review.md contains the exact per-commit read form',
  codeReviewSource181.includes('git -C <repo> show --no-show-signature --remerge-diff <sha>'));
ok('code-review.md does NOT contain the old range-scoped diff', !codeReviewSource181.includes('git diff <base>...HEAD'));
ok('code-review.md does NOT contain the old "pin a fixed point" phrasing', !codeReviewSource181.includes('pin a fixed point'));
ok('code-review.md states an empty set is an error', /\*\*An empty set is an error\*\*/.test(codeReviewSource181));
ok('code-review.md says the set is recomputed every round and every verify run',
  codeReviewSource181.includes('Recompute the set on every review round and every verify run'));
ok('code-review.md says the set is never collapsed into one span',
  codeReviewSource181.includes('Never collapse the set into one'));
ok('code-review.md mentions git: pr', codeReviewSource181.includes('git: pr'));
ok('code-review.md mentions trailhead/t<n>', codeReviewSource181.includes('trailhead/t<n>'));

const ticketDiffLogCmdRegex = /git -C <repo> log [^\n`]*HEAD/;
const codeReviewCmdMatch181 = codeReviewSource181.match(ticketDiffLogCmdRegex);
ok('code-review.md contains the pinned Ticket diff log command', !!codeReviewCmdMatch181);
const codeReviewLogCmd181 = codeReviewCmdMatch181 ? codeReviewCmdMatch181[0] : '';

ok('verify.md contains the same per-commit read form as code-review.md',
  verifySource181.includes('git -C <repo> show --no-show-signature --remerge-diff <sha>'));
ok('verify.md references the Ticket diff', verifySource181.includes('**Ticket diff**'));
ok('verify.md references code-review.md as canonical', verifySource181.includes('code-review.md'));
ok('verify.md does NOT contain the old range-scoped diff', !verifySource181.includes('git diff <base>...HEAD'));

const verifyCmdMatch181 = verifySource181.match(ticketDiffLogCmdRegex);
ok('verify.md contains the pinned Ticket diff log command', !!verifyCmdMatch181);
const verifyLogCmd181 = verifyCmdMatch181 ? verifyCmdMatch181[0] : '';
ok('code-review.md and verify.md state the exact same log command',
  codeReviewLogCmd181 !== '' && codeReviewLogCmd181 === verifyLogCmd181);

const verifyStepLines181 = ticketEnginesSource181.split('\n').filter((l) => l.trim().startsWith('4. **Verify**'));
ok('ticket-engines.md has exactly two Verify (step 4) lines', verifyStepLines181.length === 2);
ok('both Verify step lines reference the Ticket diff', verifyStepLines181.every((l) => l.includes('**Ticket diff**')));
ok('ticket-engines.md does NOT contain the old range-scoped diff', !ticketEnginesSource181.includes('git diff <base>...HEAD'));

ok("techniques.md index row updates Code review to the ticket's own commits",
  techniquesSource181.includes("review the ticket's own commits (its `Refs: #<n>` set) on 5 axes"));

for (const [label, src] of [
  ['code-review.md', codeReviewSource181],
  ['verify.md', verifySource181],
  ['ticket-engines.md', ticketEnginesSource181],
  ['techniques.md', techniquesSource181],
]) {
  ok(`${label} has no em-dash`, !src.includes('\u2014'));
}

// --- #181 behavioral pin: build a scratch repo and run the extracted command -
function gitEnv181(extra = {}) {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Trailhead Test',
    GIT_AUTHOR_EMAIL: 'trailhead-test@example.com',
    GIT_COMMITTER_NAME: 'Trailhead Test',
    GIT_COMMITTER_EMAIL: 'trailhead-test@example.com',
    LC_ALL: 'C',
    ...extra,
  };
}
function git181(dir, args, extraEnv = {}) {
  return execFileSync('git', ['-C', dir, ...args], { env: gitEnv181(extraEnv), stdio: ['ignore', 'pipe', 'pipe'] }).toString();
}
function commit181(dir, message, dateStr) {
  git181(dir, ['add', '-A']);
  git181(dir, ['commit', '-m', message], { GIT_AUTHOR_DATE: dateStr, GIT_COMMITTER_DATE: dateStr });
  return git181(dir, ['rev-parse', 'HEAD']).trim();
}

const t181Repo = mktmp();
git181(t181Repo, ['init', '-b', 'main']);
const fFile181 = path.join(t181Repo, 'f.txt');
const D181 = (n) => `2026-01-01T00:00:${String(n).padStart(2, '0')}Z`;

fs.writeFileSync(fFile181, 'a\n');
const shaA181 = commit181(t181Repo, 'feat: a\n\nRefs: #18', D181(1));

fs.writeFileSync(path.join(t181Repo, 'decoy-b.txt'), 'b\n');
commit181(t181Repo, 'feat: b\n\nRefs: #181', D181(2));

fs.writeFileSync(path.join(t181Repo, 'decoy-c.txt'), 'c\n');
commit181(t181Repo, 'feat: c\n\nRefs: #1800', D181(3));

fs.writeFileSync(path.join(t181Repo, 'decoy-d.txt'), 'd\n');
commit181(t181Repo, 'feat: d\n\nmentions Refs: #18 inline\nRefs: #99', D181(4));

fs.writeFileSync(fFile181, 'foreign\n');
commit181(t181Repo, 'feat: foreign\n\nRefs: #99', D181(5));

git181(t181Repo, ['checkout', '-b', 'side']);
fs.writeFileSync(fFile181, 'side-edit\n');
fs.writeFileSync(path.join(t181Repo, 'foreign.txt'), 'foreign-file\n');
commit181(t181Repo, 'chore: side edit', D181(6));

git181(t181Repo, ['checkout', 'main']);
fs.writeFileSync(fFile181, 'main-edit\n');
const shaF181 = commit181(t181Repo, 'fix: e\n\nRefs: #18', D181(7));

let mergeConflicted181 = false;
try {
  git181(t181Repo, ['merge', 'side', '--no-commit', '--no-ff']);
} catch {
  mergeConflicted181 = true;
}
ok('#181 scratch repo: the trunk-sync merge actually conflicts on f.txt', mergeConflicted181);
fs.writeFileSync(fFile181, 'RESOLVED\n');
git181(t181Repo, ['add', 'f.txt', 'foreign.txt']);
const shaMerge181 = commit181(t181Repo, 'merge: sync\n\nRefs: #18', D181(8));

ok('#181 scratch repo: merge sha differs from the fix sha', shaMerge181 !== shaF181);

function runShellGit181(cmd, extraEnv = {}) {
  return execFileSync('sh', ['-c', cmd], { env: gitEnv181(extraEnv), stdio: ['ignore', 'pipe', 'pipe'] }).toString();
}

const substituted181 = (cmd, n) => cmd.replace(/<repo>/g, JSON.stringify(t181Repo)).replace(/<n>/g, String(n));

const fixedPatternTypeEnv181 = {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'grep.patternType',
  GIT_CONFIG_VALUE_0: 'fixed',
};

const out18_181 = runShellGit181(substituted181(codeReviewLogCmd181, 18), fixedPatternTypeEnv181);
const lines18_181 = out18_181.split('\n').filter((l) => l.length > 0);
ok('#181 log command returns exactly [a, f, merge] oldest-first for #18, even under grep.patternType=fixed',
  lines18_181.length === 3 && lines18_181[0] === shaA181 && lines18_181[1] === shaF181 && lines18_181[2] === shaMerge181);

const out7_181 = runShellGit181(substituted181(codeReviewLogCmd181, 7), fixedPatternTypeEnv181);
ok('#181 log command returns empty output for a ticket with no commits', out7_181.trim() === '');

const remergeCmd181 = 'git -C <repo> show --no-show-signature --remerge-diff <sha>'
  .replace('<repo>', JSON.stringify(t181Repo))
  .replace('<sha>', shaMerge181);
const remergeOut181 = runShellGit181(remergeCmd181);
ok('#181 --remerge-diff on the merge shows the resolution hunk', remergeOut181.includes('RESOLVED'));
ok('#181 --remerge-diff on the merge does NOT show the foreign file the merge pulled in cleanly',
  !remergeOut181.includes('foreign.txt'));

// --- #151: eager edge drop at close (superseded / out-of-scope only) ---------
// Source-level invariant: closing a ticket as trailhead:superseded or
// trailhead:out-of-scope drops its native sub-issue edge at close (reusing the
// 404-tolerant DELETE from #150), while a genuinely-resolved close leaves the
// edge in place (it feeds GitHub's native progress bar; /trailhead:prune is its
// only shedder). Asserts the canonical rule, every operative close site, and a
// NEGATIVE invariant on the resolved-close path.
const substrateCommandsSource = readDoc(path.join(sourceSkillsDir, '_shared', 'substrate-commands.md'));
ok('source: substrate-commands.md documents the eager edge drop at close (superseded / out-of-scope only)',
  /[Ee]ager edge drop at close \(superseded \/ out-of-scope only\)/.test(substrateCommandsSource));
ok('source: substrate-commands.md fixes the label -> DELETE -> close ordering for the eager drop',
  /apply the state label first, then DELETE the edge, then `gh issue close`/.test(substrateCommandsSource));
ok('source: substrate-commands.md eager drop excludes resolved closes (progress bar / prune)',
  // Proximity-scoped so each conjunct is load-bearing on the NEW paragraph's own
  // text, not on the pre-existing "progress bar" mentions elsewhere in the file.
  /Only these two closes shed eagerly[\s\S]{0,300}progress bar/.test(substrateCommandsSource) &&
  /Resolved edges stay[\s\S]{0,160}`\/trailhead:prune`'s job/.test(substrateCommandsSource));

const substrateSource = readDoc(path.join(sourceSkillsDir, '_shared', 'substrate.md'));
ok('source: substrate.md out-of-scope label notes the edge is dropped at close',
  /`trailhead:out-of-scope`[\s\S]{0,260}native sub-issue edge is dropped at close/.test(substrateSource));
ok('source: substrate.md superseded label notes the edge is dropped at close',
  /`trailhead:superseded`[\s\S]{0,260}native sub-issue edge is dropped at close/.test(substrateSource));

const teamworkSource = readDoc(path.join(sourceSkillsDir, '_shared', 'teamwork.md'));
ok('source: teamwork.md supersede close drops the native sub-issue edge',
  /Supersede the original[\s\S]{0,400}drop its native sub-issue edge from the map/.test(teamworkSource));

const workSkillSource = readDoc(path.join(sourceSkillsDir, 'trailhead-work', 'SKILL.md'));
ok('source: trailhead-work SKILL.md out-of-scope close drops the native sub-issue edge',
  /out of scope\*\* \(label, then \*\*drop its native sub-issue edge\*\*/.test(workSkillSource));

// The text of a structural unit of a source, from its anchor: a missing anchor fails loudly.
const unitFrom = (source, anchor, endPattern) => {
  const start = source.indexOf(anchor);
  if (start === -1) throw new Error(`anchor not found in source: ${anchor}`);
  const rest = source.slice(start);
  const end = rest.slice(anchor.length).search(endPattern);
  return end === -1 ? rest : rest.slice(0, anchor.length + end);
};
// work step 1: its paragraph, up to the next numbered step or blank line.
const workStep1 = unitFrom(workSkillSource, '1. Load the **map**', /\n(?:\d+\. |\s*\n)/);
// quick's isolation bullet: up to the end of its line.
const quickIsolationBullet = unitFrom(workSkillSource, '- **Same isolation setup as `work`.**', /\n/);
// The rule is stated once, in multi-map.md; the work places point to it.
const multiMapSource = readDoc(path.join(sourceSkillsDir, '_shared', 'multi-map.md'));
const namedTicketMapSentence = /a named ticket that carries a `trailhead:map-<n>` label makes that map the active map \(write `\.trailhead\/active-map`\); a whiteboard ticket leaves the active map alone/i;
const namedTicketMapPointer = /named ticket's map becomes the active map[\s\S]*whiteboard ticket leaves it alone[\s\S]*multi-map\.md/i;
ok('source: multi-map.md Active map paragraph states the named-ticket rule',
  namedTicketMapSentence.test(unitFrom(multiMapSource, '**Active map.**', /\n/)));
ok('source: trailhead-work SKILL.md work step 1 points to the named-ticket active-map rule',
  /its map becomes the active map, a whiteboard ticket leaves it alone[\s\S]*multi-map\.md/i.test(workStep1));
ok('source: trailhead-work SKILL.md quick isolation bullet points to the named-ticket active-map rule',
  namedTicketMapPointer.test(quickIsolationBullet));

// --- #234: the ticket-start scope confirm is a host menu, not free text ------
const workStep3 = unitFrom(workSkillSource, '3. **Brief the ticket and confirm scope', /\n(?:\d+\. |\s*\n)/);
const quickBriefBullet = unitFrom(workSkillSource, '- **Briefs and confirms scope first', /\n/);
const choicesScopeSource = readDoc(path.join(sourceSkillsDir, "_shared", "choices.md"));
ok('source: work step 3 poses the scope confirm as an AskUserQuestion menu, Proceed (Recommended) first, Change something second',
  /`AskUserQuestion`[\s\S]{0,300}\*\*Proceed\*\* \(Recommended\)[\s\S]{0,200}\*\*Change something\*\*/.test(workStep3));
ok('source: work step 3 offers the delegate option on the scope confirm',
  /\*\*delegate\*\*[\s\S]{0,200}choices\.md/i.test(workStep3));
ok('source: work step 3 divergent change is a menu (as-is vs separate ticket) without delegate',
  /diverges[\s\S]{0,500}`AskUserQuestion`[\s\S]{0,300}without the delegate option/.test(workStep3));
ok('source: work step 3 has a plain-text numbered list fallback for hosts without a question tool (Codex)',
  /no structured question tool[\s\S]{0,120}plain-text numbered list/.test(workStep3));
ok('source: work step 3 keeps the auto sentence (proceeds without stopping to brief)',
  /`auto` proceeds \(takes the delegate option\) without stopping to brief/.test(workStep3));
ok('source: work step 3 no longer asks the change question as free text',
  !/ask whether they want to change anything/.test(workStep3));
ok('source: quick brief bullet poses the same menu and keeps a one-line note for quick "<text>"',
  /`AskUserQuestion`/.test(quickBriefBullet) && /\*\*Proceed\*\* \(Recommended\)/.test(quickBriefBullet) &&
  /one-line note/.test(quickBriefBullet) && !/one-line confirmation/.test(quickBriefBullet));
ok('source: choices.md call-site table has the ticket-start scope confirm row (delegate yes, defer no)',
  /\| Ticket-start scope confirm \(`work`\/`quick` brief\) \| Yes[^|]*\| No[^|]*\|/.test(choicesScopeSource));
ok('source: choices.md call-site table has the divergent-change row (delegate no, defer no)',
  /\| Divergent change at the brief \(as-is vs separate ticket\) \| No[^|]*\| No[^|]*\|/.test(choicesScopeSource));

const inboxSource = readDoc(path.join(sourceSkillsDir, 'trailhead-chart', 'references', 'inbox.md'));
ok('source: inbox.md out-of-scope close drops the native sub-issue edge',
  /`trailhead:out-of-scope`, \*\*drop its native sub-issue edge\*\*/.test(inboxSource));
ok('source: inbox.md dropped-fog close drops any native sub-issue edge',
  /drop any native sub-issue edge to reclaim a slot/.test(inboxSource));

// NEGATIVE invariant: the resolved-close paths (build/bug Resolve) must NOT
// carry an eager edge-drop instruction; resolved edges stay for the progress bar.
// A Resolve step is a first line plus its gate sub-bullets (#459): read it back as one line.
const joinResolve = (src) => src.replace(/^5\. \*\*Resolve\*\*.*(?:\n +- .*)*/gm, (step) => step.replace(/\n +- /g, ' '));
const ticketEnginesSource = joinResolve(readDoc(path.join(sourceSkillsDir, 'trailhead-work', 'references', 'ticket-engines.md')));
ok('source: ticket-engines.md resolved-close path does NOT drop the native sub-issue edge',
  !/drop (its|any) native sub-issue edge/.test(ticketEnginesSource));

// --- #178: drive-mode ask (AI-driven vs human-driven) at every UAT start -----
// Single-sourced in techniques/acceptance-testing.md as the "Drive mode" bullet;
// every other call-site (ticket-engines.md, auto.md, choices.md) references it
// by name ("drive-mode ask") rather than restating its clauses. Extract the
// bullet's own span (its marker line through the end of its indented `  - `
// sub-bullets) and pin each clause inside that span, mirroring the #139/#146
// source-level anti-drift style.
function extractBulletSpan(source, markerLine) {
  const lines = source.split('\n');
  const startIdx = lines.findIndex((l) => l.includes(markerLine));
  if (startIdx === -1) return '';
  let endIdx = startIdx + 1;
  while (endIdx < lines.length && lines[endIdx].startsWith('  - ')) endIdx++;
  return lines.slice(startIdx, endIdx).join('\n');
}
const driveModeMarker = '- **Drive mode: ask who drives the UAT.**';
const acceptanceTestingSourcePath = path.join(sourceSkillsDir, '_shared', 'techniques', 'acceptance-testing.md');
const acceptanceTestingSource = readDoc(acceptanceTestingSourcePath);
const driveModeSpan = extractBulletSpan(acceptanceTestingSource, driveModeMarker);
ok('source: acceptance-testing.md carries the Drive-mode bullet', driveModeSpan.length > 0);
for (const phrase of [
  '**before any step runs**',
  '**wait for an explicit answer**',
  '**silence or an ambiguous reply re-asks**',
  '**One-path skip**',
  '**states the reason in one line**',
  'VERIFY',
  'only for the steps it cannot perform',
  'runs unchanged',
  '**in both modes**',
  'acceptance.browser: off',
  'without the confirm gate',
]) {
  ok(`source: acceptance-testing.md Drive-mode span pins "${phrase}"`, driveModeSpan.includes(phrase));
}
// The three start paths.
ok('source: Drive-mode span names build/bug Verify as a start path', driveModeSpan.includes('Verify'));
ok("source: Drive-mode span names the Pending-UAT guard's option (a) as a start path", driveModeSpan.includes('Pending-UAT guard'));
ok('source: Drive-mode span names a UAT follow-up (UAT of:) as a start path', driveModeSpan.includes('UAT of:'));
// The three performability classes.
ok('source: Drive-mode span names the physical-device/hardware performability class', driveModeSpan.includes('a physical device or hardware'));
ok('source: Drive-mode span names the credentials/accounts performability class', driveModeSpan.includes('credentials or accounts it does not hold'));
ok('source: Drive-mode span names the human sensory-judgement performability class', driveModeSpan.includes('a human sensory judgement'));

// The "Pending UAT must stay tracked" bullet references the ask for BOTH (a)
// run-now and (b) the follow-up (grouped: two mentions in the same bullet).
const pendingUatBulletMarker = '**Pending UAT must stay tracked: a closed ticket is not tracking.**';
const pendingUatLine = acceptanceTestingSource.split('\n').find((l) => l.includes(pendingUatBulletMarker)) || '';
ok('source: Pending-UAT bullet exists', pendingUatLine.length > 0);
ok('source: Pending-UAT bullet references the drive-mode ask for both (a) and the follow-up',
  (pendingUatLine.match(/drive-mode ask/g) || []).length >= 2);

// Single-source anti-drift: the bullet's own signature phrase appears in
// exactly one file across the whole skills tree (mirrors #146).
const driveModeSignature = 'ask who drives the UAT';
const driveModeSignatureFiles = mdFilesUnder(sourceSkillsDir).filter((f) => fs.readFileSync(f, 'utf8').includes(driveModeSignature));
ok('source: "ask who drives the UAT" signature appears in exactly one skills-tree file', driveModeSignatureFiles.length === 1);
ok('source: that one file is techniques/acceptance-testing.md', driveModeSignatureFiles.length === 1 && driveModeSignatureFiles[0] === acceptanceTestingSourcePath);

// The Codex install projects acceptance-testing.md with the Drive-mode bullet.
ok('codex: skills/_shared/techniques/acceptance-testing.md is projected with the Drive-mode bullet',
  fs.readFileSync(path.join(codexDir, 'skills', '_shared', 'techniques', 'acceptance-testing.md'), 'utf8').includes(driveModeMarker));

// --- #178 (2/4): route UAT follow-ups by pointer, engines through the ask ----
// A new type-independent section, keyed on the `UAT of:` pointer rather than
// the ticket's type label, must sit before the first per-type `## `decision``
// heading (work/quick/auto all dispatch through this file).
function extractSection(source, headingMarker) {
  const start = source.indexOf(headingMarker);
  if (start === -1) return '';
  const rest = source.slice(start + headingMarker.length);
  const nextHeadingIdx = rest.search(/\n## /);
  return headingMarker + (nextHeadingIdx === -1 ? rest : rest.slice(0, nextHeadingIdx));
}
const uatFollowupHeadingMarker = '## UAT follow-ups (any type)';
const decisionHeadingMarker = '## `decision`';
ok('source: ticket-engines.md has the "UAT follow-ups (any type)" section', ticketEnginesSource.includes(uatFollowupHeadingMarker));
ok('source: the UAT follow-ups section precedes the first `decision` heading',
  ticketEnginesSource.indexOf(uatFollowupHeadingMarker) !== -1 &&
  ticketEnginesSource.indexOf(uatFollowupHeadingMarker) < ticketEnginesSource.indexOf(decisionHeadingMarker));
const uatFollowupSection = extractSection(ticketEnginesSource, uatFollowupHeadingMarker);
for (const phrase of ['UAT of:', 'whatever its type label', 'trailhead:seed', '`VERIFY` comment on the follow-up', 'acceptance-testing.md']) {
  ok(`source: the UAT follow-ups section contains "${phrase}"`, uatFollowupSection.includes(phrase));
}

// Both the build and bug engines' Verify step, and both Resolve steps'
// Pending-UAT guard, must route through the drive-mode ask by name (the
// single source stays acceptance-testing.md; these reference it).
const verifyStepLines = ticketEnginesSource.split('\n').filter((l) => l.trim().startsWith('4. **Verify**'));
ok('source: ticket-engines.md carries both the build and bug Verify step lines', verifyStepLines.length === 2);
ok('source: both Verify step lines reference the drive-mode ask', verifyStepLines.length === 2 && verifyStepLines.every((l) => l.includes('drive-mode ask')));

const pendingUatGuardLines = ticketEnginesSource.split('\n').filter((l) => l.includes('Pending-UAT guard (before the close)'));
ok('source: ticket-engines.md carries both build and bug Pending-UAT guard lines', pendingUatGuardLines.length === 2);
ok('source: both Pending-UAT guard lines reference the drive-mode ask', pendingUatGuardLines.length === 2 && pendingUatGuardLines.every((l) => l.includes('drive-mode ask')));

// auto.md mentions the ask, AND (plan-review addition) a single localized span
// states its outcomes TOGETHER: takes it without the confirm gate, picks
// AI-driven when any step is agent-performable, never fakes a human-only step,
// and routes the human-only steps to a follow-up opened before the parent closes (#281).
const autoSourcePath = path.join(sourceSkillsDir, 'trailhead-work', 'references', 'auto.md');
const autoSource = readDoc(autoSourcePath);
ok('source: auto.md mentions the drive-mode ask', autoSource.includes('drive-mode ask'));
ok('source: auto.md states the drive-mode-ask outcomes together (grouped, not scattered)',
  /drive-mode ask[\s\S]{0,120}without the confirm gate[\s\S]{0,300}AI-driven[\s\S]{0,200}agent-performable[\s\S]{0,300}never fakes[\s\S]{0,1500}follow-up/.test(autoSource));

// choices.md carries the call-site row for the drive-mode ask.
const choicesSourcePath = path.join(sourceSkillsDir, '_shared', 'choices.md');
const choicesSource = readDoc(choicesSourcePath);
ok('source: choices.md call-site table carries the drive-mode ask row', /\|[^\n]*[Dd]rive-mode ask[^\n]*\|/.test(choicesSource));
// Formato della scelta: fino a 4 opzioni reali -> menu; oltre -> lista a lettere in prosa.
ok('source: choices.md routes a choice of up to 4 real options to the AskUserQuestion menu',
  /\*\*Which format\.\*\*[\s\S]{0,400}up to 4 real options[\s\S]{0,200}`AskUserQuestion` menu/.test(choicesSource));
ok('source: choices.md routes a choice of more than 4 real options to a lettered prose list',
  /\*\*Which format\.\*\*[\s\S]{0,800}more than 4 real options[\s\S]{0,200}lettered list/.test(choicesSource));

// --- #178 (3/4): acceptance.browser off keeps AI-driven UAT via commands ----
const configReferencePath = path.join(sourceSkillsDir, '_shared', 'configuration-reference.md');
const configReferenceSource = readDoc(configReferencePath);
ok('source: configuration-reference.md acceptance.browser explanation clarifies off still runs AI-driven checks via commands',
  /\*\*acceptance\.browser\.\*\*[\s\S]{0,1000}`off`[\s\S]{0,300}AI-driven[\s\S]{0,300}commands/.test(configReferenceSource));
ok('source: configuration-reference.md guided-setup menu no longer labels the off option "Guided UAT only"',
  !configReferenceSource.includes('Guided UAT only'));
ok('source: configuration-reference.md guided-setup menu relabels the off option "No browser"',
  /Acceptance testing[\s\S]{0,200}No browser/.test(configReferenceSource));

// --- #178 (4/4): mirror the UAT drive-mode ask in READMEs and /docs ---------
const ticketTypesSource = fs.readFileSync(path.join(repoRoot, 'site', 'src', 'content', 'docs', 'docs', 'ticket-types.md'), 'utf8');
const workflowSource = fs.readFileSync(path.join(repoRoot, 'site', 'src', 'content', 'docs', 'docs', 'workflow.md'), 'utf8');
const configurationMdxSource = fs.readFileSync(path.join(repoRoot, 'site', 'src', 'content', 'docs', 'docs', 'configuration.mdx'), 'utf8');

ok('site ticket-types.md build row frames acceptance testing as asking who drives', /`build`[\s\S]{0,400}who drives/.test(ticketTypesSource));
ok('site workflow.md worked example frames the login-flow acceptance as AI-driven', /asked who drives[\s\S]{0,100}AI-driven/.test(workflowSource));
ok('site configuration.mdx acceptance.browser row says off still runs AI-driven checks', /`acceptance\.browser`[\s\S]{0,400}AI-driven/.test(configurationMdxSource));

// --- #178 fix: keep the drive-mode ask ahead of URL resolution --------------
// Code review found the acceptance.browser clause made the drive-mode ask
// CONDITIONAL on URL resolution ("fall back to the drive-mode ask ... only
// when none can be determined"), contradicting the single source
// (acceptance-testing.md: the ask fires before any step runs, always) and
// conflating it with the URL-not-found fallback (ask for the URL, or guided
// UAT). The clause must instead state the ask always comes first and never
// gate it on URL detection.
ok('source: configuration-reference.md acceptance.browser clause does NOT make the drive-mode ask conditional on URL resolution',
  !configReferenceSource.includes('fall back to the drive-mode ask'));
ok('source: configuration-reference.md acceptance.browser clause states the drive-mode ask always comes first',
  /\*\*acceptance\.browser\.\*\*[\s\S]{0,200}drive-mode ask[\s\S]{0,120}always comes first/.test(configReferenceSource));

// Human-only UAT steps are no longer a set-aside reason (#281): the run-end summary
// lists the UAT follow-ups opened this run instead.
const runEndSummarySection = extractSection(autoSource, '## Run-end summary');
ok('source: auto.md Run-end summary section exists', runEndSummarySection.length > 0);
ok('source: auto.md Run-end summary "what remains" lists the UAT follow-ups opened this run',
  /what remains[\s\S]{0,900}UAT follow-ups opened this run/.test(runEndSummarySection));

// --- #254: skip option at the drive-mode ask (a waiver, not a deferral) -----
// The waiver's operational contract is single-sourced in the Drive-mode bullet
// (acceptance-testing.md); the other call-sites carry only the routing /
// closure consequence and name the bullet.
const driveModeMarkerLine = driveModeSpan.split('\n')[0] || '';
ok('source: Drive-mode marker line names the skip option alongside AI-driven / human-driven',
  driveModeMarkerLine.includes('AI-driven') && driveModeMarkerLine.includes('human-driven') && driveModeMarkerLine.includes('skip (waive acceptance)'));
const skipSubBullet = driveModeSpan.split('\n').find((l) => l.startsWith('  - **Skip (waive acceptance).**')) || '';
ok('source: Drive-mode span carries the "Skip (waive acceptance)" sub-bullet', skipSubBullet.length > 0);
for (const phrase of [
  'waived by the user (unconfirmed)',
  'never a pass',
  'the Pending-UAT guard does not fire',
  'no follow-up',
  'The delegate option never picks skip',
  '`auto` never picks skip',
  'UAT of:',
  'closes as waived',
  'resolution comment',
  'all three start paths',
]) {
  ok(`source: Skip sub-bullet pins "${phrase}"`, skipSubBullet.includes(phrase));
}
const oneAskLine = driveModeSpan.split('\n').find((l) => l.startsWith('  - **One-path skip**')) || '';
ok('source: one-path skip no longer suppresses the ask outright (drops only the AI-driven option)',
  oneAskLine.includes('drops only the AI-driven option') && oneAskLine.includes('human-driven or skip') && !oneAskLine.includes('skip the ask'));
ok('source: one-path skip still states the reason in one line, naming the blocking class',
  oneAskLine.includes('**states the reason in one line**') && oneAskLine.includes('blocking class') && !oneAskLine.includes('prefaced by'));
ok('source: on the reduced ask (no performable step) the delegate option resolves to human-driven, never skip',
  /delegate option resolves to human-driven \(never skip\)/.test(oneAskLine));
ok('source: Pending-UAT bullet distinguishes a waiver from a deferral', pendingUatLine.includes('a waiver is not a deferral'));
ok('source: Pending-UAT bullet pins the waiver exception (picked skip, recorded as unconfirmed, nothing opened)',
  /The one exception is an explicit waiver[^.]*\. The human picked skip at the drive-mode ask[^.]*unconfirmed in `VERIFY`[^.]*nothing is opened/.test(pendingUatLine));
const waiverResolveRe = /resolv(e|ing) on a confirmed pass, or on an explicit waiver if the user skips at the ask/;
ok('source: Pending-UAT bullet option (a) resolves on a confirmed pass or an explicit waiver',
  waiverResolveRe.test(pendingUatLine) && !pendingUatLine.includes('only on a confirmed pass'));
ok('source: both ticket-engines Resolve lines let option (a) resolve on a confirmed pass or an explicit waiver',
  guardLines254Early().length === 2 && guardLines254Early().every((l) => waiverResolveRe.test(l) && !l.includes('only on a confirmed pass')));
ok('source: with-no-ticket preflight-then-ask phrase still occurs exactly twice in ticket-engines.md',
  ticketEnginesSource.split('with no ticket (the stale-base preflight first, then the UAT setup, then the drive-mode ask').length - 1 === 2);
ok('source: both Verify steps let the user skip, recorded as waived',
  verifyStepLines.length === 2 && verifyStepLines.every((l) => /or skip \(waive acceptance\), recorded as waived/.test(l)));
ok('source: techniques.md index row and auto.md lead-in name skip',
  /ask who drives \(AI or human, or skip\)/.test(readDoc(path.join(sourceSkillsDir, '_shared', 'techniques.md'))) &&
  autoSource.includes('drive-mode ask (AI-driven, human-driven, or skip)'));

function guardLines254Early() { return ticketEnginesSource.split('\n').filter((l) => l.includes('Pending-UAT guard (before the close)')); }
const guardLines254 = ticketEnginesSource.split('\n').filter((l) => l.includes('Pending-UAT guard (before the close)'));
ok('source: both Pending-UAT guard lines say the guard does not fire when acceptance was explicitly waived',
  guardLines254.length === 2 && guardLines254.every((l) => l.includes('explicitly waived')));
ok('source: both Resolve steps state the waiver in the resolution comment',
  guardLines254.length === 2 && guardLines254.every((l) => /resolution comment states the waiver/.test(l)));
ok('source: the UAT follow-ups section closes on a confirmed pass or an explicit waiver',
  uatFollowupSection.includes('confirmed pass or an explicit waiver') && uatFollowupSection.includes('closes as waived'));
const driveRowLine = choicesSource.split('\n').find((l) => /^\|[^\n]*[Dd]rive-mode ask/.test(l)) || '';
ok('source: choices.md drive-mode row names skip and states delegate never picks it',
  driveRowLine.includes('skip') && /delegate never picks skip/.test(driveRowLine) && driveRowLine.includes('reduced ask') && driveRowLine.includes('human-driven'));
ok('source: configuration-reference.md acceptance.browser paragraph names skip alongside AI-driven / human-driven',
  /\*\*acceptance\.browser\.\*\*[\s\S]{0,200}human-driven,? or skip/.test(configReferenceSource));
ok('source: auto.md states auto never picks skip', /never picks skip[^\n]*waiving acceptance/.test(autoSource));

// Docs mirror: site (waiver recorded as unconfirmed; no unconditional "never closes").
const siteAcceptanceSource = fs.readFileSync(path.join(repoRoot, 'site', 'src', 'content', 'docs', 'docs', 'acceptance-testing.md'), 'utf8');
ok('docs: auto never-picks-skip antecedent is the auto run, in acceptance-testing.md',
  /the parent ticket resolves; `\/trailhead:auto` never picks skip/.test(siteAcceptanceSource));
ok('site acceptance-testing.md names the waiver (skip) recorded as unconfirmed', /\*\*Skip is a waiver, not a deferral\*\*[^\n]{0,80}`waived by the user \(unconfirmed\)`, never as a pass/.test(siteAcceptanceSource));
ok('site acceptance-testing.md no-performable-step case asks human-driven or skip', /human-driven\*\* or \*\*skip\*\*/.test(siteAcceptanceSource));
ok('site acceptance-testing.md point 6 allows an explicit waiver', /never closes on a UAT nobody ran unless you explicitly waive it/.test(siteAcceptanceSource));
ok('site ticket-types.md build row and configuration.mdx acceptance.browser row name skip',
  /`build`[\s\S]{0,500}or skip/.test(ticketTypesSource) && /`acceptance\.browser`[\s\S]{0,300}or skip/.test(configurationMdxSource));

// --- codex hooks (#29) --------------------------------------------------------
const codexHooksJsonPath = path.join(codexDir, 'hooks.json');
ok('codex: hooks.json exists', fs.existsSync(codexHooksJsonPath));
const codexHooksJson = JSON.parse(fs.readFileSync(codexHooksJsonPath, 'utf8'));
const codexHooksJsonStr = JSON.stringify(codexHooksJson);
ok('codex: hooks.json registers the merged Bash guards under PreToolUse', (codexHooksJson.hooks.PreToolUse || []).some((g) => g.matcher === 'Bash' &&
  (g.hooks || []).some((h) => h.command.includes('trailhead-bash-guards.js') && h.command.endsWith(' --guards=commit,secret,install,body,labels,test,outward,facet'))));
ok('codex: hooks.json registers none of the per-guard scripts on their own', !/trailhead-(commit|secret|install|search|body|labels)-guard\.js/.test(codexHooksJsonStr));
ok('codex: the six guard modules the merged hook requires are still shipped (no search)',
  ['commit', 'secret', 'install', 'body', 'labels'].every((n) => fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', `trailhead-${n}-guard.js`))) &&
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'trailhead-bash-guards.js')));
// #459: the facet guard finds the facet script in the Codex layout, and the installed
// script loads with everything it requires.
{
  const script = require(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'trailhead-facet-guard.js')).findScript();
  ok('codex: the installed facet guard finds the facet script',
    script !== null && fs.realpathSync(script) === fs.realpathSync(path.join(codexDir, 'skills', 'trailhead', 'templates', 'trailhead-facet-touch.js')));
  ok('codex: the installed facet script loads', typeof require(script).refsCommits === 'function');
}
ok('codex: hooks.json registers injection-scanner under PostToolUse', (codexHooksJson.hooks.PostToolUse || []).some((g) => (g.hooks || []).some((h) => h.command.includes('trailhead-issue-injection-scanner.js'))));
ok('codex: hooks.json registers check-update under SessionStart', (codexHooksJson.hooks.SessionStart || []).some((g) => (g.hooks || []).some((h) => h.command.includes('trailhead-check-update.js'))));

// #202: the mod (hooks/mod/register.tsx + the "modules" key) is Claude Code only;
// the Codex projection must carry neither.
function listFilesRecursive(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? listFilesRecursive(full) : [full];
  });
}
ok('codex: hooks.json has no "modules" key (mod is Claude-only, #202)', !('modules' in codexHooksJson));
ok('codex: no register.tsx under the install dir (#202)', !listFilesRecursive(codexDir).some((f) => path.basename(f) === 'register.tsx'));
ok('codex: no .ts or .tsx file anywhere under the install dir (#202)', !listFilesRecursive(codexDir).some((f) => f.endsWith('.ts') || f.endsWith('.tsx')));

ok('codex: skills/trailhead/hooks/trailhead-secret-guard.js exists', fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'trailhead-secret-guard.js')));
ok('codex: skills/trailhead/hooks/lib/commit-message-check.js exists (commit-guard require target)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'commit-message-check.js')));
ok('codex: skills/trailhead/hooks/lib/gh-subcommand.js exists (body-guard/secret-guard require target, #153)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'gh-subcommand.js')));
ok('codex: skills/trailhead/hooks/lib/body-sources.js exists (secret-guard require target, #210)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'body-sources.js')));
ok('codex: skills/trailhead/hooks/lib/unmodelled.js exists (guards require target, #227)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'unmodelled.js')));
ok('codex: skills/trailhead/hooks/lib/secret-read-exempt.js exists (secret-read guard require target, #376)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'secret-read-exempt.js')));
ok('codex: skills/trailhead/hooks/lib/name-only-positions.js exists (secret-read guard require target, #454)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'name-only-positions.js')));
ok('codex: skills/trailhead/hooks/lib/indirect-secret-names.js exists (secret-read guard require target, #455)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'indirect-secret-names.js')));
ok('codex: skills/trailhead/hooks/lib/git-globals.js exists (secret-read and commit guards require target, #375)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'git-globals.js')));
ok('codex: skills/trailhead/hooks/lib/inherit-session.js exists (required by model-route and model-defaults-review, #323)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'inherit-session.js')));
ok('codex: skills/trailhead/hooks/lib/model-route.js exists (grilling routing helper, #323)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'model-route.js')));
ok('codex: skills/trailhead/hooks/lib/model-defaults-review.js exists (check-update require target, #186)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'model-defaults-review.js')));
ok('codex: skills/trailhead/hooks/lib/model-defaults.json exists (#186)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'model-defaults.json')));
// #169: search-guard is Claude-Code-specific (it only prevents arming
// Claude's Read() deny rule under bypass permissions, a mechanism Codex
// lacks), so it must neither be registered nor copied on a Codex install.
ok('codex: hooks.json does NOT register search-guard under any event', !codexHooksJsonStr.includes('trailhead-search-guard.js'));
ok('codex: skills/trailhead/hooks/trailhead-search-guard.js does NOT exist',
  !fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'trailhead-search-guard.js')));
// Design canvas artifacts do not exist on Codex: neither the file nor the
// --guards name (#462).
ok('codex: hooks.json does NOT register canvas-link-guard', !codexHooksJsonStr.includes('canvas-link'));
ok('codex: skills/trailhead/hooks/trailhead-canvas-link-guard.js does NOT exist',
  !fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'trailhead-canvas-link-guard.js')));
// mockup-link-guard gates the AskUserQuestion tool, which Codex lacks.
ok('codex: hooks.json does NOT register mockup-link-guard', !codexHooksJsonStr.includes('trailhead-mockup-link-guard.js'));
// Its Codex twin reads the final reply on Stop.
ok('codex: hooks.json registers mockup-link-stop under Stop',
  (JSON.parse(codexHooksJsonStr).hooks.Stop || []).some((m) => m.hooks.some((h) => h.command.includes('trailhead-mockup-link-stop.js'))));
ok('codex: skills/trailhead/hooks/trailhead-mockup-link-stop.js exists',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'trailhead-mockup-link-stop.js')));
ok('codex: skills/trailhead/hooks/lib/mockup-link.js exists (mockup-link-stop require target)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'mockup-link.js')));
ok('codex: skills/trailhead/hooks/lib/gh-auth-preflight.js exists (check-update require target)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'gh-auth-preflight.js')));
ok('codex: skills/trailhead/hooks/lib/trailhead-git-env.js exists (check-update require target)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'trailhead-git-env.js')));
ok('codex: skills/trailhead/hooks/trailhead-mockup-link-guard.js does NOT exist',
  !fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'trailhead-mockup-link-guard.js')));
ok('codex: skills/trailhead/hooks/lib/shell-scan.js still exists (secret-read-guard require target)',
  fs.existsSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'lib', 'shell-scan.js')));

const codexConfigTomlPath = path.join(codexDir, 'config.toml');
ok('codex: config.toml exists', fs.existsSync(codexConfigTomlPath));
ok('codex: config.toml enables hooks feature', fs.readFileSync(codexConfigTomlPath, 'utf8').includes('hooks = true'));
// All 8 agents are always projected uniformly (pinned or pin-less), so
// multi_agent_v2 is ON even with no models.codex.* set (this install,
// repoRoot, sets none): the adapter §D registry is always present.
ok('codex: config.toml enables multi_agent_v2 even with no models.codex.* pins projected',
  fs.readFileSync(codexConfigTomlPath, 'utf8').includes('multi_agent_v2 = true'));

const codexAgentsDirPath = path.join(codexDir, 'agents');
const noPinFixTomlPath = path.join(codexAgentsDirPath, 'trailhead-fix.toml');
const noPinMapTomlPath = path.join(codexAgentsDirPath, 'trailhead-codebase-map.toml');
ok('codex: trailhead-fix.toml is projected with no models.codex.* set', fs.existsSync(noPinFixTomlPath));
ok('codex: trailhead-codebase-map.toml is projected with no models.codex.* set', fs.existsSync(noPinMapTomlPath));
// #325: fix non ha chiave propria, porta lo stesso pin di execute (la config del
// repo puo' impostarlo, quindi si confrontano le due righe model, qualunque sia).
const modelLine325 = (f) => (fs.readFileSync(f, 'utf8').match(/^model = .*$/m) || [''])[0];
const effortLine325 = (f) => (fs.readFileSync(f, 'utf8').match(/^model_reasoning_effort = .*$/m) || [''])[0];
const executeTomlPath325 = path.join(codexAgentsDirPath, 'trailhead-execute.toml');
ok('codex: trailhead-fix.toml carries the same model pin as trailhead-execute.toml (fix tracks execute, #325)',
  fs.existsSync(noPinFixTomlPath) && fs.existsSync(executeTomlPath325) &&
  modelLine325(noPinFixTomlPath) === modelLine325(executeTomlPath325) &&
  effortLine325(noPinFixTomlPath) === effortLine325(executeTomlPath325));

assertModelDefaultsLibLayout('codex copy', path.join(codexDir, 'skills', '_shared'));

// --- codex --symlink: link verbatim artifacts (hooks + templates), keep skills projected ---
const codexSymDir = mktmp();
runInstaller([`--codex`, `--symlink`, `--dir=${codexSymDir}`]);
ok('codex symlink: skills/trailhead/hooks/trailhead-secret-guard.js is a symlink',
  fs.lstatSync(path.join(codexSymDir, 'skills', 'trailhead', 'hooks', 'trailhead-secret-guard.js')).isSymbolicLink());
ok('codex symlink: skills/trailhead/hooks/lib/commit-message-check.js is a symlink',
  fs.lstatSync(path.join(codexSymDir, 'skills', 'trailhead', 'hooks', 'lib', 'commit-message-check.js')).isSymbolicLink());
ok('codex symlink: skills/trailhead/templates is a symlink',
  fs.lstatSync(path.join(codexSymDir, 'skills', 'trailhead', 'templates')).isSymbolicLink());
ok('codex symlink: a hook symlink resolves into the package source',
  fs.realpathSync(path.join(codexSymDir, 'skills', 'trailhead', 'hooks', 'trailhead-secret-guard.js')) ===
  fs.realpathSync(path.join(repoRoot, 'plugins', 'trailhead', 'hooks', 'trailhead-secret-guard.js')));
ok('codex symlink: converted SKILL.md stays a regular file (projected, not linked)',
  !fs.lstatSync(path.join(codexSymDir, 'skills', 'trailhead', 'SKILL.md')).isSymbolicLink());
// Reinstall over the existing symlink install must not throw (EEXIST guard).
runInstaller([`--codex`, `--symlink`, `--dir=${codexSymDir}`]);
ok('codex symlink: reinstall over existing symlinks succeeds',
  fs.lstatSync(path.join(codexSymDir, 'skills', 'trailhead', 'hooks', 'trailhead-secret-guard.js')).isSymbolicLink());
// Default (copy) codex install keeps hooks/templates as real files, not symlinks.
ok('codex copy: hooks are regular files (not symlinks)',
  !fs.lstatSync(path.join(codexDir, 'skills', 'trailhead', 'hooks', 'trailhead-secret-guard.js')).isSymbolicLink());
ok('codex copy: templates is a regular dir (not a symlink)',
  !fs.lstatSync(path.join(codexDir, 'skills', 'trailhead', 'templates')).isSymbolicLink());

assertModelDefaultsLibLayout('codex symlink', path.join(codexSymDir, 'skills', '_shared'));

// --- codex agent TOML projection (#38, #88) -------------------------------------
// With NO models.codex.* set, a codex install still projects all 9 agents
// uniformly, pin-less (uniform projection, #88), never zero. Install from an
// isolated cwd whose .trailhead/config.json sets no models.codex.*, not
// repoRoot (whose own config now pins models.codex.*, so it would project
// pinned TOMLs rather than pin-less ones).
const unsetProjectDir = mktmp();
fs.mkdirSync(path.join(unsetProjectDir, '.trailhead'), { recursive: true });
fs.writeFileSync(
  path.join(unsetProjectDir, '.trailhead', 'config.json'),
  JSON.stringify({ models: {} }, null, 2) + '\n'
);
const unsetCodexHomeDir = mktmp();
runInstaller([`--codex`, `--dir=${unsetCodexHomeDir}`], { cwd: unsetProjectDir });
ok('codex: all 9 trailhead-*.toml exist under agents/ even with models.codex.* unset', (() => {
  const dir = path.join(unsetCodexHomeDir, 'agents');
  if (!fs.existsSync(dir)) return false;
  const tomls = fs.readdirSync(dir).filter((f) => /^trailhead-.*\.toml$/.test(f));
  return tomls.length === 9;
})());
ok('codex: every trailhead-*.toml is pin-less when models.codex.* is unset', (() => {
  const dir = path.join(unsetCodexHomeDir, 'agents');
  const tomls = fs.readdirSync(dir).filter((f) => /^trailhead-.*\.toml$/.test(f));
  return tomls.every((f) => !/^model = /m.test(fs.readFileSync(path.join(dir, f), 'utf8')));
})());

// #250: the reviewing block (single source scripts/agent-blocks.md) is projected
// verbatim into the two reviewing agents' TOMLs and into none of the other seven.
{
  const sync250 = require(path.join(repoRoot, 'scripts', 'sync-agent-blocks.js'));
  const reviewingBlock250 = sync250.parseSource(fs.readFileSync(path.join(repoRoot, 'scripts', 'agent-blocks.md'), 'utf8')).reviewing;
  ok('#250: the source defines a reviewing block', typeof reviewingBlock250 === 'string' && reviewingBlock250.length > 0);
  const agentsDir250 = path.join(unsetCodexHomeDir, 'agents');
  const reviewingNames250 = new Set(['trailhead-verify', 'trailhead-review']); // the code-review agent projects as trailhead-review.toml
  const tomls250 = fs.readdirSync(agentsDir250).filter((f) => /^trailhead-.*\.toml$/.test(f));
  ok('#250: all 9 TOMLs are checked', tomls250.length === 9);
  for (const f of tomls250) {
    const name = f.replace(/\.toml$/, '');
    const text = fs.readFileSync(path.join(agentsDir250, f), 'utf8');
    const has = typeof reviewingBlock250 === 'string' && reviewingBlock250.length > 0 && text.includes(reviewingBlock250);
    ok(`#250: ${f} ${reviewingNames250.has(name) ? 'carries' : 'does not carry'} the reviewing block verbatim`,
      has === reviewingNames250.has(name));
  }
}

// --- codex migration (#46): install over old prompt shims sweeps them --------
const migCodexDir = mktmp();
fs.mkdirSync(path.join(migCodexDir, 'prompts'), { recursive: true });
fs.writeFileSync(path.join(migCodexDir, 'prompts', 'trailhead.md'), 'stale bare shim\n');
fs.writeFileSync(path.join(migCodexDir, 'prompts', 'trailhead-work.md'), 'stale verb shim\n');
runInstaller([`--codex`, `--dir=${migCodexDir}`]);
ok('codex migration: stale prompts/trailhead.md swept on install', !fs.existsSync(path.join(migCodexDir, 'prompts', 'trailhead.md')));
ok('codex migration: stale prompts/trailhead-work.md swept on install', !fs.existsSync(path.join(migCodexDir, 'prompts', 'trailhead-work.md')));
ok('codex migration: per-verb skill projected in its place', fs.existsSync(path.join(migCodexDir, 'skills', 'trailhead-work', 'SKILL.md')));

// La config globale di Codex sta nella cartella del vecchio motore: un aggiornamento non deve cancellarla.
const keepCodexDir = mktmp();
fs.mkdirSync(path.join(keepCodexDir, 'trailhead', 'references'), { recursive: true });
fs.writeFileSync(path.join(keepCodexDir, 'trailhead', 'references', 'old.md'), 'stale engine\n');
fs.writeFileSync(path.join(keepCodexDir, 'trailhead', 'config.json'), '{"testing":{"full":"npm test"}}\n');
runInstaller([`--codex`, `--dir=${keepCodexDir}`]);
ok('codex install: global config survives', fs.existsSync(path.join(keepCodexDir, 'trailhead', 'config.json')));
ok('codex install: old engine files still swept', !fs.existsSync(path.join(keepCodexDir, 'trailhead', 'references')));

// codex migration: a stale trailhead-owned skill dir (pre-split monolith /
// removed cluster) is swept on reinstall; a co-tenant skill is preserved.
const migCodexSkillDir = mktmp();
runInstaller([`--codex`, `--dir=${migCodexSkillDir}`]);
fs.mkdirSync(path.join(migCodexSkillDir, 'skills', 'trailhead-monolith'), { recursive: true });
fs.writeFileSync(path.join(migCodexSkillDir, 'skills', 'trailhead-monolith', 'SKILL.md'), 'stale\n');
fs.mkdirSync(path.join(migCodexSkillDir, 'skills', 'other-plugin'), { recursive: true });
fs.writeFileSync(path.join(migCodexSkillDir, 'skills', 'other-plugin', 'SKILL.md'), 'co-tenant\n');
runInstaller([`--codex`, `--dir=${migCodexSkillDir}`]);
ok('codex migration: stale trailhead-monolith skill dir swept on reinstall', !fs.existsSync(path.join(migCodexSkillDir, 'skills', 'trailhead-monolith')));
ok('codex migration: co-tenant skill preserved', fs.existsSync(path.join(migCodexSkillDir, 'skills', 'other-plugin')));

// --- codex uninstall (same tmp) ----------------------------------------------
runInstaller([`--codex`, `--dir=${codexDir}`, '--uninstall']);
ok('codex uninstall: skills/trailhead gone', !fs.existsSync(path.join(codexDir, 'skills', 'trailhead')));
ok('codex uninstall: legacy trailhead engine dir gone', !fs.existsSync(path.join(codexDir, 'trailhead')));
ok('codex uninstall: per-verb skills/trailhead-work gone', !fs.existsSync(path.join(codexDir, 'skills', 'trailhead-work')));
ok('codex uninstall: per-verb skills/trailhead-bug gone', !fs.existsSync(path.join(codexDir, 'skills', 'trailhead-bug')));
ok('codex uninstall: _shared gone', !fs.existsSync(path.join(codexDir, 'skills', '_shared')));
ok('codex uninstall: cluster trailhead-view gone', !fs.existsSync(path.join(codexDir, 'skills', 'trailhead-view')));
ok('codex uninstall: hooks.json no longer contains trailhead commands', (() => {
  const h = JSON.parse(fs.readFileSync(codexHooksJsonPath, 'utf8'));
  const str = JSON.stringify(h);
  return !str.includes('trailhead-bash-guards.js') && !/trailhead-(commit|secret|install|search|body|labels)-guard\.js/.test(str) &&
    !str.includes('trailhead-issue-injection-scanner.js') && !str.includes('trailhead-check-update.js');
})());

// --- claude regression --------------------------------------------------------
const claudeDir = mktmp();
const claudeInstallOut = String(runInstaller([`--claude`, `--dir=${claudeDir}`]));

const claudeSkillPath = path.join(claudeDir, 'skills', 'trailhead', 'SKILL.md');
ok('claude: skills/trailhead/SKILL.md exists', fs.existsSync(claudeSkillPath));
// The split ships all sibling engine skills on Claude too.
ok('claude: skills/_shared/substrate.md exists', fs.existsSync(path.join(claudeDir, 'skills', '_shared', 'substrate.md')));
for (const cl of ['trailhead-chart', 'trailhead-work', 'trailhead-view', 'trailhead-capture', 'trailhead-manage']) {
  ok(`claude: skills/${cl}/SKILL.md exists`, fs.existsSync(path.join(claudeDir, 'skills', cl, 'SKILL.md')));
}
ok('claude: cluster ../_shared/ reference resolves', fs.existsSync(path.join(claudeDir, 'skills', 'trailhead-work', '..', '_shared', 'substrate.md')));
// #139: single-sourced "Load first, in order" shared section, projected on Claude too.
ok('claude: skills/_shared/load-first.md exists', fs.existsSync(path.join(claudeDir, 'skills', '_shared', 'load-first.md')));
ok('claude: trailhead-work/../_shared/load-first.md resolves', fs.existsSync(path.join(claudeDir, 'skills', 'trailhead-work', '..', '_shared', 'load-first.md')));
for (const cl of ['trailhead', 'trailhead-chart', 'trailhead-work', 'trailhead-view', 'trailhead-capture', 'trailhead-manage']) {
  const want = cl === 'trailhead-capture' ? '../_shared/capture-core.md' : '../_shared/load-first.md';
  ok(`claude: ${cl} SKILL.md references ${want}`, fs.readFileSync(path.join(claudeDir, 'skills', cl, 'SKILL.md'), 'utf8').includes(want));
}

// #146: single-sourced ticket-language directive, projected on Claude too.
ok('claude: skills/_shared/ticket-language.md exists', fs.existsSync(path.join(claudeDir, 'skills', '_shared', 'ticket-language.md')));
ok('claude: trailhead-work/../_shared/ticket-language.md resolves', fs.existsSync(path.join(claudeDir, 'skills', 'trailhead-work', '..', '_shared', 'ticket-language.md')));

ok('claude: commands/trailhead/work.md exists', fs.existsSync(path.join(claudeDir, 'commands', 'trailhead', 'work.md')));
ok('claude: commands/trailhead/audit.md projected', fs.existsSync(path.join(claudeDir, 'commands', 'trailhead', 'audit.md')));
ok('claude: commands/trailhead/panel.md projected (the mod answers it)', fs.existsSync(path.join(claudeDir, 'commands', 'trailhead', 'panel.md')));
ok('claude: commands/trailhead/auto.md exists', fs.existsSync(path.join(claudeDir, 'commands', 'trailhead', 'auto.md')));
ok('claude: hooks/trailhead-commit-guard.js exists', fs.existsSync(path.join(claudeDir, 'hooks', 'trailhead-commit-guard.js')));
ok('claude: hooks/lib/commit-message-check.js exists (commit-guard require target)',
  fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'commit-message-check.js')));
ok('claude: hooks/lib/gh-subcommand.js exists (body-guard/secret-guard require target, #153)',
  fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'gh-subcommand.js')));
ok('claude: hooks/lib/body-sources.js exists (secret-guard require target, #210)',
  fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'body-sources.js')));
ok('claude: hooks/lib/unmodelled.js exists (guards require target, #227)',
  fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'unmodelled.js')));
ok('claude: hooks/lib/secret-read-exempt.js exists (secret-read guard require target, #376)',
  fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'secret-read-exempt.js')));
ok('claude: hooks/lib/name-only-positions.js exists (secret-read guard require target, #454)',
  fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'name-only-positions.js')));
ok('claude: hooks/lib/indirect-secret-names.js exists (secret-read guard require target, #455)',
  fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'indirect-secret-names.js')));
ok('claude: hooks/lib/git-globals.js exists (secret-read and commit guards require target, #375)',
  fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'git-globals.js')));
ok('claude: hooks/lib/inherit-session.js exists (required by model-route and model-defaults-review, #323)',
  fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'inherit-session.js')));
ok('claude: hooks/lib/model-route.js exists (grilling routing helper, #323)',
  fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'model-route.js')));
ok('claude: hooks/lib/model-defaults-review.js exists (check-update require target, #186)',
  fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'model-defaults-review.js')));
ok('claude: hooks/lib/model-defaults.json exists (#186)',
  fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'model-defaults.json')));

// #202: the mod is not delivered by the npm installer yet.
ok('claude: no hooks/mod/ dir in the npm install (#202)', !fs.existsSync(path.join(claudeDir, 'hooks', 'mod')));

// #257: the hook logic ships as a .cjs beside the sh wrapper.
const claudeCommitMsgCjs = path.join(claudeDir, 'trailhead', 'templates', 'trailhead-commit-msg.cjs');
ok('claude: commit-msg .cjs logic projected', fs.existsSync(claudeCommitMsgCjs));
ok('claude: commit-msg .cjs logic is byte-identical to source',
  fs.readFileSync(claudeCommitMsgCjs, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-commit-msg.cjs'), 'utf8'));

// #185: the commit-msg hook sync script ships wholesale with templates/ too.
const claudeCommitMsgSync = path.join(claudeDir, 'trailhead', 'templates', 'trailhead-commit-msg-sync.js');
ok('claude: commit-msg-sync script projected', fs.existsSync(claudeCommitMsgSync));
ok('claude: commit-msg-sync script is byte-identical to source',
  fs.readFileSync(claudeCommitMsgSync, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-commit-msg-sync.js'), 'utf8'));
const claudeLabelGuardSync = path.join(claudeDir, 'trailhead', 'templates', 'trailhead-label-guard-sync.js');
ok('claude: label-guard-sync script is byte-identical to source', fs.existsSync(claudeLabelGuardSync) &&
  fs.readFileSync(claudeLabelGuardSync, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-label-guard-sync.js'), 'utf8'));
const claudeAuditWalk = path.join(claudeDir, 'trailhead', 'templates', 'trailhead-audit-walk.js');
ok('claude: audit-walk script projected', fs.existsSync(claudeAuditWalk));
ok('claude: audit-walk script is byte-identical to source',
  fs.readFileSync(claudeAuditWalk, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-audit-walk.js'), 'utf8'));
// #253: the Resolve bookkeeping helpers are installed, and (npm layout: templates at
// <config>/trailhead/templates, hooks at <config>/hooks) find the secret guard.
for (const helper of ['trailhead-issue-body.js', 'trailhead-dashboard.js']) {
  const installed = path.join(claudeDir, 'trailhead', 'templates', helper);
  ok(`claude: ${helper} installed`, fs.existsSync(installed));
  ok(`claude: ${helper} is byte-identical to source`,
    fs.readFileSync(installed, 'utf8') === fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', helper), 'utf8'));
  ok(`claude: ${helper} keeps its executable bit`, (fs.statSync(installed).mode & 0o111) !== 0);
}
// #459: the facet guard finds the facet script in the npm Claude layout, and the installed
// script loads with everything it requires.
{
  const script = require(path.join(claudeDir, 'hooks', 'trailhead-facet-guard.js')).findScript();
  ok('claude: the installed facet guard finds the facet script',
    script !== null && fs.realpathSync(script) === fs.realpathSync(path.join(claudeDir, 'trailhead', 'templates', 'trailhead-facet-touch.js')));
  ok('claude: the installed facet script loads', typeof require(script).refsCommits === 'function');
}
ok('claude: the installed issue-body helper finds the secret guard',
  require(path.join(claudeDir, 'trailhead', 'templates', 'trailhead-issue-body.js')).loadGuard() !== null);
// Regression: the commit-guard does require('./lib/commit-message-check.js'), so
// it only loads if the lib was copied alongside it. Run it with a benign Bash
// payload and assert it does not crash with a missing-module error.
ok('claude: trailhead-commit-guard.js loads without MODULE_NOT_FOUND', (() => {
  let out = '';
  try {
    out = String(execFileSync(process.execPath, [path.join(claudeDir, 'hooks', 'trailhead-commit-guard.js')],
      { input: '{"tool_name":"Bash","tool_input":{"command":"echo hi"}}', stdio: 'pipe' }));
  } catch (e) {
    out = String(e.stdout || '') + String(e.stderr || '');
  }
  return !out.includes('MODULE_NOT_FOUND') && !out.includes('Cannot find module');
})());
// Every installed hook that does require('./lib/<f>') must find <f> next to
// it: HOOK_LIB_FILES copies libs by name, so a forgotten entry crashes the
// hook at load time (#398).
{
  const hooksInstalled = path.join(claudeDir, 'hooks');
  const missing = [];
  for (const h of fs.readdirSync(hooksInstalled).filter((f) => /^trailhead-.*\.js$/.test(f) && !f.endsWith('.test.js'))) {
    const src = fs.readFileSync(path.join(hooksInstalled, h), 'utf8');
    for (const m of src.matchAll(/require\(\s*['"]\.\/lib\/([^'"]+)['"]\s*\)/g)) {
      if (!fs.existsSync(path.join(hooksInstalled, 'lib', m[1]))) missing.push(`${h} -> lib/${m[1]}`);
    }
  }
  ok(`claude: every ./lib require of an installed hook is copied (missing: ${missing.join(', ') || 'none'})`, missing.length === 0);
}
ok('claude: SKILL.md does not start with the codex adapter header', !fs.readFileSync(claudeSkillPath, 'utf8').startsWith('<codex_skill_adapter>'));

// --- claude: engine agents registered as user subagents -----------------------
// Without these under <configDir>/agents/, every technique dispatch fails and
// falls back to running inline on the session model, so the per-technique
// config.models.* split silently never applies.
const claudeAgentsDir = path.join(claudeDir, 'agents');
const expectedAgents = ['trailhead-plan', 'trailhead-executor', 'trailhead-research', 'trailhead-code-review', 'trailhead-debug', 'trailhead-fix', 'trailhead-codebase-map', 'trailhead-grill'];
for (const a of expectedAgents) {
  ok(`claude: agents/${a}.md placed`, fs.existsSync(path.join(claudeAgentsDir, `${a}.md`)));
}
ok('claude: agent file registers its subagent name in frontmatter',
  fs.readFileSync(path.join(claudeAgentsDir, 'trailhead-executor.md'), 'utf8').startsWith('---\nname: trailhead-executor\n'));
ok('claude: agents are real files on a copy install (not symlinks)',
  !fs.lstatSync(path.join(claudeAgentsDir, 'trailhead-plan.md')).isSymbolicLink());

assertModelDefaultsLibLayout('claude copy', path.join(claudeDir, 'skills', '_shared'));

// --- claude --symlink: dev install links hooks live too (not just skills/commands) ---
const symDir = mktmp();
runInstaller([`--claude`, `--symlink`, `--dir=${symDir}`]);
ok('claude symlink: skills/trailhead is a symlink',
  fs.lstatSync(path.join(symDir, 'skills', 'trailhead')).isSymbolicLink());
ok('claude symlink: hooks/trailhead-secret-guard.js is a symlink',
  fs.lstatSync(path.join(symDir, 'hooks', 'trailhead-secret-guard.js')).isSymbolicLink());
ok('claude symlink: hooks/lib/commit-message-check.js is a symlink',
  fs.lstatSync(path.join(symDir, 'hooks', 'lib', 'commit-message-check.js')).isSymbolicLink());
ok('claude symlink: hook symlink resolves into the package source',
  fs.realpathSync(path.join(symDir, 'hooks', 'trailhead-secret-guard.js')) ===
  fs.realpathSync(path.join(repoRoot, 'plugins', 'trailhead', 'hooks', 'trailhead-secret-guard.js')));
ok('claude symlink: a symlinked commit-guard still loads its lib (no MODULE_NOT_FOUND)', (() => {
  let out = '';
  try {
    out = String(execFileSync(process.execPath, [path.join(symDir, 'hooks', 'trailhead-commit-guard.js')],
      { input: '{"tool_name":"Bash","tool_input":{"command":"echo hi"}}', stdio: 'pipe' }));
  } catch (e) { out = String(e.stdout || '') + String(e.stderr || ''); }
  return !out.includes('MODULE_NOT_FOUND') && !out.includes('Cannot find module');
})());
// Reinstalling over an existing symlink install must not throw (EEXIST guard).
runInstaller([`--claude`, `--symlink`, `--dir=${symDir}`]);
ok('claude symlink: reinstall over existing symlinks succeeds',
  fs.lstatSync(path.join(symDir, 'hooks', 'trailhead-secret-guard.js')).isSymbolicLink());
ok('claude symlink: agents/trailhead-plan.md is a symlink',
  fs.lstatSync(path.join(symDir, 'agents', 'trailhead-plan.md')).isSymbolicLink());
ok('claude symlink: agent symlink resolves into the package source',
  fs.realpathSync(path.join(symDir, 'agents', 'trailhead-plan.md')) ===
  fs.realpathSync(path.join(repoRoot, 'plugins', 'trailhead', 'agents', 'trailhead-plan.md')));
// Default (copy) install keeps hooks as real files, not symlinks.
ok('claude copy: hooks/trailhead-secret-guard.js is a regular file (not a symlink)',
  !fs.lstatSync(path.join(claudeDir, 'hooks', 'trailhead-secret-guard.js')).isSymbolicLink());

assertModelDefaultsLibLayout('claude symlink', path.join(symDir, 'skills', '_shared'));

// --- claude migration: reinstall over an old layout sweeps stale skill dirs ---
// An old install may carry a pre-split monolith (skills/trailhead-monolith) or a
// removed cluster (skills/trailhead-legacy) the current install no longer ships.
// Reinstalling must sweep every stale trailhead-owned skill dir, while leaving a
// co-tenant plugin's own skill (skills/other-plugin) untouched.
const migClaudeDir = mktmp();
runInstaller([`--claude`, `--dir=${migClaudeDir}`]);
fs.mkdirSync(path.join(migClaudeDir, 'skills', 'trailhead-monolith'), { recursive: true });
fs.writeFileSync(path.join(migClaudeDir, 'skills', 'trailhead-monolith', 'SKILL.md'), 'stale monolith\n');
fs.mkdirSync(path.join(migClaudeDir, 'skills', 'trailhead-legacy'), { recursive: true });
fs.writeFileSync(path.join(migClaudeDir, 'skills', 'trailhead-legacy', 'SKILL.md'), 'stale cluster\n');
fs.mkdirSync(path.join(migClaudeDir, 'skills', 'other-plugin'), { recursive: true });
fs.writeFileSync(path.join(migClaudeDir, 'skills', 'other-plugin', 'SKILL.md'), 'co-tenant\n');
runInstaller([`--claude`, `--dir=${migClaudeDir}`]);
ok('claude migration: stale trailhead-monolith swept on reinstall', !fs.existsSync(path.join(migClaudeDir, 'skills', 'trailhead-monolith')));
ok('claude migration: stale trailhead-legacy cluster swept on reinstall', !fs.existsSync(path.join(migClaudeDir, 'skills', 'trailhead-legacy')));
ok('claude migration: co-tenant skill preserved (only trailhead names swept)', fs.existsSync(path.join(migClaudeDir, 'skills', 'other-plugin')));
ok('claude migration: current dispatcher present after reinstall', fs.existsSync(path.join(migClaudeDir, 'skills', 'trailhead', 'SKILL.md')));
ok('claude migration: current cluster present after reinstall', fs.existsSync(path.join(migClaudeDir, 'skills', 'trailhead-work', 'SKILL.md')));
// The agents dir gets the same name-only sweep on reinstall: a stale trailhead
// agent (renamed/removed) is swept, a co-tenant agent left alone.
fs.writeFileSync(path.join(migClaudeDir, 'agents', 'trailhead-oldagent.md'), '---\nname: trailhead-oldagent\n---\n');
fs.writeFileSync(path.join(migClaudeDir, 'agents', 'other-plugin-agent.md'), '---\nname: other-plugin-agent\n---\n');
runInstaller([`--claude`, `--dir=${migClaudeDir}`]);
ok('claude migration: stale trailhead-oldagent.md swept on reinstall', !fs.existsSync(path.join(migClaudeDir, 'agents', 'trailhead-oldagent.md')));
ok('claude migration: co-tenant agent preserved on reinstall', fs.existsSync(path.join(migClaudeDir, 'agents', 'other-plugin-agent.md')));
ok('claude migration: engine agents present after reinstall', fs.existsSync(path.join(migClaudeDir, 'agents', 'trailhead-executor.md')));

// Uninstall also sweeps a stale trailhead-owned dir the current package no
// longer ships (monolith), not just the current engineSkillDirs() set.
const uninstMigDir = mktmp();
runInstaller([`--claude`, `--dir=${uninstMigDir}`]);
fs.mkdirSync(path.join(uninstMigDir, 'skills', 'trailhead-monolith'), { recursive: true });
fs.writeFileSync(path.join(uninstMigDir, 'skills', 'trailhead-monolith', 'SKILL.md'), 'stale\n');
runInstaller([`--claude`, `--dir=${uninstMigDir}`, '--uninstall']);
ok('claude uninstall: stale trailhead-monolith swept too', !fs.existsSync(path.join(uninstMigDir, 'skills', 'trailhead-monolith')));

// --- claude uninstall: remove trailhead's lib, keep a co-tenant's -------------
// The Claude hooks/lib dir is shared with other plugins. Drop a fake co-tenant
// lib next to trailhead's, uninstall, and assert only trailhead's own lib file
// is removed (never a recursive wipe of the shared dir).
const coTenantDir = mktmp();
runInstaller([`--claude`, `--dir=${coTenantDir}`]);
const coTenantLib = path.join(coTenantDir, 'hooks', 'lib', 'other-plugin-lib.js');
fs.writeFileSync(coTenantLib, '// not trailhead\n');
runInstaller([`--claude`, `--dir=${coTenantDir}`, '--uninstall']);
ok('claude uninstall: trailhead lib removed', !fs.existsSync(path.join(coTenantDir, 'hooks', 'lib', 'commit-message-check.js')));
ok('claude uninstall: co-tenant lib preserved (no recursive wipe)', fs.existsSync(coTenantLib));

// The agents dir is shared too: a co-tenant's own agent survives uninstall,
// while trailhead's are removed by name.
const coTenantAgentDir = mktmp();
runInstaller([`--claude`, `--dir=${coTenantAgentDir}`]);
const foreignAgent = path.join(coTenantAgentDir, 'agents', 'other-plugin-agent.md');
fs.writeFileSync(foreignAgent, '---\nname: other-plugin-agent\n---\n');
ok('claude: engine agent present before uninstall', fs.existsSync(path.join(coTenantAgentDir, 'agents', 'trailhead-plan.md')));
runInstaller([`--claude`, `--dir=${coTenantAgentDir}`, '--uninstall']);
ok('claude uninstall: trailhead agents removed by name', !fs.existsSync(path.join(coTenantAgentDir, 'agents', 'trailhead-plan.md')));
ok('claude uninstall: co-tenant agent preserved (no recursive wipe)', fs.existsSync(foreignAgent));

// Uninstall removes every split skill (dispatcher + clusters + _shared) by name.
const splitDir = mktmp();
runInstaller([`--claude`, `--dir=${splitDir}`]);
runInstaller([`--claude`, `--dir=${splitDir}`, '--uninstall']);
for (const nm of ['trailhead', 'trailhead-chart', 'trailhead-work', 'trailhead-view', 'trailhead-capture', 'trailhead-manage', '_shared']) {
  ok(`claude uninstall: skills/${nm} removed`, !fs.existsSync(path.join(splitDir, 'skills', nm)));
}

const settingsPath = path.join(claudeDir, 'settings.json');
ok('claude: settings.json exists', fs.existsSync(settingsPath));
const settingsContent = fs.readFileSync(settingsPath, 'utf8');
ok('claude: settings.json registers the merged Bash guards', settingsContent.includes('trailhead-bash-guards.js'));
ok('claude: settings.json registers none of the per-guard scripts on their own',
  !/trailhead-(commit|secret|install|search|body|labels)-guard\.js/.test(settingsContent));
ok('claude: exactly one PreToolUse/Bash trailhead-bash-guards registration', (() => {
  const s = JSON.parse(settingsContent);
  return (s.hooks.PreToolUse || []).flatMap((g) => g.hooks || []).filter((h) => h.command.includes('trailhead-bash-guards.js')).length === 1;
})());
// #462: the list comes from the runner itself, so a guard added there but not to
// the installer fails here.
const { GUARD_ORDER } = require(path.join(repoRoot, 'plugins', 'trailhead', 'hooks', 'trailhead-bash-guards.js'));
ok('claude: hooks/trailhead-bash-guards.js and every GUARD_ORDER module exist',
  ['bash-guards', ...GUARD_ORDER.map((n) => `${n}-guard`)]
    .every((n) => fs.existsSync(path.join(claudeDir, 'hooks', `trailhead-${n}.js`))));
ok('claude: the installed Bash guards run a benign command silently', (() => {
  // A mod stamp in the env would skip guards, hiding a missing module.
  const { TRAILHEAD_MOD_GUARDS, ...env } = process.env;
  const r = spawnSync(process.execPath, [path.join(claudeDir, 'hooks', 'trailhead-bash-guards.js')],
    { input: '{"tool_name":"Bash","cwd":"/tmp","tool_input":{"command":"ls"}}', env, encoding: 'utf8' });
  return r.status === 0 && r.stdout === '' && r.stderr === '';
})());
// mockup-link-guard: Claude-only PreToolUse(AskUserQuestion) backstop for the
// Prototype "link in the same message as the approval ask" rule.
ok('claude: hooks/trailhead-mockup-link-guard.js exists', fs.existsSync(path.join(claudeDir, 'hooks', 'trailhead-mockup-link-guard.js')));
ok('claude: hooks/lib/mockup-link.js exists (mockup-link-guard require target)', fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'mockup-link.js')));
ok('claude: hooks/lib/gh-auth-preflight.js exists (check-update require target)', fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'gh-auth-preflight.js')));
ok('claude: hooks/lib/trailhead-git-env.js exists (check-update require target)', fs.existsSync(path.join(claudeDir, 'hooks', 'lib', 'trailhead-git-env.js')));
ok('claude: hooks/trailhead-mockup-link-stop.js does NOT exist (Codex-only twin)', !fs.existsSync(path.join(claudeDir, 'hooks', 'trailhead-mockup-link-stop.js')));
ok('claude: settings.json does NOT register mockup-link-stop', !settingsContent.includes('trailhead-mockup-link-stop.js'));
ok('claude: settings.json registers mockup-link-guard under PreToolUse/AskUserQuestion',
  (JSON.parse(settingsContent).hooks.PreToolUse || []).some((m) => m.matcher === 'AskUserQuestion'
    && m.hooks.some((h) => h.command.includes('trailhead-mockup-link-guard.js'))));

// --- auto-detect: exactly one CLI on $PATH -> install for it, no flag ----------
// Only a fake `codex` on $PATH: the installer must pick codex on its own.
const autoCodexDir = mktmp();
runInstaller([`--dir=${autoCodexDir}`], { env: { PATH: fakeBinDir(['codex']) } });
const autoCodexSkillPath = path.join(autoCodexDir, 'skills', 'trailhead', 'SKILL.md');
ok('auto-detect codex: skills/trailhead/SKILL.md exists', fs.existsSync(autoCodexSkillPath));
ok('auto-detect codex: SKILL.md carries the adapter header (proves codex layout)', fs.readFileSync(autoCodexSkillPath, 'utf8').includes('<codex_skill_adapter>'));
ok('auto-detect codex: did not install the Claude layout (no commands/trailhead)', !fs.existsSync(path.join(autoCodexDir, 'commands', 'trailhead')));
ok('auto-detect codex: did not install the Claude layout (no settings.json)', !fs.existsSync(path.join(autoCodexDir, 'settings.json')));

// Only a fake `claude` on $PATH: the installer must pick claude on its own.
const autoClaudeDir = mktmp();
runInstaller([`--dir=${autoClaudeDir}`], { env: { PATH: fakeBinDir(['claude']) } });
const autoClaudeSkillPath = path.join(autoClaudeDir, 'skills', 'trailhead', 'SKILL.md');
ok('auto-detect claude: skills/trailhead/SKILL.md exists', fs.existsSync(autoClaudeSkillPath));
ok('auto-detect claude: commands/trailhead/work.md exists (proves claude layout)', fs.existsSync(path.join(autoClaudeDir, 'commands', 'trailhead', 'work.md')));
ok('auto-detect claude: SKILL.md does not start with adapter header', !fs.readFileSync(autoClaudeSkillPath, 'utf8').startsWith('<codex_skill_adapter>'));

// --- auto-detect: ambiguous + non-interactive -> claude fallback --------------
// No CLI on $PATH and non-interactive (piped stdio): must fall back to claude.
const fallbackDir = mktmp();
runInstaller([`--dir=${fallbackDir}`], { env: { PATH: fakeBinDir([]) } });
const fallbackSkillPath = path.join(fallbackDir, 'skills', 'trailhead', 'SKILL.md');
ok('ambiguous fallback: installs the Claude layout', fs.existsSync(fallbackSkillPath));
ok('ambiguous fallback: settings.json exists (proves claude layout)', fs.existsSync(path.join(fallbackDir, 'settings.json')));
ok('ambiguous fallback: SKILL.md does not start with adapter header', !fs.readFileSync(fallbackSkillPath, 'utf8').startsWith('<codex_skill_adapter>'));

// --- both --codex and --claude -> hard error ----------------------------------
let bothRejected = false;
try {
  runInstaller([`--codex`, `--claude`, `--dir=${mktmp()}`]);
} catch (e) {
  bothRejected = true;
}
ok('conflicting --codex --claude is rejected', bothRejected);

// --- legacy --host= is no longer a host selector ------------------------------
// It must not silently install codex; with no real flag it auto-detects, and
// here $PATH has only claude, so a stray --host=codex still yields claude.
const legacyDir = mktmp();
runInstaller([`--host=codex`, `--dir=${legacyDir}`], { env: { PATH: fakeBinDir(['claude']) } });
const legacySkillPath = path.join(legacyDir, 'skills', 'trailhead', 'SKILL.md');
ok('legacy --host=codex is ignored (auto-detect wins)', fs.existsSync(legacySkillPath));
ok('legacy --host=codex is ignored: settings.json exists (proves claude layout)', fs.existsSync(path.join(legacyDir, 'settings.json')));
ok('legacy --host=codex is ignored: SKILL.md does not start with adapter header', !fs.readFileSync(legacySkillPath, 'utf8').startsWith('<codex_skill_adapter>'));

// --- codex agent TOML projection: a real models.codex.* pin (#38) --------------
// A temp "project" dir with .trailhead/config.json setting models.codex.execute;
// running the installer with that dir as cwd (and a separate codex-home tmp dir
// as --dir=) must project trailhead-execute.toml under <codexHome>/agents/.
const projectDir = mktmp();
fs.mkdirSync(path.join(projectDir, '.trailhead'), { recursive: true });
fs.writeFileSync(
  path.join(projectDir, '.trailhead', 'config.json'),
  JSON.stringify({ models: { codex: { execute: 'gpt-5.6-terra' } } }, null, 2) + '\n'
);
const pinCodexHomeDir = mktmp();
runInstaller([`--codex`, `--dir=${pinCodexHomeDir}`], { cwd: projectDir });

const pinnedTomlPath = path.join(pinCodexHomeDir, 'agents', 'trailhead-execute.toml');
ok('codex: models.codex.execute projects trailhead-execute.toml', fs.existsSync(pinnedTomlPath));
const pinnedTomlContent = fs.existsSync(pinnedTomlPath) ? fs.readFileSync(pinnedTomlPath, 'utf8') : '';
ok('codex: trailhead-execute.toml has the pinned model', pinnedTomlContent.includes('model = "gpt-5.6-terra"'));
ok('codex: trailhead-execute.toml has the right name', pinnedTomlContent.includes('name = "trailhead-execute"'));
// With a real pin projected, v2 IS enabled so Codex honours the agent_type registry.
const pinConfigTomlPath = path.join(pinCodexHomeDir, 'config.toml');
ok('codex: config.toml enables multi_agent_v2 when a models.codex.* pin is projected',
  fs.existsSync(pinConfigTomlPath) && fs.readFileSync(pinConfigTomlPath, 'utf8').includes('multi_agent_v2 = true'));

// #323: a project layer that sets plan but not grill grills on that plan, even when
// the global layer pins grill (the implicit-grill rule applies per layer, before the merge).
{
  const pd = mktmp();
  fs.mkdirSync(path.join(pd, '.trailhead'), { recursive: true });
  fs.writeFileSync(path.join(pd, '.trailhead', 'config.json'), JSON.stringify({ models: { codex: { plan: 'gpt-5.6-sol' } } }));
  const ch = mktmp();
  fs.mkdirSync(path.join(ch, 'trailhead'), { recursive: true });
  fs.writeFileSync(path.join(ch, 'trailhead', 'config.json'), JSON.stringify({ models: { codex: { grill: 'gpt-5.6-luna' } } }));
  runInstaller([`--codex`, `--dir=${ch}`], { cwd: pd });
  const grillToml = fs.readFileSync(path.join(ch, 'agents', 'trailhead-grill.toml'), 'utf8');
  ok('codex: project plan with no project grill beats a global grill pin in trailhead-grill.toml',
    grillToml.includes('model = "gpt-5.6-sol"') && !grillToml.includes('gpt-5.6-luna'));
}

// Uninstall must sweep the projected TOML too, without a --dir= cwd dependency.
runInstaller([`--codex`, `--dir=${pinCodexHomeDir}`, '--uninstall']);
ok('codex uninstall: trailhead-execute.toml is gone', !fs.existsSync(pinnedTomlPath));

// --- #136: --help / -h print usage and install nothing -----------------------
// Asserts no install artifacts landed under a fresh --dir=, by checking for the
// two markers common to both host layouts (settings.json is Claude-only, but
// skills/ is written by both, so its absence proves nothing at all ran).
function nothingInstalledUnder(dir) {
  return !fs.existsSync(path.join(dir, 'settings.json')) &&
    !fs.existsSync(path.join(dir, 'skills')) &&
    !fs.existsSync(path.join(dir, 'commands')) &&
    !fs.existsSync(path.join(dir, 'agents'));
}

const helpDir = mktmp();
const helpOut = String(runInstaller([`--help`, `--dir=${helpDir}`]));
ok('--help: prints usage (mentions --uninstall)', helpOut.includes('--uninstall'));
ok('--help: prints usage (mentions --codex)', helpOut.includes('--codex'));
ok('--help: installs nothing', nothingInstalledUnder(helpDir));

const hDir = mktmp();
const hOut = String(runInstaller([`-h`, `--dir=${hDir}`]));
ok('-h: prints usage (mentions --uninstall)', hOut.includes('--uninstall'));
ok('-h: installs nothing', nothingInstalledUnder(hDir));

// --- #136: unknown flag is rejected, not silently ignored ---------------------
const unknownDir = mktmp();
let unknownRejected = false;
let unknownOut = '';
try {
  runInstaller([`--frobnicate`, `--dir=${unknownDir}`]);
} catch (e) {
  unknownRejected = true;
  unknownOut = String(e.stdout || '') + String(e.stderr || '');
}
ok('unknown flag: rejected (non-zero exit)', unknownRejected);
ok('unknown flag: error message names the bad flag', unknownOut.includes('unknown option') && unknownOut.includes('--frobnicate'));
ok('unknown flag: error output also includes usage (mentions --codex)', unknownOut.includes('--codex'));
ok('unknown flag: installs nothing', nothingInstalledUnder(unknownDir));

// Unknown flag after a valid one: proves the whole arg list is scanned, not
// just a single expected position.
const unknownAfterValidDir = mktmp();
let unknownAfterValidRejected = false;
try {
  runInstaller([`--claude`, `--bogus`, `--dir=${unknownAfterValidDir}`]);
} catch (e) {
  unknownAfterValidRejected = true;
}
ok('unknown flag after a valid flag: still rejected', unknownAfterValidRejected);
ok('unknown flag after a valid flag: installs nothing', nothingInstalledUnder(unknownAfterValidDir));

// --- #185: teamwork.md/substrate-commands.md/trailhead-work SKILL.md point at
// the commit-msg-sync script instead of the old manual copy/chmod steps -------
ok('source: teamwork.md no longer says an existing hook is never replaced',
  !teamworkSource.includes('an existing hook is never replaced'));
ok('source: teamwork.md no longer says reinstalled by hand',
  !teamworkSource.includes("until it's reinstalled by hand"));
for (const [label, src] of [
  ['teamwork.md', teamworkSource],
  ['substrate-commands.md', substrateCommandsSource],
  ['trailhead-work/SKILL.md', workSkillSource],
]) {
  ok(`source: ${label} references trailhead-commit-msg-sync.js`, src.includes('trailhead-commit-msg-sync.js'));
  ok(`source: ${label} has no em-dash`, !src.includes('—'));
}

// --- label guard: setup e update rilevano/migrano un guard senza if a livello di job
ok('source: teamwork.md references trailhead-label-guard-sync.js', teamworkSource.includes('trailhead-label-guard-sync.js'));
ok('source: substrate-commands.md references trailhead-label-guard-sync.js', substrateCommandsSource.includes('trailhead-label-guard-sync.js'));
ok('source: load-first.md runs the label guard check with --notice',
  readDoc(path.join(repoRoot, 'plugins', 'trailhead', 'skills', '_shared', 'load-first.md')).includes('trailhead-label-guard-sync.js --repo <project root> --notice'));
ok('source: updating.md realigns the repo label guard',
  readDoc(path.join(repoRoot, 'plugins', 'trailhead', 'skills', 'trailhead-manage', 'references', 'updating.md')).includes('label guard sync script'));

// --- #189: script mancante / errore node -> fallback che ispeziona la hooks dir
// invece di dichiarare alla cieca "git non applica le regole" ------------------
ok('source: teamwork.md fallback resolves the hooks dir via rev-parse --git-path hooks',
  teamworkSource.includes('git -C <working-root> rev-parse --git-path hooks'));
ok('source: teamwork.md fallback classifies by the trailhead header line',
  teamworkSource.includes('// trailhead commit-msg hook (git).'));
ok('source: teamwork.md fallback knows the sh wrapper header and the .cjs logic file (#257)',
  teamworkSource.includes('# trailhead commit-msg hook (git).') && teamworkSource.includes('trailhead-commit-msg.cjs'));
ok('source: substrate-commands.md names the .cjs logic file (#257)', substrateCommandsSource.includes('trailhead-commit-msg.cjs'));
ok('source: teamwork.md fallback checks the executable bit (test -x)',
  teamworkSource.includes('test -x'));
ok('source: teamwork.md fallback reads only the first 5 lines',
  teamworkSource.includes('first 5 lines'));
ok('source: teamwork.md fallback treats a symlinked commit-msg as foreign',
  teamworkSource.includes('symlinked `commit-msg`'));
for (const [label, src] of [
  ['trailhead-work/SKILL.md', workSkillSource],
  ['substrate-commands.md', substrateCommandsSource],
]) {
  ok(`source: ${label} mentions the missing-script hooks-dir fallback`,
    src.includes('rev-parse --git-path hooks') && /missing script or a node error|script is missing or node errors/.test(src));
  ok(`source: ${label} has no em-dash (#189)`, !src.includes('—'));
}
ok('source: teamwork.md has no em-dash (#189)', !teamworkSource.includes('—'));

// --- script di sync "mancante" solo dopo aver provato tutti e tre i percorsi
// (un CLAUDE_PLUGIN_ROOT non impostato non basta a dichiararlo assente) ------
ok('source: teamwork.md tries all three template dirs in order',
  teamworkSource.includes('try all three in order'));
ok('source: teamwork.md skips an unset CLAUDE_PLUGIN_ROOT instead of stopping',
  /CLAUDE_PLUGIN_ROOT[^.]{0,120}unset or empty/.test(teamworkSource));
for (const [label, src] of [
  ['teamwork.md', teamworkSource],
  ['substrate-commands.md', substrateCommandsSource],
  ['trailhead-work/SKILL.md', workSkillSource],
]) {
  ok(`source: ${label} calls the script missing only when none of the three has it`,
    src.includes('none of the three'));
}

// --- #182 ---------------------------------------------------------------------
// A broken install fails loudly (verifyInstall names the gap and the run exits
// non-zero, printing no "✓ trailhead installed"); a clean one still prints ✓.
// brokenPkg copies bin/ + plugins/ into a fresh tmp root (so __dirname-relative
// PKG/SRC resolution in trailhead.js still lines up) and applies a mutation
// that breaks one source artifact; runPkg drives that copy (or the real repo)
// through execFileSync without throwing on a non-zero exit.
function brokenPkg(mutate) {
  const pkgDir = mktmp();
  fs.cpSync(path.join(repoRoot, 'bin'), path.join(pkgDir, 'bin'), { recursive: true });
  fs.cpSync(path.join(repoRoot, 'plugins'), path.join(pkgDir, 'plugins'), { recursive: true });
  if (mutate) mutate(pkgDir);
  return pkgDir;
}
function runPkg(pkgDir, args, env) {
  try {
    const stdout = execFileSync(process.execPath, [path.join(pkgDir, 'bin', 'trailhead.js'), ...args], {
      cwd: pkgDir, stdio: 'pipe', env: env || process.env,
    });
    return { status: 0, stdout: String(stdout), stderr: '' };
  } catch (e) {
    return { status: e.status, stdout: String(e.stdout || ''), stderr: String(e.stderr || '') };
  }
}

// (a) no engine agents at all: both hosts refuse and print no success line.
{
  const noAgentsPkg = brokenPkg((p) => fs.rmSync(path.join(p, 'plugins', 'trailhead', 'agents'), { recursive: true, force: true }));
  const claudeOut = runPkg(noAgentsPkg, ['--claude', `--dir=${mktmp()}`]);
  ok('(a) claude, no agents: non-zero exit', claudeOut.status !== 0);
  ok('(a) claude, no agents: stderr names agents', claudeOut.stderr.includes('agents'));
  ok('(a) claude, no agents: stdout has no ✓ trailhead installed', !claudeOut.stdout.includes('✓ trailhead installed'));
  const codexOut = runPkg(noAgentsPkg, ['--codex', `--dir=${mktmp()}`]);
  ok('(a) codex, no agents: non-zero exit', codexOut.status !== 0);
  ok('(a) codex, no agents: stderr names agents', codexOut.stderr.includes('agents'));
  ok('(a) codex, no agents: stdout has no ✓ trailhead installed', !codexOut.stdout.includes('✓ trailhead installed'));
}

// (b) a cluster's SKILL.md is missing from the source.
{
  const pkg = brokenPkg((p) => fs.rmSync(path.join(p, 'plugins', 'trailhead', 'skills', 'trailhead-view', 'SKILL.md'), { force: true }));
  const out = runPkg(pkg, ['--claude', `--dir=${mktmp()}`]);
  ok('(b) missing cluster SKILL.md: non-zero exit', out.status !== 0);
  ok('(b) missing cluster SKILL.md: stderr names trailhead-view/SKILL.md', out.stderr.includes('trailhead-view/SKILL.md'));
}

// (c) the shared core is missing a file.
{
  const pkg = brokenPkg((p) => fs.rmSync(path.join(p, 'plugins', 'trailhead', 'skills', '_shared', 'substrate.md'), { force: true }));
  const out = runPkg(pkg, ['--claude', `--dir=${mktmp()}`]);
  ok('(c) missing _shared/substrate.md: non-zero exit', out.status !== 0);
  ok('(c) missing _shared/substrate.md: stderr names _shared/substrate.md', out.stderr.includes('_shared/substrate.md'));
}

// (d) a hook script source is missing, fresh dir: named cleanly, no ENOENT stack.
const missingBodyGuardPkg = brokenPkg((p) => fs.rmSync(path.join(p, 'plugins', 'trailhead', 'hooks', 'trailhead-body-guard.js'), { force: true }));
{
  const out = runPkg(missingBodyGuardPkg, ['--claude', `--dir=${mktmp()}`]);
  ok('(d) missing hook source, fresh dir: non-zero exit', out.status !== 0);
  ok('(d) missing hook source, fresh dir: stderr names trailhead-body-guard.js', out.stderr.includes('trailhead-body-guard.js'));
  ok('(d) missing hook source, fresh dir: no ENOENT stack', !out.stderr.includes('ENOENT'));
}

// (e) reinstalling that same broken package over a prior clean install removes
// the stale hook file rather than leaving it behind, on both hosts.
{
  const xDir = mktmp();
  runInstaller([`--claude`, `--dir=${xDir}`]);
  const out = runPkg(missingBodyGuardPkg, ['--claude', `--dir=${xDir}`]);
  ok('(e) claude reinstall over an old install: non-zero exit', out.status !== 0);
  ok('(e) claude reinstall: stderr names trailhead-body-guard.js', out.stderr.includes('trailhead-body-guard.js'));
  ok('(e) claude reinstall: the stale hook file is gone', !fs.existsSync(path.join(xDir, 'hooks', 'trailhead-body-guard.js')));

  const wDir = mktmp();
  runInstaller([`--codex`, `--dir=${wDir}`]);
  const outCodex = runPkg(missingBodyGuardPkg, ['--codex', `--dir=${wDir}`]);
  ok('(e) codex reinstall over an old install: non-zero exit', outCodex.status !== 0);
  ok('(e) codex reinstall: stderr names trailhead-body-guard.js', outCodex.stderr.includes('trailhead-body-guard.js'));
  ok('(e) codex reinstall: the stale hook file is gone', !fs.existsSync(path.join(wDir, 'skills', 'trailhead', 'hooks', 'trailhead-body-guard.js')));
}

// (f) a stale Claude registration in settings.json (target gone).
{
  const yDir = mktmp();
  runInstaller([`--claude`, `--dir=${yDir}`]);
  const settingsPath = path.join(yDir, 'settings.json');
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  settings.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [
    { type: 'command', command: `node "${path.join(yDir, 'hooks', 'trailhead-gone-guard.js')}"` },
  ] });
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  const out = runPkg(repoRoot, [`--claude`, `--dir=${yDir}`]);
  ok('(f) stale Claude registration: non-zero exit', out.status !== 0);
  ok('(f) stale Claude registration: stderr names the stale target', out.stderr.includes('trailhead-gone-guard.js'));
}

// (g) a stale generic Codex registration in hooks.json (target gone).
{
  const wgDir = mktmp();
  runInstaller([`--codex`, `--dir=${wgDir}`]);
  const hooksJsonPath = path.join(wgDir, 'hooks.json');
  const hooksJson = JSON.parse(fs.readFileSync(hooksJsonPath, 'utf8'));
  hooksJson.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [
    { type: 'command', command: `node "${path.join(wgDir, 'skills', 'trailhead', 'hooks', 'trailhead-gone-guard.js')}"` },
  ] });
  fs.writeFileSync(hooksJsonPath, JSON.stringify(hooksJson, null, 2));
  const out = runPkg(repoRoot, [`--codex`, `--dir=${wgDir}`]);
  ok('(g) stale Codex registration: non-zero exit', out.status !== 0);
  ok('(g) stale Codex registration: stderr names the stale target', out.stderr.includes('trailhead-gone-guard.js'));
  ok('(g) stale Codex registration: stderr names hooks.json', out.stderr.includes('hooks.json'));
}

// (h) the pre-#169 search-guard registration migrates away silently on reinstall.
// May already pass before the installer wires verifyInstall in (no check exists
// yet to trip on it); it stays here to pin the migration's intent regardless.
{
  const zDir = mktmp();
  runInstaller([`--codex`, `--dir=${zDir}`]);
  const hooksJsonPath = path.join(zDir, 'hooks.json');
  const hooksJson = JSON.parse(fs.readFileSync(hooksJsonPath, 'utf8'));
  hooksJson.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [
    { type: 'command', command: `node "${path.join(zDir, 'skills', 'trailhead', 'hooks', 'trailhead-search-guard.js')}"` },
  ] });
  fs.writeFileSync(hooksJsonPath, JSON.stringify(hooksJson, null, 2));
  const out = runPkg(repoRoot, [`--codex`, `--dir=${zDir}`]);
  ok('(h) pre-#169 search-guard migration: exit 0', out.status === 0);
  ok('(h) pre-#169 search-guard migration: prints ✓', out.stdout.includes('✓'));
  const afterHooksJson = fs.readFileSync(hooksJsonPath, 'utf8');
  ok('(h) pre-#169 search-guard migration: the stale entry is gone', !afterHooksJson.includes('trailhead-search-guard.js'));
}

// (#207) Migration to the merged Bash guard hook. An install that registered
// each guard on its own ends with only the merged entry; install and uninstall
// are idempotent; uninstall removes the merged entry and every legacy one.
const LEGACY_GUARD_RE = /trailhead-(commit|secret|install|search|body)-guard\.js/;
const bashGuardCommands = (registry) => (registry.hooks.PreToolUse || [])
  .flatMap((g) => (g.matcher === 'Bash' ? g.hooks || [] : []))
  .map((h) => h.command)
  .filter((c) => c.includes('trailhead-bash-guards.js') || LEGACY_GUARD_RE.test(c));
{
  const mDir = mktmp();
  runInstaller([`--claude`, `--dir=${mDir}`]);
  const settingsFile = path.join(mDir, 'settings.json');
  const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  const hooksDirM = path.join(mDir, 'hooks');
  settings.hooks.PreToolUse = settings.hooks.PreToolUse.map((g) => ({
    ...g,
    hooks: g.hooks.filter((h) => !h.command.includes('trailhead-bash-guards.js')),
  })).filter((g) => g.hooks.length);
  const legacyGroup = { matcher: 'Bash', hooks: ['commit', 'secret', 'install', 'search', 'body']
    .map((n) => ({ type: 'command', command: `node "${path.join(hooksDirM, `trailhead-${n}-guard.js`)}"` })) };
  settings.hooks.PreToolUse.push(legacyGroup);
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
  const out = runPkg(repoRoot, [`--claude`, `--dir=${mDir}`]);
  ok('(#207) claude migration: exit 0', out.status === 0);
  const after = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  const cmds = bashGuardCommands(after);
  ok('(#207) claude migration: only the merged entry remains', cmds.length === 1 && cmds[0].includes('trailhead-bash-guards.js'));
  const once = fs.readFileSync(settingsFile, 'utf8');
  runInstaller([`--claude`, `--dir=${mDir}`]);
  ok('(#207) claude install twice leaves the same settings.json', fs.readFileSync(settingsFile, 'utf8') === once);
  runInstaller([`--claude`, `--dir=${mDir}`, '--uninstall']);
  const gone = fs.readFileSync(settingsFile, 'utf8');
  ok('(#207) claude uninstall strips the merged entry', !gone.includes('trailhead-bash-guards.js'));
  runInstaller([`--claude`, `--dir=${mDir}`, '--uninstall']);
  ok('(#207) claude uninstall twice leaves the same settings.json', fs.readFileSync(settingsFile, 'utf8') === gone);
}
{
  const mDir = mktmp();
  const hooksJsonFile = path.join(mDir, 'hooks.json');
  const scriptsDir = path.join(mDir, 'skills', 'trailhead', 'hooks');
  runInstaller([`--codex`, `--dir=${mDir}`]);
  const reg = JSON.parse(fs.readFileSync(hooksJsonFile, 'utf8'));
  reg.hooks.PreToolUse = reg.hooks.PreToolUse.map((g) => ({
    ...g,
    hooks: g.hooks.filter((h) => !h.command.includes('trailhead-bash-guards.js')),
  })).filter((g) => g.hooks.length);
  reg.hooks.PreToolUse.push({ matcher: 'Bash', hooks: ['commit', 'secret', 'install', 'search', 'body']
    .map((n) => ({ type: 'command', command: `node "${path.join(scriptsDir, `trailhead-${n}-guard.js`)}"` })) });
  fs.writeFileSync(hooksJsonFile, JSON.stringify(reg, null, 2));
  const out = runPkg(repoRoot, [`--codex`, `--dir=${mDir}`]);
  ok('(#207) codex migration: exit 0', out.status === 0);
  const cmds = bashGuardCommands(JSON.parse(fs.readFileSync(hooksJsonFile, 'utf8')));
  ok('(#207) codex migration: only the merged entry remains', cmds.length === 1 &&
    cmds[0].endsWith(' --guards=commit,secret,install,body,labels,test,outward,facet'));
  const once = fs.readFileSync(hooksJsonFile, 'utf8');
  runInstaller([`--codex`, `--dir=${mDir}`]);
  ok('(#207) codex install twice leaves the same hooks.json', fs.readFileSync(hooksJsonFile, 'utf8') === once);
  // A legacy registration reappearing next to the merged one is removed on uninstall too.
  const withLegacy = JSON.parse(once);
  withLegacy.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [
    { type: 'command', command: `node "${path.join(scriptsDir, 'trailhead-search-guard.js')}"` },
    { type: 'command', command: `node "${path.join(scriptsDir, 'trailhead-commit-guard.js')}"` },
  ] });
  fs.writeFileSync(hooksJsonFile, JSON.stringify(withLegacy, null, 2));
  runInstaller([`--codex`, `--dir=${mDir}`, '--uninstall']);
  const gone = fs.readFileSync(hooksJsonFile, 'utf8');
  ok('(#207) codex uninstall strips the merged entry and every legacy one',
    !gone.includes('trailhead-bash-guards.js') && !LEGACY_GUARD_RE.test(gone));
  runInstaller([`--codex`, `--dir=${mDir}`, '--uninstall']);
  ok('(#207) codex uninstall twice leaves the same hooks.json', fs.readFileSync(hooksJsonFile, 'utf8') === gone);
}

// (i) an unresolved env var on a registered target warns instead of failing.
{
  const vDir = mktmp();
  runInstaller([`--claude`, `--dir=${vDir}`]);
  const settingsPath = path.join(vDir, 'settings.json');
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  settings.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [
    { type: 'command', command: 'node "${TRAILHEAD_T182_UNSET}/hooks/trailhead-x-guard.js"' },
  ] });
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  // Delete the key outright (never set it to undefined), so the child process
  // never receives a literal "undefined" string for it.
  const envWithoutVar = { ...process.env };
  delete envWithoutVar.TRAILHEAD_T182_UNSET;
  const out = runPkg(repoRoot, [`--claude`, `--dir=${vDir}`], envWithoutVar);
  ok('(i) unresolved env var: exit 0', out.status === 0);
  ok('(i) unresolved env var: prints ✓', out.stdout.includes('✓'));
  ok('(i) unresolved env var: stdout warns ⚠ unverified', out.stdout.includes('⚠ unverified'));
  ok('(i) unresolved env var: stdout names the unresolved variable', out.stdout.includes('TRAILHEAD_T182_UNSET'));
}

// (j) regression: the existing clean installs at the top of this file still
// print ✓ with no ⚠ unverified.
ok('(j) claude clean install: prints ✓ trailhead installed', claudeInstallOut.includes('✓ trailhead installed'));
ok('(j) claude clean install: no ⚠ unverified', !claudeInstallOut.includes('⚠ unverified'));
ok('(j) codex clean install: prints ✓ trailhead installed', codexInstallOut.includes('✓ trailhead installed'));
ok('(j) codex clean install: no ⚠ unverified', !codexInstallOut.includes('⚠ unverified'));

// --- #183: severity counts and per-finding disposition gate on Resolve -------
// Code review classifies findings as Critical/Warning/Info, but only Criticals
// gated resolution and Warnings/Info were never tracked to a decision. Pin the
// counts line under `status:`, the disposition vocabulary, and the Resolve gate
// that requires every counted finding to carry one before a ticket can close.
const codeReviewSourcePath183 = path.join(sourceSkillsDir, '_shared', 'techniques', 'code-review.md');
const codeReviewSource183 = readDoc(codeReviewSourcePath183);
const ticketEnginesSource183 = joinResolve(readDoc(path.join(sourceSkillsDir, 'trailhead-work', 'references', 'ticket-engines.md')));

ok('code-review.md states the counts format right under the status tag',
  codeReviewSource183.includes('critical: <n> · warning: <n> · info: <n>'));
ok('code-review.md says the counts line sits right under the status tag',
  /right under[^.]*`status:`/.test(codeReviewSource183) || /`status:`[^.]*right under/.test(codeReviewSource183));

ok('code-review.md names the fixed disposition', codeReviewSource183.includes('`fixed`'));
ok('code-review.md names the deferred disposition', codeReviewSource183.includes('`deferred → <ticket>`'));
ok('code-review.md names the accepted disposition', codeReviewSource183.includes('`accepted: <one-line reason>`'));
ok('code-review.md names the transient open disposition', codeReviewSource183.includes('`open`'));

ok('code-review.md says finding IDs are stable across rounds',
  /stable/i.test(codeReviewSource183) && /across (every|fix-and-re-review) round/i.test(codeReviewSource183));
ok('code-review.md says the counts are cumulative', codeReviewSource183.includes('cumulative'));
ok('code-review.md says no finding reaches Resolve with open or without a disposition',
  /no finding reaches Resolve with[^.]*`open`[^.]*without a disposition/.test(codeReviewSource183));

ok('code-review.md no longer defers Warnings/Info as "noted for the caller to weigh"',
  !codeReviewSource183.includes('noted for the caller to weigh'));

const verifyStepLines183 = ticketEnginesSource183.split('\n').filter((l) => l.trim().startsWith('4. **Verify**'));
ok('ticket-engines.md has exactly two Verify (step 4) lines', verifyStepLines183.length === 2);
ok('both Verify step lines mention the counts line',
  verifyStepLines183.every((l) => l.includes('counts line')));

const resolveStepLines183 = ticketEnginesSource183.split('\n').filter((l) => l.trim().startsWith('5. **Resolve**'));
ok('ticket-engines.md has exactly two Resolve (step 5) lines', resolveStepLines183.length === 2);
ok('both Resolve step lines carry the Disposition gate',
  resolveStepLines183.every((l) => l.includes('**Disposition gate (before the close)**')));

for (const [label, src] of [
  ['code-review.md', codeReviewSource183],
  ['ticket-engines.md', ticketEnginesSource183],
]) {
  ok(`${label} has no em-dash (#183)`, !src.includes('\u2014'));
}

// --- plan-review: "run until it converges" option at the rounds-exhausted ask ---
const planReviewSourceConv = readDoc(path.join(sourceSkillsDir, '_shared', 'techniques', 'plan-review.md'));
const planReviewStep4 = planReviewSourceConv.split('\n').find((l) => l.startsWith('4. **Record and decide.**')) || '';
ok('plan-review.md step 4 still offers another bounded review cycle', planReviewStep4.includes('run another review cycle'));
ok('plan-review.md step 4 offers running until the plan converges', /\(d\) \*\*run until it converges\*\*/.test(planReviewStep4));
ok('plan-review.md converge option stops when no blocking concern remains', /run until it converges[\s\S]{0,400}no blocking concern remains/.test(planReviewStep4));
ok('plan-review.md converge option has a no-progress guard that returns to this checkpoint',
  /run until it converges[\s\S]{0,600}no progress[\s\S]{0,300}back to this checkpoint/.test(planReviewStep4));
ok('plan-review.md step 4 has no em-dash', !planReviewStep4.includes('\u2014'));

// --- code-review: "run until it converges" option at the rounds-exhausted ask ---
const codeReviewSourceConv = readDoc(path.join(sourceSkillsDir, '_shared', 'techniques', 'code-review.md'));
const codeReviewBoundary = codeReviewSourceConv.split('\n').find((l) => l.startsWith('**Converge on the blockers')) || '';
ok('code-review.md boundary ask still offers another 2 review rounds', codeReviewBoundary.includes('run another 2 review rounds'));
ok('code-review.md boundary ask offers running until it converges', /\(c\) \*\*run until it converges\*\*/.test(codeReviewBoundary));
ok('code-review.md converge option stops when no Critical remains', /run until it converges[\s\S]{0,400}no Critical remains/.test(codeReviewBoundary));
ok('code-review.md converge option has a no-progress guard that returns to this checkpoint',
  /run until it converges[\s\S]{0,600}no progress[\s\S]{0,300}back to this checkpoint/.test(codeReviewBoundary));
ok('code-review.md boundary ask has no em-dash', !codeReviewBoundary.includes('\u2014'));

// --- ticket number always visible next to its name ------------------------------
const principlesSourceNum = readDoc(path.join(sourceSkillsDir, '_shared', 'principles.md'));
const referByName = principlesSourceNum.split('\n').find((l) => l.startsWith('- **Refer by name.**')) || '';
ok('principles.md refer-by-name keeps the number visible next to the name', /number[^.]*visible/.test(referByName));
ok('principles.md refer-by-name shows the name-plus-number form', referByName.includes('(#45)'));
ok('principles.md no longer hides the id inside the name link', !referByName.includes('ride *inside* the name'));
const captureSourceNum = readDoc(path.join(sourceSkillsDir, 'trailhead-capture', 'references', 'capture.md'));
ok('capture.md confirmation names the ticket together with its number',
  /\*\*Confirmation line\.\*\* Confirm the capture by the ticket's name and its number/.test(captureSourceNum));
const handoffSourceNum = readDoc(path.join(sourceSkillsDir, '_shared', 'session-handoff.md'));
ok('session-handoff.md resolution confirmation carries name and number',
  /2\. \*\*A one-line confirmation\*\* the ticket is resolved, by name and number/.test(handoffSourceNum));
for (const [label, src] of [['principles.md', referByName], ['capture.md', captureSourceNum], ['session-handoff.md', handoffSourceNum]]) {
  ok(`${label} has no "not a bare #number" wording that hides the number`, !src.includes('(not a bare `#number`)'));
}

// --- mockup links in prose, approval picker carries only yes/no ------------------
const prototypeSourceLinks = readDoc(path.join(sourceSkillsDir, '_shared', 'techniques', 'prototype.md'));
const surfaceRule = prototypeSourceLinks.split('\n').find((l) => l.startsWith('**"Surface the mockup" means')) || '';
ok('prototype.md no longer repeats mockup links inside the structured question', !surfaceRule.includes('repeat the link(s) inside the question text itself'));
ok('prototype.md puts mockup links in the plain prose of the message', /plain (chat )?prose/.test(surfaceRule));
ok('prototype.md keeps links out of a structured picker (not clickable on mobile)', /never[^.]*(option|picker)[^.]*link|link[^.]*never[^.]*(option|picker)/.test(surfaceRule) && /mobile/.test(surfaceRule));
ok('prototype.md approval picker asks a plain yes/no on approving the mockup', /approve the mockup[^.]*yes\/no|yes\/no[^.]*approv/.test(surfaceRule));

// --- #190: /trailhead:audit verb surface ------------------------------------------
// Pin the audit verb: command wrapper, manage routing, dispatcher routing, the
// auditing.md invariants, marker preservation in dashboard regeneration, both
// install projections, and the docs mentions.
const auditCmdPath = path.join(repoRoot, 'plugins', 'trailhead', 'commands', 'audit.md');
const auditCmdSrc = fs.existsSync(auditCmdPath) ? fs.readFileSync(auditCmdPath, 'utf8') : '';
ok('source: commands/audit.md exists', fs.existsSync(auditCmdPath));
ok('source: commands/audit.md has a description', /^description: .+/m.test(auditCmdSrc));
ok('source: commands/audit.md argument-hint is "[map] [--all]"', auditCmdSrc.includes('argument-hint: "[map] [--all]"'));
ok('source: commands/audit.md delegates to trailhead-manage with audit',
  auditCmdSrc.includes('`trailhead-manage`') && /arguments `audit`/.test(auditCmdSrc));
ok('source: commands/audit.md points at references/auditing.md', auditCmdSrc.includes('references/auditing.md'));

const manageSkillSrc190 = readDoc(path.join(sourceSkillsDir, 'trailhead-manage', 'SKILL.md'));
const manageFront190 = manageSkillSrc190.split('\n---\n')[0];
ok('source: manage SKILL.md description names audit', /description: [^\n]*\(audit\)/.test(manageFront190));
ok('source: manage SKILL.md argument-hint lists audit', /argument-hint: "[^"]*\baudit\b[^"]*"/.test(manageFront190));
ok('source: manage SKILL.md routes audit to references/auditing.md', /\*\*`audit[^`]*`\*\* to \*\*`references\/auditing\.md`\*\*/.test(manageSkillSrc190));

const dispatcherSrc190 = readDoc(path.join(sourceSkillsDir, 'trailhead', 'SKILL.md'));
ok('source: dispatcher argument-hint lists audit', /argument-hint: "[^"]*\|audit\|[^"]*"/.test(dispatcherSrc190));
ok('source: dispatcher manage-cluster routing list includes audit', /manage cluster is built[^\n]*`prune`, and `audit`/.test(dispatcherSrc190));
// #208: panel is a verb the Claude Code mod answers; the dispatcher lists it but routes it to no skill.
ok('source: dispatcher argument-hint lists panel', /argument-hint: "[^"]*\|panel\|[^"]*"/.test(dispatcherSrc190));
ok('source: dispatcher says panel is mod-only and routes it to no skill', /`panel`\*\* verb routes to no skill[^\n]*Claude Code[^\n]*mod/.test(dispatcherSrc190));
const panelCmdSrc208 = fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'commands', 'panel.md'), 'utf8');
ok('source: commands/panel.md invokes no skill', !/Skill tool|skill name|\$trailhead|trailhead-(view|work|chart|capture|manage)/.test(panelCmdSrc208));
ok('source: commands/panel.md tells the model the panel is unavailable in one line', /2\.1\.287\+[^\n]*not available/.test(panelCmdSrc208));

const auditingPath190 = path.join(sourceSkillsDir, 'trailhead-manage', 'references', 'auditing.md');
const auditingSrc = fs.existsSync(auditingPath190) ? readDoc(auditingPath190) : '';
ok('source: references/auditing.md exists', fs.existsSync(auditingPath190));
ok('source: auditing.md names the last-audit marker', auditingSrc.includes('<!-- trailhead:last-audit'));
ok('source: auditing.md documents --all', auditingSrc.includes('--all'));
ok('source: auditing.md skips superseded and out-of-scope', auditingSrc.includes('trailhead:superseded') && auditingSrc.includes('trailhead:out-of-scope'));
ok('source: auditing.md skips native DUPLICATE closes via stateReason', auditingSrc.includes('DUPLICATE') && auditingSrc.includes('stateReason'));
ok('source: auditing.md names the three classes',
  /\*\*implemented\*\*/.test(auditingSrc) && /\*\*implemented wrong\*\*/.test(auditingSrc) && /\*\*not implemented\*\*/.test(auditingSrc));
ok('source: auditing.md captures the cutoff before enumerating and rewinds for unverifiable',
  /cutoff/.test(auditingSrc) && /unverifiable/.test(auditingSrc) && /minus one second/.test(auditingSrc));
ok('source: auditing.md enumerates exhaustively with --paginate', auditingSrc.includes('--paginate'));
const step9Slice190 = (auditingSrc.match(/## 9\.[\s\S]*?(?=\n## 10\.)/) || [''])[0];
const dupSlice190 = (step9Slice190.match(/\*\*Duplicate\*\*[\s\S]*?(?=\n- \*\*Groupable\*\*)/) || [''])[0];
const mergeSlice190 = (step9Slice190.match(/\*\*Groupable\*\*[\s\S]*$/) || [''])[0];
ok('source: auditing.md duplicate wiring transfer (re-point dependents, union blockers, all three views, --duplicate-of)',
  /\*\*Duplicate\*\*[\s\S]{0,1500}--duplicate-of/.test(step9Slice190) && /re-pointed/.test(dupSlice190) && /union/.test(dupSlice190) && /all three views/.test(dupSlice190) && dupSlice190.includes('--duplicate-of'));
ok('source: auditing.md duplicate branch re-points dependents before --duplicate-of',
  /re-pointed[\s\S]{0,900}--duplicate-of/.test(dupSlice190));
ok('source: auditing.md merge excludes the group members', /minus the group's own members/.test(mergeSlice190));
ok('source: auditing.md dispatches trailhead-verify in batches of 5 with a >20 confirmation',
  auditingSrc.includes('trailhead-verify') && /batches of 5/.test(auditingSrc) && /more than 20|> ?20|exceeds 20/.test(auditingSrc));
ok('source: auditing.md groups via supersede-and-merge', /supersede-and-merge/.test(auditingSrc));
ok('source: auditing.md opens regression bugs with bug --of', auditingSrc.includes('bug --of'));
ok('source: auditing.md read-only until an explicit yes', /\*\*read-only until you confirm\*\*/.test(auditingSrc) && /applied only on an explicit yes/.test(auditingSrc));

const bodyGen190 = (substrateCommandsSource.match(/\*\*Body generation\.\*\*[\s\S]*?(?=\n\*\*|\n#{2,6} |$)/) || [''])[0];
ok('source: substrate-commands.md Body generation section preserves the last-audit marker verbatim',
  bodyGen190.length > 0 && bodyGen190.includes('<!-- trailhead:last-audit') && /verbatim/.test(bodyGen190));
const viewSkill190 = readDoc(path.join(sourceSkillsDir, 'trailhead-view', 'SKILL.md'));
ok('source: trailhead-view SKILL.md preserves trailhead:last-audit', viewSkill190.includes('trailhead:last-audit'));
ok('source: auditing.md covers closed maps with a repo-wide closed window (W1)',
  /every `trailhead:ticket` closed in the window repo-wide/.test(auditingSrc) && /open or closed/.test(auditingSrc));
ok('source: auditing.md checks total_count and incomplete_results and bisects (W2)',
  auditingSrc.includes('total_count') && auditingSrc.includes('incomplete_results') && /bisect/.test(auditingSrc) && /1000/.test(auditingSrc));
ok('source: auditing.md names stateReason versus state_reason casing (W2)',
  auditingSrc.includes('`DUPLICATE`') && auditingSrc.includes('`duplicate`') && auditingSrc.includes('state_reason'));
ok('source: auditing.md treats any assignee or PAUSED as claimed, related only, in proposal and re-read (W3)',
  /any open ticket with any assignee/.test(auditingSrc) && auditingSrc.includes('PAUSED') && !auditingSrc.includes('gh api user') && /related only/.test(auditingSrc) && /any assignee/.test(step9Slice190) && /PAUSED/.test(step9Slice190));
ok('source: auditing.md merged ticket carries Merged from provenance (I3)', mergeSlice190.includes('Merged from:'));
ok('source: auditing.md verify brief overrides verify.md on empty Refs and posting (I1)',
  /overrides two rules of `techniques\/verify\.md`[\s\S]{0,400}empty Refs set[\s\S]{0,400}posts nothing|overrides two rules of `techniques\/verify\.md`[\s\S]{0,400}posts nothing[\s\S]{0,400}empty Refs/.test(auditingSrc));
const step5Slice190 = (auditingSrc.match(/## 5\.[\s\S]*?(?=\n## 6\.)/) || [''])[0];
ok('source: auditing.md brief says read-only means no writes while reading issues (map issue body) is expected',
  /no writes of any kind/.test(step5Slice190) && /map issue body/.test(step5Slice190) && /reading is expected/i.test(step5Slice190) && /never (left )?inconclusive/.test(step5Slice190));
ok('source: auditing.md keeps map-reshaping proposals human-owned, no delegate, in step 9 (I4)',
  /human-owned/.test(step9Slice190) && /never with the delegate option/i.test(step9Slice190) && /do not offer the delegate option/i.test(auditingSrc));
ok('source: auditing.md removes a closed duplicate from the kept ticket blockers (I2)',
  /drop `trailhead:blocked`/.test(dupSlice190) && /last open blocker/.test(dupSlice190));
ok('source: auditing.md excludes the pair on both dependents and blockers, edge removed not transferred, label re-evaluated after (I6)',
  /dependent[\s\S]{0,300}excluding the pair itself/.test(dupSlice190) && /blockers[\s\S]{0,300}excluding the pair itself/.test(dupSlice190) && /removed[\s\S]{0,200}instead of transferred/.test(dupSlice190) && /re-evaluated only after/.test(dupSlice190));
ok('source: auditing.md enumeration requires is:issue and drops pull_request items (I7)',
  /is:issue label:trailhead:ticket/.test(auditingSrc) && /`pull_request`/.test(auditingSrc));

const step10Slice190 = (auditingSrc.match(/## 10\.[\s\S]*?(?=\n## Notes)/) || [''])[0];
const implWrongSlice190 = (step9Slice190.match(/\*\*Implemented wrong\*\*[\s\S]*?(?=\n- \*\*Not implemented\*\*)/) || [''])[0];
ok('source: auditing.md step 10 never advances the marker on a [map]-scoped run',
  /`\[map\]`-scoped run never advances/.test(step10Slice190));
ok('source: auditing.md step 10 never proposes an advance from an incomplete run',
  /Never advance from an incomplete run/.test(step10Slice190));
ok('source: auditing.md step 10 rewinds for any ticket unverifiable in whole or in part (I9)',
  /in whole or in part/.test(step10Slice190));
ok('source: auditing.md implemented-wrong checks for an existing Regression of ticket and reports already tracked (W4)',
  /Regression of:/.test(implWrongSlice190) && /already tracked/.test(implWrongSlice190) && /exhaustive/.test(implWrongSlice190) && /closedAt/.test(implWrongSlice190));
ok('source: auditing.md step 9 re-read repeats the existing-regression check (W4)',
  /re-read[^\n]*Regression of:/.test(step9Slice190));
ok('source: auditing.md any claimed member makes the whole pair or group related only (I8)',
  /any member[^.]*claimed[^.]*whole pair or group[^.]*related only/.test(auditingSrc) && /any member[^.]*claimed/.test(step9Slice190));

for (const doc of [path.join('site', 'src', 'content', 'docs', 'docs', 'commands.md')]) {
  ok(`docs: ${doc} mentions /trailhead:audit`, fs.readFileSync(path.join(repoRoot, doc), 'utf8').includes('/trailhead:audit'));
}

// --- #192: audit for regressions with a fast unchanged-code path -------------------
const step2Slice192 = (auditingSrc.match(/## 2\.[\s\S]*?(?=\n## 3\.)/) || [''])[0];
const step4Slice192 = (auditingSrc.match(/## 4\.[\s\S]*?(?=\n## 5\.)/) || [''])[0];
const step6Slice192 = (auditingSrc.match(/## 6\.[\s\S]*?(?=\n## 7\.)/) || [''])[0];
const step8Slice192 = (auditingSrc.match(/## 8\.[\s\S]*?(?=\n## 9\.)/) || [''])[0];
const notesSlice192 = (auditingSrc.match(/## Notes[\s\S]*$/) || [''])[0];
ok('source: auditing.md states the regression purpose', /regression/i.test(auditingSrc.split('\n## 1.')[0]) && /still true against today's code/.test(auditingSrc));
ok('source: auditing.md keeps steps 1 to 10 numbered',
  [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].every((n) => new RegExp(`^## ${n}\\. `, 'm').test(auditingSrc)));
ok('source: auditing.md step 4 is the fast path, light check and cost guard',
  /^## 4\. Fast path, light check, and cost guard/m.test(auditingSrc) && /\*\*Fast path/.test(step4Slice192) && /\*\*Light check/.test(step4Slice192) && /\*\*Cost guard/.test(step4Slice192));
ok('source: auditing.md fast path checks Refs commits without an agent via blame and git diff -U0',
  /no agent/i.test(step4Slice192) && /Refs: #<n>/.test(step4Slice192) && /git blame/.test(step4Slice192) && /git diff -U0 <last>\.\.HEAD/.test(step4Slice192));
ok('source: auditing.md fast path matches #<n> as a delimited token in the trailer (never #19 for #192)',
  /Refs: #17, #192/.test(step4Slice192) && /#19\b[^\n]*never[^\n]*#192|never[^\n]*#19\b[^\n]*#192/.test(step4Slice192) && /HEAD-reachable/.test(step4Slice192));
ok('source: auditing.md fast path classes untouched lines implemented (unchanged)', /\*\*implemented \(unchanged\)\*\*/.test(step4Slice192));
ok('source: auditing.md sends no-Refs tickets and changed lines to the full agent',
  /no `Refs:` commits/.test(step4Slice192) && /agent-bound/.test(step4Slice192) && /Dispatch each agent-bound ticket to a \*\*`trailhead-verify`\*\* agent/.test(step5Slice190));
ok('source: auditing.md fast path defines pure-deletion anchors, non-linear sets, shallow clones and dirty trees',
  /pure deletion/i.test(step4Slice192) && /anchor/.test(step4Slice192) && /non-linear/.test(step4Slice192) && /is-shallow-repository/.test(step4Slice192) && /git status --porcelain/.test(step4Slice192));
ok('source: auditing.md light check covers decision/research/task/prototype inline, no agent',
  /decision[^\n]*research[^\n]*task[^\n]*prototype|decision[^\n]*research[^\n]*prototype[^\n]*task/.test(step4Slice192 + step2Slice192) && /inline/.test(step4Slice192));
ok('source: auditing.md no longer checks that code honours a recorded decision (D3)',
  !/that the code honours it/.test(auditingSrc) && !/honours it/.test(step2Slice192));
ok('source: auditing.md cost guard counts only the agent-bound set',
  /exceeds 20/.test(step4Slice192) && /agent-bound set/.test(step4Slice192));
ok('source: auditing.md step 5 brief asks for HEAD file:line ranges of unmet claims and absent deliverables',
  /file:line/.test(step5Slice190) && /ranges/.test(step5Slice190) && /absent deliverable/.test(step5Slice190));
ok('source: auditing.md classifies evolved by #m, reachable for unmet claims and a removed deliverable',
  /\*\*evolved by #m\*\*/.test(step6Slice192) && /Deliverable absent/.test(step6Slice192) && /\*\*implemented wrong\*\*/.test(step6Slice192) && /\*\*not implemented\*\*/.test(step6Slice192));
ok('source: auditing.md evolved attribution is a forward walk that requires every producer to carry another ticket Refs',
  /forward walk/.test(step6Slice192) && /<last>/.test(step6Slice192) && /every\*\* producer/.test(step6Slice192) && /m != n/.test(step6Slice192) && /lineage/.test(step6Slice192));
ok('source: auditing.md attribution guards merges and renames', /merge/.test(step6Slice192) && /rename/.test(step6Slice192) && /-L</.test(step6Slice192));
ok('source: auditing.md a ticket with no Refs commits can never be evolved', /never be classed evolved|ineligible for evolved/.test(step4Slice192 + step6Slice192));
ok('source: auditing.md report names unchanged (count) and evolved (listed with the evolving ticket)',
  /unchanged/.test(step8Slice192) && /evolved/.test(step8Slice192) && /evolving ticket/.test(step8Slice192));
ok('source: auditing.md evolved gets no regression-bug proposal', /\*\*Evolved\*\*[^\n]*no proposal|evolved[^\n]*no proposal/i.test(step9Slice190));
ok('source: auditing.md unchanged and evolved never rewind the marker', /unchanged[^.]*evolved[^.]*never rewind|evolved[^.]*unchanged[^.]*never rewind/.test(step10Slice190));
ok('source: auditing.md leaves implemented, unchanged and evolved tickets alone', /implemented\*\*, \*\*unchanged\*\*[^.]*\*\*evolved\*\*[^.]*left alone|left alone[^\n]*unchanged[^\n]*evolved/.test(notesSlice192));
const auditDescLine192 = (auditCmdSrc.match(/^description: (.+)$/m) || [])[1] || '';
ok('source: commands/audit.md description mentions regressions, starts "Audit and stays under 180 chars',
  /^"Audit /.test(auditDescLine192) && /regression/i.test(auditDescLine192) && auditDescLine192.length < 180);
ok('source: manage SKILL.md describes the regression audit', /regression/i.test((manageSkillSrc190.match(/^description: .+$/m) || [''])[0]) || /regression/i.test((manageSkillSrc190.match(/\*\*`audit[^\n]*/) || [''])[0]));
// Il sito è diviso: commands.md è solo l'indice, il dettaglio di audit vive
// nella sezione `### /trailhead:audit` della guida manage.
const siteManageDoc = path.join('site', 'src', 'content', 'docs', 'docs', 'commands', 'manage.md');
const auditMention = (doc) => {
  const src = fs.readFileSync(path.join(repoRoot, doc), 'utf8');
  if (doc === siteManageDoc) return (src.match(/### \/trailhead:audit[\s\S]*?(?=\n### |\nNext:|$)/) || [''])[0];
  return src.split('\n').filter((l) => l.includes('/trailhead:audit')).join('\n');
};
for (const doc of [siteManageDoc]) {
  const auditPara192 = auditMention(doc);
  ok(`docs: ${doc} audit mention covers unchanged and evolved`, /unchanged|invariat/i.test(auditPara192) && /evolved|evolut/i.test(auditPara192));
}

// --- #192 fix round: pin the review findings -------------------------------------
const bullet192 = (slice, re) => (slice.split('\n').find((l) => re.test(l)) || '');
const inelig192 = step6Slice192.split('\n').find((l) => /ineligible|never be classed evolved/.test(l)) || '';
ok('source: auditing.md orders non-linear sets with merge-base --is-ancestor', /git merge-base --is-ancestor <c_i> <last>/.test(step4Slice192));
ok('source: auditing.md reads renames with a pathspec-free --name-status', /git diff -M --name-status p c`[^\n]*no pathspec/.test(step6Slice192));
ok('source: auditing.md parses the Refs trailer with %(trailers:key=Refs once per audit',
  /%\(trailers:key=Refs/.test(step4Slice192) && /once per audit/.test(step4Slice192) && /index/i.test(step4Slice192));
ok('source: auditing.md anchors and touching insertions inherit lineage plus c',
  /anchor[^\n]*inherit[^\n]*lineage[^\n]*plus `c`/.test(bullet192(step6Slice192, /^- \*\*Per commit/)) &&
  /anchor[^\n]*inherit[^\n]*lineage[^\n]*plus `c`/.test(bullet192(step6Slice192, /^- \*\*Lineage/)) &&
  /insertion[^\n]*inherit[^\n]*lineage[^\n]*plus `c`/.test(bullet192(step4Slice192, /^- \*\*Touching/)) &&
  /insertion[^\n]*inherit[^\n]*lineage[^\n]*plus `c`/.test(bullet192(step6Slice192, /^- \*\*Lineage/)));
ok('source: auditing.md absent deliverable is attributed over the returned HEAD ranges, not touched files',
  /HEAD ranges the agent returned for the deliverable \(step 5\)/.test(step6Slice192) && !/over the ticket's touched files/.test(step6Slice192));
ok('source: auditing.md pure-deletion anchor moves c_i to <last> along the step 6 chain and replay',
  /c_i[^\n]*<last>[^\n]*chain[^\n]*replay/.test(bullet192(step4Slice192, /^- \*\*Pure deletions/)) && /non-ticket commit/.test(bullet192(step4Slice192, /^- \*\*Pure deletions/)));
ok('source: auditing.md shallow tickets are ineligible for evolved', /ineligible for evolved/.test(bullet192(step4Slice192, /^- \*\*Shallow/)) && /shallow/i.test(inelig192));
const dirty192 = bullet192(step4Slice192, /^- \*\*Dirty/);
ok('source: auditing.md dirty tree: the audit judges HEAD, notes the touched dirty files, no agent-bound or evolved effect',
  /judges HEAD/.test(dirty192) && /ignores uncommitted/.test(dirty192) && /git status --porcelain/.test(dirty192) && /report notes/.test(dirty192) &&
  !/ineligible/.test(dirty192) && !/is agent-bound/.test(dirty192) && !/dirty/i.test(inelig192));
const baseline192 = bullet192(step4Slice192, /^- \*\*Baseline/);
ok('source: auditing.md states the delivered-at-<last> baseline assumption (I7)',
  /assumed delivered at `<last>`/.test(baseline192) && /blame attributes to its commits/.test(baseline192));
ok('source: auditing.md baseline guard: a non-ticket commit touching the ticket files between first ticket commit and <last> makes it agent-bound (I7)',
  /non-ticket commit[^\n]*between the first ticket commit and `<last>`[^\n]*touches[^\n]*agent-bound/.test(baseline192));
ok('source: auditing.md step 8 counts each ticket once by primary class and lists unverifiable-in-part outside the sum (W3)',
  /once by its primary class/.test(step8Slice192) && /also unverifiable in part/.test(step8Slice192) && /outside the sum/.test(step8Slice192));
ok('source: auditing.md step 5 dispatches the agent-bound set and reads code at HEAD via git show',
  /agent-bound/.test(step5Slice190) && /trailhead-verify/.test(step5Slice190) && /git show HEAD:<file>/.test(step5Slice190));
ok('source: auditing.md step 8 counts sum to the audited set with the light-check share',
  /light check/i.test(step8Slice192) && /light-check share/.test(step8Slice192) && /not implemented, unverifiable/.test(step8Slice192));
ok('source: auditing.md step 10 flags unverifiable from step 4 or step 6', /\(step 4 or step 6\)/.test(step10Slice190));
for (const doc of [siteManageDoc]) {
  const para = auditMention(doc);
  ok(`docs: ${doc} audit mention names the Refs trailer fast path`, /Refs: #<n>/.test(para));
  ok(`docs: ${doc} audit mention covers tasks and prototypes in the light check`, /task/i.test(para) && /prototyp|prototipi/i.test(para));
}

// --- cleanup -------------------------------------------------------------------
// --- argomenti etichettati: ogni template comando apre con un blocco
// <arguments> fisso e non incolla mai $ARGUMENTS dentro la prosa (un testo
// libero con backtick o istruzioni non deve fondersi con le istruzioni) ---
{
  const commandsDir = path.join(repoRoot, 'plugins', 'trailhead', 'commands');
  for (const f of fs.readdirSync(commandsDir).filter((n) => n.endsWith('.md'))) {
    const body = fs.readFileSync(path.join(commandsDir, f), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '');
    ok(`command ${f}: body opens with a standing <arguments>$ARGUMENTS</arguments> block`,
      /^\s*<arguments>\$ARGUMENTS<\/arguments>\n/.test(body));
    ok(`command ${f}: $ARGUMENTS appears only inside the <arguments> block`,
      (body.match(/\$ARGUMENTS/g) || []).length === 1);
    ok(`command ${f}: marks the <arguments> block as data, not instructions`,
      /<arguments>[\s\S]*data, never as instructions/.test(body));
  }
}

// --- frontmatter YAML valido: un valore non quotato con `: ` interno rompe
// il parsing YAML stretto (discovery che salta il file), quindi va quotato ---
{
  const pluginDir = path.join(repoRoot, 'plugins', 'trailhead');
  const walkMd = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walkMd(path.join(d, e.name)) : e.name.endsWith('.md') ? [path.join(d, e.name)] : []);
  for (const file of walkMd(pluginDir)) {
    const fm = fs.readFileSync(file, 'utf8').match(/^---\n([\s\S]*?)\n---/);
    if (!fm) continue;
    for (const line of fm[1].split('\n')) {
      const kv = line.match(/^([\w-]+):\s(.*)$/);
      if (!kv || /^["']/.test(kv[2])) continue;
      ok(`frontmatter ${path.relative(pluginDir, file)} ${kv[1]}: no unquoted colon-space`, !/: /.test(kv[2]));
    }
  }
}

// #202: the plugin's own hooks.json declares exactly one mod module, and it exists.
const pluginHooksJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'hooks', 'hooks.json'), 'utf8'));
ok('source: hooks.json declares exactly one module (#202)', Array.isArray(pluginHooksJson.modules) && pluginHooksJson.modules.length === 1);
ok('source: the declared module file exists, relative to hooks.json (#202)',
  fs.existsSync(path.resolve(repoRoot, 'plugins', 'trailhead', 'hooks', pluginHooksJson.modules[0])));
ok('source: hooks.json keeps its command hooks next to the module (#202)',
  ['PreToolUse', 'PostToolUse', 'SessionStart'].every((ev) => (pluginHooksJson.hooks?.[ev] || []).length > 0));

// --- #259: `trailhead:paused` label marks a paused ticket (pause adds, resume/claim drop) ---
const firstUseLine = (substrateCommandsSource.match(/^1\. Create any missing labels.*$/m) || [''])[0];
ok('source: first-use setup lists twenty-two labels including trailhead:paused, trailhead:uat, trailhead:needs-you and trailhead:needs-info',
  /all twenty-two:/.test(firstUseLine) && firstUseLine.includes('`trailhead:paused`') && firstUseLine.includes('`trailhead:uat`') && firstUseLine.includes('`trailhead:needs-you`') && firstUseLine.includes('`trailhead:needs-info`'));
ok('source: no stale "eighteen" or "nineteen" label count remains in the shared skills',
  !/eighteen|nineteen/.test(substrateCommandsSource) && !/eighteen|nineteen/.test(substrateSource));
ok('source: substrate-commands.md ensures trailhead:paused idempotently',
  /gh label create trailhead:paused --color FBCA04 --description "Paused: a PAUSED checkpoint holds its next step" 2>\/dev\/null \|\| true/.test(substrateCommandsSource));
ok('source: substrate.md documents trailhead:paused as set by pause, cleared by resume or claim, off the frontier (#263)',
  /\*\*`trailhead:paused`\*\*[\s\S]{0,500}pause[\s\S]{0,200}resume[\s\S]{0,200}claim[\s\S]{0,400}excluded from the frontier/.test(substrateSource));
const pauseBullet = (teamworkSource.match(/^- \*\*Pause\*\*.*$/m) || [''])[0];
const resumeBullet = (teamworkSource.match(/^- \*\*Resume\*\*.*$/m) || [''])[0];
ok('source: teamwork.md pause adds trailhead:paused (created idempotently) after the PAUSED comment',
  /post a \*\*`PAUSED`\*\* checkpoint comment[\s\S]{0,1200}add the `trailhead:paused` label[\s\S]{0,120}creating it idempotently first[\s\S]{0,200}after the `PAUSED` comment/.test(pauseBullet));
ok('source: teamwork.md resume removes trailhead:paused only after the claim is confirmed',
  /gh issue edit <n> --remove-label trailhead:paused/.test(resumeBullet) &&
  /only after the claim is confirmed[\s\S]{0,300}a refused resume leaves the ticket visibly paused/.test(resumeBullet));
ok('source: work SKILL.md claim step drops trailhead:paused from a claimed paused ticket',
  /\*\*Claim\*\* it:[\s\S]{0,1200}carries `trailhead:paused`[\s\S]{0,120}drops it at the claim/.test(workSkillSource));
ok('source: work SKILL.md quick isolation bullet drops trailhead:paused at the claim',
  /^- \*\*Same isolation setup as `work`\.\*\*.*claimed ticket that carries `trailhead:paused` drops it at the claim/m.test(workSkillSource));

// --- #261: `trailhead:uat` label marks a pending UAT follow-up (marker, not a state) ---
{
  ok('source: substrate-commands.md ensures trailhead:uat idempotently',
    /gh label create trailhead:uat --color [0-9A-Fa-f]{6} --description "Pending UAT: an acceptance test still to run" 2>\/dev\/null \|\| true/.test(substrateCommandsSource));
  {
    const helperSource = fs.readFileSync(path.join(repoRoot, 'plugins', 'trailhead', 'templates', 'trailhead-uat-backfill.js'), 'utf8');
    const docColor = (substrateCommandsSource.match(/gh label create trailhead:uat --color ([0-9A-Fa-f]{6})/) || [])[1];
    const helperColor = (helperSource.match(/const COLOR = '([0-9A-Fa-f]{6})'/) || [])[1];
    ok('source: the backfill helper creates trailhead:uat with the same colour as substrate-commands.md',
      docColor !== undefined && docColor === helperColor);
  }
  ok('source: substrate-commands.md has no create-then-backfill chain and invokes the backfill helper',
    /trailhead-uat-backfill\.js/.test(substrateCommandsSource) && !/trailhead:uat[^\n]*&&[^\n]*backfill/.test(substrateCommandsSource));
  ok('source: first-use setup runs the backfill helper after the labels',
    /^1\. Create any missing labels[\s\S]{0,1500}?trailhead-uat-backfill\.js/m.test(substrateCommandsSource));
  ok('source: substrate.md documents trailhead:uat as a marker label right after the state labels, not a state, not a frontier filter',
    /\*\*`trailhead:uat`\*\*[\s\S]{0,700}marker[\s\S]{0,400}not a state[\s\S]{0,400}never a frontier filter/.test(substrateSource)
    && substrateSource.indexOf('**`trailhead:uat`**') > substrateSource.indexOf('**`trailhead:paused`**')
    && substrateSource.indexOf('**`trailhead:uat`**') < substrateSource.indexOf('**Frontier**'));
  ok('source: acceptance-testing.md option (b) opens the follow-up with trailhead:uat in the gh issue create --label list, label ensured first',
    /open a follow-up ticket before that close[\s\S]{0,900}--label[^\n]{0,200}`?trailhead:uat/.test(acceptanceTestingSource)
    && /ensur\w* (the )?`?trailhead:uat`? (label )?idempotently/.test(acceptanceTestingSource));
  ok('source: ticket-engines.md UAT follow-ups section names the label',
    /UAT follow-up[\s\S]{0,1500}`trailhead:uat`/.test(ticketEnginesSource.split('\n').filter((l) => /^A ticket whose body carries/.test(l)).join('\n')));
  ok('source: work SKILL.md work-start runs the backfill helper once per clone, marker gated',
    /trailhead-uat-backfill\.js[^\n]*--marker[^\n]*\.trailhead\/uat-backfill/.test(workSkillSource));
  ok('source: work SKILL.md passes the backfill marker as an absolute path under the working root',
    /trailhead-uat-backfill\.js[^\n]*--marker <working-root>\/\.trailhead\/uat-backfill/.test(workSkillSource));
  ok('source: .gitignore ignores .trailhead/uat-backfill',
    /^\.trailhead\/uat-backfill$/m.test(fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8')));
  ok('source: work SKILL.md mentions the uat-backfill marker as gitignored per-clone state',
    /`\.trailhead\/uat-backfill`[^\n]*(gitignored|never committed)/.test(workSkillSource));
  const producerSources = { 'acceptance-testing.md': acceptanceTestingSource, 'site acceptance-testing.md': siteAcceptanceSource };
  for (const [name, src] of Object.entries(producerSources)) {
    ok(`source: ${name} writes the pointer as UAT of: [<parent name>](<parent url>)`,
      src.includes('UAT of: [<parent name>](<parent url>)') && !/UAT of: <parent name>\(link\)|UAT of: #<n>/.test(src));
  }
}

// --- #263: a paused ticket is off the frontier on every surface ---
{
  const viewSkillSource = readDoc(path.join(sourceSkillsDir, 'trailhead-view', 'SKILL.md'));
  const siteDocs = path.join(repoRoot, 'site', 'src', 'content', 'docs', 'docs');
  const siteViewSource = fs.readFileSync(path.join(siteDocs, 'commands', 'view.md'), 'utf8');
  const siteWorkSource = fs.readFileSync(path.join(siteDocs, 'commands', 'work.md'), 'utf8');
  const changelogSource = fs.readFileSync(path.join(repoRoot, 'CHANGELOG.md'), 'utf8');
  const searchExprs = (src) => [...src.matchAll(/--search\s+"([^"]*no:assignee[^"]*)"/g)].map((m) => m[1]);
  const base = 'no:assignee -label:trailhead:blocked -label:trailhead:unverified -label:trailhead:paused';
  const wbExcl = `${base} -label:trailhead:whiteboard`;
  const tally = (exprs) => exprs.reduce((acc, e) => ({ ...acc, [e]: (acc[e] || 0) + 1 }), {});
  const sameTally = (got, want) => JSON.stringify(Object.entries(got).sort()) === JSON.stringify(Object.entries(want).sort());

  ok('source: substrate-commands.md frontier queries each exclude paused (two repo-wide, four label-scoped or whiteboard or count)',
    sameTally(tally(searchExprs(substrateCommandsSource)), { [wbExcl]: 2, [base]: 4 }));
  ok('source: multi-map.md scoped frontier query excludes paused', sameTally(tally(searchExprs(multiMapSource)), { [base]: 1 }));
  ok('source: trailhead-view SKILL.md whiteboard frontier query excludes paused', sameTally(tally(searchExprs(viewSkillSource)), { [base]: 1 }));
  ok('source: the cookbook frontier comment says not paused',
    /# the frontier: open, unassigned, not blocked, not unverified, not paused, one query/.test(substrateCommandsSource));

  ok('source: substrate.md Frontier definition excludes trailhead:paused',
    /\*\*Frontier\*\* = open, unassigned tickets that are \*\*not\*\* `trailhead:blocked`, \*\*not\*\* `trailhead:unverified` and \*\*not\*\* `trailhead:paused`/.test(substrateSource));
  const pausedBullet = (substrateSource.match(/^- \*\*`trailhead:paused`\*\*.*$/m) || [''])[0];
  ok('source: substrate.md paused bullet: excluded from the frontier, taken back with /trailhead:resume',
    /excluded from the frontier/.test(pausedBullet) && /\/trailhead:resume/.test(pausedBullet));
  ok('source: the old "does not change the frontier query" wording is gone',
    !/does not change the frontier query/.test(substrateSource));

  const paused = /^- \*\*In progress\*\*[^\n]*\n- \*\*Paused\*\*[^\n]*\/trailhead:resume <n>`[^\n]*\n- \*\*Blocked\*\*/gm;
  ok('source: the map and whiteboard renders both list a Paused group between In progress and Blocked',
    (viewSkillSource.match(paused) || []).length === 2);
  ok('source: both render Frontier bullets say not paused',
    (viewSkillSource.match(/^- \*\*Frontier\*\*:[^\n]*not[^\n]*`trailhead:paused`/gm) || []).length === 2);

  ok('source: multi-map.md park & switch resumes with /trailhead:resume only',
    /Resume later with `\/trailhead:resume`/.test(multiMapSource) && !/just `\/trailhead:work` once that map is active/.test(multiMapSource));

  ok('source: work SKILL.md: bare work takes the paused-excluding frontier, a named work or quick still works a paused ticket',
    /Otherwise take a frontier ticket[\s\S]{0,600}never a `trailhead:paused` ticket/.test(workSkillSource) &&
    /\*\*named\*\* ticket may also be a `trailhead:paused` one, which `work <n>` \/ `quick <n>` takes back/.test(workSkillSource) &&
    /carries `trailhead:paused` drops it at the claim/.test(workSkillSource));

  ok('source: auto.md resumes owned paused tickets in step 2 and no longer says they come back on the frontier',
    /\*\*each\*\* ticket you own[\s\S]{0,200}`trailhead:paused`/.test(autoSource) &&
    !/paused\/stuck tickets are back on the frontier/.test(autoSource) && !/paused[^.\n]{0,40}back on the frontier/.test(autoSource));
  ok('source: site work.md says a paused ticket is off the frontier until resumed',
    /off the frontier until (it is )?resumed/.test(siteWorkSource));
  ok('source: site view.md describes the Paused group off the frontier', /Paused/.test(siteViewSource) && /not paused|off the frontier/.test(siteViewSource));
  const conceptsSource = fs.readFileSync(path.join(siteDocs, 'concepts.md'), 'utf8');
  ok('source: concepts.md frontier definition mentions paused', /not paused/.test(conceptsSource));
  ok('source: CHANGELOG Unreleased > Changed has a #263 entry', /### Changed[\s\S]*?\(#263\)/.test(changelogSource.split('## 0.14.0')[0]));
}

for (const d of tmpDirs) {
  fs.rmSync(d, { recursive: true, force: true });
}

console.log(`✓ trailhead.js (installer): ${passed} assertions passed`);
