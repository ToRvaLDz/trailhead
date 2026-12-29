#!/usr/bin/env node
// Docs test: una decision chiusa e la DISCUSS di un build registrano le opzioni scartate
// (`Ruled out:`) e la condizione per riaprirle (`Revisit if:`); l'audit segnala i
// `Revisit if:` che sembrano avverati, senza mai riaprire da solo.
// Plain asserts, no framework. Run: node bin/decision-ruled-out-docs.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { readDoc } = require('./lib/split-blocks.js');

const root = path.resolve(__dirname, '..');
const read = (rel) => readDoc(path.join(root, rel));
let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };
const EM = String.fromCharCode(0x2014);

// Sezione dal suo heading fino al prossimo heading dello stesso livello (o superiore).
const section = (text, headingRe) => {
  const m = headingRe.exec(text);
  if (!m) return '';
  const level = m[0].match(/^#+/)[0].length;
  const rest = text.slice(m.index + m[0].length);
  const next = new RegExp(`^#{1,${level}} `, 'm').exec(rest);
  return next ? rest.slice(0, next.index) : rest;
};
const line = (text, re) => (text.match(re) || [''])[0];

const SK = 'plugins/trailhead/skills';

// Motore decision: Converge
const engines = read(`${SK}/trailhead-work/references/ticket-engines.md`);
const dec = section(engines, /^## `decision`.*$/m);
const converge = line(dec, /^2\. \*\*Converge\.\*\*.*$/m);
ok('decision converge: step found', converge.length > 0);
ok('decision converge: resolution carries a `Ruled out:` list', converge.includes('`Ruled out:`'));
ok('decision converge: each rejected option with its reason', /with its reason/i.test(converge));
ok('decision converge: optional `Revisit if:` line', converge.includes('`Revisit if:`') && /optional/i.test(converge));
ok('decision converge: `Revisit if:` names an observable condition', /observable/i.test(converge));
ok('decision converge: `Revisit if:` never invented', /never invent/i.test(converge));
ok('decision converge: a lone option writes `Ruled out: none (<why>)`', converge.includes('`Ruled out: none (<why>)`'));
ok('decision converge: the list stays on the ticket, not the map', /Decisions so far/.test(converge));
const carry = line(dec, /^3\. \*\*Carry it into build\.\*\*.*$/m);
ok('decision close: no close without `Ruled out:` either', /never `gh issue close`[^.]*`Ruled out:`/i.test(carry));
ok('decision engine: no em-dash', !dec.includes(EM));

// Motore build: Discuss
const build = section(engines, /^## `build`.*$/m);
const discuss = line(build, /^1\. \*\*Discuss\*\*.*$/m);
ok('build discuss: always its own `DISCUSS` comment', /own comment headed `DISCUSS`/.test(discuss));
ok('build discuss: never folded into the PLAN', /never folded into the `?PLAN`?/i.test(discuss));
ok('build discuss: closes with `Ruled out:` and optional `Revisit if:`', discuss.includes('`Ruled out:`') && discuss.includes('`Revisit if:`'));
ok('build engine: no em-dash', !build.includes(EM));

// Work the map step 5: la riga di Decisions so far
const work = read(`${SK}/trailhead-work/SKILL.md`);
const step5 = line(work, /^5\. Record the resolution:.*$/m);
ok('work step 5: Decisions so far line is the choice plus `Revisit if:`', step5.includes('`Revisit if:`') && /the choice plus/.test(step5));
ok('work step 5: `Ruled out:` stays on the ticket', /`Ruled out:`[^.]*stays on the ticket/.test(step5));

// Grill che risolve un decision
const chart = read(`${SK}/trailhead-chart/SKILL.md`);
const grill = line(chart, /^Run a standalone \*\*Grilling\*\*.*$/m);
ok('grill: resolving a decision records `Ruled out:` and `Revisit if:`', grill.includes('`Ruled out:`') && grill.includes('`Revisit if:`'));
ok('grill: follows the Converge resolution format in full', /resolution format/.test(grill) && /Converge/.test(grill));

// Audit
const audit = read(`${SK}/trailhead-manage/references/auditing.md`);
const pass = section(audit, /^## 4b\. Revisit pass$/m);
ok('audit revisit pass: section found', pass.length > 0);
ok('audit revisit pass: closed decisions with `Revisit if:` only', /closed `decision`/.test(pass) && pass.includes('`Revisit if:`'));
ok('audit revisit pass: independent of the window and the marker', /independent of the (last-audit )?window/i.test(pass) && /marker/.test(pass));
ok('audit revisit pass: judged against the code or the tracker', /code or the tracker/.test(pass));
ok('audit revisit pass: an unclear condition is never reported as met', /never (reported )?as met/i.test(pass));
ok('audit revisit pass: no `Revisit if:` is never flagged', /without a `Revisit if:`[^.]*never flagged/i.test(pass));
ok('audit revisit pass: build DISCUSS comments are not audited', /DISCUSS[^.]*not audited/.test(pass));
ok('audit revisit pass: never rewinds the marker', /never rewinds/.test(pass));
const report = section(audit, /^## 8\. Report$/m);
ok('audit report: lists revisit candidates with the evidence', /revisit candidates/i.test(report) && /evidence/i.test(report));
const props = section(audit, /^## 9\. Proposals.*$/m);
const revisit = line(props, /^- \*\*Revisit\*\*.*$/m);
ok('audit proposals: revisit opens a linked `Revisits:` decision on an explicit yes', revisit.includes('`Revisits: <name+link>`') && /new `decision`/.test(revisit) && /explicit yes/.test(revisit));
ok('audit proposals: the old decision stays closed, its map line replaced', /stays closed/.test(revisit) && /Decisions so far/.test(revisit));
ok('audit revisit: already-tracked decisions are not proposed again', /`Revisits:`[^.]*already tracked/.test(pass) && /already tracked/.test(revisit));
ok('audit proposals: never reopened automatically', /never/i.test(revisit) && /automatic/i.test(revisit));
ok('audit: no em-dash', !audit.includes(EM));

// Public lookup of outside revisit conditions
for (const bucket of ['already tracked', 'revisit candidate', 'not met', 'public source', 'only you can tell']) {
  ok(`revisit buckets: ${bucket}`, pass.includes(`**${bucket}**`));
}
ok('revisit buckets: "not met" needs code or tracker evidence', /\*\*not met\*\*: only with evidence from the code or the tracker/.test(pass));
ok('revisit buckets: the counts add up to the conditions read', /five counts add up to the number of conditions read/.test(pass));
ok('revisit pass: the `Revisits:` search comes first and queues the removal', /Search `Revisits:` first/.test(pass) && /queued for `remove`/.test(pass));
ok('revisit pass: a partly public condition counts once', /partly public condition\*\* counts once/.test(pass) && /either part is enough/.test(pass) && /both parts are needed/.test(pass));
ok('revisit pass: reads the record and shows "last checked"', pass.includes('trailhead-revisit-checks.js read') && pass.includes('last checked'));
ok('audit report: the two lists', /public source/.test(report) && /only you can tell/.test(report) && /five revisit counts/.test(report));
const lookup = section(audit, /^## 8b\. Public lookup$/m);
ok('lookup: between the report and the proposals', audit.indexOf('## 8. Report') < audit.indexOf('## 8b.') && audit.indexOf('## 8b.') < audit.indexOf('## 9.'));
for (const [name, re] of Object.entries({
  'needs web access': /only when the session has web access/,
  'shows questions, conditions, agents and recording': /exact questions, the number of conditions, the number of agents, and that the results will be recorded/,
  'no delegate, nothing without a yes': /no delegate option\. Anything but an explicit yes searches and writes nothing/,
  'public names only': /only public product, feature and version names, never ticket text, repo names or client names/,
  'up to 5 per research agent, session as fallback': /up to 5 questions per `trailhead-research` agent\. On an inline route, or when the agent is not registered, the session does it/,
  'one line per question': /`Q1 \| met, not met, unclear or unreachable \| <url> \| <reason>`/,
  'the checker': /--technique research/,
  'an unreachable source keeps the earlier line': /never passed, so their earlier line stays/,
  'only vendor pages are recorded': /published by the product or vendor the question names/,
  'no dashboard keeps the report': /`no-dashboard`, `no-access` and errors keep the results in the report/,
  'no by-hand write': /no by-hand write/,
  'met joins the same run': /join the Revisit proposals of step 9 in the same run/,
})) ok(`lookup: ${name}`, re.test(lookup));
ok('lookup: the brief binds the session too, follow-up queries included', /binds whoever runs the lookup, the session included/.test(lookup) && /every follow-up query uses only the public names in it/.test(lookup));
ok('lookup: starting links are shown before the yes', /Next to each question show the `\(check: <link>\)` starting link/.test(lookup));
ok('lookup: a starting link passes the public-names rule and a trusted author', /public-names rule holds for the link too/.test(lookup) && /`OWNER`, `MEMBER` or `COLLABORATOR`; otherwise the link is left out/.test(lookup));
ok('lookup: no offer with no condition left after the questions', /after the questions are written, and with none left there is no offer/.test(lookup));
ok('lookup: an unregistered agent is offered as this session', /"this session" on an inline route or when no agent is registered/.test(lookup));
ok('lookup: a failed write says what may already be recorded', /may already hold results \(`written:true`\) and name the `missing` decisions/.test(lookup));
ok('revisit pass: malformed and ignored are reported', /report non-zero `malformed` and `ignored`/.test(pass));
ok('lookup: a starting link comes from a trusted comment only', /its line is in a comment whose author association/.test(lookup) && !/decision's body/.test(lookup));
ok('lookup: moved conditions show the updated counts, offer or not', /show the five updated counts with the offer, or on their own when no offer is made/.test(lookup));
ok('lookup: a partly public condition is asked on its public part only', /partly public condition the question asks only about its public part/.test(lookup));
ok('lookup: a `[map]` audit covers its own decisions', /A `\[map\]` audit covers that map's decisions only/.test(lookup));
ok('lookup: offered whatever was last checked', /whatever was last checked/.test(lookup));
ok('revisit pass: a recorded "met" settles a candidate', /a recorded "met" settles it/.test(pass));
ok('audit intro: a single yes covers search and write', /one place where a single yes covers both a search and the write/.test(audit));
ok('audit proposals: the evidence may be the public link with its check date', /the public link with its check date/.test(revisit));
ok('audit notes: a replaced dashboard only offers the search again', /dashboard issue is replaced, the search is only offered again/.test(audit));
ok('lookup: the marker is never affected', /public lookup \(step 8b\) and its results never affect the marker/.test(audit));
ok('converge: `(check: <link>)` with version, proposed and never invented', converge.includes('`(check: <link>)`') && converge.includes('`(check: <link>, as of <version>)`') && /final confirmation and omit it rather than inventing it/.test(converge) && /existing lines are not rewritten/.test(converge));
const substrate = read(`${SK}/_shared/substrate.md`);
ok('substrate: the map line keeps only the condition', /`\(check: \.\.\.\)` part stays on the ticket/.test(substrate));
const commands = read(`${SK}/_shared/substrate-commands.md`);
const recordDoc = line(commands, /^\*\*Revisit checks comment\.\*\*.*$/m);
ok('commands: the record comment and both commands', recordDoc.includes('<!-- trailhead:revisit-checks -->') && recordDoc.includes('trailhead-revisit-checks.js read') && recordDoc.includes('write --repo'));

// Docs utente
const wf = read('site/src/content/docs/docs/workflow.md');
ok('workflow.md: decision records what was ruled out', /ruled out/i.test(wf));
const manage = read('site/src/content/docs/docs/commands/manage.md');
ok('manage.md: audit names revisit candidates', /revisit/i.test(manage) && manage.includes('`Revisit if:`'));
ok('manage.md: the lookup and what it writes', /only you can tell/.test(manage) && /marked comment on the dashboard issue/.test(manage));
for (const [n, t] of [['workflow.md', wf], ['manage.md', manage], ['SKILL.md', work], ['chart SKILL.md', chart]]) {
  ok(`${n}: no em-dash`, !t.includes(EM));
}

console.log(`decision-ruled-out-docs.test.js: ${passed} checks passed`);
