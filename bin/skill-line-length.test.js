#!/usr/bin/env node
// Test for #461: no line in a skill file is over 2000 characters, so a cut or
// partial read cannot hide a rule further along the same line.
// Plain asserts, no framework. Run: node bin/skill-line-length.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const MAX = 2000;
// Files still to split (#461), with their exact number of long lines today. Any
// other count fails, so this map can only shrink.
const PENDING = {
  '_shared/configuration-reference.md': 3,
  '_shared/configuration.md': 1,
  '_shared/out-of-scope.md': 1,
  '_shared/session-handoff.md': 3,
  '_shared/substrate-commands.md': 2,
  '_shared/substrate.md': 1,
  '_shared/teamwork.md': 5,
  '_shared/techniques.md': 2,
  '_shared/techniques/acceptance-testing.md': 1,
  '_shared/techniques/codebase-map.md': 2,
  '_shared/techniques/grilling.md': 1,
  '_shared/techniques/prototype.md': 1,
  '_shared/techniques/verify.md': 1,
  'trailhead-capture/references/capture.md': 2,
  'trailhead-chart/SKILL.md': 1,
  'trailhead-chart/references/charting.md': 3,
  'trailhead-work/SKILL.md': 4,
  'trailhead-work/references/auto.md': 3,
  'trailhead-work/references/ticket-engines.md': 8,
};
const skills = path.join(__dirname, '..', 'plugins', 'trailhead', 'skills');
let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

const mdFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const full = path.join(dir, e.name);
  if (e.isDirectory()) return mdFiles(full);
  return e.name.endsWith('.md') ? [full] : [];
});
const longLines = (text) => text.split('\n').flatMap((line, i) => (line.length > MAX ? [`${i + 1} (${line.length})`] : []));

ok(`a line of ${MAX} characters passes`, longLines('a'.repeat(MAX)).length === 0);
ok(`a line of ${MAX + 1} characters is reported`, longLines(`b\n${'a'.repeat(MAX + 1)}`).join() === `2 (${MAX + 1})`);

const files = mdFiles(skills);
// Fewer files means the walk or the tree moved: fail rather than pass on nothing.
ok(`found the skill files (${files.length})`, files.length >= 40);

const found = files.map((f) => ({ rel: path.relative(skills, f).split(path.sep).join('/'), long: longLines(fs.readFileSync(f, 'utf8')) }));
const red = found.filter(({ rel, long }) => long.length !== (PENDING[rel] || 0))
  .map(({ rel, long }) => `${rel}: expected ${PENDING[rel] || 0} long lines, found ${long.length} ${long.join(', ')}`);
ok(`no new skill line over ${MAX} characters:\n${red.join('\n')}`, red.length === 0);
ok('every PENDING file exists', Object.keys(PENDING).every((rel) => found.some((f) => f.rel === rel)));

console.log(`skill-line-length.test.js: ${passed} checks passed (${files.length} files)`);
