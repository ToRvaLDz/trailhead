#!/usr/bin/env node
// Tests for indirect-secret-names.js. Run: node indirect-secret-names.test.js
const assert = require('assert');
const { indirectSecretName, secretAssignments, listingOperands } = require('./indirect-secret-names.js');

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

// Stand-in for the guard's rule: `.env`, `.secrets`, `.env.<x>` unless it ends as a template.
const isSecretName = (name) =>
  /^\.(env|secrets)$/i.test(name) || (/^\.env\..+$/i.test(name) && !/\.(example|sample|template|dist)$/i.test(name));
const isSecretPath = (word) => isSecretName(word.replace(/["']/g, '').split('/').pop());
const judge = (word, extra = {}) =>
  indirectSecretName(word, { names: new Set(['f']), markers: [/^@(.+)$/s], glob: true, isSecretName, ...extra });
const kind = (word, extra) => judge(word, extra)?.kind;

// --- patterns ---
for (const word of [
  '.env*', 'app/.env*', '.ENV*', '.env?', '.env??', '.env[', '.env[.]local', '.env.[a-z]', '.env{,.local}',
  '.env.{local,example}', '.env*example', '.env.example*', '.env.example{,.bak}', '.secrets*', '.secrets{,.bak}',
  '.env.loc*', '.env.a*b', '.env*{a,b}', '.ENV.loc*', '.env{,{.a,.b}}', '.env.{a,{example}}', '.env.{example,x}{1..3}*',
  '"app"/.env*', '".env"*', 'host:.env*', '@.env*', '{app,lib}/.env*', '$".env"*',
]) ok(`pattern ${word}`, kind(word) === 'glob');

for (const word of [
  '.env', '.env.local', '".env*"', "'.env*'", '.env\\*', '"@.env*"', '.env.{example,sample}', '.env*.example',
  '.env.*.sample', '.env?.TEMPLATE', '.env*.dist', '.env.{a.example,b.sample}', '.env.{a,{b,c}}.example', '.env.example{,}',
  '.env{}', '.env{a}', '.env{1..3}', '.secrets{a..c}', '.env$?', '.env$*', '.env${x}', '.env${x,,}', '.env${x[*]}', '.e*', '.*',
  '*', '{.env,x}', '.env*/config', '.envrc*', '.environment*', '.secrets.*', '.env-*', '.env{1..3}*', '.envrc{,.bak}', '"\\.env"*', ".env'*'", '.env${x:-{a,b}}',
]) ok(`no pattern ${word}`, !judge(word));

ok('cut brace is restored in the sample', judge('.env{,.local').sample === '.env{,.local}');
ok('a quoted brace is not restored', judge('.env*\\{').sample === '.env*\\{');
ok('glob off skips the pattern rule', !judge('.env*', { glob: false }));
ok('the upload suffix is cut', kind('@$f;type=text/plain') === 'variable');

// --- variables ---
for (const word of ['$f', '"$f"', '${f}', '${f', 'dir/$f', '"$d/${f}"', '@$f', '"@$f"', 'host:$f']) {
  ok(`variable ${word}`, kind(word) === 'variable' && kind(word, { glob: false }) === 'variable');
}
for (const word of ["'$f'", '\\$f', '$g', '"$f.local"', '"$f".example', '${f:-x}', '${f[0]}', 'add $f to it', '"see $f"']) {
  ok(`no variable ${word}`, !judge(word));
}
ok('cut variable is restored in the sample', judge('${f').sample === '${f}');

// --- assignments ---
const assigned = (line) => secretAssignments(line.split(' '), { isSecretName, isSecretPath }).join();
for (const line of [
  'f=.env', 'f="app/.env"', 'f=.env*', 'f=".env*"', 'f=.env{,.local}', 'f+=.env', '(f=.env)', 'export f=.env',
  'local -r f=.env', '(export f=.env', 'declare f=.env', 'readonly f=.env', 'typeset -x f=.env', 'then f=.env', '{ f=.env', 'a=1 f=.env',
  '*) f=.env', 'export A=1 f=.env',
]) ok(`assigns ${line}`, assigned(line) === 'f');
for (const line of ['f=.env.example', 'f=README.md', 'f=$g', 'echo f=.env', 'make ENV_FILE=.env']) {
  ok(`no assignment ${line}`, assigned(line) === '');
}

// whether a value names a secret is the caller's `isSecretPath` (the guard also reduces defaults)
ok('a value the caller calls secret is collected',
  secretAssignments(['f=${1:-.env}'], { isSecretName, isSecretPath: () => true }).join() === 'f');

// --- ls / find operands ---
const listed = (line) => {
  const words = line.split(' ');
  return [...listingOperands(words)].map((i) => words[i]).join(' ');
};
for (const [line, expected] of [
  ['ls -la .env*', '-la .env*'],
  ['/bin/ls .env*', ''],
  ['./scripts/find .env*', ''],
  ['X=/usr/bin/find cat .env*', ''],
  ['> ls cat .env*', ''],
  ['< ls cat .env*', ''],
  ['x=$(ls) ls .env*', '.env*'],
  ['x=$(ls $(pwd) .env*)', '$(pwd) .env*)'],
  ['x=$(cat ls .env*)', ''],
  ['if ls .env*', '.env*'],
  ['LC_ALL=C ls .env*', '.env*'],
  ['(ls .env*)', '.env*)'],
  ['x=$(ls .env*)', '.env*)'],
  ['echo $(ls .env*) .env*', '.env*)'],
  ['echo `ls .env*` .env*', '.env*`'],
  ['cat $(ls -d app)/.env*', '-d'],
  ['ls x ) cat .env*', 'x )'],
  ['ls x ) y ) find .env*', 'x ) .env*'],
  ['echo `x `ls .env*', ''],
  ['echo $( ls .env* )', '.env* )'],
  ['x=$( find .env* )', '.env* )'],
  ['cat <( ls .env* )', '.env* )'],
  ['echo ` ls .env* `', '.env* `'],
  ['echo `pwd ` ls .env*', ''],
  ['case $x in a) ls .env*', '.env*'],
  ['b ) find .env*', '.env*'],
  ['f() { ls .env*', '.env*'],
  ['time -p ls .env*', '.env*'],
  ['>out ls .env*', '.env*'],
  ['2> out ls .env*', '.env*'],
  ['cat $(pwd) ls .env*', ''],
  ['cat $( pwd ) ls .env*', ''],
  ['cat > ls .env*', ''],
  ['sudo ls .env*', ''],
  ['cat ls .env*', ''],
]) ok(`listing operands of ${line}`, listed(line) === expected);

console.log(`✓ indirect-secret-names: ${passed} assertions passed`);
