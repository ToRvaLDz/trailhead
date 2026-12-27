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

// --- name printers (print names, never content) ----------------------------------

const LS_LETTERS = 'aAlh1dFtrSRGgoisnpqQmxCkucUXvfBbNHLZ';
const LS_LONG = new Set([
  '--all', '--almost-all', '--directory', '--human-readable', '--si', '--inode', '--size', '--reverse', '--recursive',
  '--classify', '--group-directories-first', '--no-group', '--numeric-uid-gid', '--full-time', '--literal',
  '--quote-name', '--dereference', '--color', '--color=auto', '--color=always', '--color=never',
]);
const STAT_LONG = new Set(['--dereference', '--file-system', '--terse']);
const statOperands = (args) => plainOperands(args.filter((a) => !/^--(format|printf)=/.test(a.text)), 'Lft', STAT_LONG);

const FIND_NAME_TESTS = new Set(['-name', '-iname', '-path', '-ipath']); // their value is only a name
const FIND_VALUED = new Set(['-type', '-maxdepth', '-mindepth']);
const FIND_BARE = new Set(['-not', '!', '-o', '-a', '-print', '-print0', '-prune']);

// Start points, then predicates from the closed set.
function findOperands(args) {
  const operands = [];
  let predicates = false;
  for (let i = 0; i < args.length; i++) {
    const { text } = args[i];
    if (FIND_NAME_TESTS.has(text)) {
      if (args[i + 1]) operands.push(args[i + 1]);
      i++;
    } else if (FIND_VALUED.has(text)) i++;
    else if (!FIND_BARE.has(text)) {
      if (predicates || isOption(text) || text === '(') return null;
      operands.push(args[i]);
      continue;
    }
    predicates = true;
  }
  return operands;
}

// echo / printf: every word that does not start with `-` is text.
const textOperands = (letters) => (args) => (
  args.some((a) => isOption(a.text) && !listed(a.text, letters, new Set())) ? null : args.filter((a) => !isOption(a.text))
);

const GIT_STATUS_LONG = new Set(['--short', '--branch', '--porcelain', '--ignored']);
const GIT_DIFF_FLAGS = new Set(['--stat', '--name-only', '--name-status', '--cached', '--staged', '--quiet']);
const GIT_LOG_FLAGS = new Set(['--oneline', '-i', '--all', '--stat', '--name-only']);

function gitDiffOperands(args) {
  const end = args.findIndex((a) => a.text === '--');
  const options = (end === -1 ? args : args.slice(0, end)).filter((a) => isOption(a.text));
  if (options.some((a) => !GIT_DIFF_FLAGS.has(a.text))) return null;
  if (!options.some((a) => a.text === '--stat' || a.text === '--name-only')) return null;
  // a `<rev>:<path>` operand names a blob: it stays judged
  return args.filter((a) => !isOption(a.text) && a.text !== '--' && !a.text.includes(':'));
}

// git log: only the `--grep=` word is exempt; a pathspec stays judged.
function gitLogOperands(args) {
  const greps = [];
  for (let i = 0; i < args.length; i++) {
    const { text } = args[i];
    if (text === '--') break;
    if (text.startsWith('--grep=')) greps.push(args[i]);
    else if (text === '-n' && /^\d+$/.test(args[i + 1] ? args[i + 1].text : '')) i++;
    else if (isOption(text) && !GIT_LOG_FLAGS.has(text) && !/^-n?\d+$/.test(text)) return null;
  }
  return greps;
}

const GIT_PRINTERS = new Map([
  ['status', (args) => plainOperands(args, 'sbz', GIT_STATUS_LONG)],
  ['diff', gitDiffOperands],
  ['log', gitLogOperands],
]);

// A word that may turn into further words, so into options: an expansion or a glob.
const unstable = (word) => word.replace(SINGLE_QUOTED_RE, '').includes('$') || /[*?[{]/.test(bare(word).replace(/^\[\[?$/, ''));

// Past git's `-C <dir>` / `--no-pager` / `-P` (any other global withdraws) to the subcommand.
function gitOperands(args) {
  let k = 0;
  while (k < args.length && ['-C', '--no-pager', '-P'].includes(args[k].text)) {
    if (args[k].text !== '-C') { k++; continue; }
    const dir = args[k + 1];
    if (!dir || (unstable(dir.word) && !/^"[^"]*"$/.test(dir.word))) return null;
    k += 2;
  }
  const operandsOf = args[k] && GIT_PRINTERS.get(args[k].text);
  const rest = args.slice(k + 1);
  return operandsOf && !rest.some((a) => unstable(a.word)) ? operandsOf(rest) : null;
}

const PRINTER_VERBS = new Map([
  ['ls', (args) => plainOperands(args, LS_LETTERS, LS_LONG)],
  ['stat', statOperands],
  ['find', (args) => (args.some((a) => unstable(a.word)) ? null : findOperands(args))],
  ['echo', textOperands('neE')],
  ['printf', textOperands('')],
  ['git', gitOperands],
]);

// The only files `echo` / `printf` may write the printed name to: they list names to leave out.
const IGNORE_FILES = new Set(['.gitignore', '.dockerignore', '.npmignore']);

function harmlessTarget(target, verb) {
  if (target === '/dev/null') return true;
  if ((verb !== 'echo' && verb !== 'printf') || /[<>]/.test(target)) return false;
  return IGNORE_FILES.has(target.slice(target.lastIndexOf('/') + 1)) || /(^|\/)\.git\/info\/exclude$/.test(target);
}

// --- command context -------------------------------------------------------------

// A later word that reads the previous command's last argument, directly or indirectly.
const LAST_ARG_RE = /\$_|\$\{(?:#?_|!|\()|\b(?:declare|local|typeset)\s+-[A-Za-z]*n/;
// A silent verb redefined in the same command is not that verb any more.
const REDEFINED_RE = /(?:^|[\s;&|(){}])(?:test|rm|touch|chmod)\s*\(\s*\)|\b(?:function|alias)\s+(?:test|rm|touch|chmod)\b|\bhash\s+-p|\bBASH_(?:ALIASES|CMDS)\b/;

// Something that could hand a printed name to another command: a pipe, a substitution, a redirect
// of an enclosing group or compound, an `exec` redirect (also spelled `\exec` or `"exec"`), `xargs`
// (it can read the names back from an ignore file), a `PATH` change (another binary under the
// printer's name) or a function / alias definition.
const FEEDS_RE = /`|\$\(|<\(|>\(|=\(|\bxargs\b|\bPATH\+?=/;
const OUTER_REDIRECT_RE = /(?:\}|\)|\bfi|\bdone|\besac)\s*(?:\d*|&|\{\w+\})[<>]/;
const EXEC_REDIRECT_RE = /(?:^|[\s;&(){}])exec\b[^;\n]*[<>]/;
const DEFINITION_RE = /\(\s*\)\s*[{(]|(?:^|[\s;&|(){}])(?:function|alias)\s/;
const feeds = (text) => text.replace(/\|\|/g, '').includes('|')
  || [FEEDS_RE, OUTER_REDIRECT_RE, DEFINITION_RE].some((re) => re.test(text))
  || EXEC_REDIRECT_RE.test(text.replace(/[\\"']/g, ''));

// What the whole command allows. Read off the raw text, quotes included (fail closed).
function commandContext(command) {
  const text = String(command).replace(/\\\n/g, '');
  const silent = !LAST_ARG_RE.test(text) && !REDEFINED_RE.test(text);
  return { silent, printers: silent && !feeds(text) };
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

// The operand finder for `verb` in this scope, or undefined. Printers need the command as typed
// (`scope.top`) and a command that feeds nothing.
function finderFor(verb, scope) {
  const silent = SILENT_VERBS.get(verb);
  if (silent) return { operandsOf: silent, printer: false };
  const printer = scope.top && scope.printers ? PRINTER_VERBS.get(verb) : undefined;
  return printer && { operandsOf: printer, printer: true };
}

// The indices of `words` (one statement, verb included) that hold a name only.
// `scope` = commandContext() of the whole command plus `top`; `unquote` = the guard's shell unquoting.
function nameOnlyPositions(words, scope, unquote) {
  const none = new Set();
  if (!scope.silent || words.some((w) => w.includes('<'))) return none;
  let verb = 0;
  while (verb < words.length && LEADING_KEYWORDS.has(words[verb])) verb++;
  const finder = finderFor(words[verb], scope);
  const parsed = finder && splitArguments(words, verb + 1, unquote);
  if (!parsed || (finder.printer && !parsed.targets.every((t) => harmlessTarget(t, words[verb])))) return none;
  const operands = finder.operandsOf(parsed.args);
  if (!operands) return none;
  return new Set(operands.filter((a) => skippable(a.word)).map((a) => a.index));
}

module.exports = { commandContext, nameOnlyPositions };
