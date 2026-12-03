#!/usr/bin/env node
// Docs test per #379: l'advisor di Claude Code e' raccomandato nei brief del motore
// (executor/fix, debug) e nel setup dei modelli, senza chiave di config ne' codice di routing.
// Run: node advisor-docs.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const skills = path.join(root, 'plugins', 'trailhead', 'skills');
const files = {
  brief: path.join(skills, 'trailhead-work', 'references', 'executor-brief.md'),
  debug: path.join(skills, '_shared', 'techniques', 'debug.md'),
  ref: path.join(skills, '_shared', 'configuration-reference.md'),
  mdx: path.join(root, 'site', 'src', 'content', 'docs', 'docs', 'configuration.mdx'),
};
const text = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, fs.readFileSync(f, 'utf8')]));

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

// Frammenti condivisi
const COND = /if[^.]*(has|available)[^.]*advisor|if[^.]*advisor[^.]*(available|has)/i;
const TWO = /two failed attempts/i;
const REPORT = /before[^.]*report/i;
const NOOP = /(no|without)[^.]*advisor[^.]*skip|skip[^.]*(no|without)[^.]*advisor/i;
const SETUP = [/\/advisor/i, /fable/i, /sonnet|standard/i, /typically cheaper|can be cheaper/i,
  /experimental/i, /billed/i, /usage credits/i,
  /user sets it|set by the user|you set it/i, /not (by )?trailhead|no config key/i];
const ABSOLUTE = /\bis a cheaper alternative\b/i;

// Fetta tra due marcatori (il secondo e' cercato dopo il primo)
const slice = (src, from, to) => {
  const a = src.indexOf(from);
  if (a === -1) return '';
  const b = src.indexOf(to, a + from.length);
  return b === -1 ? src.slice(a) : src.slice(a, b);
};
const advisorLine = (sec) => sec.split('\n').find((l) => l.startsWith('**Advisor.**')) || '';

const briefChecks = (label, sec) => {
  const line = advisorLine(sec);
  ok(`${label}: has an **Advisor.** paragraph`, line.length > 0);
  ok(`${label}: conditional on an available advisor`, COND.test(line));
  ok(`${label}: triggers after two failed attempts`, TWO.test(line));
  ok(`${label}: and before the report`, REPORT.test(line));
  ok(`${label}: no-op without an advisor`, NOOP.test(line));
  ok(`${label}: host-neutral`, !/\/advisor /.test(line) && !/claude code/i.test(line));
};

// A: brief dell'executor
briefChecks('A', slice(text.brief, '## Implement', '## Report'));

// B: protocollo debug
briefChecks('B', slice(text.debug, '**First, route it.**', '\n1. **Reproduce'));

// C: passo Models del setup guidato
{
  const sec = slice(text.ref, '4. **🧠 Models**', '5. **🎨 Design**');
  const line = sec.split('\n').find((l) => /advisor tip/i.test(l)) || '';
  ok('C: the Models step has an advisor tip', line.length > 0);
  SETUP.forEach((re, i) => ok(`C: tip matches setup fragment ${i}`, re.test(line)));
  ok('C: tip keeps no absolute cheaper claim', !ABSOLUTE.test(line));
}

// D: sito
{
  const sec = slice(text.mdx, '## Models', '## Design mockups');
  ok('D: the Models section has the advisor subsection', sec.includes('### Advisor pairing (Claude Code)'));
  SETUP.forEach((re, i) => ok(`D: section matches setup fragment ${i}`, re.test(sec)));
  ok('D: says the advisor is session-wide / inherited', /inherit|session-wide/i.test(sec));
  ok('D: says Codex has none', /codex/i.test(sec));
  ok('D: links the official advisor docs', /code\.claude\.com\/docs\/en\/advisor/.test(sec));
  ok('D: keeps no absolute cheaper claim', !ABSOLUTE.test(sec));
}

// E: nessuna chiave di config advisor
for (const key of ['ref', 'mdx']) {
  const rows = text[key].split('\n').filter((l) => l.startsWith('| `advisor') || l.startsWith('| `models.advisor'));
  ok(`E: no advisor key row in ${key}`, rows.length === 0);
}

// F: niente em-dash
for (const [k, t] of [...Object.entries(text), ['test', fs.readFileSync(__filename, 'utf8')]]) {
  ok(`F: no em-dash in ${k}`, !t.includes(String.fromCharCode(0x2014)));
}

console.log(`advisor-docs.test.js: ${passed} checks passed`);
