'use strict';
// name-only-positions.js (#454): operand positions of a statement whose secret-looking word is
// only a NAME, so trailhead-secret-read-guard.js need not treat it as a read. Positions are
// exempt, never verbs: each verb has a closed option set, and anything outside it withdraws the
// exemption from the whole statement. Words arrive raw (quotes kept), already cut before each
// glued `<`. The guard loads this module lazily: without it only these exemptions are lost.

// Shell keywords that may precede the verb. Never wrappers or NAME=value prefixes.
const LEADING_KEYWORDS = new Set(['if', 'elif', 'then', 'else', 'while', 'until', 'do', '!', '{']);

// --- words -------------------------------------------------------------------

const SINGLE_QUOTED_RE = /'[^']*'/g;
const QUOTED_OR_ESCAPED_RE = /\\.|'[^']*'|"(?:\\.|[^"\\])*"/g;

const bare = (word) => word.replace(QUOTED_OR_ESCAPED_RE, ''); // what the shell reads unquoted

// A word the shell may rewrite into other words or an option: brace expansion, `$'..'`, `$".."`.
const rewrites = (word) => /\{[^}]*(,|\.\.)[^}]*\}/.test(bare(word)) || /\$['"]/.test(word);

// A word that may be skipped: no backtick and no expansion other than a plain `$name` / `${name}`
// (a default word, `${x:-.env}`, stays judged by the guard).
function skippable(word) {
  const live = word.replace(SINGLE_QUOTED_RE, '');
  return !/`|\$(?!\{[A-Za-z_]\w*\}|[A-Za-z_])/.test(live);
}

// --- option sets ---------------------------------------------------------------

// Is `text` a listed long option, or a short cluster whose every letter is in `letters`?
function listed(text, letters, long) {
  if (text.startsWith('--')) return long.has(text);
  return /^-[A-Za-z0-9]+$/.test(text) && [...text.slice(1)].every((ch) => letters.includes(ch));
}

const isOption = (text) => text.length > 1 && text.startsWith('-');

// Operands of a verb with value-less options only: null when an option is not listed.
function plainOperands(args, letters, long = new Set()) {
  const operands = [];
  let ended = false;
  for (const arg of args) {
    if (!ended && arg.text === '--') ended = true;
    else if (!ended && isOption(arg.text)) {
      if (!listed(arg.text, letters, long)) return null;
    } else operands.push(arg);
  }
  return operands;
}

// --- silent verbs (print no file content and no name) ----------------------------

const TEST_OPERATORS = new Set([
  '-a', '-b', '-c', '-d', '-e', '-f', '-g', '-h', '-k', '-p', '-r', '-s', '-t', '-u', '-w', '-x', '-L', '-O', '-G',
  '-N', '-S', '-o', '-nt', '-ot', '-ef',
]);
const TEST_WORDS = new Set(['=', '==', '!=', '!', ']', ']]']);

function testOperands(args) {
  if (args.some((a) => isOption(a.text) && !TEST_OPERATORS.has(a.text))) return null;
  return args.filter((a) => !isOption(a.text) && !TEST_WORDS.has(a.text));
}

const CHMOD_MODE_RE = /^(?:[0-7]{3,4}|[ugoa]*[-+=][rwxXst]*(?:,[ugoa]*[-+=][rwxXst]*)*)$/;

function chmodOperands(args) {
  const operands = plainOperands(args, 'f');
  return operands && operands.length && CHMOD_MODE_RE.test(operands[0].text) ? operands.slice(1) : null;
}

const SILENT_VERBS = new Map([
  ['test', testOperands],
  ['[', testOperands],
  ['[[', testOperands],
  ['rm', (args) => plainOperands(args, 'fi', new Set(['--force']))],
  ['touch', (args) => plainOperands(args, 'acm', new Set(['--no-create']))],
  ['chmod', chmodOperands],
]);

// --- command context -------------------------------------------------------------

// A later word that reads the previous command's last argument, directly or indirectly.
const LAST_ARG_RE = /\$_|\$\{(?:#?_|!|\()|\b(?:declare|local|typeset)\s+-[A-Za-z]*n/;
// A silent verb redefined in the same command is not that verb any more.
const REDEFINED_RE = /(?:^|[\s;&|(){}])(?:test|rm|touch|chmod)\s*\(\s*\)|\b(?:function|alias)\s+(?:test|rm|touch|chmod)\b/;

// What the whole command allows. Read off the raw text, quotes included (fail closed).
function commandContext(command) {
  const text = String(command).replace(/\\\n/g, '');
  return { silent: !LAST_ARG_RE.test(text) && !REDEFINED_RE.test(text) };
}

// --- redirections ------------------------------------------------------------

const OUTPUT_RE = /^(?:\d*|&)(>>|>\||>&|>)(.*)$/s;

// The words after the verb as { args: [{ index, word, text }], targets: [file written] }, or
// null when a word holds a redirect glued to its end or one the shell may rewrite.
function splitArguments(words, from, unquote) {
  const args = [];
  const targets = [];
  for (let i = from; i < words.length; i++) {
    const word = words[i];
    if (rewrites(word)) return null;
    const redirect = OUTPUT_RE.exec(word);
    if (redirect) {
      const target = redirect[2] || words[++i] || '';
      if (!(redirect[1] === '>&' && /^(?:\d+|-)$/.test(target))) targets.push(unquote(target));
    } else if (bare(word).includes('>')) return null;
    else args.push({ index: i, word, text: unquote(word) });
  }
  return { args, targets };
}

// --- entry point -----------------------------------------------------------------

// The indices of `words` (one statement, verb included) that hold a name only.
// `scope` = commandContext() of the whole command; `unquote` = the guard's shell unquoting.
function nameOnlyPositions(words, scope, unquote) {
  const none = new Set();
  if (!scope.silent || words.some((w) => w.includes('<'))) return none;
  let verb = 0;
  while (verb < words.length && LEADING_KEYWORDS.has(words[verb])) verb++;
  const operandsOf = SILENT_VERBS.get(words[verb]);
  const parsed = operandsOf && splitArguments(words, verb + 1, unquote);
  const operands = parsed && operandsOf(parsed.args);
  if (!operands) return none;
  return new Set(operands.filter((a) => skippable(a.word)).map((a) => a.index));
}

module.exports = { commandContext, nameOnlyPositions };
