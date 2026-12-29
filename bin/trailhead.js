#!/usr/bin/env node
'use strict';
// trailhead installer: places the skill, commands, hooks, and templates into
// an agent's config dir, and registers the hooks in settings.json.
// No dependencies. Idempotent. Usage:
//   npx @marcomigozzi/trailhead                install (auto-detects the CLI on your PATH; asks if it can't tell)
//   npx @marcomigozzi/trailhead --claude       force install for Claude Code (~/.claude or $CLAUDE_CONFIG_DIR)
//   npx @marcomigozzi/trailhead --codex        force install for Codex ($CODEX_HOME or ~/.codex)
//   npx @marcomigozzi/trailhead --symlink      dev install (symlink to the package, live edits; Claude only)
//   npx @marcomigozzi/trailhead --uninstall
//   npx @marcomigozzi/trailhead --dir=/path/to/configdir
//
// Multi-host: host layout/behaviour comes from bin/lib/host-descriptor.js
// (the descriptor table for claude/codex) and, for Codex, the artifact
// projection in bin/lib/codex-projection.js (engine text rewrites, prompt
// generation). With no --codex/--claude flag the host is auto-detected from
// the CLIs on $PATH; the interactive prompt only fires when that is ambiguous.
//
// Post-install check (#182): just before printing the final ✓, both
// installers run bin/lib/install-verify.js's verifyInstall against what's
// actually on disk (and, for the registered hook targets, what's actually in
// the host's registry file). A gap fails the run loudly instead of a silent
// ✓; a registered target that depends on an env var this process doesn't
// have set prints as a ⚠ warning alongside the ✓, not a failure.

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawnSync } = require('child_process');

const { getHost, configDirFor, codexVersionGate } = require('./lib/host-descriptor.js');
const { codexLayout, convertToCodex, injectCodexAdapterHeader, codexAgentsYaml, codexClusterAgentsYaml, codexHookEntries, enableCodexHooksFeature, codexAgentTomlPlan, codexVerbSkillPlan, enableCodexMultiAgentV2Feature } = require('./lib/codex-projection.js');
const { sharedCoreFiles, claudeVerifySpec, codexVerifySpec, verifyInstall, formatVerifyFailure, formatVerifyWarnings } = require('./lib/install-verify.js');
const { readSettingsText, readHookSettings } = require('./lib/settings-file.js');

const PKG = path.resolve(__dirname, '..');
const SRC = path.join(PKG, 'plugins', 'trailhead');

// Enumerate the engine skill dirs shipped under plugins/trailhead/skills: the
// dispatcher, the cluster skills, and the shared core. A subdir qualifies when
// it is `_shared` (the shared core, no SKILL.md) or contains a SKILL.md, so a
// stray empty dir is skipped and a new cluster is picked up automatically.
function engineSkillDirs() {
  const skillsRoot = path.join(SRC, 'skills');
  if (!fs.existsSync(skillsRoot)) return [];
  return fs.readdirSync(skillsRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((name) => name === '_shared' || fs.existsSync(path.join(skillsRoot, name, 'SKILL.md')))
    .sort();
}

// Every subdirectory shipped under plugins/trailhead/skills, with no SKILL.md
// filter (unlike engineSkillDirs). This is the EXPECTED skill set the
// post-install check verifies against, so a cluster whose SKILL.md failed to
// copy is caught as missing rather than silently dropped from the set.
function shippedSkillDirs() {
  const skillsRoot = path.join(SRC, 'skills');
  if (!fs.existsSync(skillsRoot)) return [];
  return fs.readdirSync(skillsRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

// The shared-core file list, single-sourced from the source copy of
// _shared/load-first.md (see install-verify.js's sharedCoreFiles). Read at
// verify time by each installer; a missing file yields just load-first.md.
function readSharedCoreFiles() {
  let loadFirstText = '';
  try { loadFirstText = fs.readFileSync(path.join(SRC, 'skills', '_shared', 'load-first.md'), 'utf8'); } catch { /* missing: falls back to just load-first.md */ }
  return sharedCoreFiles(loadFirstText);
}

// Sweep every trailhead-owned skill dir under a skills root, by name: the
// dispatcher (`trailhead`), the shared core (`_shared`), and every
// `trailhead-<cluster|verb>` sibling. Clears a prior layout's stale dirs (an
// old monolith fallback, a removed cluster, a renamed verb skill) the current
// install no longer ships, so a re-install or /trailhead:update never leaves a
// dangling skill. The skills root is shared with other plugins, so only
// trailhead's own names are touched, never the whole dir.
function sweepTrailheadSkills(skillsRoot) {
  rmrf(path.join(skillsRoot, 'trailhead'));
  rmrf(path.join(skillsRoot, '_shared'));
  if (!fs.existsSync(skillsRoot)) return;
  for (const f of fs.readdirSync(skillsRoot)) {
    if (f.startsWith('trailhead-')) rmrf(path.join(skillsRoot, f));
  }
}

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const useSymlink = has('--symlink');
const uninstall = has('--uninstall');
const dirArg = (args.find((a) => a.startsWith('--dir=')) || '').split('=')[1];

// --- usage / arg guard --------------------------------------------------------
// Single source for the flag list (mirrors the header comment above) so
// --help/-h and the unknown-flag error both print the same text.
const USAGE = `Usage:
  npx @marcomigozzi/trailhead                install (auto-detects the CLI on your PATH; asks if it can't tell)
  npx @marcomigozzi/trailhead --claude       force install for Claude Code (~/.claude or $CLAUDE_CONFIG_DIR)
  npx @marcomigozzi/trailhead --codex        force install for Codex ($CODEX_HOME or ~/.codex)
  npx @marcomigozzi/trailhead --symlink      dev install (symlink to the package, live edits; Claude only)
  npx @marcomigozzi/trailhead --uninstall
  npx @marcomigozzi/trailhead --dir=/path/to/configdir
  npx @marcomigozzi/trailhead --help, -h     print this usage`;

function printUsage(stream) {
  stream.write(USAGE + '\n');
}

// Help wins: if a help flag is present anywhere, print usage and exit 0 even
// if an unknown flag is also present.
if (has('--help') || has('-h')) {
  printUsage(process.stdout);
  process.exit(0);
}

// Unknown-flag guard: any `-`-prefixed arg not on this recognised list (or a
// recognised value-prefix) is rejected up front, instead of silently falling
// through into a default install (#136). `--host=` is legacy and tolerated
// (ignored; auto-detect wins instead).
const RECOGNISED_FLAGS = new Set(['--symlink', '--uninstall', '--codex', '--claude', '--help', '-h']);
const RECOGNISED_PREFIXES = ['--dir=', '--host='];
const unknownArg = args.find((a) =>
  a.startsWith('-') && !RECOGNISED_FLAGS.has(a) && !RECOGNISED_PREFIXES.some((p) => a.startsWith(p)));
if (unknownArg) {
  process.stderr.write(`unknown option: ${unknownArg}\n`);
  printUsage(process.stderr);
  process.exit(2);
}

const rmrf = (p) => fs.rmSync(p, { recursive: true, force: true });
const ensure = (p) => fs.mkdirSync(p, { recursive: true });
// Lenient: only for files the installer never writes back. A user settings file
// goes through lib/settings-file.js, which refuses what it cannot read (#456).
const readJSON = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return {}; } };
const writeJSON = (p, o) => { ensure(path.dirname(p)); fs.writeFileSync(p, JSON.stringify(o, null, 2) + '\n'); };

// --- readCodexModels ---------------------------------------------------------
// Resolve the merged models.codex.* config for the Codex agent-TOML projection:
// the project-local .trailhead/config.json (found by walking up from cwd, capped
// at 8 levels) overlaid on the Codex-side global at <codexHome>/trailhead/config.json,
// project winning per key. Never throws: any missing/malformed file just
// contributes nothing.
function findProjectConfig(startDir) {
  let dir = startDir;
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, '.trailhead', 'config.json');
    if (fs.existsSync(candidate)) return readJSON(candidate);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return {};
}

function readCodexModels(codexHome) {
  try {
    const projectCfg = findProjectConfig(process.cwd()) || {};
    const globalCfg = readJSON(path.join(codexHome, 'trailhead', 'config.json')) || {};
    const globalCodex = globalCfg.models && typeof globalCfg.models === 'object' && typeof globalCfg.models.codex === 'object' && globalCfg.models.codex ? globalCfg.models.codex : {};
    const projectCodex = projectCfg.models && typeof projectCfg.models === 'object' && typeof projectCfg.models.codex === 'object' && projectCfg.models.codex ? projectCfg.models.codex : {};
    // #323: una layer con plan ma senza grill implica grill = plan, prima del merge.
    const { withImplicitGrill } = require(path.join(SRC, 'hooks', 'lib', 'model-defaults-review.js'));
    return { ...withImplicitGrill(globalCodex), ...withImplicitGrill(projectCodex) };
  } catch {
    return {};
  }
}

// --- host resolution -------------------------------------------------------
// Explicit --codex / --claude win outright. With neither, the host is
// auto-detected from the CLIs on $PATH: exactly one found -> install for it,
// no question; ambiguous (none, or several) on an interactive TTY -> ask; an
// ambiguous non-interactive run (npx/CI, or --dir=) falls back to claude so
// scripted installs never hang on a prompt nobody can answer.
const KNOWN_HOSTS = ['claude', 'codex']; // preference order for the fallback; mirrors host-descriptor HOSTS

// True if an executable named `bin` sits in one of $PATH's directories. No
// child process: we just probe each PATH entry for an executable file.
function isOnPath(bin, env = process.env) {
  for (const dir of (env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    try {
      fs.accessSync(path.join(dir, bin), fs.constants.X_OK);
      return true;
    } catch { /* not here, keep looking */ }
  }
  return false;
}

function detectInstalledHosts(env = process.env) {
  return KNOWN_HOSTS.filter((name) => isOnPath(name, env));
}

function promptForHost(detected = []) {
  const mark = (name) => (detected.includes(name) ? '  (detected)' : '');
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(
      'Install trailhead for which host?\n' +
        `  1) Claude Code${mark('claude')} (default)\n` +
        `  2) Codex${mark('codex')}\n> `,
      (answer) => {
        rl.close();
        const choice = String(answer).trim().toLowerCase();
        resolve(choice === '2' || choice === 'codex' ? 'codex' : 'claude');
      }
    );
  });
}

async function resolveHostName() {
  const wantCodex = has('--codex');
  const wantClaude = has('--claude');
  if (wantCodex && wantClaude) {
    console.error('Pass only one of --codex or --claude.');
    process.exit(1);
  }
  if (wantCodex) return 'codex';
  if (wantClaude) return 'claude';

  // No explicit flag: auto-detect from the CLIs on $PATH.
  const detected = detectInstalledHosts();
  if (detected.length === 1) {
    console.log(`Detected ${getHost(detected[0]).label} on your PATH; installing for it.`);
    return detected[0];
  }
  // --dir= alone signals scripted/automation usage (tests, CI harnesses), even
  // when stdin happens to be a TTY, so it never triggers the prompt. Ambiguous
  // (0 or 2+ CLIs) + interactive -> ask; otherwise fall back to claude.
  if (process.stdin.isTTY && !dirArg) {
    return promptForHost(detected);
  }
  return 'claude';
}

// --- Claude adapter (unchanged behaviour) -----------------------------------
function claudePaths(configDir) {
  return {
    commands: path.join(configDir, 'commands', 'trailhead'),
    hooksDir: path.join(configDir, 'hooks'),
    templates: path.join(configDir, 'trailhead', 'templates'),
    agents: path.join(configDir, 'agents'),
    settings: path.join(configDir, 'settings.json'),
  };
}
// The Bash guard modules. They are shipped, but only require()d by the
// merged trailhead-bash-guards.js (one process per Bash call), never registered
// on their own. Legacy installs registered each one; the installers strip those.
const BASH_GUARD_MODULES = ['trailhead-commit-guard.js', 'trailhead-secret-guard.js', 'trailhead-install-guard.js', 'trailhead-search-guard.js', 'trailhead-body-guard.js', 'trailhead-canvas-link-guard.js', 'trailhead-labels-guard.js', 'trailhead-test-guard.js', 'trailhead-outward-guard.js', 'trailhead-facet-guard.js'];
// Every hook script copied into the hooks dir (shipped runtime files).
const HOOK_FILES = [...BASH_GUARD_MODULES, 'trailhead-bash-guards.js', 'trailhead-issue-injection-scanner.js', 'trailhead-secret-read-guard.js', 'trailhead-mockup-link-guard.js', 'trailhead-mockup-link-stop.js', 'trailhead-check-update.js'];
// The registered entrypoints: the shipped files that must appear in
// settings.json / hooks.json (everything but the require()d guard modules).
const ENTRYPOINT_FILES = HOOK_FILES.filter((f) => !BASH_GUARD_MODULES.includes(f));
// Runtime libs the hook scripts require (trailhead-commit-guard.js does
// require('./lib/commit-message-check.js'); several guards (grep `lib/shell-scan`:
// search, secret-read, secret, install, lib/unmodelled.js) do
// require('./lib/shell-scan.js'), #135 follow-up; trailhead-body-guard.js and trailhead-secret-guard.js both do
// require('./lib/gh-subcommand.js'), #153 follow-up; trailhead-secret-guard.js
// also does require('./lib/body-sources.js'), #210; trailhead-check-update.js
// does require('./lib/model-defaults-review.js'), which in turn reads the
// sibling model-defaults.json, #186; both mockup-link hooks do
// require('./lib/mockup-link.js'); trailhead-check-update.js also does
// require('./lib/trailhead-git-env.js'), a byte-identical copy of
// templates/trailhead-git-env.js, #349; model-defaults-review.js does
// require('./trailhead-runtime-dir.js'), likewise a copy of the template,
// #371); the secret guard, lib/unmodelled.js and the install guard require the shared
// wrapper table lib/wrappers.js, #374; the secret-read guard does require('./lib/secret-read-exempt.js'),
// #376; the secret-read and commit guards do require('./lib/git-globals.js'), #375; trailhead-check-update.js does require('./lib/statusline-active.js'), #398; the secret-read guard also loads
// lib/name-only-positions.js, #454, and
// lib/indirect-secret-names.js, #455. Copied by name, never a recursive sweep: the Claude hooks/lib dir is
// shared with other plugins, so we must not clobber a co-tenant's lib nor ship our own *.test.js files.
const HOOK_LIB_FILES = ['commit-message-check.js', 'shell-scan.js', 'gh-subcommand.js', 'body-sources.js', 'unmodelled.js', 'wrappers.js', 'model-defaults-review.js', 'model-defaults.json', 'inherit-session.js', 'model-route.js', 'mockup-link.js', 'gh-auth-preflight.js', 'trailhead-git-env.js', 'trailhead-runtime-dir.js', 'secret-read-exempt.js', 'git-globals.js', 'statusline-active.js', 'name-only-positions.js', 'indirect-secret-names.js'];
// search-guard is Claude-Code-specific (#169), and so is mockup-link-guard
// (it gates the AskUserQuestion tool, which Codex lacks): excluded from both
// the Codex hook copy and the Codex verify spec's expected hookFiles, so a
// healthy Codex install is never flagged for a script it never ships. Same for
// canvas-link-guard: Design canvas artifacts do not exist on Codex, whose
// --guards list leaves it out on purpose.
const CODEX_HOOK_EXCLUDE = ['trailhead-search-guard.js', 'trailhead-canvas-link-guard.js', 'trailhead-mockup-link-guard.js'];
// mockup-link-stop is its Codex twin (a Stop hook reading the final reply):
// Claude Code gates the AskUserQuestion call instead, so it is neither copied
// nor expected on a Claude install.
const CLAUDE_HOOK_EXCLUDE = ['trailhead-mockup-link-stop.js'];
const claudeShippedHooks = () => HOOK_FILES.filter((f) => !CLAUDE_HOOK_EXCLUDE.includes(f));
const claudeEntrypoints = () => ENTRYPOINT_FILES.filter((f) => !CLAUDE_HOOK_EXCLUDE.includes(f));
const codexShippedHooks = () => HOOK_FILES.filter((f) => !CODEX_HOOK_EXCLUDE.includes(f));
const codexEntrypoints = () => ENTRYPOINT_FILES.filter((f) => !CODEX_HOOK_EXCLUDE.includes(f));

// Copy the hook scripts and their runtime libs into a destination hooks dir
// (Claude's ~/.claude/hooks or Codex's skills/trailhead/hooks). Shared by both
// install paths so the lib copy can never drift from the script copy again.
// Place the allow-listed hook scripts into destHooksDir. Normal install copies
// (+chmod so the exec bit is set regardless of the source mode); a --symlink dev
// install links each file per-file into the package source so hook edits are
// live too, matching skills/commands. Never symlink the whole hooks/ dir: it is
// shared with other plugins, so only the curated allowlist is touched. rmrf the
// dest first so a reinstall over an existing file or symlink never hits EEXIST.
function copyHookScripts(destHooksDir, { useSymlink = false, exclude = [] } = {}) {
  ensure(destHooksDir);
  // rmrf the dest first, always: a reinstall that finds its source gone must
  // still remove whatever an earlier install left behind, not just skip the
  // copy and leave a stale file in place.
  const put = (src, dest) => {
    rmrf(dest);
    if (!fs.existsSync(src)) return;
    if (useSymlink) {
      fs.symlinkSync(src, dest, 'file');
    } else {
      fs.copyFileSync(src, dest);
      fs.chmodSync(dest, 0o755);
    }
  };
  for (const f of HOOK_FILES.filter((f) => !exclude.includes(f))) put(path.join(SRC, 'hooks', f), path.join(destHooksDir, f));
  if (HOOK_LIB_FILES.length) {
    const libDest = path.join(destHooksDir, 'lib');
    ensure(libDest);
    for (const f of HOOK_LIB_FILES) put(path.join(SRC, 'hooks', 'lib', f), path.join(libDest, f));
  }
}

function place(src, dest, symlink) {
  rmrf(dest);
  ensure(path.dirname(dest));
  if (symlink) fs.symlinkSync(src, dest, 'dir');
  else fs.cpSync(src, dest, { recursive: true });
}

// The committed engine agents (plugins/trailhead/agents/trailhead-*.md). On a
// Claude install they must register as user subagent types under
// <configDir>/agents/, so the engine can dispatch each technique to its
// trailhead-<technique> agent and honour config.models.<key>; without them
// every technique falls back to running inline on the session model (the
// per-technique model split silently never applies). The agents dir is shared
// with the user's own agents and other plugins, so touch trailhead's own files
// by name only, never the whole dir (mirrors the skills/hooks discipline).
function agentFileNames() {
  const dir = path.join(SRC, 'agents');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.startsWith('trailhead-') && f.endsWith('.md'));
}
function sweepTrailheadAgents(agentsDir) {
  if (!fs.existsSync(agentsDir)) return;
  for (const f of fs.readdirSync(agentsDir)) {
    if (f.startsWith('trailhead-') && f.endsWith('.md')) rmrf(path.join(agentsDir, f));
  }
}
// Place the engine agents into destAgentsDir by name (copy, or per-file symlink
// under a --symlink dev install so agent edits are live). Returns the names
// placed. rmrf each dest first so a reinstall over a file or symlink never
// hits EEXIST.
function copyAgentFiles(destAgentsDir, { useSymlink = false } = {}) {
  const names = agentFileNames();
  if (!names.length) return names;
  ensure(destAgentsDir);
  for (const f of names) {
    const src = path.join(SRC, 'agents', f);
    const dest = path.join(destAgentsDir, f);
    rmrf(dest);
    if (useSymlink) fs.symlinkSync(src, dest, 'file');
    else fs.copyFileSync(src, dest);
  }
  return names;
}

// The hook events each host's install and uninstall edit.
const CLAUDE_HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'SessionStart'];
const CODEX_HOOK_EVENTS = [...CLAUDE_HOOK_EVENTS, 'Stop'];

function addHook(s, event, matcher, command) {
  s.hooks = s.hooks || {};
  s.hooks[event] = s.hooks[event] || [];
  const present = s.hooks[event].some((g) => (g.hooks || []).some((h) => (h.command || '').includes(command)));
  if (present) return false;
  let group = s.hooks[event].find((g) => g.matcher === matcher);
  if (!group) { group = { matcher, hooks: [] }; s.hooks[event].push(group); }
  group.hooks = [...(group.hooks || []), { type: 'command', command }];
  return true;
}
function stripHook(s, event, substr) {
  if (!s.hooks || !s.hooks[event]) return;
  for (const g of s.hooks[event]) g.hooks = (g.hooks || []).filter((h) => !(h.command || '').includes(substr));
  s.hooks[event] = s.hooks[event].filter((g) => (g.hooks || []).length);
}

// Drop the per-guard PreToolUse registrations an earlier install made (and the
// pre-#169 Codex search-guard one): the merged entrypoint replaces all of them.
function stripLegacyBashGuards(s) {
  for (const f of BASH_GUARD_MODULES) stripHook(s, 'PreToolUse', f);
}

function uninstallClaude(configDir) {
  const P = claudePaths(configDir);
  // Refuse a settings file we could not write back faithfully, before anything is removed (#456).
  readHookSettings(P.settings, CLAUDE_HOOK_EVENTS);
  // Sweep every trailhead-owned skill dir (current set + any stale dir a prior
  // layout left that this package no longer ships), never the shared dir itself.
  sweepTrailheadSkills(path.join(configDir, 'skills'));
  [P.commands, path.join(configDir, 'trailhead')].forEach(rmrf);
  // Remove trailhead's own agents by name; the agents dir is shared, so never
  // rmrf the whole dir (same discipline as skills/hooks).
  sweepTrailheadAgents(P.agents);
  HOOK_FILES.forEach((f) => rmrf(path.join(P.hooksDir, f)));
  // Remove only trailhead's own lib files by name: the hooks/lib dir is shared
  // with other plugins, so never rmrf the whole dir.
  HOOK_LIB_FILES.forEach((f) => rmrf(path.join(P.hooksDir, 'lib', f)));
  const s = readHookSettings(P.settings, CLAUDE_HOOK_EVENTS);
  stripLegacyBashGuards(s);
  stripHook(s, 'PreToolUse', 'trailhead-bash-guards.js');
  stripHook(s, 'PreToolUse', 'trailhead-secret-read-guard.js');
  stripHook(s, 'PreToolUse', 'trailhead-mockup-link-guard.js');
  stripHook(s, 'PostToolUse', 'trailhead-issue-injection-scanner.js');
  stripHook(s, 'SessionStart', 'trailhead-check-update.js');
  writeJSON(P.settings, s);
  console.log(`trailhead uninstalled from ${configDir}`);
}

function installClaude(configDir, { useSymlink }) {
  const P = claudePaths(configDir);
  // Refuse a settings file we could not write back faithfully, before anything is placed (#456).
  readHookSettings(P.settings, CLAUDE_HOOK_EVENTS);
  const hookCmd = (name) => `node "${path.join(P.hooksDir, name)}"`;

  // Place each engine skill dir as a sibling under configDir/skills so the
  // ../_shared/ and ../trailhead-<cluster>/ relative refs resolve. The skills
  // dir is shared with other plugins: place by name, never touch the whole dir.
  // Migration: sweep any stale trailhead-owned skill dirs from a prior layout
  // (an old monolith, a removed cluster) before laying the current set down, so
  // an update over an old install leaves no dangling skill. The skills dir is
  // shared with other plugins: place by name, never touch the whole dir.
  const skillDirs = engineSkillDirs();
  sweepTrailheadSkills(path.join(configDir, 'skills'));
  for (const name of skillDirs) {
    place(path.join(SRC, 'skills', name), path.join(configDir, 'skills', name), useSymlink);
  }
  place(path.join(SRC, 'commands'), P.commands, useSymlink);
  place(path.join(SRC, 'templates'), P.templates, useSymlink);
  copyHookScripts(P.hooksDir, { useSymlink, exclude: CLAUDE_HOOK_EXCLUDE });
  // Register the engine agents as Claude subagents: sweep any stale
  // trailhead-*.md first (a removed/renamed agent), then place the current set
  // by name. This is what makes config.models.<key> take effect on the
  // skills/npm channel; without it every technique runs inline (see
  // agentFileNames above). The agents dir is shared, so only our names are
  // touched.
  sweepTrailheadAgents(P.agents);
  const agentFiles = copyAgentFiles(P.agents, { useSymlink });
  // version marker: serve al check-update hook per la versione installata (canale npm)
  const pkgVersion = (readJSON(path.join(SRC, '.claude-plugin', 'plugin.json')).version || '').trim();
  if (pkgVersion) {
    ensure(path.join(configDir, 'trailhead'));
    fs.writeFileSync(path.join(configDir, 'trailhead', 'VERSION'), pkgVersion + '\n');
  }

  const s = readHookSettings(P.settings, CLAUDE_HOOK_EVENTS);
  // Migration: an earlier install registered each Bash guard on its own; the
  // merged entrypoint below replaces all six.
  stripLegacyBashGuards(s);
  const added = [
    addHook(s, 'PreToolUse', 'Bash', hookCmd('trailhead-bash-guards.js')),
    addHook(s, 'PreToolUse', 'Read|Bash', hookCmd('trailhead-secret-read-guard.js')),
    addHook(s, 'PreToolUse', 'AskUserQuestion', hookCmd('trailhead-mockup-link-guard.js')),
    addHook(s, 'PostToolUse', 'Bash', hookCmd('trailhead-issue-injection-scanner.js')),
    addHook(s, 'SessionStart', '', hookCmd('trailhead-check-update.js')),
  ].some(Boolean);
  writeJSON(P.settings, s);

  // Verify the install actually landed before reporting success (#182): a
  // filesystem-only check, run just before the ✓ line, that never trusts the
  // copy/write calls above to have succeeded silently.
  const spec = claudeVerifySpec(configDir, {
    skillDirs: shippedSkillDirs(),
    sharedFiles: readSharedCoreFiles(),
    hookFiles: claudeShippedHooks(),
    entrypointFiles: claudeEntrypoints(),
    hookLibFiles: HOOK_LIB_FILES,
    env: process.env,
    home: os.homedir(),
  });
  const { missing, unverified } = verifyInstall(spec);
  if (missing.length) {
    console.error(formatVerifyFailure('Claude Code', configDir, { missing, unverified }));
    process.exitCode = 1;
    return;
  }

  console.log(`✓ trailhead installed for Claude Code → ${configDir}`);
  console.log(`  skills    → ${path.join(configDir, 'skills')}/  (${skillDirs.join(', ')})${useSymlink ? '  (symlink)' : ''}`);
  console.log(`  commands  → ${P.commands}  (/trailhead:*)`);
  console.log(`  agents    → ${P.agents}/  (${agentFiles.length} agent(s): trailhead-*)${useSymlink ? '  (symlink)' : ''}`);
  console.log(`  hooks     → ${P.hooksDir}/  (${added ? 'registered' : 'already present'} in settings.json)`);
  console.log(`  templates → ${P.templates}`);
  console.log('\nRestart or reload your agent to pick up the commands, then run /trailhead to start.');
  console.log('Note: the commit guard now runs on every git commit (conventional + no Co-Authored-By).');
  for (const w of formatVerifyWarnings(unverified)) console.log(w);
}

// --- Codex adapter -----------------------------------------------------------
// Codex has a native subagent toolkit (the multi_agent tools, on by default at
// the floor). trailhead installs as one native Codex skill under
// skills/trailhead/: the engine text is projected with convertToCodex +
// codexSkillAdapterHeader, and agents/openai.yaml (codexAgentsYaml) registers
// it for explicit-only `$trailhead <verb>` invocation.
// Base multi_agent fan-out needs no manifest, but when models.codex.* is set
// per technique, the installer projects those pins into per-technique
// trailhead-<technique>.toml files under the real ~/.codex/agents/ dir
// (codexAgentTomlPlan) and enables features.multi_agent_v2 so Codex honours
// them; with no models.codex.* set, subagents still inherit the session model.

// Recursively copy plugins/trailhead/skills/trailhead into destDir, applying
// convertToCodex to every .md file (and prepending the adapter header to the
// top-level SKILL.md). Mirrors the source tree shape (references/, references/techniques/, ...).
function copySkillConverted(srcDir, destDir, isRoot) {
  ensure(destDir);
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copySkillConverted(srcPath, destPath, false);
    } else if (entry.name.endsWith('.md')) {
      const raw = fs.readFileSync(srcPath, 'utf8');
      let converted = convertToCodex(raw);
      if (isRoot && entry.name === 'SKILL.md') {
        // Inject the adapter header AFTER the YAML frontmatter so the
        // frontmatter stays at the top and Codex registers the skill (#40).
        converted = injectCodexAdapterHeader(converted);
      }
      fs.writeFileSync(destPath, converted);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

// Read the canonical command surface from plugins/trailhead/commands/*.md:
// each file's basename is the verb; its frontmatter description/argument-hint
// (when present) ride along as the Codex prompt shim's discoverability metadata.
// Single-sources the verb list so the Codex shims never drift from the commands.
function readCommandVerbs() {
  const dir = path.join(SRC, 'commands');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => {
      const raw = fs.readFileSync(path.join(dir, f), 'utf8');
      return { verb: f.slice(0, -3), description: unquoteYamlScalar(fmValue(raw, 'description')), argumentHint: unquoteYamlScalar(fmValue(raw, 'argument-hint')) };
    })
    .sort((a, b) => a.verb.localeCompare(b.verb));
}

// Unquote a YAML double-quoted scalar. Applied to both the agent .md and the
// commands/*.md frontmatter, since either may wrap values in double quotes.
// Leaves a plain/unquoted scalar untouched, so this is safe to apply
// unconditionally.
function unquoteYamlScalar(v) {
  if (typeof v !== 'string' || v.length < 2 || v[0] !== '"' || v[v.length - 1] !== '"') return v;
  return v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

// Read the 8 committed agent sources from plugins/trailhead/agents/*.md: each
// file's basename is the agent's name; frontmatter description/tools ride
// along, and `body` is the markdown after the closing frontmatter `---`.
// Single-sources the Codex agent-TOML projection so it never drifts from the
// committed agent prose. Mirrors readCommandVerbs's shape. Pure fs; kept out
// of codex-projection.js, which must stay fs-free.
function readAgentDefs() {
  const dir = path.join(SRC, 'agents');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.startsWith('trailhead-') && f.endsWith('.md'))
    .map((f) => {
      const raw = fs.readFileSync(path.join(dir, f), 'utf8');
      const fm = /^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/.exec(raw);
      const body = fm ? raw.slice(fm[0].length) : raw;
      return {
        name: f.slice(0, -3),
        description: unquoteYamlScalar(fmValue(raw, 'description')),
        tools: fmValue(raw, 'tools'),
        body,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Extract one frontmatter scalar's raw value verbatim (an already-valid YAML
// scalar re-serialises unchanged). Looks only inside the leading ---...--- block.
// Returns undefined when the key is absent or its value is empty.
function fmValue(md, key) {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  const block = fm ? fm[1] : '';
  const m = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(block);
  if (!m) return undefined;
  const v = m[1].trim();
  return v === '' ? undefined : v;
}

// Best-effort `codex --version` probe for the install-time floor gate. Returns
// the raw version string, or null when codex is not on PATH / errors out.
function detectCodexVersion() {
  try {
    const r = spawnSync('codex', ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (r.error || r.status !== 0) return null;
    return String(r.stdout || r.stderr || '').trim() || null;
  } catch {
    return null;
  }
}

function installCodex(configDir, { useSymlink }) {
  // Floor gate (decision #27): refuse to project onto a Codex below the
  // multi_agent floor; warn (but proceed) when the version can't be read.
  const gate = codexVersionGate(detectCodexVersion());
  if (!gate.proceed) {
    console.error(`✗ ${gate.message}`);
    process.exitCode = 1;
    return;
  }
  if (gate.undetermined) console.warn(`⚠ ${gate.message}`);

  const L = codexLayout(configDir);
  // Refuse a settings file we could not write back faithfully, before anything is placed (#456).
  readHookSettings(L.hooksJson, CODEX_HOOK_EVENTS);
  readSettingsText(L.configToml);

  if (useSymlink) {
    console.log('Note: on Codex, --symlink links the verbatim artifacts (hooks, templates) into the package source for live edits; the skill files are text-converted at install, so they are written (projected), not linked.');
  }

  // Migration: sweep the pre-#25 layout AND the #42 prompt shims that never
  // surfaced as Codex slash commands (#46): prompts/trailhead*.md + the
  // trailhead/ engine dir. Removing them on every (re)install cleans up an
  // upgrade from the shim layout.
  rmrf(path.join(L.promptsDir, 'trailhead.md'));
  for (const f of (fs.existsSync(L.promptsDir) ? fs.readdirSync(L.promptsDir) : [])) {
    if (f.startsWith('trailhead-')) rmrf(path.join(L.promptsDir, f));
  }
  // La stessa cartella ospita la config globale di Codex: un aggiornamento non deve cancellarla.
  for (const f of (fs.existsSync(L.legacyEngineDir) ? fs.readdirSync(L.legacyEngineDir) : [])) {
    if (f !== 'config.json') rmrf(path.join(L.legacyEngineDir, f));
  }

  // Sweep the whole engine + any prior per-verb skills, then project fresh.
  sweepTrailheadSkills(L.skillsRoot);

  // Project each engine skill dir (dispatcher + 5 clusters + _shared) as a
  // sibling under skills/, converting text and injecting the adapter header into
  // each top-level SKILL.md. The ../_shared/ relative refs survive conversion and
  // resolve as siblings (decision #54). _shared has no SKILL.md, so no header.
  const engineDirs = engineSkillDirs();
  for (const name of engineDirs) {
    copySkillConverted(path.join(SRC, 'skills', name), path.join(L.skillsRoot, name), true);
  }

  // Templates (verbatim, never converted), bundled inside the skill dir so
  // ${CLAUDE_PLUGIN_ROOT}/templates resolves to ~/.codex/skills/trailhead/templates.
  place(path.join(SRC, 'templates'), L.templatesDir, useSymlink);

  // agents/openai.yaml: UI metadata + explicit-only invocation (no auto-trigger).
  ensure(L.agentsDir);
  fs.writeFileSync(L.agentsYaml, codexAgentsYaml());
  // Each cluster skill also gets explicit-only UI metadata (never auto-invoked).
  for (const name of engineDirs) {
    if (name === 'trailhead' || name === '_shared') continue;
    const dir = path.join(L.skillsRoot, name, 'agents');
    ensure(dir);
    fs.writeFileSync(path.join(dir, 'openai.yaml'), codexClusterAgentsYaml(name));
  }

  // Per-verb discoverability (#46): one thin Codex skill per verb
  // (skills/trailhead-<verb>/, invocable as $trailhead-<verb>), each delegating
  // to $trailhead <verb>. Codex custom prompts (~/.codex/prompts/) never surface
  // as slash commands, so per-verb skills carry the surface, exactly as GSD does.
  // Verbs come from the canonical commands/*.md so the surfaces never drift.
  // Skip any verb whose skill dir would collide with a projected cluster skill
  // (e.g. verb `work` vs the trailhead-work cluster): the cluster skill is its
  // own $trailhead-<name> entry. Compute the skip-set from the projected dirs.
  const clusterDirNames = new Set(engineDirs);
  const verbList = readCommandVerbs().filter((c) => !clusterDirNames.has(`trailhead-${c.verb}`));
  const verbSkillPlan = codexVerbSkillPlan(configDir, verbList);
  for (const d of verbSkillPlan.dirs) ensure(path.join(d, 'agents'));
  for (const w of verbSkillPlan.writes) fs.writeFileSync(w.path, w.content);

  const pkgVersion = (readJSON(path.join(SRC, '.claude-plugin', 'plugin.json')).version || '').trim();
  if (pkgVersion) fs.writeFileSync(L.versionFile, pkgVersion + '\n');

  // Hooks: copy the guard scripts this host actually uses into the skill dir
  // and register them in ~/.codex/hooks.json (same shape as Claude's
  // settings.json hooks block). search-guard is excluded: it is
  // Claude-Code-specific (see codexHookEntries), so it is neither copied nor
  // registered here.
  copyHookScripts(L.hooksScriptsDir, { useSymlink, exclude: CODEX_HOOK_EXCLUDE });
  const h = readHookSettings(L.hooksJson, CODEX_HOOK_EVENTS);
  // Migration: strip a pre-#169 search-guard registration. Its target is
  // always gone now (search-guard is never copied to Codex), so a prior
  // install's stale entry would otherwise fail the post-install check below.
  stripLegacyBashGuards(h);
  for (const e of codexHookEntries(L.hooksScriptsDir)) addHook(h, e.event, e.matcher, e.command);
  writeJSON(L.hooksJson, h);

  // Feature flag: Codex gates the hook bus behind features.hooks = true.
  let current = readSettingsText(L.configToml);
  const updatedToml = enableCodexHooksFeature(current);
  let featureManual = false;
  if (updatedToml && typeof updatedToml === 'string') {
    ensure(path.dirname(L.configToml));
    fs.writeFileSync(L.configToml, updatedToml);
    current = updatedToml;
  } else if (updatedToml && updatedToml.unsafe) {
    featureManual = true;
  }

  // Per-technique agent registry: project ALL 9 committed agents
  // (readAgentDefs, sourced from plugins/trailhead/agents/*.md) as
  // trailhead-<technique>.toml under the real ~/.codex/agents/ dir, uniformly.
  // A keyed technique (plan/execute/research/review/debug/verify/codebase-map/grill)
  // carries its models.codex.<key> pin (merged project + global config) when
  // set, else is pin-less; fix tracks the models.codex.execute pin.
  // Sweep only trailhead's own files first, so a stale pin from a prior
  // install (or a removed technique) never lingers, without touching the
  // user's other custom-agent TOMLs.
  const codexModels = readCodexModels(configDir);
  ensure(L.codexAgentsDir);
  for (const f of fs.readdirSync(L.codexAgentsDir)) {
    if (/^trailhead-.*\.toml$/.test(f)) rmrf(path.join(L.codexAgentsDir, f));
  }
  const plan = codexAgentTomlPlan(configDir, codexModels, readAgentDefs());
  for (const w of plan.writes) fs.writeFileSync(w.path, w.content);

  // Feature flag: Codex gates per-subagent model pinning behind
  // features.multi_agent_v2 = true. All 7 agent TOMLs are normally projected
  // (pinned or pin-less), so v2 is enabled on every healthy Codex install: the
  // adapter's §D runtime detection expects a trailhead agent_type registry,
  // pins or not. Still guarded on writes so a degenerate case (no agent .md
  // found, zero writes) never flips the flag on with an empty registry.
  let featureManualV2 = false;
  if (plan.writes.length > 0) {
    const updatedTomlV2 = enableCodexMultiAgentV2Feature(current);
    if (updatedTomlV2 && typeof updatedTomlV2 === 'string') {
      ensure(path.dirname(L.configToml));
      fs.writeFileSync(L.configToml, updatedTomlV2);
    } else if (updatedTomlV2 && updatedTomlV2.unsafe) {
      featureManualV2 = true;
    }
  }

  // Verify the install actually landed before reporting success (#182),
  // mirroring installClaude's check.
  const spec = codexVerifySpec(configDir, {
    skillDirs: shippedSkillDirs(),
    sharedFiles: readSharedCoreFiles(),
    hookFiles: codexShippedHooks(),
    entrypointFiles: codexEntrypoints(),
    hookLibFiles: HOOK_LIB_FILES,
    env: process.env,
    home: os.homedir(),
  });
  const { missing, unverified } = verifyInstall(spec);
  if (missing.length) {
    console.error(formatVerifyFailure('Codex', configDir, { missing, unverified }));
    process.exitCode = 1;
    return;
  }

  console.log(`✓ trailhead installed for Codex → ${configDir}`);
  console.log(`  skill     → ${L.skillDir}/  (invoke $trailhead)`);
  console.log(`  templates → ${L.templatesDir}/`);
  console.log(`  verb skills → ${L.skillsRoot}/trailhead-<verb>/  (${verbSkillPlan.dirs.length} discoverability skills: invoke $trailhead-<verb>)`);
  console.log(`  hooks     → ${L.hooksScriptsDir}/  (registered in hooks.json)`);
  {
    const pinned = plan.writes.filter((w) => w.content.includes('\nmodel = '));
    const pinsNote = pinned.length > 0
      ? `${pinned.length} pinned: ${pinned.map((w) => w.name + '.toml').join(', ')}`
      : 'no models.codex.* set, all pin-less (session model)';
    console.log(`  agents    → ${L.codexAgentsDir}/  (${plan.writes.length} agent(s) projected; ${pinsNote})`);
  }
  console.log('\nRestart or reload Codex to pick up the skill, then run $trailhead to start.');
  // The trust prompt only fires once the feature flag is on. When we could not
  // edit config.toml, the hooks stay inert until the user sets it by hand, so
  // don't reassure them about a trust review that won't happen yet.
  if (featureManual) {
    console.log(`  ⚠ could not edit ${L.configToml} automatically; add \`features.hooks = true\` under [features] by hand, then Codex will ask you to trust trailhead's hooks on next start.`);
  } else {
    console.log('Note: Codex will ask you to trust trailhead\'s hooks on next start (feature `features.hooks`).');
  }
  if (featureManualV2) {
    console.log(`  ⚠ could not edit ${L.configToml} automatically, add \`features.multi_agent_v2 = true\` under [features] by hand to let Codex honour the projected model pins.`);
  }
  for (const w of formatVerifyWarnings(unverified)) console.log(w);
}

function uninstallCodex(configDir) {
  const L = codexLayout(configDir);
  // Refuse a settings file we could not write back faithfully, before anything is removed (#456).
  readHookSettings(L.hooksJson, CODEX_HOOK_EVENTS);
  // Sweep the dispatcher, _shared, the clusters, and the per-verb skills.
  sweepTrailheadSkills(L.skillsRoot);
  // sweep any pre-#25 layout AND the #42 prompt shims from prompts/
  rmrf(path.join(L.promptsDir, 'trailhead.md'));
  for (const f of (fs.existsSync(L.promptsDir) ? fs.readdirSync(L.promptsDir) : [])) {
    if (f.startsWith('trailhead-')) rmrf(path.join(L.promptsDir, f));
  }
  rmrf(L.legacyEngineDir);
  // Sweep trailhead's own per-technique model-pin TOMLs, never the user's
  // other custom-agent TOMLs in the same dir.
  if (fs.existsSync(L.codexAgentsDir)) {
    for (const f of fs.readdirSync(L.codexAgentsDir)) {
      if (/^trailhead-.*\.toml$/.test(f)) rmrf(path.join(L.codexAgentsDir, f));
    }
  }
  // Strip trailhead's entries from hooks.json, but only if it already exists
  // (uninstall must never create it). Leave features.hooks and
  // features.multi_agent_v2 in config.toml untouched: the user may rely on
  // them for other hooks/agents, mirroring how uninstallClaude leaves
  // settings.json flags alone.
  if (fs.existsSync(L.hooksJson)) {
    const h = readHookSettings(L.hooksJson, CODEX_HOOK_EVENTS);
    // The merged Bash guard entry, plus every legacy per-guard registration
    // (commit, secret, install, body, and the pre-#169 search-guard one).
    stripHook(h, 'PreToolUse', 'trailhead-bash-guards.js');
    stripLegacyBashGuards(h);
    stripHook(h, 'PreToolUse', 'trailhead-secret-read-guard.js');
    stripHook(h, 'PostToolUse', 'trailhead-issue-injection-scanner.js');
    stripHook(h, 'Stop', 'trailhead-mockup-link-stop.js');
    stripHook(h, 'SessionStart', 'trailhead-check-update.js');
    writeJSON(L.hooksJson, h);
  }
  console.log(`trailhead uninstalled from ${configDir}`);
}

// --- main --------------------------------------------------------------------
async function main() {
  const host = await resolveHostName();
  const configDir = dirArg || configDirFor(host);

  if (uninstall) {
    if (host === 'codex') uninstallCodex(configDir);
    else uninstallClaude(configDir);
    return;
  }

  if (host === 'codex') installCodex(configDir, { useSymlink });
  else installClaude(configDir, { useSymlink });
}

main().catch((e) => { console.error(e.message); process.exit(1); });
