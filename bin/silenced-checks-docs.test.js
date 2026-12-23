#!/usr/bin/env node
// Docs test for #449: a type, lint or compiler check silenced by the ticket's
// commits is a review finding unless it has a checkable reason, and the executor
// fixes the code instead and reports every suppression in `deviations:`.
// Run: node silenced-checks-docs.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const skills = path.join(root, 'plugins', 'trailhead', 'skills');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

const review = read(skills, '_shared', 'techniques', 'code-review.md');
const brief = read(skills, 'trailhead-work', 'references', 'executor-brief.md');

const find = (lines, head) => lines.findIndex((l) => l.startsWith(head));
const blocks = (text) => text.split('\n').filter((l) => l.trim() !== '');

// The review check: after the Pre-existing tests block, before the classification.
const reviewBlocks = blocks(review);
const at = find(reviewBlocks, '**Silenced checks (every ticket).**');
const pre = find(reviewBlocks, '**Pre-existing tests (every ticket).**');
const classify = find(reviewBlocks, 'Classify each finding');
const check = reviewBlocks[at] || '';

ok('review: rule exists, after Pre-existing tests', pre >= 0 && at > pre);
ok('review: rule is directly before Classify each finding', at >= 0 && classify === at + 1);
ok('review: axes count unchanged', review.includes('Review on five axes:'));
for (const sub of [
  'reaches Verify as a green run',
  'on every pass including the lean inline one',
  'the lines the ticket\'s commits added',
  '**Ticket diff**',
  '`@ts-ignore`',
  '`@ts-expect-error`',
  '`eslint-disable`',
  '`# type: ignore`',
  '`# noqa`',
  '`//nolint`',
  '`#[allow(...)]`',
  'a check turned down in its own config',
  '"skip what tooling enforces" never covers it',
  'Judge the net result at `HEAD`',
  'removed by a later commit is not a finding',
  'only moved is not new',
  // reasons
  'a reason the reviewer can check',
  'the ticket or the PLAN (the `DIAGNOSIS` for a bug) asks for it',
  'a concrete limit of the tool or of a dependency, named in the code or the report',
  'A comment or a `deviations:` entry that only says it was needed is not a reason',
  // outcomes
  'With a valid reason there is no finding',
  'quotes the line',
  '**Warning** by default',
  '**Critical** when the silenced error points at a real bug',
  'Not a new axis: the findings use the same IDs, counts line and ledger',
]) {
  ok(`review: ${sub}`, check.includes(sub));
}

// The executor rule: after Outdated tests, inside Implement.
const implement = blocks(brief.slice(brief.indexOf('## Implement'), brief.indexOf('## New dependencies')));
const ruleAt = find(implement, '**Red type checks and linters.**');
const outdated = find(implement, '**Outdated tests.**');
const rule = implement[ruleAt] || '';

ok('brief: rule sits under Implement', ruleAt >= 0);
ok('brief: rule is directly after Outdated tests', outdated >= 0 && ruleAt === outdated + 1);
for (const sub of [
  'a type check, a linter or the compiler goes red',
  'fix the code, never silence the check',
  'unless the PLAN (or the DIAGNOSIS) asks for it',
  'a concrete limit of the tool or of a dependency leaves no other way',
  'every suppression you added',
  'every check you turned down in its config',
  '`deviations:`',
  'one line each',
  'with the reason, naming that limit',
]) {
  ok(`brief: ${sub}`, rule.includes(sub));
}

for (const [name, text] of Object.entries({
  'code-review.md': review,
  'executor-brief.md': brief,
  'silenced-checks-docs.test.js': read(__dirname, 'silenced-checks-docs.test.js'),
})) {
  ok(`${name} has no em-dash`, !text.includes(String.fromCharCode(0x2014)));
}

console.log(`silenced-checks-docs.test.js: ${passed} checks passed`);
