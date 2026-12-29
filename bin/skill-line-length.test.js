#!/usr/bin/env node
// Test for #461: no line in a skill file is over 2000 characters, so a cut or
// partial read cannot hide a rule further along the same line.
// Plain asserts, no framework. Run: node bin/skill-line-length.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const MAX = 2000;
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
const red = found.filter(({ long }) => long.length > 0).flatMap(({ rel, long }) => long.map((l) => `${rel}:${l}`));
ok(`no skill line over ${MAX} characters:\n${red.join('\n')}`, red.length === 0);

console.log(`skill-line-length.test.js: ${passed} checks passed (${files.length} files)`);
