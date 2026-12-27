#!/usr/bin/env node
// The installer never replaces a user settings file it could not read (#456).
// Run: node unreadable-settings.test.js. No framework, drives the real CLI
// against temp dirs like trailhead.test.js.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

const installerPath = path.join(__dirname, 'trailhead.js');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'th-settings-'));
let seq = 0;
const newDir = () => { const d = path.join(tmpRoot, String(seq++)); fs.mkdirSync(d); return d; };

function run(dir, ...flags) {
  const r = spawnSync(process.execPath, [installerPath, ...flags, `--dir=${dir}`], { cwd: tmpRoot, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// Every path under dir with its content (an unreadable file is listed by name).
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { out[p] = 'dir'; walk(p); continue; }
      try { out[p] = fs.readFileSync(p, 'utf8'); } catch { out[p] = 'unreadable'; }
    }
  };
  walk(dir);
  return JSON.stringify(out);
}

const SECRET = 'sekret-value-123';
const TRAILING_COMMA = `{\n  "model": "opus",\n  "env": {"A": "${SECRET}"},\n}\n`;
const USER_HOOK = { type: 'command', command: 'echo mine' };

// Runs the installer expecting a refusal that names the file and changes nothing.
function refuses(label, dir, file, ...flags) {
  const before = snapshot(dir);
  const r = run(dir, ...flags);
  ok(`${label}: exits 1`, r.status === 1);
  ok(`${label}: stderr names the file`, r.stderr.includes(file));
  ok(`${label}: no success message`, !/✓|trailhead uninstalled/.test(r.stdout));
  ok(`${label}: nothing on disk changed`, snapshot(dir) === before);
  ok(`${label}: the file content is not echoed`, !(r.stdout + r.stderr).includes(SECRET));
  return r;
}

const CASES = [
  { host: '--claude', file: 'settings.json' },
  { host: '--codex', file: 'hooks.json' },
];
const BAD_CONTENT = {
  'trailing comma': TRAILING_COMMA,
  // V8 quotes the source text in this error, so it is the one that could leak a value.
  'bad token': `{"env": {"A": "${SECRET}"}, oops}`,
  truncated: '{"model": "op',
  'not an object': '["model"]',
  'null document': 'null',
  'hooks is a list': '{"model": "opus", "hooks": []}',
  'event is not a list': '{"model": "opus", "hooks": {"PreToolUse": {"x": 1}}}',
  'group is not an object': '{"model": "opus", "hooks": {"PreToolUse": [null]}}',
  'group hooks is not a list': '{"model": "opus", "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": {}}]}}',
  'hook is not an object': '{"model": "opus", "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [null]}]}}',
  'command is not a string': '{"model": "opus", "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [{"command": 1}]}]}}',
};

for (const { host, file } of CASES) {
  for (const [name, content] of Object.entries(BAD_CONTENT)) {
    const dir = newDir();
    fs.writeFileSync(path.join(dir, file), content);
    refuses(`${host} install, ${name}`, dir, file, host);
  }

  // Update and uninstall over an existing install: skills and hooks stay in place.
  const installed = newDir();
  ok(`${host} setup: installs`, run(installed, host).status === 0);
  fs.writeFileSync(path.join(installed, file), TRAILING_COMMA);
  refuses(`${host} update, trailing comma`, installed, file, host);
  refuses(`${host} uninstall, trailing comma`, installed, file, host, '--uninstall');

  // A path that exists but cannot be read as a file.
  const asDir = newDir();
  fs.mkdirSync(path.join(asDir, file));
  refuses(`${host} install, settings path is a directory`, asDir, file, host);
}

{
  const dir = newDir();
  fs.writeFileSync(path.join(dir, 'settings.json'), '{"hooks": {"PreToolUse": {"x": 1}}}');
  ok('a wrong hooks shape names the key', refuses('--claude shape', dir, 'settings.json', '--claude').stderr.includes('hooks.PreToolUse'));
}

{
  const dir = newDir();
  fs.mkdirSync(path.join(dir, 'config.toml'));
  refuses('--codex install, unreadable config.toml', dir, 'config.toml', '--codex');
}

// --- still works -------------------------------------------------------------

for (const { host, file } of CASES) {
  for (const [name, content] of [['missing', null], ['empty', ''], ['blank', ' \n'], ['byte order mark', '\uFEFF{"model": "opus"}'], ['null hooks', '{"model": "opus", "hooks": null}'], ['group without hooks', '{"model": "opus", "hooks": {"PostToolUse": [{"matcher": "Bash"}]}}']]) {
    const dir = newDir();
    if (content !== null) fs.writeFileSync(path.join(dir, file), content);
    ok(`${host} install, ${name} file: succeeds`, run(dir, host).status === 0);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    ok(`${host} install, ${name} file: hooks registered`, saved.hooks.PreToolUse.length > 0);
    ok(`${host} install, ${name} file: other keys kept`, !(content || '').includes('model') || saved.model === 'opus');
  }

  // An event trailhead never touches may have any shape; a user hook that shares our group stays.
  const dir = newDir();
  const p = path.join(dir, file);
  fs.writeFileSync(p, JSON.stringify({ model: 'opus', hooks: { Custom: { x: 1 }, PreToolUse: [{ matcher: 'Bash', hooks: [USER_HOOK] }] } }));
  ok(`${host} install over a valid file: succeeds`, run(dir, host).status === 0);
  ok(`${host} uninstall over a valid file: succeeds`, run(dir, host, '--uninstall').status === 0);
  const left = JSON.parse(fs.readFileSync(p, 'utf8'));
  ok(`${host}: user settings survive install and uninstall`, left.model === 'opus' && left.hooks.Custom.x === 1);
  ok(`${host}: the user hook in a shared group survives`, JSON.stringify(left.hooks.PreToolUse) === JSON.stringify([{ matcher: 'Bash', hooks: [USER_HOOK] }]));
}

{
  const dir = newDir();
  ok('--codex uninstall with no hooks.json: succeeds', run(dir, '--codex', '--uninstall').status === 0);
  ok('--codex uninstall never creates hooks.json', !fs.existsSync(path.join(dir, 'hooks.json')));
}

{
  // A linked settings file is updated through the link, never replaced by a copy.
  const dir = newDir();
  const target = path.join(newDir(), 'real.json');
  const link = path.join(dir, 'settings.json');
  fs.writeFileSync(target, '{"model": "opus"}');
  fs.symlinkSync(target, link);
  ok('--claude install through a symlink: succeeds', run(dir, '--claude').status === 0);
  ok('--claude install through a symlink: the link stays', fs.lstatSync(link).isSymbolicLink());
  const saved = JSON.parse(fs.readFileSync(target, 'utf8'));
  ok('--claude install through a symlink: the target is updated', saved.model === 'opus' && saved.hooks.PreToolUse.length > 0);
}

{
  // Every event the Codex projection registers is shape-checked before anything is placed.
  const { codexHookEntries } = require('./lib/codex-projection.js');
  for (const event of new Set(codexHookEntries('x').map((e) => e.event))) {
    const dir = newDir();
    fs.writeFileSync(path.join(dir, 'hooks.json'), JSON.stringify({ hooks: { [event]: { x: 1 } } }));
    refuses(`--codex install, hooks.${event} is not a list`, dir, 'hooks.json', '--codex');
  }
}

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log(`✓ unreadable settings files: ${passed} assertions passed`);
