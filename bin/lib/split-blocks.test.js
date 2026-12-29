#!/usr/bin/env node
// Test for #461: a skill line split into pieces joins back into the exact single line.
// Plain asserts, no framework. Run: node bin/lib/split-blocks.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { joinBlocks, readDoc } = require('./split-blocks.js');

let passed = 0;
const same = (name, actual, expected) => { assert.strictEqual(actual, expected, name); passed++; };
const throws = (name, fn, re) => { assert.throws(fn, re, name); passed++; };

const REL = 'x/y.md';
const join = (text, entries, rows = []) => joinBlocks(REL, text, { splits: { [REL]: entries }, rows: { [REL]: rows } });

// A bullet block: opening sentence, sub-bullets, text around it left alone.
const bulletWhole = 'before\n2. **Plan**: first rule. then more.\nafter';
const bulletSplit = 'before\n2. **Plan**: Gates, in order: a, b.\n   - first rule.\n   - then more.\nafter';
const bulletEntry = { from: '2. **Plan**:', to: 'then more.', opening: 'Gates, in order: a, b.' };
same('a bullet block joins to the original line', join(bulletSplit, [bulletEntry]), bulletWhole);

// A paragraph block: blank lines between pieces are dropped, the ones outside stay.
const paraWhole = 'head\n\n   One. Two. Three.\n\ntail';
const paraSplit = 'head\n\n   One.\n\n   Two.\n\n   Three.\n\ntail';
same('a paragraph block joins to the original line', join(paraSplit, [{ from: 'One.', to: 'Three.' }]), paraWhole);

// The table row: the tail goes back into the row and the pointer goes away.
const rowRule = { from: '| Blocking |', to: '**Tail', pointer: ' See below.' };
const rowWhole = '| Blocking | Find. **Tail** end. |\n| Claim | c |\n\nnext';
const rowSplit = '| Blocking | Find. See below. |\n| Claim | c |\n\n**Tail** end.\n\nnext';
same('the table row joins to the original row', join(rowSplit, [], [rowRule]), rowWhole);

// Two blocks with the same start are matched in file order.
const twinWhole = '- Report. a. b.\nmid\n- Report. c. d.';
const twinSplit = '- Report.\n  - a.\n  - b.\nmid\n- Report.\n  - c.\n  - d.';
same('two blocks with the same from are matched in order',
  join(twinSplit, [{ from: '- Report.', to: 'b.' }, { from: '- Report.', to: 'd.' }]), twinWhole);

throws('a missing from throws', () => join(bulletSplit, [{ ...bulletEntry, from: '9. nothing' }]), /x\/y\.md.*9\. nothing/);
throws('a missing to throws', () => join(bulletSplit, [{ ...bulletEntry, to: 'gone' }]), /x\/y\.md.*gone/);
throws('a missing opening throws', () => join(bulletSplit, [{ ...bulletEntry, opening: 'Parts: z.' }]), /x\/y\.md.*Parts: z\./);
throws('a missing row throws', () => join(rowSplit, [], [{ ...rowRule, from: '| Gone |' }]), /x\/y\.md.*Gone/);
throws('a missing tail throws', () => join(rowSplit, [], [{ ...rowRule, to: '**Gone' }]), /x\/y\.md.*Gone/);
throws('a missing pointer throws', () => join(rowSplit, [], [{ ...rowRule, pointer: ' Gone.' }]), /x\/y\.md.*Gone/);

// An unlisted file comes back raw, and nothing passed in is changed.
const tables = { splits: { [REL]: [Object.freeze({ ...bulletEntry })] }, rows: {} };
const input = bulletSplit;
same('an unlisted file comes back raw', joinBlocks('other.md', input, tables), input);
joinBlocks(REL, input, tables);
same('the entry is not mutated', JSON.stringify(tables.splits[REL][0]), JSON.stringify(bulletEntry));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'split-blocks-'));
try {
  const file = path.join(dir, 'skills', 'unlisted.md');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, bulletSplit);
  same('readDoc returns an unlisted file raw', readDoc(file), bulletSplit);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`split-blocks.test.js: ${passed} checks passed`);
