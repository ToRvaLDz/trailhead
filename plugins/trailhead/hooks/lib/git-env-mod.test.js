// Mod side of #349: git spawns go through `env -u <the repo-location vars that are set> git ...`
// (the mod's process.run cannot delete env), and the name list matches the template's.
// The mod file is TypeScript: loaded through Node's type stripping (Node >= 22.18);
// skipped (with an explicit SKIP line) on a Node with no type stripping; any other load error fails.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { GIT_LOCATION_VARS } = require('../../templates/trailhead-git-env.js');

const modDir = path.join(__dirname, '..', 'mod');
let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('ok -', name); };

let mod = null;
try {
  mod = require(path.join(modDir, 'git-env.ts'));
} catch (err) {
  // Only a Node with no type stripping may skip; a syntax error in the mod file must fail the test.
  const noStripping = err.code === 'ERR_UNKNOWN_FILE_EXTENSION' || !process.features.typescript;
  if (!noStripping) throw err;
  console.log(`SKIP - mod/git-env.ts not loadable without type stripping (${err.code || err.name})`);
}

if (mod) {
  t('the mod name list equals the template list', () => {
    assert.deepStrictEqual([...mod.GIT_LOCATION_VARS], [...GIT_LOCATION_VARS]);
  });
  t('gitArgv is bare with nothing set', () => {
    assert.deepStrictEqual(mod.gitArgv([], '-C', '/r', 'status'), ['git', '-C', '/r', 'status']);
  });
  t('gitArgv wraps only the set names in env -u', () => {
    const argv = mod.gitArgv(['GIT_DIR', 'GIT_COMMON_DIR'], '-C', '/r', 'status');
    assert.deepStrictEqual(argv, ['env', '-u', 'GIT_DIR', '-u', 'GIT_COMMON_DIR', 'git', '-C', '/r', 'status']);
  });
  t('scrubGitEnv wraps a gh argv the same way', () => {
    assert.deepStrictEqual(mod.scrubGitEnv(['gh', 'api', 'graphql'], []), ['gh', 'api', 'graphql']);
    const argv = mod.scrubGitEnv(['gh', 'api', 'graphql'], [...GIT_LOCATION_VARS]);
    assert.strictEqual(argv[0], 'env');
    assert.deepStrictEqual(argv.slice(-3), ['gh', 'api', 'graphql']);
    assert.strictEqual(argv.filter((a) => a === '-u').length, GIT_LOCATION_VARS.length);
  });
  t('the wrapper really drops GIT_DIR (env -u, run for real)', () => {
    const { spawnSync } = require('child_process');
    const argv = mod.scrubGitEnv([process.execPath, '-p', "'GIT_DIR' in process.env"], ['GIT_DIR']);
    const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', env: { ...process.env, GIT_DIR: '/x' } });
    assert.strictEqual(r.stdout.trim(), 'false');
  });
}

t('no mod file spawns git without the wrapper', () => {
  for (const f of fs.readdirSync(modDir).filter((n) => /\.tsx?$/.test(n) && n !== 'git-env.ts')) {
    const src = fs.readFileSync(path.join(modDir, f), 'utf8');
    assert.ok(!/\[\s*'git'/.test(src), `${f} builds a raw git argv; use gitArgv()`);
  }
});

t('only the probe builds a wrapped argv: call sites go through git-env-probe', () => {
  for (const f of fs.readdirSync(modDir).filter((n) => /\.tsx?$/.test(n) && n !== 'git-env.ts' && n !== 'git-env-probe.ts')) {
    const src = fs.readFileSync(path.join(modDir, f), 'utf8');
    assert.ok(!/from '\.\/git-env'/.test(src), `${f} imports ./git-env directly; use gitCmd() / scrubbedArgv() from ./git-env-probe`);
  }
});

t('the probe asks for exactly GIT_LOCATION_VARS, as string literals, in order', () => {
  const src = fs.readFileSync(path.join(modDir, 'git-env-probe.ts'), 'utf8');
  const asked = [...src.matchAll(/\$\.env\.get\('([A-Z_]+)'\)/g)].map((m) => m[1]);
  assert.deepStrictEqual(asked, [...GIT_LOCATION_VARS]);
  assert.ok(!/\$\.env\.get\((?!')/.test(src), 'a non-literal env name is refused by claude plugin validate');
});

t('map-pane gh calls are wrapped', () => {
  const src = fs.readFileSync(path.join(modDir, 'map-pane.tsx'), 'utf8');
  assert.ok(src.includes("scrubbedArgv($, ['gh', ...args])"));
});

console.log(`${passed} passed${mod ? '' : ' (type stripping unavailable: wrapper checks skipped)'}`);
