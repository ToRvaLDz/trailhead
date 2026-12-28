'use strict';
// name-only-positions.js (#454): the operands of the silent verbs (`test`, `[`, `[[`, `rm`,
// `touch`, `chmod`), which print no file content, so trailhead-secret-read-guard.js need not treat
// a secret-looking one as a read. Positions are exempt, never verbs: each verb has a closed option
// set, and anything outside it withdraws the exemption from the whole statement. Words arrive raw
// (quotes kept), already cut before each glued `<`; an input redirect is judged by the guard. The
// guard loads this module lazily: without it only these exemptions are lost.

// Shell words that may precede the verb. Never wrappers or NAME=value prefixes.
const VERB_PREFIXES = new Set(['if', 'elif', 'then', 'else', 'while', 'until', 'do', '!', '{']);

const SINGLE_QUOTED_RE = /'[^']*'/g;
const QUOTED_OR_ESCAPED_RE = /\\.|'[^']*'|"(?:\\.|[^"\\])*"/g;

const bare = (word) => word.replace(QUOTED_OR_ESCAPED_RE, ''); // what the shell reads unquoted

// No expansion other than a plain `$name` / `${name}`: `${F:=.env}` also assigns the name.
const skippable = (word) => !/\$(?!\{[A-Za-z_]\w*\}|[A-Za-z_])/.test(word.replace(SINGLE_QUOTED_RE, ''));

// --- option sets ---------------------------------------------------------------

const isOption = (text) => text.length > 1 && text.startsWith('-');

// Operands of a verb with value-less options only (`letters` may be clustered): null when an
// option is not listed.
function plainOperands(args, letters, long = []) {
  const end = args.findIndex((a) => a.text === '--');
  const head = end === -1 ? args : args.slice(0, end);
  const listed = (text) => (text.startsWith('--') ? long.includes(text) : [...text.slice(1)].every((ch) => letters.includes(ch)));
  if (head.some((a) => isOption(a.text) && !listed(a.text))) return null;
  const tail = end === -1 ? [] : args.slice(end + 1);
  return [...head.filter((a) => !isOption(a.text)), ...tail];
}

// File tests and string / file comparisons. `=~` is not one: it copies its match to a variable.
const TEST_OPERATORS = new Set([
  '-a', '-b', '-c', '-d', '-e', '-f', '-g', '-h', '-k', '-p', '-r', '-s', '-t', '-u', '-w', '-x', '-L', '-O', '-G',
  '-N', '-S', '-o', '-nt', '-ot', '-ef',
]);

function testOperands(args) {
  // a closing bracket with words after it: `[[ -f x ]] do cat ..` is a second command
  if (args.slice(0, -1).some((a) => a.word === ']' || a.word === ']]')) return null;
  if (args.some((a) => a.text === '=~' || (isOption(a.text) && !TEST_OPERATORS.has(a.text)))) return null;
  return args.filter((a) => !isOption(a.text));
}

// The first operand of chmod is the mode, never a file.
function chmodOperands(args) {
  const operands = plainOperands(args, 'f');
  return operands && operands.slice(1);
}

const SILENT_VERBS = new Map([
  ['test', testOperands],
  ['[', testOperands],
  ['[[', testOperands],
  ['rm', (args) => plainOperands(args, 'fi', ['--force'])],
  ['touch', (args) => plainOperands(args, 'acm', ['--no-create'])],
  ['chmod', chmodOperands],
]);

// --- command context -------------------------------------------------------------

// A later word that reads the previous command's last argument: `$_`, indirectly (`${!x}`, zsh
// `${(P)x}`) or through a nameref.
const LAST_ARG_RE = /\$_|\$\{[_!(]|\b(?:declare|local|typeset)\s+-[A-Za-z]*n/;
// A silent verb redefined in the same command is not that verb any more.
const REDEFINED_RE = /(?:^|[\s;&|(){}])(?:test|rm|touch|chmod)\s*\(\s*\)|\b(?:function|alias)\s+(?:test|rm|touch|chmod)\b/;

// Whether the whole command allows the exemption. Read off the raw text, quotes included, with
// line continuations joined as the shell does (`$\<newline>_` is `$_`).
function allowsSilentVerbs(command) {
  const text = String(command).replace(/\\\n/g, '');
  return !LAST_ARG_RE.test(text) && !REDEFINED_RE.test(text);
}

// --- entry point -----------------------------------------------------------------

const OUTPUT_RE = /^(?:\d*|&)>/;
const OPEN_OUTPUT_RE = />[|&]?$/; // the target is the next word

// The words after the verb as [{ index, word, text }], output redirects and their targets left
// out; null when a word holds a redirect glued to its end (`]]>x`).
function argumentsAfter(words, from, unquote) {
  const args = [];
  for (let i = from; i < words.length; i++) {
    const word = words[i];
    if (OUTPUT_RE.test(word)) {
      if (OPEN_OUTPUT_RE.test(word)) i++;
    } else if (bare(word).includes('>')) return null;
    else args.push({ index: i, word, text: unquote(word) });
  }
  return args;
}

// The indices of `words` (one statement, verb included) that hold a name only. `unquote` is the
// guard's shell unquoting.
function nameOnlyPositions(words, unquote) {
  const none = new Set();
  // an unquoted parenthesis: a `case` arm (`rm ) cat .env ;;`) or a group, not one plain command
  if (words.some((w) => /[()]/.test(bare(w)))) return none;
  let verb = 0;
  while (verb < words.length && VERB_PREFIXES.has(words[verb])) verb++;
  const operandsOf = SILENT_VERBS.get(words[verb]);
  const args = operandsOf && argumentsAfter(words, verb + 1, unquote);
  const operands = args && operandsOf(args);
  if (!operands) return none;
  return new Set(operands.filter((a) => skippable(a.word)).map((a) => a.index));
}

module.exports = { allowsSilentVerbs, nameOnlyPositions };
