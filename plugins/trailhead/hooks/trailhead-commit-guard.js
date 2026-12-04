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

// Il testo di UNO statement è un `git commit …`? Toglie `(` iniziali, prefissi
// NAME=valore e wrapper noti (lib/wrappers.js, anche annidati), poi salta le opzioni
// globali di git (lib/git-globals.js, #375). Require pigri dentro evaluate(): una
// lib mancante cade nel catch → allow.
function isGitCommitStatement(text) {
  const { takesSeparateValue } = require('./lib/git-globals.js');
  const { tokenize, stripQuotes, basename } = require('./lib/shell-scan.js');
  const { isWrapper, skipWrapperFlags } = require('./lib/wrappers.js');
  const unq = (t) => stripQuotes(t);
  let toks = tokenize(text);
  for (let n = 0; n < MAX_PEEL && toks.length; n++) {
    if (toks[0].startsWith('(')) { toks = [toks[0].replace(/^\(+/, ''), ...toks.slice(1)].filter(Boolean); continue; } // subshell
    if (ASSIGN.test(toks[0])) { toks = toks.slice(1); continue; }                                 // prefisso env
    const name = basename(unq(toks[0]));
    if (!isWrapper(name)) break;
    const r = skipWrapperFlags(toks, 0, { norm: unq, name, assign: ASSIGN, tokenize: (payload) => tokenize(unq(payload)), lookup: true });
    // xargs con stringa di sostituzione (-I/-i/--replace): il vero messaggio arriva da stdin, fail open
    if (name === 'xargs' && toks.slice(1, r.next).some((t) => /^(-[Ii]|--replace)/.test(unq(t)))) return false;
    toks = r.toks.slice(r.next);                                                                  // `command -v` svuota
  }
  if (!toks.length || basename(unq(toks[0])) !== 'git') return false;                            // il binario git
  let i = 1;
  while (i < toks.length && unq(toks[i]).startsWith('-')) {                                       // opzioni globali
    if (takesSeparateValue(unq(toks[i]))) i++;                                                    // il valore non è il sottocomando
    i++;
  }
  return i < toks.length && unq(toks[i]) === 'commit';
}

// Gli statement (separatori `&&`, `||`, `;`, `|`, `&`, newline) che sono un git commit.
// Uno statement racchiuso in subshell perde la `)` finale, che non fa parte del messaggio.
function gitCommitStatements(cmd) {
  const { splitStatementsWithSeparators } = require('./lib/shell-scan.js');
  return splitStatementsWithSeparators(cmd)
    .map((x) => x.text)
    .filter(isGitCommitStatement)
    .map((t) => (t.startsWith('(') ? t.replace(/\)+$/, '') : t));
}

// $(...) and backticks are the two command-substitution syntaxes. Inside a
// double-quoted (or unquoted) value the shell expands them, so the text the
// regex captured is shell syntax, not the real message -> fail open, or we'd
// raise false positives on valid commits (#121). But a backslash-escaped
// `\$(` / `` \` `` (an EVEN count preceding the marker means it is NOT escaped;
// an ODD count means it is) is a LITERAL, fully-static message that must still
// be validated, so only an UNESCAPED marker triggers fail-open. Inside single
// quotes everything is literal, so the captured text is always the real message.
const UNEXPANDABLE = /(?:^|[^\\])(?:\\\\)*(?:\$\(|`)/;

function extractMessage(cmd) {
  // Un valore che inizia con un apice con backslash (`\"feat…`, es. dentro `env -S "…"`) ha
  // il quoting vero un livello più in profondità di quanto questa regex veda: fail open.
  if (/(?:^|\s)(?:-m|--message)(?:=|\s+)\\["']/.test(cmd)) return null;
  // -m "…" / -m '…' / -m token / --message=…
  let m = cmd.match(/(?:^|\s)(?:-m|--message)(?:=|\s+)(["'])([\s\S]*?)\1/);
  if (m) return (m[1] === '"' && UNEXPANDABLE.test(m[2])) ? null : m[2];
  m = cmd.match(/(?:^|\s)(?:-m|--message)(?:=|\s+)(\S+)/);
  if (m) return UNEXPANDABLE.test(m[1]) ? null : m[1];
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
    for (const stmt of commits) {
      const msg = extractMessage(stmt);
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
