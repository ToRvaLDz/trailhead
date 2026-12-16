#!/usr/bin/env node
// trailhead-commit-guard.js: PreToolUse(Bash) hook.
// Enforces trailhead's commit discipline on `git commit`:
//   1. NEVER a Co-Authored-By trailer.
//   2. Conventional Commits subject: <type>(<scope>)?: <subject>, <=72 chars.
// Blocks with exit 2 + {"decision":"block","reason":...}; allows everything else.
// Crash-safe: any error → exit 0 (never wedge the user's workflow).
// Self-contained, no dependencies. Exports a pure evaluate(cmd) so the merged
// trailhead-bash-guards.js can run it in-process; run directly it is unchanged.

const { checkCommitMessage } = require('./lib/commit-message-check.js');

const CO_AUTHORED = /co-authored-by\s*:/i;

const ALLOW = { kind: 'allow' };

function blockVerdict(code, reason) {
  return { kind: 'block', payload: { decision: 'block', code, reason } };
}

const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const MAX_PEEL = 32;

// Peels `(`, NAME=value prefixes, known wrappers (lib/wrappers.js, nested too) and `flock`
// off one statement, skips git's global options (lib/git-globals.js, #375) and returns the
// tokens AFTER `commit`, or null when the statement is not a `git commit`. Lazy requires
// inside: a missing lib falls into evaluate()'s catch -> allow.
function commitTokens(text) {
  const { takesSeparateValue } = require('./lib/git-globals.js');
  const { tokenize, stripQuotes, basename } = require('./lib/shell-scan.js');
  const { isWrapper, skipWrapperFlags } = require('./lib/wrappers.js');
  const unq = (t) => stripQuotes(t);
  let toks = tokenize(text);
  for (let n = 0; n < MAX_PEEL && toks.length; n++) {
    if (toks[0].startsWith('(')) { toks = [toks[0].replace(/^\(+/, ''), ...toks.slice(1)].filter(Boolean); continue; } // subshell
    if (ASSIGN.test(toks[0])) { toks = toks.slice(1); continue; }                                 // prefisso env
    const name = basename(unq(toks[0]));
    if (name === 'flock') { toks = peelFlock(toks, tokenize, unq); if (!toks) return null; continue; }
    if (!isWrapper(name)) break;
    const r = skipWrapperFlags(toks, 0, { norm: unq, name, assign: ASSIGN, tokenize: (payload) => tokenize(unq(payload)), lookup: true });
    // xargs con stringa di sostituzione (-I/-i/--replace): il vero messaggio arriva da stdin, fail open
    if (name === 'xargs' && toks.slice(1, r.next).some((t) => /^(-[Ii]|--replace)/.test(unq(t)))) return null;
    toks = r.toks.slice(r.next);                                                                  // `command -v` svuota
  }
  if (!toks.length || basename(unq(toks[0])) !== 'git') return null;                              // il binario git
  let i = 1;
  while (i < toks.length && unq(toks[i]).startsWith('-')) {                                       // opzioni globali
    if (takesSeparateValue(unq(toks[i]))) i++;                                                    // il valore non è il sottocomando
    i++;
  }
  if (i >= toks.length || unq(toks[i]) !== 'commit') return null;
  return toks.slice(i + 1);
}

// `flock [options] <lock> <command...>` or `flock [options] <lock> -c '<command line>'`.
// Returns the tokens of the command it runs (the -c string is re-read as a command line),
// or null when nothing statically readable runs (`flock 9`, an unknown cluster with `c`).
const FLOCK_VALUE_SHORT = 'wE';
const FLOCK_VALUE_LONG = new Set(['--timeout', '--wait', '--conflict-exit-code', '--start', '--length']);

function flockOption(tok) {
  if (tok.startsWith('--')) {
    if (tok === '--command') return { bad: true };
    const eq = tok.indexOf('=');
    return { width: eq === -1 && FLOCK_VALUE_LONG.has(tok) ? 2 : 1 };
  }
  for (let k = 1; k < tok.length; k++) {
    if (tok[k] === 'c') return { bad: true };                          // -c before the lock file: not modelled
    if (FLOCK_VALUE_SHORT.includes(tok[k])) return { width: k === tok.length - 1 ? 2 : 1 };
  }
  return { width: 1 };
}

function peelFlock(toks, tokenize, unq) {
  let i = 1;
  for (; i < toks.length; i++) {
    const t = unq(toks[i]);
    if (t === '--') { i++; break; }
    if (!t.startsWith('-') || t === '-') break;
    const o = flockOption(t);
    if (o.bad) return null;
    i += o.width - 1;
  }
  const rest = toks.slice(i + 1);                                  // past the lock-file operand
  if (i >= toks.length || !rest.length) return null;
  const opt = unq(rest[0]);
  if (opt === '-c' || opt === '--command') {
    const str = rest.length === 2 ? rest[1] : undefined;               // exactly one string
    return str === undefined || expands(str) ? null : tokenize(unq(str));
  }
  return rest;
}

// The tokens after `commit` of every statement (separators `&&`, `||`, `;`, `|`, `&`,
// newline) that is a git commit.
function gitCommitStatements(cmd) {
  const { splitStatementsWithSeparators } = require('./lib/shell-scan.js');
  return splitStatementsWithSeparators(cmd)
    .map((x) => commitTokens(x.text))
    .filter(Boolean);
}

// $(...) and backticks are the two command-substitution syntaxes. Inside a
// double-quoted (or unquoted) value the shell expands them, so the text we read
// is shell syntax, not the real message -> fail open, or we'd
// raise false positives on valid commits (#121). But a backslash-escaped
// `\$(` / `` \` `` (an EVEN count preceding the marker means it is NOT escaped;
// an ODD count means it is) is a LITERAL, fully-static message that must still
// be validated, so only an UNESCAPED marker triggers fail-open. Inside single
// quotes everything is literal, so the text is always the real message.
const UNEXPANDABLE = /(?:^|[^\\])(?:\\\\)*(?:\$\(|`)/;

// A shell variable (`$MSG`, `${T}`, `$1`, `$@`) in a message word is expanded by the shell, so the
// text we read is not the real message (#444). Same escape rule as above, and a `$` followed by
// anything else (`5$ more`, a trailing `$`) stays literal. Variables are never resolved here: a
// bad message that contains one passes, and the commit-msg git hook sees the expanded text where installed.
const VARIABLE = /(?:^|[^\\])(?:\\\\)*\$[A-Za-z_0-9{@*?$!#-]/;

// `git commit` options that take a value, read like getopt (#437). A short cluster ends at
// its first value letter (`-am x`, `-amx`); `-S` and `-u` take only an attached value, so
// they end the cluster without consuming the next word. Long options take a separate value
// unless written `--opt=value`. Abbreviated long options (`--mess`) are a known gap: allowed.
const SHORT_VALUE = 'mFCctU';
const SHORT_ATTACHED_ONLY = 'Su';
const LONG_VALUE = new Set([
  '--message', '--file', '--author', '--date', '--cleanup', '--template', '--trailer',
  '--reedit-message', '--reuse-message', '--fixup', '--squash', '--pathspec-from-file',
  '--unified', '--inter-hunk-context',
]);
// Options that carry the message: 'message' is the text to judge, 'other' takes the
// message from somewhere we do not read (file, another commit).
const LONG_ROLE = { '--message': 'message', '--file': 'other', '--reuse-message': 'other', '--reedit-message': 'other' };
const SHORT_ROLE = { m: 'message', F: 'other', C: 'other', c: 'other' };

function readLong(tok, next) {
  const eq = tok.indexOf('=');
  const name = eq === -1 ? tok : tok.slice(0, eq);
  const separate = eq === -1 && LONG_VALUE.has(name);
  return { role: LONG_ROLE[name] || 'none', value: eq === -1 ? next : tok.slice(eq + 1), width: separate ? 2 : 1, hasValue: eq !== -1 || separate };
}

function readShort(tok, next) {
  for (let k = 1; k < tok.length; k++) {
    const c = tok[k];
    if (SHORT_ATTACHED_ONLY.includes(c)) return { role: 'none', width: 1 };
    if (!SHORT_VALUE.includes(c)) continue;
    const rest = tok.slice(k + 1);
    return { role: SHORT_ROLE[c] || 'none', value: rest || next, width: rest ? 1 : 2, hasValue: true };
  }
  return { role: 'none', width: 1 };
}

// A quoted span that is the WHOLE word: its closing quote is the last char, so there is
// no adjacent span (`"a"'b'`) and no unterminated one (`"abc\"`).
function wholeSpan(w, q) {
  for (let i = 1; i < w.length; i++) {
    if (q === '"' && w[i] === '\\') { i++; continue; }
    if (w[i] === q) return i === w.length - 1 ? w.slice(1, -1) : null;
  }
  return null;
}

// Does the shell expand `$(` or a backtick in this word? Only a whole single-quoted span is literal.
function expands(w) {
  return !(w[0] === "'" && wholeSpan(w, "'") !== null) && UNEXPANDABLE.test(w);
}

// A statement inside a subshell `( ... )` ends with the `)` that closes it: it is not part of
// the last word. Only parens outside the word's own quotes go.
function dropClosingParens(w) {
  const q = w[0];
  if (q !== '"' && q !== "'") return w.replace(/\)+$/, '');
  const m = new RegExp(`^(${q}[\\s\\S]*${q})\\)+$`).exec(w);
  return m ? m[1] : w;
}

// The inner text of a message word we can read statically, or null: exactly one whole
// quoted span or one bare word (inner text passed on raw).
function readableText(raw) {
  const w = typeof raw === 'string' ? dropClosingParens(raw) : raw;
  if (typeof w !== 'string' || !w || /^\\["']/.test(w)) return null;
  if (w[0] === "'") return wholeSpan(w, "'");
  if (w[0] === '"') {
    const inner = wholeSpan(w, '"');
    return inner === null || UNEXPANDABLE.test(inner) || VARIABLE.test(inner) ? null : inner;
  }
  if (/["'\\]/.test(w) || /^\d*[<>&]/.test(w) || UNEXPANDABLE.test(w) || VARIABLE.test(w)) return null; // quotes inside, escapes, a redirection
  return w;
}

// The subject: the first message of the commit, or null when it is not statically readable
// (never fall through to a later -m) or comes from a file or another commit.
function extractMessage(args) {
  const { stripQuotes } = require('./lib/shell-scan.js');
  for (let i = 0; i < args.length; i++) {
    const t = stripQuotes(args[i]);
    if (t === '--' || args[i].startsWith('#')) return null;        // end of options, or a trailing comment
    if (expands(args[i])) return null;                             // `$(..)` words are split by the tokenizer
    if (!t.startsWith('-') || t === '-') continue;                 // a pathspec or a redirection word
    const o = t.startsWith('--') ? readLong(t, args[i + 1]) : readShort(t, args[i + 1]);
    if (o.role === 'other') return null;
    if (o.role === 'message') return o.hasValue ? readableText(o.value) : null;
    if (o.width > 1 && expands(args[i + 1] || '')) return null;
    i += o.width - 1;
  }
  return null;
}

// Pure verdict for one command: {kind:'allow'} or {kind:'block', payload}. Never
// exits or writes; any internal error falls through to allow (crash-safe).
function evaluate(cmd) {
  try {
    const commits = gitCommitStatements(cmd);
    if (!commits.length) return ALLOW;

    // Co-Authored-By anywhere in the command (covers -m, -F, heredocs).
    if (CO_AUTHORED.test(cmd)) {
      return blockVerdict('CO_AUTHORED_BY_FORBIDDEN',
        'trailhead: do not add a Co-Authored-By trailer to commits. Remove it and commit again.');
    }

    // Ogni statement che è un commit ha il suo -m: si blocca alla prima violazione.
    for (const args of commits) {
      const msg = extractMessage(args);
      if (!msg) continue;
      // stripComments:false, this is the literal `-m` value, where git keeps
      // `#` lines as message text (cleanup=whitespace), so a `#…` first line is
      // a real subject to validate, not a comment to skip.
      const verdict = checkCommitMessage(msg, { stripComments: false });
      if (!verdict.ok) return blockVerdict(verdict.code, verdict.reason);
    }
  } catch {
    // fall through to allow
  }
  return ALLOW;
}

// Standalone CLI: write the payload and exit exactly as the guard always did.
function run(data) {
  let cmd = '';
  try {
    cmd = (JSON.parse(data).tool_input || {}).command || '';
  } catch {
    process.exit(0);
  }
  const v = evaluate(cmd);
  if (v.kind === 'block') {
    process.stdout.write(JSON.stringify(v.payload));
    process.exit(2);
  }
  process.exit(0);
}

if (require.main === module) {
  let data = '';
  const timer = setTimeout(() => process.exit(0), 5000);
  process.stdin.on('data', (c) => (data += c));
  process.stdin.on('end', () => {
    clearTimeout(timer);
    run(data);
  });
}

module.exports = { evaluate };
