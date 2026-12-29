#!/usr/bin/env node
// Docs test for #450: the working-order rule exists and every surface that places,
// ranks or reorders tickets points at it. A pointer check, not a seam.
// Run: node map-order-docs.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { readDoc } = require('./lib/split-blocks.js');

const skills = path.join(__dirname, '..', 'plugins', 'trailhead', 'skills');
const read = (rel) => readDoc(path.join(skills, rel));

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

const rule = read('_shared/map-order.md');
for (const needle of ['trailhead-map-order.js', 'native sub-issue position', 'at most one question', 'autonomous run never asks and never moves',
  '--at <original>', 'aheadOfBlockers', 'no-slot', '$trailhead put #450 before #412']) ok(`map-order.md names: ${needle}`, rule.includes(needle));

for (const rel of [
  '_shared/substrate.md', '_shared/session-handoff.md', '_shared/substrate-commands.md', '_shared/surfaced-scope.md', '_shared/teamwork.md', '_shared/capture-core.md',
  'trailhead-work/SKILL.md', 'trailhead-chart/SKILL.md', 'trailhead-chart/references/inbox.md', 'trailhead-view/SKILL.md',
  'trailhead-manage/references/auditing.md', 'trailhead-manage/references/pruning.md',
]) ok(`${rel} points at map-order.md`, read(rel).includes('map-order.md'));

// the captures carry their own compact copy: the rule file is named only by the drift marker
for (const rel of ['trailhead-capture/SKILL.md', 'trailhead-capture/references/capture.md']) ok(`${rel} does not name the rule file`, !/(^|[^-])map-order\.md/.test(read(rel)));
ok('capture-core.md names the rule file only in its drift marker', read('_shared/capture-core.md').match(/(^|[^-])map-order\.md/gm).length === 1);
ok('capture-core.md carries the scan', read('_shared/capture-core.md').includes('trailhead-map-order.js show'));

const description = (rel) => /^description: (.*)$/m.exec(read(rel))[1];
for (const rel of ['trailhead/SKILL.md', 'trailhead-view/SKILL.md']) ok(`${rel} description names the reorder phrase`, description(rel).includes('put #450 before #412'));
ok('the dispatcher routes a reorder to trailhead-view', /reorder a map's tickets\*\*[^\n]*trailhead-view/.test(read('trailhead/SKILL.md')));

ok('map-order.md has no em-dash', !rule.includes('\u2014'));

console.log(`map-order-docs.test.js: ${passed} checks passed`);
