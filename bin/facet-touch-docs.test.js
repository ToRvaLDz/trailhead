#!/usr/bin/env node
// Docs test for #395: Resolve checks the codebase facets that cite the files a ticket
// touched, through trailhead-facet-touch.js, before the close.
// Plain asserts, no framework. Run: node bin/facet-touch-docs.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const skills = path.join(root, 'plugins', 'trailhead', 'skills');
const read = (p) => fs.readFileSync(p, 'utf8');
// A Resolve step is a first line plus its gate sub-bullets (#459): read it back as one line.
const joinResolve = (src) => src.replace(/^5\. \*\*Resolve\*\*.*(?:\n +- .*)*/gm, (step) => step.replace(/\n +- /g, ' '));
const rawEngines = read(path.join(skills, 'trailhead-work/references/ticket-engines.md'));
const engines = joinResolve(rawEngines);
let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

const resolveLine = (section) => {
  const start = engines.indexOf(section);
  const m = /^5\. \*\*Resolve\*\*.*$/m.exec(engines.slice(start));
  return m ? m[0] : '';
};
const clauseOf = (line) => {
  const i = line.indexOf('**Codebase facet check');
  if (i < 0) return '';
  const end = line.indexOf('When a structural event is due', i);
  return line.slice(i, end < 0 ? undefined : end);
};

for (const section of ['## `build`', '## `bug`']) {
  const line = resolveLine(section);
  const clause = clauseOf(line);
  ok(`${section}: Resolve has the Codebase facet check clause`, clause !== '');
  ok(`${section}: names the script and both subcommands`, clause.includes('trailhead-facet-touch.js check') && clause.includes('trailhead-facet-touch.js restamp'));
  ok(`${section}: passes the floor`, clause.includes('--floor <floor sha>'));
  ok(`${section}: closes only when pending is empty`, /close only when `pending` is empty/.test(clause));
  ok(`${section}: re-checks the body hash right before the close`, clause.includes('`bodyHash` is unchanged'));
  ok(`${section}: restamp needs a reason line`, clause.includes('--reason "<file>: <why>"') && clause.includes('`Codebase: <facet> patched`'));
  ok(`${section}: posts the validated file and stops the close on a failed post`, clause.includes('gh issue comment --body-file <draft>') && /a failed post stops the close/.test(clause));
  ok(`${section}: the audit pointer never blocks`, /`audit` line[^.]*never blocking/.test(clause));
  ok(`${section}: states the by-hand equivalent`, clause.includes('--is-ancestor') && /full equivalent/.test(clause));
  ok(`${section}: the first check is recorded and the guard holds the close without it (#459)`,
    /first `check` is always run[\s\S]*recorded[\s\S]*facet guard holds `gh issue close` without it/.test(clause));
  ok(`${section}: the step stays the only path without hooks`,
    /only path on a host without hooks/.test(clause) && !/hooks\.json|PreToolUse|SessionStart/.test(clause));
  ok(`${section}: says which checkout and which repo the check runs in`,
    clause.includes('run the check in the checkout the close runs from') && /`--repo <submodule>`[^.]*does not replace it/.test(clause));
  ok(`${section}: keeps the patch clause`, /patch (?:just )?the affected facet/.test(line));
}

// #460: nothing is patched before the first check, and every changed cited file has a reason.
const gateOf = (block) => block.slice(block.indexOf('   - **Codebase facet check'), block.indexOf('   - When a structural event'));
for (const [i, name] of ['build', 'bug'].entries()) {
  const block = (rawEngines.match(/^5\. \*\*Resolve\*\*.*(?:\n +- .*)*/gm) || [])[i] || '';
  const gate = gateOf(block);
  const at = (text) => block.indexOf(text);
  ok(`${name}: the gate order line`, block.split('\n')[0].includes('codebase facet check (first run), codebase facet patch or restamp, codebase facet re-check'));
  ok(`${name}: the first check comes before the patch bullet`, at('**Codebase facet check') > 0 && at('**Codebase facet check') < at('materially altered the codebase'));
  ok(`${name}: never patch before the first check, which lists the files`, /Never patch or restamp a facet before it/.test(gate) && ['`baseline`', '`reasons`', '`onPatch`', '`onRestamp`'].every((w) => gate.includes(w)));
  for (const form of ['patched (<file>: <why>; <file>: <why>)', 'restamped, no change (<file>: <why>; <file>: <why>)', 'moved by #<n>', 'moved by <owner>/<name>#<n>']) {
    ok(`${name}: line form ${form}`, gate.includes(`\`Codebase: <facet> ${form}\``));
  }
  ok(`${name}: one own line, and either kind beside a \`moved by\` line`, /exactly one `Codebase:` line of its own[^)]*also a `moved by` line, and then either kind is accepted/.test(gate));
  ok(`${name}: the re-check repeats both flags`, gate.includes('with the same `--before` and `--comment-file`'));
  ok(`${name}: the supplement passes both comment files`, gate.includes('--comment-file <posted> --comment-file <supplement>'));
  ok(`${name}: a lost JSON leaves the earlier changes to a look by hand`, /Lost saved JSON[^\n]*`--comment-file` alone[^\n]*by hand/.test(gate));
  ok(`${name}: pending is read, an exit status is no verdict`, /exit status is not a verdict/.test(gate) && /read `pending` in its output/.test(gate));
  ok(`${name}: by hand, the union of the cites`, /old or the new `Cites:` line/.test(gate) && gate.includes('git -C <working-root> log --no-show-signature --remerge-diff --format=%H --name-only --no-renames <old stamp>..<new stamp>'));
  ok(`${name}: by hand, the ticket's unmerged commits`, /ticket's commits not yet in the old stamp/.test(gate));
  ok(`${name}: by hand, an uncomparable old stamp asks no reason`, /By hand, the reasons[^\n]*missing, unknown or not an ancestor asks for no reasons: report it as an audit note/.test(gate));
  ok(`${name}: a renamed facet is accounted for under its old name`, /renamed or removed facet\*\* is accounted for under its old name/.test(gate));
}
const gates = (rawEngines.match(/^5\. \*\*Resolve\*\*.*(?:\n +- .*)*/gm) || []).map((b) => gateOf(b).split('\n').filter((l) => !l.includes('materially altered the codebase')).join('\n'));
ok('build and bug state this gate with the same words', gates.length === 2 && gates[0] === gates[1]);

// #459: a session reading a step cut at a few thousand characters must lose no part of it.
const resolveBlocks = rawEngines.match(/^5\. \*\*Resolve\*\*.*(?:\n +- .*)*/gm) || [];
ok('build and bug Resolve steps are blocks of gate sub-bullets', resolveBlocks.length === 2 && resolveBlocks.every((x) => x.split('\n').length > 10));
ok('no line of a Resolve step is over 2000 characters', resolveBlocks.every((x) => x.split('\n').every((l) => l.length <= 2000)));

const techniques = read(path.join(skills, '_shared/techniques/codebase-map.md'));
const substrate = read(path.join(skills, '_shared/substrate.md'));
ok('codebase-map technique mirrors the check', techniques.includes('trailhead-facet-touch.js check') && /`pending` is empty/.test(techniques));
ok('substrate Codebase row mirrors the check', substrate.includes('trailhead-facet-touch.js check') && substrate.includes('`Codebase:` line'));
const concepts = read(path.join(root, 'site/src/content/docs/docs/concepts.md'));
ok('concepts names the facet check at Resolve', /Resolve checks the facets that cite the files a ticket touched/.test(concepts));
ok('codebase-map: a date moves only with a reason per changed file', /before a facet's stamp moves, every other cited file changed since the old one needs a reason/i.test(techniques) && techniques.includes('`moved by #<n>`'));
ok('substrate: the Codebase row states the reason rule', /before its stamp moves, every cited file changed since the old one needs a reason/.test(substrate));
ok('concepts states the reason rule', /date moves only with a reason per changed file/.test(concepts));
const facetStep = read(path.join(skills, 'trailhead-manage/references/auditing.md'));
ok('auditing 7b: what remains after the reason rule', /Resolve now asks a reason for each earlier change/.test(facetStep) && ['weak reason', 'outside Resolve', 'before this rule'].every((w) => facetStep.includes(w)));
const changelog = read(path.join(root, 'CHANGELOG.md'));
ok('changelog: an entry for the reason rule', changelog.includes('(#460)'));
for (const [f, pattern] of [
  ['plugins/trailhead/skills/_shared/teamwork.md', /leaves the entry only on a run with `--comment-file`/],
  ['site/src/content/docs/docs/hooks.md', /`check --comment-file`, before closing: a plain check clears nothing/],
]) ok(`${f}: only a check of the comment clears`, pattern.test(read(path.join(root, f))));
for (const f of ['plugins/trailhead/skills/trailhead-work/references/ticket-engines.md', 'plugins/trailhead/skills/_shared/techniques/codebase-map.md', 'plugins/trailhead/skills/_shared/substrate.md', 'site/src/content/docs/docs/concepts.md']) {
  ok(`${f}: no em-dash`, !read(path.join(root, f)).includes('\u2014'));
}

console.log(`✓ facet-touch-docs: ${passed} assertions passed`);
