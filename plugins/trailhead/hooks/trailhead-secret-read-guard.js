#!/usr/bin/env node
// trailhead-secret-read-guard.js: PreToolUse(Read|Bash) hook.
// Restores the `.env`/`.secrets` read protection that three `Read()` deny
// permission rules used to provide, before they were removed (#135). A
// `Read()` deny rule is a PERMISSION rule: under bypass permissions it still
// falls back to a manual approval prompt on Claude Code 2.1.259's new
// `cd-compound-read` check (the same headless-breaking prompt that
// trailhead-search-guard.js exists to route around, see #132-#134). This hook
// gets the same outcome — a secret file can never be read — as a HOOK `deny`
// decision instead, which does not arm that permission-layer prompt at all.
//
// Denies:
//   (a) a Read tool call whose `file_path` basename is a secret pattern; and
//   (b) a Bash command that touches a secret path as a plain positional file
//       operand, an option value (`--file=.env`, `-f .env`, glued `-f.env`),
//       or a `<` (or glued `<file`) redirect target.
// A "secret pattern" is a basename that is exactly `.env`, exactly
// `.secrets`, or matches `.env.<anything>` (e.g. `.env.local`,
// `.env.production`), matched CASE-INSENSITIVELY (`.ENV`/`.SECRETS` are the
// same file on macOS/Windows). Matched on basename, so `app/.env` and
// `./.env.local` are caught the same as a bare `.env`.
//
// #135 follow-up (adversarial review found real false negatives/positives in
// the original naive `.split(/\s+/)` Bash tokenizer):
//   - Finding 1 (glued shell metacharacters, e.g. `cat .env|grep KEY`,
//     `cat .env;echo done`, `cat .env&&echo done`) is fixed by scanning
//     QUOTE-AWARE, STATEMENT-BASED top-level statements (splitStatements),
//     which split on operator characters regardless of surrounding
//     whitespace. `bash -c "cat .env"` / `eval "cat .env"` are fixed by
//     recursing into the quoted sub-command's text as a nested command.
//   - Finding 2 (glued short-option value, `cat -f.env`) is fixed by also
//     testing a value-flag's glued suffix (`token.slice(2)`).
//   - Finding 3 (bare `.env` inside quoted prose, e.g. `git commit -m
//     "document .env usage"`) is fixed by a quote-aware tokenizer that keeps
//     a multi-word quoted phrase as ONE opaque token, never splitting it into
//     separate words.
//   - Finding 4 (a quoted grep PATTERN that happens to look like a secret
//     path, e.g. `grep ".env" config.txt`) is fixed by routing search verbs
//     (grep/rg/ag/sed/awk) through the shared pattern-positional-skipping
//     walk, so the pattern is never mistaken for the file operand.
//   - Finding 5 (case sensitivity) is fixed by lowercasing the basename
//     before the pattern test.
// The quote-aware tokenizer/statement-splitter and the search-verb handling
// are shared with trailhead-search-guard.js via lib/shell-scan.js, so the two
// guards can never drift into two divergent tokenizers again.
//
// #214 fix: a secret read inside a command substitution was missed when the
// substitution sat in double quotes (`echo "$(cat .env)"`, `x="$(cat .env)"`,
// `echo "$(true; cat .env)"`): the quoted token hid it, and the splitter cut
// inside the `$(..)`. Each outermost `$(..)` / `<(..)` / `>(..)` body (from
// substitutionBodies in lib/shell-scan.js) is now also scanned as a command,
// off a depth- and size-capped work-list.
//
// #216 fix: the same miss for backtick substitutions (`echo "`cat .env`"`,
// `x="`cat .env`"`, `echo "${x:-`cat .env`}"`). scanLine now tracks a backtick
// span and substitutionBodies returns its body (unescaped as the shell would
// run it) alongside the `$(..)` ones, so the work-list scans it too.
//
// #218 fix: the same miss for a substitution in the body of an UNQUOTED heredoc
// (`cat <<EOF` with `$(cat .env)` or a backtick inside): the shell runs it, but
// heredoc bodies are data to the splitter and were never lexed. Each unquoted
// body is now lexed as the shell reads one (heredocSubstitutionBodies: quotes
// are literal there) and its outermost substitution bodies join the work-list.
// A quoted delimiter (`<<'EOF'`) and an escaped `\$(..)` stay literal.
//
// #223 fix: a heredoc body fed to a shell interpreter on stdin (`bash <<'EOF'`,
// `sh <<EOF`, `cat <<EOF | bash`) is a script the shell runs, whatever the
// delimiter quoting, but bodies were only ever data. Each statement is now paired
// with its own bodies by position (as trailhead-secret-guard.js does); when a
// statement of its pipeline invokes a shell from a closed set, those bodies join
// the work-list as commands. No wrappers (sudo, exec, nohup): out of scope.
//
// #180 fix: `docker`/`podman` `--env-file .env` (or `--env-file=.env`) was a
// false positive: the container RUNTIME reads that file, not the agent. Only
// that flag's value is exempted, and only for docker/podman verbs; see
// ENV_FILE_EXEMPT_VERBS below.
//
// Name-only operand positions: `git check-ignore` / `git ls-files` /
// `git rm --cached` pathspecs and the destination of a one-source `cp`/`mv`
// are names, never contents (the checks that keep a secret OUT of git, and
// `cp .env.example .env`). Only those positions are exempt, behind closed
// option sets that fail closed; see GIT_PATHSPEC_SUBCOMMANDS and
// COPY_NAME_ONLY_FLAGS. Templates (`.env.example`, `.env.*.sample`,
// `.template`, `.dist`) are not secrets: see NON_SECRET_ENV_SUFFIXES.
// Known gap (write class, not read): the cp/mv destination exemption can move
// a link prepared under a non-secret name onto `.env`
// (`ln -s .env.example l && mv l .env`).
// #454: an unquoted `<` inside a word starts an input redirect too (`cat<.env`), and a redirect
// operator or its target is never a name-only position (`git check-ignore --stdin < .env`
// prints the file's lines).
// #454: an existence check or a delete no longer loses the whole command. The operands of
// `test` / `[` / `[[`, `rm`, `touch` and `chmod` are exempt positions, each behind a closed option
// set (lib/name-only-positions.js), unless the command reads `$_` or redefines the verb.
//
// #273: a command carried in a git config value (`git -c alias.x="!cat .env" x`,
// `-c core.pager=...`, `--config-env=core.pager=VAR` with VAR assigned in the same
// statement) is scanned as a nested command, like `bash -c`; `--config-env` on a
// command key whose variable is not assigned there denies as unmodelled.
//
// The same scan covers the statement's own leading env assignments that inject config or
// commands: GIT_CONFIG_KEY_<n> / GIT_CONFIG_VALUE_<n> pairs (read whatever GIT_CONFIG_COUNT
// says), GIT_CONFIG_PARAMETERS (an unparsable one on a command key denies as unmodelled), and
// the command-valued variables GIT_PAGER, PAGER, GIT_SSH_COMMAND, GIT_SSH, GIT_EXTERNAL_DIFF,
// GIT_EDITOR, GIT_SEQUENCE_EDITOR, EDITOR, VISUAL, GIT_ASKPASS, SSH_ASKPASS. Only for a git
// statement; variables exported in an earlier statement are not visible. Backslash escapes in a
// quoted value follow the shell (shellUnquote). Global options git does not list before -c are
// walked as flags (walkGitGlobals), never a reason to stop scanning.
//
// #227: a construct the guard cannot interpret with certainty (eval, source / `.`, a
// bash 5.3 `${ cmd; }`, printf -v, a function definition, an alias, a quoted gh api body
// key, a backslash-newline inside a word) is not emulated. As a FINAL gate, after the
// precise scan, one that sits next to a secret-looking piece (`.env`, `.e""nv`, ...)
// denies with SECRET_READ_UNMODELLED_CONSTRUCT and asks for the simple form; with no
// such piece (`. venv/bin/activate && make`) it passes. The closed list is
// lib/unmodelled.js.
//
// #381: `jq .env package.json` / `jq '.env' x.json` were blocked: jq's first positional is its
// PROGRAM (a filter), not a file. jq has its own walk in this guard (scanJqArgs; NOT in the
// shared SEARCH_VERB_CONFIG, whose one-value-per-flag skip would let `jq --rawfile x .env -n`
// through): program skipped, input files and `--rawfile`/`--slurpfile` operands tested, `-f`
// turns the program into a tested file, `--args`/`--jsonargs` positionals are strings. An unknown
// option or a missing operand falls back to the generic walk (fail toward blocking).
//
// #376: a project can exempt tracked placeholders that carry a secret-looking name
// (`.env.local` committed with dummy values) through `secretRead.exempt` in its own
// `.trailhead/config.json` (repo-relative paths; lib/secret-read-exempt.js holds the key rules
// and every git/fs condition: tracked regular file, no symlink, not ignored, content as
// committed). The exemption applies only AFTER an operand is judged secret-looking, from the
// payload `cwd`, and only to an operand the guard can resolve with certainty: a Read
// `file_path`, or a plain Bash operand (`cat`-like reader verb, or a `<` redirect) that is a
// literal path (no `$`, `~`, glob, quote, backslash or `..`) of a command that is ONE simple
// statement: any separator (`;` `&` `|` newline), substitution, heredoc, group or subshell
// anywhere in the command (even after the read: a pipeline runs concurrently) leaves the
// guard unable to know the file is still the judged one when the read runs (an earlier
// statement could swap it), so no exemption. `<rev>:<path>` and search verbs stay blocked. Any error, a missing cwd or git, or an unconfigured project: today's behaviour.
//
// #435: an upload operand sends a file's content to a remote host, and its marker used to hide
// the secret name: `@f`, `name=@f`, `name=<f` (curl -d/-F/--json, httpie, gh api -F; a `;type=..`
// suffix cut, one inner quote layer peeled, glued `-d@f` and `--data=@f` included) and, for curl /
// http / https / xh only, `name@f`; see isSecretUpload. A looser `name@f` for every command would
// block `git log --author=a@.env.local`.
// An `env -S` payload is re-tokenized through the shared skipWrapperFlags and scanned as a statement
// of its own (envSplitStatement).
// A shell behind a launcher (`find -exec sh -c`, `xargs`, `watch -x`, `parallel`, `sem`, `flock`;
// LAUNCHERS in lib/wrappers.js) is gated like one behind a wrapper (wrappedNestedShell), and the
// multi-word command string a launcher runs itself (`watch 'cat .env'`, `parallel 'cmd' ::: x`,
// `flock -c 'cmd'`) is blocked as unmodelled next to a secret-looking piece; later quoted words
// (`parallel echo 'see .env' ::: x`) are data and pass.
// A shell with no `-c` and no script file that is fed a here-string (`bash <<< 'cat .env'`, glued
// too), piped text or `<(..)` is blocked as unmodelled next to a secret-looking piece in the
// pipeline's statements (stdinScriptHit); heredoc bodies stay on the precise #223 path.
// An operand that an expansion reduces to a secret name (`${x:-.env}`, `$'.env'`, `.env${}`) is
// blocked as unmodelled (expansionSecret): only the WHOLE operand is reduced, so quoted prose, a
// search pattern and `${x}.env` pass.
// A `case` run at command position inside a `$(..)` / backtick substitution (`echo "$(case x in x)
// cat .env;; esac)"`: the `)` of the pattern closes the substitution, so the rest of the body is
// never scanned) is blocked as unmodelled next to a secret-looking piece in the statements;
// prose and heredoc bodies (a commit message saying "in case the key is in .env") do not count.
// lib/shell-scan.js is unchanged. The new unmodelled hits are launcher-command-string,
// shell-script-on-stdin, expansion-secret-name and case-in-substitution (plus the existing
// wrapped-nested-shell for a shell behind a launcher).
// The launcher-string and stdin-script checks are deliberately not peeled through wrappers (`sudo watch
// '..'`, `timeout 5 parallel ..`, a shell fed by a pipe behind `sudo`): an accepted limit (#226 stop criterion).
//
// #455: a secret named without its literal name is blocked as unmodelled, never emulated
// (lib/indirect-secret-names.js). glob-secret-name: an operand whose last segment has an unquoted
// `*`, `?`, `[` or comma brace group right after `.env` / `.secrets`, or anywhere after `.env.`,
// unless it plainly ends as a template; not for the operands of a bare `ls` / `find`. The gates
// behind a wrapper, a launcher, a script on stdin and the unmodelled one apply the same rule.
// variable-secret-name: an operand whose last segment is exactly `$NAME` / `${NAME}` of a name
// assigned such a value, or a secret default (`f=${F:-.env}`), anywhere in the command. No value
// substitution, chaining or ordering.
//
// Deliberately best-effort on the Bash leg, like the sibling guards: not a
// full shell parser. It does not care about `cd` shape at all (that is
// trailhead-search-guard.js's job) — it only asks "does any token here
// resolve to a secret path", so `cd app && grep x pubspec.yaml` is allowed
// (no secret token present) regardless of the `cd`.
//
// Denies with exit 2 + {"decision":"block","code":...,"reason":...} — same
// wire shape the sibling guards use for a block, which the PreToolUse hook
// contract treats as a deny. Allows everything else. Crash-safe: any error ->
// exit 0 (never wedge the user's workflow). Self-contained (its own
// dependency is the sibling lib/ module, no external packages). Pure
// function exported for tests; runs as a hook when executed directly.

const {
  basename,
  stripQuotes,
  splitStatementsWithSeparators,
  countHeredocs,
  skipEnvPrefix,
  substitutionBodies,
  heredocBodies,
  heredocSubstitutionBodies,
  tokenize,
  stripRedirections,
  SEARCH_VERB_CONFIG,
  scanArgsSkippingPattern,
} = require('./lib/shell-scan.js');
const { skipWrapperFlags, flagValue, LAUNCHERS, LAUNCHER_STRING_FLAGS, FLOCK_COMMAND_FLAG_RE } = require('./lib/wrappers.js');
const nodePath = require('path');

// --- path helpers ------------------------------------------------------------

// Suffissi finali di `.env.<...>` che indicano un template committato e
// privo di segreti (`.env.example`, `.env.local.sample`, ...), non un segreto.
// Conta solo l'ULTIMO segmento: `.env.example.bak` resta un segreto.
const NON_SECRET_ENV_SUFFIXES = new Set(['example', 'sample', 'template', 'dist']);

// A basename is a "secret pattern" when it is exactly `.env`, exactly
// `.secrets`, or `.env.<something>` (e.g. `.env.local`, `.env.production`),
// matched case-insensitively (`.ENV`/`.Secrets` are the same file on a
// case-insensitive filesystem). Near-misses like `env.sample` (no leading
// dot) or `.environment` (no dot after `.env`) must NOT match, and neither
// must a template whose last segment is in NON_SECRET_ENV_SUFFIXES.
function isSecretBasename(name) {
  if (!name) return false;
  const lower = String(name).toLowerCase();
  if (lower === '.env' || lower === '.secrets') return true;
  if (!/^\.env\..+$/.test(lower)) return false;
  return !NON_SECRET_ENV_SUFFIXES.has(lower.slice(lower.lastIndexOf('.') + 1));
}

// #276: il token grezzo tiene `\`+char verbatim. Con un backslash la parola si legge come
// la shell (`\.env` è `.env`); senza, resta il solo strip della coppia di apici esterna
// (le forme con apici nel mezzo, `.e""nv`, restano al gate dei costrutti non modellati).
function unquoteWord(t) {
  return String(t).includes('\\') ? shellUnquote(t) : stripQuotes(t);
}

// Anche la forma `<rev>:<path>` (`git show HEAD:.env`, `scp host:.env .`):
// il path dopo il primo `:` è letto quanto un operando nudo.
function isSecretPathArg(t) {
  const bare = unquoteWord(t);
  if (!bare) return false;
  if (isSecretBasename(basename(bare))) return true;
  const colon = bare.indexOf(':');
  return colon !== -1 && isSecretBasename(basename(bare.slice(colon + 1)));
}

// #435: an upload operand names the file whose content the command sends: `@f`, `name=@f`
// and `name=<f` (curl -d/-F, httpie, gh api -F), and `name@f` for the verbs below. The marker
// used to hide the secret basename. A `;type=..` suffix is cut and one inner quote layer peeled.
const UPLOAD_AT_RE = /^@(.+)$/s;
const UPLOAD_NAME_EQ_RE = /^[\w.[\]-]+=[@<](.+)$/s;
const UPLOAD_NAME_AT_RE = /^[\w.[\]-]+(?:@|:=@|==@|:@)(.+)$/s; // + httpie `name:=@f`, `name==@f`, `name:@f`
const NAME_AT_VERBS = new Set(['curl', 'http', 'https', 'xh']);

// The file an upload-shaped word points at (null when the word is not one). `nameAt`: also
// accept `name@f`.
function uploadFile(word, nameAt) {
  const w = unquoteWord(word);
  const m = UPLOAD_AT_RE.exec(w) || UPLOAD_NAME_EQ_RE.exec(w) || (nameAt ? UPLOAD_NAME_AT_RE.exec(w) : null);
  if (!m) return null;
  const semi = m[1].indexOf(';');
  return unquoteWord(semi === -1 ? m[1] : m[1].slice(0, semi));
}

// Is `t`, read as an operand of `bin`, an upload operand that points at a secret file? (Never
// exempted: the content leaves the machine.)
function isSecretUpload(t, bin) {
  const file = uploadFile(t, NAME_AT_VERBS.has(bin));
  return !!file && isSecretPathArg(file);
}

// #435: an operand the shell reduces to a secret name by an expansion: `${x:-.env}` (also `-`,
// `:=`, `=`, `:+`, `+`: the default word), `$'.env'` (ANSI-C quoting), and a secret name followed
// directly by an expansion (`.env${}`, `.env$x`: it may expand to nothing). An expansion at the
// start of a path segment (`${APP}.env`) is assumed non-empty, so it does not make a name. Only
// the WHOLE operand is reduced, so quoted prose and a search pattern are never read this way;
// the caller blocks a hit as unmodelled (the guard does not emulate expansions).
const EXPANSION_DEFAULT_RE = /\$\{(?:[A-Za-z_]\w*|\d+):?[-=+]([^{}]*)\}/g;
const EXPANSION_ANY_RE = /\$(?:\{[^{}]*\}|[A-Za-z_]\w*|[0-9@*#?$!-])/g;
const ANSI_C_RE = /\$'((?:[^'\\]|\\[^])*)'/g;
const ANSI_C_ESCAPE_RE = /\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|u[0-9a-fA-F]{1,4}|[^])/g;
const MAX_EXPANSION_PASSES = 8;

function decodeAnsiC(text) {
  return text.replace(ANSI_C_ESCAPE_RE, (_m, e) => {
    if (/^x[0-9a-fA-F]/.test(e) || /^u/.test(e)) return String.fromCharCode(parseInt(e.slice(1), 16));
    if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8) & 0xff);
    return { n: '\n', t: '\t', r: '\r' }[e] || e;
  });
}

// The word after its ANSI-C quotes and default expansions are resolved, then unquoted, then
// any other expansion dropped (or kept as a placeholder at the start of a path segment).
function reduceExpansions(word) {
  let w = word.replace(ANSI_C_RE, (_m, body) => decodeAnsiC(body));
  for (let pass = 0; pass < MAX_EXPANSION_PASSES && w.includes('${'); pass++) {
    const next = w.replace(EXPANSION_DEFAULT_RE, (_m, def) => def).replace(/\$\{\}/g, '');
    if (next === w) break;
    w = next;
  }
  const bare = unquoteWord(w);
  return bare.replace(EXPANSION_ANY_RE, (_m, at) => (at === 0 || bare[at - 1] === '/' ? '\u0001' : ''));
}

function expansionSecret(t) {
  const raw = String(t);
  if (!raw.includes('$') || raw.startsWith("'")) return false; // no expansion, or a literal single-quoted word
  // the walks strip a trailing `}` as grouping punctuation (stripTrailingPunct): close what it cut
  const opens = raw.split('${').length - 1;
  const closes = raw.split('}').length - 1;
  const reduced = reduceExpansions(opens > closes ? raw + '}'.repeat(opens - closes) : raw);
  return reduced !== unquoteWord(raw) && isSecretPathArg(reduced);
}

// The unmodelled-hit shape for such an operand.
const EXPANSION_UNMODELLED = (sample) => ({
  id: 'expansion-secret-name',
  label: 'an operand that a shell expansion or $\'..\' quoting turns into a secret file name',
  hint: 'write the file name plainly (a secret file cannot be read by the agent)',
  sample,
});

// --- #455: secrets named by a pattern or a variable (lib/indirect-secret-names.js) --------

let indirectLib; // loaded on first use: a missing or broken lib only switches these two checks off
function loadIndirectLib() {
  if (indirectLib === undefined) {
    try {
      indirectLib = require('./lib/indirect-secret-names.js');
    } catch {
      indirectLib = null;
    }
  }
  return indirectLib;
}

const NO_NAMES = new Set();
const INDIRECT_SHAPES = {
  glob: {
    id: 'glob-secret-name',
    label: 'a glob or brace pattern that can name a secret file',
    hint: "quote it if it is text (`--exclude='.env*'`), otherwise name each file plainly (a secret file cannot be read by the agent)",
  },
  variable: {
    id: 'variable-secret-name',
    label: 'a variable assigned a secret file name and used as a file operand',
    hint: 'write the file name plainly in place of the variable (a secret file cannot be read by the agent)',
  },
};

// { kind, sample } when `word`, an operand of `bin`, names a secret file indirectly, else null.
// `names` = the variables assigned a secret-looking value; `glob` false for `ls` / `find`.
function indirectName(word, bin, names, glob) {
  const markers = [UPLOAD_AT_RE, UPLOAD_NAME_EQ_RE, ...(NAME_AT_VERBS.has(bin) ? [UPLOAD_NAME_AT_RE] : [])];
  try {
    return loadIndirectLib()?.indirectSecretName(word, { names, markers, glob }) || null;
  } catch {
    return null;
  }
}

function indirectHit(word, bin, names, glob) {
  const found = indirectName(word, bin, names, glob);
  return found && { path: found.sample, unmodelled: { ...INDIRECT_SHAPES[found.kind], sample: found.sample } };
}

// The indices of a statement's words that are operands of `ls` / `find`.
function listingIndices(words) {
  try {
    return loadIndirectLib()?.listingOperands(words) || NO_SKIP;
  } catch {
    return NO_SKIP;
  }
}

// Adds the names this statement assigns a secret-looking value to `found`.
function collectAssignments(words, found) {
  try {
    // a value that is, or whose default is, a secret name
    const deps = { isSecretPath: (value) => isSecretPathArg(value) || expansionSecret(value) };
    for (const name of loadIndirectLib()?.secretAssignments(words, deps) || []) found.add(name);
  } catch {
    // only the variable check is lost
  }
}

// Turn a walk's hit into an unmodelled one when the plain checks (secret path, upload operand)
// failed on it: an expansion reduces it to a secret name, or it names one indirectly.
function tagExpansionHit(hit, bin, names = NO_NAMES) {
  if (!hit || typeof hit === 'object') return hit;
  if (isSecretPathArg(hit) || isSecretUpload(hit, bin)) return hit;
  const indirect = indirectHit(hit, bin, names, true);
  return indirect || { path: hit, unmodelled: EXPANSION_UNMODELLED(hit) };
}

// --- Bash leg: quote-aware, statement-based scan -----------------------------

// Flags that take a separate-token value which could itself be the secret
// path (`-f .env`, `--file .env`), or (finding #2) a GLUED value on a short
// flag (`-f.env`). Kept small and generic: this hook doesn't need to model
// every tool's flag surface, just the common file-value shapes.
const VALUE_FLAGS = new Set(['-f', '--file']);

// #180: `docker run --env-file .env img` / `docker compose --env-file
// .env.prod up` / `podman run --env-file=.env img` are false positives. The
// CONTAINER RUNTIME reads that file directly to populate the container's
// environment; its contents never pass through the agent, so it is not a
// secret READ by the agent (unlike a bare `cat .env`, which is). Scoped
// narrowly: only the value of `--env-file` is exempt, and only for these
// verbs; every other flag/positional in the same statement (image name,
// `-v`, trailing `cat .env`, etc.) is still scanned exactly as before.
const ENV_FILE_EXEMPT_VERBS = new Set(['docker', 'podman', 'docker-compose', 'podman-compose']);
const ENV_FILE_EXEMPT_FLAGS = new Set(['--env-file']);
const NO_EXEMPT_FLAGS = new Set();
const NO_SKIP = new Set();

// Sottocomandi git che riportano o rimuovono lo stato ignore/tracking di un
// path senza mai stamparne il contenuto: i loro pathspec sono NOMI. Ognuno ha
// il set CHIUSO delle sue opzioni senza valore (`git <sub> -h`, git 2.49):
// qualsiasi altra opzione ritira l'esenzione dall'intero statement (fail
// closed), così il valore di un'opzione non è mai scambiato per un pathspec
// (`-X <file>` legge il file; `--pathspec-from-file=<file>` ne stampa le
// righe nell'errore "did not match"). `requires` = opzione senza la quale il
// sottocomando resta controllato (`git rm` solo con `--cached`).
const GIT_PATHSPEC_SUBCOMMANDS = new Map([
  ['check-ignore', {
    flags: new Set(['-q', '--quiet', '-v', '--verbose', '--stdin', '-z', '-n', '--non-matching', '--no-index', '--index']),
  }],
  ['ls-files', {
    flags: new Set([
      '-z', '-t', '-v', '-f', '-c', '--cached', '-d', '--deleted', '-m', '--modified', '-o', '--others',
      '-i', '--ignored', '-s', '--stage', '-k', '--killed', '-u', '--unmerged', '--directory', '--eol',
      '--no-empty-directory', '--resolve-undo', '--exclude-standard', '--full-name',
      '--recurse-submodules', '--error-unmatch', '--abbrev', '--debug', '--deduplicate', '--sparse',
    ]),
  }],
  ['rm', {
    flags: new Set(['--cached', '-f', '--force', '-n', '--dry-run', '-q', '--quiet', '-r', '--ignore-unmatch', '--sparse']),
    requires: '--cached',
  }],
]);

// Opzioni globali di git (usage line, git 2.49), per trovare il sottocomando.
// Un'opzione con valore consuma la parola successiva salvo forma
// `--opt=value`. Un'opzione in nessuno dei due set NON ferma la camminata
// (vedi walkGitGlobals): per il sottocomando esenta nulla (fail closed, un
// valore non è mai letto come sottocomando: `git -C ls-files show HEAD:.env`
// esegue `show`), per gli `-c` successivi li lascia comunque controllati.
// Gli insiemi vivono in lib/git-globals.js, condivisi con il commit guard (#375).
const { GIT_GLOBAL_VALUE_OPTIONS, GIT_GLOBAL_FLAGS, GIT_GLOBAL_EQ_FLAGS } = require('./lib/git-globals.js');

// `cp`/`mv` scrivono la destinazione e non la stampano: un nome segreto che è
// SOLO la destinazione di una copia/spostamento a sorgente singola è un nome
// (`cp .env.example .env`). Vale per esattamente due operandi preceduti da
// opzioni di questo set chiuso; tutto il resto lascia lo statement
// controllato: `-t` (ogni operando diventa sorgente), backup (`-b`,
// `--backup`, `-S`: il vecchio segreto sopravvive come `.env~`), link (`-l`,
// `-s`) o `--exchange` (la destinazione condivide o scambia il segreto). Le
// opzioni devono precedere gli operandi: una in coda è opzione con la
// permutazione GNU ma operando con POSIXLY_CORRECT, quindi quale parola sia
// la destinazione dipenderebbe da un ambiente che l'hook non vede.
const COPY_NAME_ONLY_FLAGS = new Set(['-f', '--force', '-i', '--interactive', '-n', '--no-clobber', '-v', '--verbose']);

// The pattern-first search verbs (grep/rg/ag/sed/awk), shared with
// trailhead-search-guard.js. Their first positional is a PATTERN, not a file
// operand, so it must be skipped before scanning for a secret FILE argument
// (finding #4: `grep ".env" config.txt` reads config.txt, not `.env`).
const SEARCH_VERBS = new Set(Object.keys(SEARCH_VERB_CONFIG));

// `bash -c "<cmd>"` / `sh -c "<cmd>"` / `zsh -c "<cmd>"` / `eval "<cmd>"`: the
// secret read hides inside that quoted string, invisible to a plain
// positional/flag scan (finding #1), so these are recursed into as a nested
// command.
const SHELL_DASH_C_VERBS = new Set(['bash', 'sh', 'zsh', 'ksh']);

// A token can still end with a glued shell metacharacter that splitStatements
// doesn't split on (grouping punctuation left over from a subshell/brace
// group, or a stray backtick closing a command substitution). Strip a run of
// these from the token's tail before basename-testing it, so e.g. the last
// token of `(cat .env)` (`.env)`) still resolves to `.env`.
const TRAILING_PUNCT_RE = /[|;&`)}]+$/;
function stripTrailingPunct(t) {
  return String(t).replace(TRAILING_PUNCT_RE, '');
}

// --- #376: esenzione dei placeholder tracciati (secretRead.exempt) -------------

// Verbi che leggono i propri operandi come file e non hanno opzioni che cambiano directory
// (`env -C`, `make -C`, ...): solo con questi un operando posizionale e' esentabile.
const EXEMPT_READER_VERBS = new Set(['cat', 'head', 'tail', 'less', 'more', 'nl', 'tac', 'wc', 'bat', 'sort']);
// Il token grezzo deve essere un path letterale: niente espansioni, apici, glob, backslash.
const EXEMPT_RAW_BAD_RE = /[$~*?[\]"'`\\<>|&;(){}!#\s]/;
// Uno statement che cambia directory (anche in subshell/gruppo): da li' in poi il cwd e' ignoto.
const CD_RE = /(^|[\s;&|(){`"'\\!])(cd|pushd|popd)($|[\s;&|(){`"'\\)])/;

let exemptLib; // caricata al primo uso: una lib mancante spegne solo l'esenzione
function loadExemptLib() {
  if (exemptLib === undefined) {
    try {
      exemptLib = require('./lib/secret-read-exempt.js');
    } catch {
      exemptLib = null;
    }
  }
  return exemptLib;
}

// #376: comando = un solo statement semplice. Controllo grezzo sul testo intero (anche dentro
// apici: fail closed): separatori, backtick, sostituzioni/subshell/gruppi `(` `)` `{` `}`, heredoc.
const MULTI_STATEMENT_RE = /[;&|\n\r`(){}]|<</;

// Contesto d'esenzione dal `cwd` del payload, o null (cwd assente o non assoluto).
function exemptContext(cwd) {
  return typeof cwd === 'string' && nodePath.isAbsolute(cwd) ? { cwd, cdSeen: false } : null;
}

// Vero se `raw` (path letterale, relativo al cwd o assoluto) e' un placeholder esente.
function rawPathExempt(raw, cwd) {
  if (!raw || EXEMPT_RAW_BAD_RE.test(raw) || raw.split('/').includes('..')) return false;
  const lib = loadExemptLib();
  return !!lib && lib.isExemptFor(nodePath.resolve(cwd, raw), cwd);
}

// `ex` = { cwd, bin } dello statement corrente (null: nessuna esenzione). Una redirect `<`
// e' risolta dalla shell sul cwd qualunque sia il verbo; un posizionale solo per i lettori.
function exemptAllows(ex, raw, redirect) {
  if (!ex) return false;
  if (!redirect && !EXEMPT_READER_VERBS.has(ex.bin)) return false;
  return rawPathExempt(raw, ex.cwd);
}

// --- #454: name-only positions (lib/name-only-positions.js) ------------------------

let positionsLib; // loaded on first use: a missing or broken lib only switches these exemptions off
function loadPositionsLib() {
  if (positionsLib === undefined) {
    try {
      positionsLib = require('./lib/name-only-positions.js');
    } catch {
      positionsLib = null;
    }
  }
  return positionsLib;
}

// Whether the command as typed allows the #454 positions (also in a text nested in it).
function silentVerbsAllowed(command) {
  try {
    return !!loadPositionsLib()?.allowsSilentVerbs(command);
  } catch {
    return false;
  }
}

// The statement's name-only indices: the git / cp / mv ones plus the silent-verb operands.
function statementSkipIndices(bin, words, silent) {
  const known = nameOnlyTokenIndices(bin, words);
  if (!silent) return known;
  try {
    return new Set([...known, ...loadPositionsLib().nameOnlyPositions(words, shellUnquote)]);
  } catch {
    return known;
  }
}

// --- #381: dedicated jq walk ----------------------------------------------------

// jq options without a value (long forms) and value-less short letters (also valid in a cluster).
const JQ_LONG_FLAGS = new Set([
  '--null-input', '--raw-input', '--slurp', '--raw-output', '--raw-output0', '--compact-output',
  '--sort-keys', '--color-output', '--monochrome-output', '--ascii-output', '--join-output',
  '--exit-status', '--tab', '--stream', '--seq', '--stream-errors', '--unbuffered', '--binary',
]);
const JQ_SHORT_FLAGS = new Set(['n', 'r', 'c', 's', 'R', 'S', 'C', 'M', 'a', 'j', 'e', 'b']);
const JQ_TWO_OPERAND = new Set(['--arg', '--argjson']); // name + value, neither is a file
const JQ_FILE_OPERAND = new Set(['--slurpfile', '--rawfile']); // name + FILE (read)
const JQ_ONE_VALUE = new Set(['--library-path', '--indent']); // one value, never a file that is read
// Redirection shapes (same as lib/shell-scan.js, which does not export them).
const JQ_FD_DUP_RE = /^\d*[<>]&(?:\d+|-)$/; //          2>&1  >&2  >&-  0<&3
const JQ_OUT_SEP_RE = /^(?:\d*|&)>(?:>|&)?\|?$/; //     >  >>  >|  2>  &>  &>>  >&  (target is the next token)
const JQ_OUT_GLUED_RE = /^(?:\d*|&)>>?\|?./; //         >file  2>/dev/null  &>f  2>>f
const JQ_FALLBACK = Symbol('jq-fallback'); // unknown form: go back to the generic walk

// #377: redirect di input `<file`, `N<file`, `<>file`, `N<>file` (glued o col target nel token
// successivo). Esclude heredoc/here-string (`<<`, `N<<`) e duplicazione fd (`<&3`, `N<&-`).
// Ritorna { target } (stringa vuota: il target e' il token successivo) o null.
const INPUT_REDIRECT_RE = /^\d*<>?/;
function parseInputRedirect(t) {
  const m = INPUT_REDIRECT_RE.exec(t);
  if (!m) return null;
  const target = t.slice(m[0].length);
  if (target.startsWith('<') || target.startsWith('&')) return null;
  return { target };
}

// #454: the raw token cut before each unquoted `<` that starts an input redirect (`cat<.env` is
// `cat` `<.env`), and the redirect's target cut at a following `>`. A heredoc / here-string
// (`<<`), an fd duplication (`<&`), a process substitution (`<(`) and a digits-only fd prefix stay whole.
function splitInputRedirects(token) {
  const parts = [];
  let start = 0;
  let quote = null; // `'`, `"`, or `$` for an ANSI-C `$'..'`
  let reading = false; // inside an input redirect: an unquoted `>` ends its target
  const cut = (at) => { parts.push(token.slice(start, at)); start = at; };
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (quote) {
      if (c === '\\' && quote !== "'") i++;
      else if (c === (quote === '$' ? "'" : quote)) quote = null;
    } else if (c === '\\') i++;
    else if (c === '$' && token[i + 1] === "'") { quote = '$'; i++; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '>' && reading) { cut(i); reading = false; }
    else if (c === '<') {
      const next = token[i + 1];
      if (next === '<') { while (token[i + 1] === '<') i++; continue; }
      if (next === '&' || next === '(') continue;
      if (i > start && !/^\d+$/.test(token.slice(start, i))) cut(i);
      reading = true;
      if (next === '>') i++; // `<>` is one operator
    }
  }
  return [...parts, token.slice(start)];
}

// #454: the secret target of any input redirect of the statement, whatever the verb.
function redirectReadHit(words, ex, bin, names) {
  for (let i = 0; i < words.length; i++) {
    const redir = parseInputRedirect(stripTrailingPunct(words[i]));
    if (!redir) continue;
    const target = redir.target || stripTrailingPunct(words[i + 1] || '');
    if (!target) continue;
    if ((isSecretPathArg(target) && !exemptAllows(ex, target, true)) || expansionSecret(target) || indirectName(target, bin, names, true)) return target;
  }
  return null;
}

// Short cluster (`-rn`, `-nf`, `-L/tmp`): updates the state; returns null if a letter is
// unknown, otherwise how many extra tokens it consumes (0 or 1, for `-L dir`).
function jqShortCluster(t, st) {
  for (let k = 1; k < t.length; k++) {
    const c = t[k];
    if (JQ_SHORT_FLAGS.has(c)) continue;
    if (c === 'f') { st.fromFile = true; continue; }
    if (c === 'L') return k + 1 < t.length ? 0 : 1; // value glued or in the next token
    return null;
  }
  return 0;
}

// Walks jq's arguments (verb excluded). Returns the secret token, null, or JQ_FALLBACK.
function scanJqArgs(args, ex, names, listed) { // #455: `listed` holds statement indices, verb included
  const st = { fromFile: false, programSeen: false, strings: false, optsEnded: false };
  const indirect = (t, k) => !!indirectName(t, 'jq', names, !listed.has(k + 1));
  const secret = (t, k) => (isSecretPathArg(t) && !exemptAllows(ex, t, false)) || expansionSecret(t) || indirect(t, k);
  for (let i = 0; i < args.length; i++) {
    const t = stripTrailingPunct(args[i]);
    if (!t) continue;
    // `<` redirect (anche `N<`, `<>`, #377): target read by the shell, exemptable as in the generic walk
    const redir = parseInputRedirect(t);
    if (redir) {
      if (!redir.target) i++;
      continue; // a secret target was already judged by redirectReadHit
    }
    if (/^\d*<<./.test(t) || /^\d*<<[<-]?$/.test(t)) return JQ_FALLBACK; // heredoc / here-string
    if (JQ_FD_DUP_RE.test(t)) continue; // pure fd duplication: no file involved
    if (JQ_OUT_SEP_RE.test(t) || JQ_OUT_GLUED_RE.test(t)) { // output write: its target is not a program or input
      const glued = JQ_OUT_SEP_RE.test(t) ? '' : t.replace(/^(?:\d*|&)>>?\|?/, '');
      const target = glued || stripTrailingPunct(args[i + 1] || '');
      if (!glued) i++;
      if (target && (isSecretPathArg(target) || indirect(target, i))) return target; // `jq . > .env` stays blocked
      continue;
    }
    if (/^\d*</.test(t)) return JQ_FALLBACK; // other input forms (`0<file`): generic walk
    if (!st.optsEnded && t.startsWith('-') && t !== '-') {
      if (t === '--') { st.optsEnded = true; continue; }
      if (JQ_LONG_FLAGS.has(t)) continue;
      if (t === '--from-file') { st.fromFile = true; continue; }
      if (t === '--args' || t === '--jsonargs') { st.strings = true; continue; }
      if (JQ_TWO_OPERAND.has(t) || JQ_FILE_OPERAND.has(t)) {
        if (i + 2 >= args.length) return JQ_FALLBACK; // missing operand
        if (JQ_FILE_OPERAND.has(t) && secret(stripTrailingPunct(args[i + 2]), i + 2)) return stripTrailingPunct(args[i + 2]);
        i += 2;
        continue;
      }
      if (JQ_ONE_VALUE.has(t)) {
        if (i + 1 >= args.length) return JQ_FALLBACK;
        i++;
        continue;
      }
      if (t.startsWith('--')) return JQ_FALLBACK; // unknown long option (also `--x=y`)
      const extra = jqShortCluster(t, st);
      if (extra === null || i + extra >= args.length) return JQ_FALLBACK;
      i += extra;
      continue;
    }
    if (!st.programSeen) { // first positional: the program, read as a file only with -f
      st.programSeen = true;
      if (st.fromFile && secret(t, i)) return t;
      continue;
    }
    if (st.strings) continue; // after --args/--jsonargs: strings, not files
    if (secret(t, i)) return t;
  }
  return null;
}

// Scan one already-tokenized statement's argument tokens (verb NOT stripped)
// for a secret path used as a plain positional or an option value
// (`--file=.env`, `-f .env`, glued `-f.env`); `<` targets are redirectReadHit's. Returns the offending token or null. `exemptFlags` (#180)
// names flags whose value must be skipped entirely rather than scanned, in
// both the `--flag=value` and spaced `--flag value` forms.
function scanTokensForSecretPath(tokens, exemptFlags, skipIndices, ex, bin, vars) {
  const { names, listed } = vars; // #455: `listed` = operands of `ls` / `find`, exempt from the glob rule
  const exempt = exemptFlags || NO_EXEMPT_FLAGS;
  const skip = skipIndices || NO_SKIP;
  for (let i = 0; i < tokens.length; i++) {
    if (skip.has(i)) continue; // posizione nome-soltanto: mai letta
    const t = stripTrailingPunct(tokens[i]);
    if (!t) continue;
    const indirect = (word) => indirectHit(word, bin, names, !listed.has(i));

    // `<` redirect: glued (`<.secrets`) or separate-token (`< .secrets`),
    // also fd-prefixed or read-write (`3<.secrets`, `<>.secrets`, #377).
    // Never confuse with a heredoc `<<TAG` (already stripped out by
    // splitStatements upstream, but be defensive) or an fd dup (`<&3`).
    // The target is judged by redirectReadHit, which ran first: a secret one still here is
    // exempt (#376), so it is not re-read as a positional.
    const redir = parseInputRedirect(t);
    if (redir) {
      if (!redir.target && i + 1 < tokens.length && isSecretPathArg(stripTrailingPunct(tokens[i + 1]))) i++;
      continue;
    }

    if (t.startsWith('-') && t !== '-') {
      // `--flag=value` form.
      const eq = t.indexOf('=');
      if (eq > 0) {
        const flagName = t.slice(0, eq);
        if (exempt.has(flagName)) continue; // #180: value never scanned
        const val = t.slice(eq + 1);
        if (isSecretPathArg(val) && !exemptAllows(ex, val, false)) return val;
        if (isSecretUpload(val, bin) || expansionSecret(val)) return val; // #435: `--data=@.env`, `--file=${x:-.env}`
        const hit = indirect(val);
        if (hit) return hit;
        continue;
      }
      // #180: exempt flag's separate-token value is skipped entirely, not
      // scanned as a plain positional on the next loop iteration.
      if (exempt.has(t)) { i++; continue; }
      // `-f value` / `--file value` (separate-token value).
      if (VALUE_FLAGS.has(t)) {
        const next = i + 1 < tokens.length ? stripTrailingPunct(tokens[i + 1]) : null;
        if (next && !skip.has(i + 1) && isSecretPathArg(next)) {
          if (!exemptAllows(ex, next, false)) return next;
          i++;
        } else if (next && !skip.has(i + 1) && expansionSecret(next)) return next; // #435
        continue;
      }
      // Glued short-option value (`-f.env`, finding #2): a single-dash flag
      // whose flag letter is a known value flag, with the value glued
      // directly onto it.
      if (!t.startsWith('--') && t.length > 2) {
        const shortFlag = t.slice(0, 2);
        if (VALUE_FLAGS.has(shortFlag)) {
          const glued = t.slice(2);
          if (isSecretPathArg(glued) && !exemptAllows(ex, glued, false)) return glued;
          if (expansionSecret(glued)) return glued; // #435
          const hit = indirect(glued);
          if (hit) return hit;
        } else {
          // #435: glued upload operand (`-d@.env`; a glued `-Ff=@.env` has an `=` and is read above)
          const file = uploadFile(t.slice(2), false);
          if (file && isSecretPathArg(file)) return t.slice(2);
          const hit = file && indirect(t.slice(2));
          if (hit) return hit;
        }
      }
      continue; // some other flag: not itself a file operand
    }

    // Plain positional (file operand or search pattern token).
    if (isSecretPathArg(t) && !exemptAllows(ex, t, false)) return t;
    if (isSecretUpload(t, bin) || expansionSecret(t)) return t; // #435: upload operand, expansion
    const hit = indirect(t);
    if (hit) return hit;
  }
  return null;
}

// Vero se `text` è un'opzione lunga elencata, o un cluster corto (`-ci`) di
// cui OGNI lettera è elencata. `--opt=value`, un'abbreviazione o un cluster
// che contiene un'opzione con valore (`-ciX`) non lo sono.
function isListedFlag(text, flags) {
  if (text.startsWith('--')) return flags.has(text);
  return /^-[A-Za-z]+$/.test(text) && [...text.slice(1)].every((ch) => flags.has(`-${ch}`));
}

// UNICA camminata sulle opzioni globali di git, condivisa da gitSubcommandIndex
// e da extractGitConfigCommands così le due non divergono. Restituisce
// { sub, known, configs }: `sub` = indice del primo operando non-opzione (-1 se
// assente), `known` = false se la camminata ha incontrato un'opzione fuori dai
// set (allora nessuna esenzione per il sottocomando), `configs` = i valori
// `-c` / `-ckey=value` / `--config-env` visti prima del sottocomando.
// Un'opzione sconosciuta non interrompe la camminata: si tratta come flag fino al
// primo operando non-opzione (fail toward scanning).
function walkGitGlobals(operands) {
  const out = { sub: -1, known: true, configs: [] };
  for (let k = 0; k < operands.length; k++) {
    const t = operands[k];
    if (!t.startsWith('-') || t === '-') { out.sub = k; return out; }
    if (t === '-c' || t === '--config-env') {
      if (k + 1 >= operands.length) { out.known = false; return out; }
      out.configs.push({ kind: t === '-c' ? 'c' : 'env', value: operands[++k], sample: `${t} ${operands[k]}` });
    } else if (t.startsWith('--config-env=')) {
      out.configs.push({ kind: 'env', value: t.slice('--config-env='.length), sample: t });
    } else if (isGluedGitConfig(t)) {
      out.configs.push({ kind: 'c', value: t.slice(2), sample: t }); // #273: `-ckey=value`
    } else if (GIT_GLOBAL_VALUE_OPTIONS.has(t)) {
      if (k + 1 >= operands.length) { out.known = false; return out; }
      k++; // `-C <path>` and friends: the value is not a config
    } else if (GIT_GLOBAL_FLAGS.has(t)) {
      // known flag
    } else {
      const eq = t.indexOf('=');
      const name = eq === -1 ? t : t.slice(0, eq);
      const longForm = t.startsWith('--') && eq !== -1 && (GIT_GLOBAL_VALUE_OPTIONS.has(name) || GIT_GLOBAL_EQ_FLAGS.has(name));
      if (!longForm) out.known = false; // unknown option: treated as a flag, no exemption
    }
  }
  return out;
}

// Indice del sottocomando git oltre le opzioni globali, o -1 se lo precede
// un'opzione sconosciuta o manca.
function gitSubcommandIndex(operands) {
  const w = walkGitGlobals(operands);
  return w.known ? w.sub : -1;
}

// #275: come gitSubcommandIndex ma anche dopo un'opzione globale sconosciuta
// (fail toward scanning: l'esenzione no, la scansione sì).
function gitSubcommandIndexLoose(operands) {
  return walkGitGlobals(operands).sub;
}

// Indici dei pathspec di un sottocomando in GIT_PATHSPEC_SUBCOMMANDS. git
// permuta le opzioni (una può seguire un pathspec); dopo `--` ogni parola è
// un pathspec. Sottocomando confrontato case-sensitive, come fa git.
function gitPathspecIndices(operands) {
  const sub = gitSubcommandIndex(operands);
  const spec = sub === -1 ? undefined : GIT_PATHSPEC_SUBCOMMANDS.get(operands[sub]);
  if (!spec) return NO_SKIP;
  const pathspecs = new Set();
  let required = spec.requires === undefined;
  let endOfOptions = false;
  for (let k = sub + 1; k < operands.length; k++) {
    const t = operands[k];
    if (endOfOptions || !t.startsWith('-') || t === '-') pathspecs.add(k);
    else if (t === '--') endOfOptions = true;
    else if (!isListedFlag(t, spec.flags)) return NO_SKIP;
    else if (t === spec.requires) required = true;
  }
  return required ? pathspecs : NO_SKIP;
}

// Indice della destinazione di un `cp`/`mv` a sorgente singola (vedi
// COPY_NAME_ONLY_FLAGS).
function copyDestinationIndices(operands) {
  const positional = [];
  let endOfOptions = false;
  for (let k = 0; k < operands.length; k++) {
    const t = operands[k];
    if (endOfOptions || !t.startsWith('-') || t === '-') positional.push(k);
    else if (positional.length) return NO_SKIP; // opzione o `--` dopo un operando
    else if (t === '--') endOfOptions = true;
    else if (!isListedFlag(t, COPY_NAME_ONLY_FLAGS)) return NO_SKIP;
  }
  return positional.length === 2 ? new Set([positional[1]]) : NO_SKIP;
}

// #454: a redirect operator (a word starting with one) and its target (the word after a
// trailing operator) are never name-only positions: the shell opens that file itself.
const REDIRECT_WORD_RE = /^(?:\d*|&)[<>]/;
const REDIRECT_TAIL_RE = /[<>][|&]?$/;
function withoutRedirects(indices, words) {
  return new Set([...indices].filter((i) => !REDIRECT_WORD_RE.test(words[i]) && !REDIRECT_TAIL_RE.test(words[i - 1] || '')));
}

// Indici dei token (verbo incluso, indice 0) che lo statement consuma come
// NOME e mai come CONTENUTO: pathspec di git check-ignore/ls-files/rm
// --cached e destinazione di cp/mv. Solo queste posizioni saltano il
// controllo; ogni altro token resta controllato, quindi l'esenzione non può
// riciclare una lettura altrove nello statement.
function nameOnlyTokenIndices(bin, tokens) {
  const operands = tokens.slice(1).map((t) => unquoteWord(stripTrailingPunct(t)));
  let indices = NO_SKIP;
  if (bin === 'git') indices = gitPathspecIndices(operands);
  else if (bin === 'cp' || bin === 'mv') indices = copyDestinationIndices(operands);
  return withoutRedirects([...indices].map((k) => k + 1), tokens);
}

// Does `stmtTokens` invoke `bash -c "<cmd>"` / `sh -c "<cmd>"` / `eval
// "<cmd>"` (etc.)? If so, return the inner command TEXT (quotes stripped, not
// yet re-tokenized) so the caller can recurse into it as a nested command.
// Best-effort: only the common single-quoted-argument idiom, not every way a
// shell can be told to execute a string.
// #276: ogni token si legge come la shell esterna (`\\` dentro apici doppi diventa `\`)
// prima del join, così la shell interna vede lo stesso testo.
// #435: index of a short option cluster holding `c` (`-lc`) among the shell's LEADING options
// (stmtTokens[0] is the shell), or -1. The first word that is not an option is a script file
// and ends the options; the value of `-o` / `+o` / `-O` / `--rcfile` / `--init-file` (and of a
// cluster ending in o / O) is skipped, as readsScriptFromStdin does.
function clusterCIndex(stmtTokens) {
  for (let k = 1; k < stmtTokens.length; k++) {
    const t = unquoteWord(stmtTokens[k]);
    if (SHELL_VALUE_OPTIONS.has(t)) { k++; continue; }
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(t)) return k;
    if (!t.startsWith('-') && !t.startsWith('+')) return -1;
    if (/^[-+][A-Za-z]+$/.test(t) && /[oO]$/.test(t)) k++;
  }
  return -1;
}

function extractNestedCommand(stmtTokens) {
  if (!stmtTokens.length) return null;
  const bin = basename(stmtTokens[0]);
  if (bin === 'eval') {
    const rest = stmtTokens.slice(1);
    if (!rest.length) return null;
    return rest.map(unquoteWord).join(' ');
  }
  if (SHELL_DASH_C_VERBS.has(bin)) {
    let cIdx = stmtTokens.indexOf('-c');
    if (cIdx === -1) cIdx = clusterCIndex(stmtTokens); // #435: `-lc`, `-ic`, `-ec`
    if (cIdx === -1 || cIdx + 1 >= stmtTokens.length) return null;
    return stmtTokens.slice(cIdx + 1).map(unquoteWord).join(' ');
  }
  return null;
}

// #273: `git -c key=value` / `--config-env=key=ENV` can name a COMMAND git runs
// (an alias with `!`, a pager, an editor, an ssh command, ...), which the plain
// token walk only tests as a file name. The key families git runs as a command,
// matched on the lowercased key (section and variable are case-insensitive; a
// lowercased middle segment only widens a wildcard). `bang` = the value is a
// command only when it starts with `!` (the `!` is not part of the command).
const GIT_COMMAND_KEYS = [
  { re: /^alias\..+$/, bang: true },
  { re: /^core\.(pager|editor|sshcommand|fsmonitor)$/ },
  { re: /^pager\..+$/ },
  { re: /^sequence\.editor$/ },
  { re: /^diff\.external$/ },
  { re: /^diff\..+\.textconv$/ },
  { re: /^filter\..+\.(clean|smudge|process)$/ },
  { re: /^credential\.(.+\.)?helper$/, bang: true },
  { re: /^gpg\.(.+\.)?program$/ },
  // #275: more keys git runs as a command.
  { re: /^core\.(askpass|gitproxy)$/ },
  { re: /^(mergetool|difftool|browser|man)\..+\.cmd$/ },
  { re: /^merge\..+\.driver$/ },
  { re: /^uploadpack\.packobjectshook$/ },
  { re: /^diff\..+\.command$/ },
];

// `-ckey=value` (value glued on, no space).
function isGluedGitConfig(t) {
  return t.length > 2 && t.startsWith('-c') && !t.startsWith('--');
}

// The word as the shell hands it over: quote pairs removed, their content kept
// (`alias.x="!cat .env"` -> `alias.x=!cat .env`). Backslashes follow the shell:
// outside quotes one escapes the next char (backslash-newline vanishes), inside
// double quotes only before `"`, `\`, `$`, a backtick or a newline, and inside
// single quotes nothing is special. No expansions: best-effort like the rest.
function shellUnquote(word) {
  const chars = [...String(word)];
  let out = '';
  let q = null;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (q === "'") { if (ch === "'") q = null; else out += ch; continue; }
    if (ch === '\\' && i + 1 < chars.length) {
      const nx = chars[i + 1];
      if (q === null || '"\\$`\n'.includes(nx)) {
        i++;
        if (nx !== '\n') out += nx;
        continue;
      }
    }
    if (q === '"') { if (ch === '"') q = null; else out += ch; }
    else if (ch === '"' || ch === "'") q = ch;
    else out += ch;
  }
  return out;
}

// The command text a git config value carries for `key`, or null when the key
// is not command-valued (or `!`-less where the `!` is required).
function isGitCommandKey(key) {
  return GIT_COMMAND_KEYS.some((k) => k.re.test(key.toLowerCase()));
}

function gitConfigCommand(key, value) {
  const spec = GIT_COMMAND_KEYS.find((k) => k.re.test(key.toLowerCase()));
  if (!spec) return null;
  if (spec.bang) return value.startsWith('!') && value.length > 1 ? value.slice(1) : null;
  return value ? value : null;
}

// #273: environment variables whose value git (or ssh under it) runs as a command.
const GIT_COMMAND_ENV_VARS = [
  'GIT_PAGER', 'PAGER', 'GIT_SSH_COMMAND', 'GIT_SSH', 'GIT_EXTERNAL_DIFF', 'GIT_EDITOR',
  'GIT_SEQUENCE_EDITOR', 'EDITOR', 'VISUAL', 'GIT_ASKPASS', 'SSH_ASKPASS',
];

// Entries of a GIT_CONFIG_PARAMETERS value (space-separated `'key=value'` or
// `'key'='value'`) as [key, value] pairs, or null when the quoting is unbalanced.
function parseGitConfigParameters(text) {
  const entries = [];
  for (const word of tokenize(text)) {
    const kv = splitAssignment(shellUnquote(word));
    if (kv) entries.push(kv);
  }
  const quotes = (text.match(/'/g) || []).length;
  return quotes % 2 === 0 ? entries : null;
}

// Splits `NAME=value` at the first `=` (null when there is none or the name is empty).
function splitAssignment(kv) {
  const eq = kv.indexOf('=');
  return eq <= 0 ? null : [kv.slice(0, eq), kv.slice(eq + 1)];
}

// #275: `git config` options that take a separate value, and the ones that only read.
const GIT_CONFIG_VALUE_OPTIONS = new Set(['-f', '--file', '--blob', '-t', '--type', '--default', '--comment', '--value']);
const GIT_CONFIG_FLAGS = new Set([
  '--global', '--system', '--local', '--worktree', '--add', '--replace-all', '--append', '--all',
  '--bool', '--int', '--bool-or-int', '--path', '--expiry-date', '--includes', '--no-includes',
  '--null', '-z', '--fixed-value', '--show-origin', '--show-scope', '--name-only', '--no-type',
]);
const GIT_CONFIG_READ_OPTIONS = new Set([
  '--get', '--get-all', '--get-regexp', '--get-urlmatch', '--get-color', '--get-colorbool', '-l',
  '--list', '--unset', '--unset-all', '-e', '--edit', '--rename-section', '--remove-section',
]);
const GIT_CONFIG_READ_WORDS = new Set([
  'get', 'list', 'unset', 'edit', 'rename-section', 'remove-section',
]);

// #275: the [key, value] pairs a `git config` invocation writes. `args` = the words after
// `config`. The first positional is the key and the second the value (a leading `set`
// is the mode word); read verbs write nothing. An option the walk does not know could
// hide which word is the value, so each positional after a command-valued key is also
// taken as its value (fail toward scanning). A single `key=value` token is not a write.
function gitConfigWritePairs(args) {
  const positional = [];
  let unknown = false;
  for (let k = 0; k < args.length; k++) {
    const t = args[k];
    // #275: `--` ends the options, every later word is a positional (`-n; cat .env` too).
    if (t === '--') { positional.push(...args.slice(k + 1)); break; }
    if (GIT_CONFIG_READ_OPTIONS.has(t)) return [];
    if (!t.startsWith('-') || t === '-') {
      if (positional.length === 0 && GIT_CONFIG_READ_WORDS.has(t)) return [];
      if (positional.length === 0 && t === 'set') continue;
      positional.push(t);
    } else if (GIT_CONFIG_VALUE_OPTIONS.has(t)) k++;
    else if (!GIT_CONFIG_FLAGS.has(t) && !/^--(file|blob|type|default|comment|value)=/.test(t)) unknown = true;
  }
  const pairs = positional.length >= 2 ? [[positional[0], positional[1]]] : [];
  if (unknown) {
    positional.forEach((key, i) => {
      if (i + 1 < positional.length && isGitCommandKey(key)) pairs.push([key, positional[i + 1]]);
    });
  }
  return pairs;
}

// Every command text carried in the git global options of a statement, from
// `-c key=value`, `-ckey=value` and `--config-env[=| ]key=ENV`, plus the
// `--config-env` forms on a command-valued key whose ENV the statement does not
// assign (`unresolved`: the guard cannot see the value, so it fails closed).
// ENV is resolved from the statement's own leading NAME=value assignments.
function extractGitConfigCommands(tokens) {
  const found = { commands: [], unresolved: [], unparsed: [] };
  const first = skipEnvPrefix(tokens);
  if (first >= tokens.length || basename(shellUnquote(tokens[first])) !== 'git') return found;
  const env = new Map();
  for (const a of tokens.slice(0, first)) {
    const kv = splitAssignment(shellUnquote(a));
    if (kv) env.set(kv[0], kv[1]);
  }
  const add = (key, value) => {
    const cmd = gitConfigCommand(key, value);
    if (cmd) found.commands.push(cmd);
  };
  // #273: config injected through the statement's own leading assignments. Pairs
  // are read regardless of GIT_CONFIG_COUNT (fail toward scanning).
  for (const [name, value] of env) {
    const m = /^GIT_CONFIG_KEY_(\d+)$/.exec(name);
    if (m && env.has(`GIT_CONFIG_VALUE_${m[1]}`)) add(value, env.get(`GIT_CONFIG_VALUE_${m[1]}`));
    if (GIT_COMMAND_ENV_VARS.includes(name) && value) found.commands.push(value);
  }
  if (env.has('GIT_CONFIG_PARAMETERS')) {
    const text = env.get('GIT_CONFIG_PARAMETERS');
    const entries = parseGitConfigParameters(text);
    if (entries) entries.forEach(([k, v]) => add(k, v));
    else if ((text.match(/[A-Za-z0-9._-]+(?==)/g) || []).some(isGitCommandKey)) found.unparsed.push(`GIT_CONFIG_PARAMETERS=${text}`);
  }
  const operands = tokens.slice(first + 1).map(shellUnquote);
  for (const cfg of walkGitGlobals(operands).configs) {
    const kv = splitAssignment(cfg.value);
    if (!kv) continue;
    if (cfg.kind === 'c') { add(kv[0], kv[1]); continue; }
    if (!isGitCommandKey(kv[0])) continue;
    if (env.has(kv[1])) add(kv[0], env.get(kv[1])); else found.unresolved.push(cfg.sample);
  }
  // #275: `git config <key> <value>` writes a command into the config.
  const sub = gitSubcommandIndexLoose(operands);
  if (sub !== -1 && operands[sub] === 'config') {
    gitConfigWritePairs(operands.slice(sub + 1)).forEach(([k, v]) => add(k, v));
  }
  return found;
}

// The unmodelled-hit shape (lib/unmodelled.js) for a `--config-env` on a command key whose
// variable the statement does not assign.
const GIT_CONFIG_ENV_UNMODELLED = (sample) => ({
  id: 'git-config-env',
  label: 'a git --config-env on a command-valued key whose variable is not assigned in the same statement',
  hint: 'assign it in the same statement (`VAR="cmd" git --config-env=key=VAR ...`) or pass the command with `git -c key=cmd`',
  sample,
});

// The unmodelled-hit shape for a GIT_CONFIG_PARAMETERS value the guard cannot parse.
const GIT_CONFIG_PARAMETERS_UNMODELLED = (sample) => ({
  id: 'git-config-parameters',
  label: 'a GIT_CONFIG_PARAMETERS value with unbalanced quoting that names a command-valued key',
  hint: 'pass the command with `git -c key=cmd` or a well-quoted GIT_CONFIG_PARAMETERS',
  sample,
});

// #435: an `env -S` payload is the command line env runs. Re-tokenize it through the shared
// wrapper walk (the payload arrives raw, so it is unquoted first) and return it as the text of
// a statement of its own, or null when the statement does not start with `env -S`.
function envSplitStatement(tokens) {
  const first = skipEnvPrefix(tokens);
  if (first >= tokens.length || basename(unquoteWord(tokens[first])) !== 'env') return null;
  const r = skipWrapperFlags(tokens, first, {
    norm: unquoteWord,
    name: 'env',
    assign: /^[A-Za-z_][A-Za-z0-9_]*=/,
    tokenize: (payload) => tokenize(unquoteWord(payload)),
  });
  if (r.toks === tokens) return null; // no -S payload: the plain walk covers the statement
  return r.toks.slice(first).join(' ');
}

// #316: the unmodelled-hit shape for a nested shell / eval behind a command wrapper
// (`nice bash -c '...'`), whose inner text the guard does not follow.
const WRAPPED_SHELL_UNMODELLED = (sample) => ({
  id: 'wrapped-nested-shell',
  label: 'a command wrapper in front of a nested shell (`bash -c`) or eval',
  hint: 'run the inner command directly, without the wrapper and the nested shell',
  sample,
});

// #316: wrappers this gate also knows that lib/unmodelled.js does not skip. A word list
// only: the gate never walks a wrapper's options, so no option values are needed here.
const EXTRA_WRAPPER_WORDS = new Set(['stdbuf', 'time', 'setsid', 'doas']);

// #316: a statement whose command word (after NAME=value prefixes) is a known wrapper
// (lib/unmodelled.js) and that carries a nested shell word or `eval` later on. The
// wrapper's own options are not walked: any such word fails closed. Null when not.
function wrappedNestedShell(tokens) {
  let lib;
  try {
    lib = require('./lib/unmodelled.js');
  } catch {
    return null; // a missing lib only switches this gate off, like unmodelledSecretPiece
  }
  const first = skipEnvPrefix(tokens);
  if (first >= tokens.length) return null;
  const word = unquoteWord(tokens[first]);
  // #435: a launcher (find, xargs, watch, parallel, sem, flock) hands its operands to a command too.
  if (!lib.isWrapperWord(word) && !EXTRA_WRAPPER_WORDS.has(word) && !LAUNCHERS.has(basename(word))) return null;
  const nested = tokens.slice(first + 1).some((t) => {
    const w = basename(unquoteWord(t));
    return w === 'eval' || SHELL_DASH_C_VERBS.has(w);
  });
  return nested ? tokens.join(' ') : null;
}

// #435: the unmodelled-hit shape for the command STRING a launcher runs (`watch 'cat .env'`).
const LAUNCHER_STRING_UNMODELLED = (sample) => ({
  id: 'launcher-command-string',
  label: 'a command string run by a launcher (watch, parallel, sem, flock -c)',
  hint: 'run the command directly, without the launcher, or pass it as separate words',
  sample,
});

// #435: the command string a `watch` / `parallel` / `sem` / `flock -c` statement runs itself, or
// null. For watch / parallel / sem it is the first operand past the options when it holds more
// than one word (`parallel echo 'see .env' ::: x` runs `echo`: later words are data); for flock
// only the value of `-c` / `--command`.
function launcherCommandString(tokens) {
  const first = skipEnvPrefix(tokens);
  if (first >= tokens.length) return null;
  const name = basename(unquoteWord(tokens[first]));
  if (!Object.prototype.hasOwnProperty.call(LAUNCHER_STRING_FLAGS, name)) return null;
  const valueFlags = LAUNCHER_STRING_FLAGS[name];
  for (let j = first + 1; j < tokens.length; j++) {
    const t = unquoteWord(tokens[j]);
    if (name === 'flock') {
      if (t === '--command') return j + 1 < tokens.length ? unquoteWord(tokens[j + 1]) : null;
      if (t.startsWith('--command=')) return t.slice('--command='.length);
      const m = !t.startsWith('--') ? FLOCK_COMMAND_FLAG_RE.exec(t) : null;
      if (m) return m[1] || (j + 1 < tokens.length ? unquoteWord(tokens[j + 1]) : null);
      if (t.startsWith('-') && t !== '-' && flagValue(t, valueFlags).next) j++;
      continue;
    }
    if (t === '--') { j++; return j < tokens.length && /\s/.test(unquoteWord(tokens[j])) ? unquoteWord(tokens[j]) : null; }
    if (t.startsWith('-') && t !== '-') { if (flagValue(t, valueFlags).next) j++; continue; }
    return /\s/.test(t) ? t : null;
  }
  return null;
}

// Scan a single top-level statement for a secret path. Recurses into a
// bash -c/eval quoted sub-command first (finding #1), routes grep/rg/ag/sed/
// awk through the shared pattern-skipping walk (finding #4), and falls back
// to the plain per-token walk for everything else (cat, head, redirects,
// etc.).
// `opts` = { silent, names, found }: the #454 switch, the variables assigned a secret-looking
// value, and (first pass only) the set that collects them.
function scanStatementForSecretPath(stmt, ctx, opts) {
  const tokens = tokenize(stmt);
  if (!tokens.length) return null;

  const words = tokens.flatMap(splitInputRedirects); // #454
  const { silent, names, found } = opts;
  if (found) collectAssignments(words, found); // #455
  const nested = extractNestedCommand(words);
  if (nested) {
    const hit = scanBashForSecretPath(nested, null, opts);
    if (hit) return hit;
    // fall through: also scan the wrapper statement's own tokens (e.g. a
    // stray `-f .env` on the wrapper itself) for defence in depth.
  }

  // #435: `env -S 'cat .env'`: the payload is scanned as a statement of its own.
  const split = envSplitStatement(tokens);
  if (split) {
    const hit = scanStatementForSecretPath(split, null, opts);
    if (hit) return hit;
  }

  // #273: a command carried in a git config value (`-c core.pager="cat .env"`).
  const git = extractGitConfigCommands(tokens);
  for (const text of git.commands) {
    const hit = scanBashForSecretPath(text, null, opts);
    if (hit) return hit;
  }
  if (git.unresolved.length) {
    return { path: git.unresolved[0], unmodelled: GIT_CONFIG_ENV_UNMODELLED(git.unresolved[0]) };
  }
  if (git.unparsed.length) {
    return { path: git.unparsed[0], unmodelled: GIT_CONFIG_PARAMETERS_UNMODELLED(git.unparsed[0]) };
  }

  const bin = basename(words[0]);
  // #435: the verb past NAME=value prefixes decides the curl / httpie `name@f` rule
  const verb = basename(unquoteWord(words[Math.min(skipEnvPrefix(words), words.length - 1)]));
  // #376: l'esenzione vale solo al livello alto e prima di ogni cd (ctx assente nei contesti annidati).
  const ex = ctx && !ctx.cdSeen ? { cwd: ctx.cwd, bin } : null;
  const redirected = redirectReadHit(words, ex, verb, names); // #454: before the verb walks
  if (redirected) return tagExpansionHit(redirected, verb, names);
  const listed = listingIndices(words); // #455
  if (SEARCH_VERBS.has(bin)) {
    const args = words.slice(1);
    const walk = (list, matches) => scanArgsSkippingPattern(list, SEARCH_VERB_CONFIG[bin], matches);
    // the walk gives no index, so the glob rule walks a copy with the `ls` / `find` operands blanked
    const unlisted = args.map((w, k) => (listed.has(k + 1) ? '_' : w));
    const hit = walk(args, (t) => isSecretPathArg(t) || expansionSecret(t) || !!indirectName(t, verb, names, false))
      || walk(unlisted, (t) => !!indirectName(t, verb, NO_NAMES, true)); // glob only
    return tagExpansionHit(hit, verb, names);
  }
  // #381: jq has its own walk; an unknown form falls back to the generic walk below.
  if (bin === 'jq') {
    const jqHit = scanJqArgs(words.slice(1), ex, names, listed);
    if (jqHit !== JQ_FALLBACK) return tagExpansionHit(jqHit, verb, names);
  }
  // #180: docker/podman (incl. `docker compose` as a subcommand, and the
  // standalone docker-compose/podman-compose binaries) get --env-file's value
  // exempted; every other verb keeps today's behaviour unchanged.
  const exempt = ENV_FILE_EXEMPT_VERBS.has(bin) ? ENV_FILE_EXEMPT_FLAGS : NO_EXEMPT_FLAGS;
  const vars = { names, listed };
  const plain = tagExpansionHit(scanTokensForSecretPath(words, exempt, statementSkipIndices(bin, words, silent), ex, verb, vars), verb, names);
  if (plain) return plain;
  // #316: only when a secret-looking piece sits in the statement (`timeout 5 bash -c 'echo hi'` stays allowed).
  const wrapped = wrappedNestedShell(tokens);
  const piece = wrapped && secretPiece(wrapped);
  if (piece) return { path: piece, unmodelled: WRAPPED_SHELL_UNMODELLED(wrapped) };
  // #435: the command string of a launcher, next to a secret-looking piece.
  const str = launcherCommandString(tokens);
  const strPiece = str && secretPiece(str);
  return strPiece ? { path: strPiece, unmodelled: LAUNCHER_STRING_UNMODELLED(tokens.join(' ')) } : null;
}

// #214: substitution bodies are scanned off an explicit work-list (no
// recursion, so no stack overflow) under a cap on nesting depth and on the
// total bytes of bodies scanned. Past the cap the remaining text is checked
// crudely instead (see crudeSecretToken): the guard fails toward blocking.
const MAX_SUB_DEPTH = 32;
const MAX_SUB_BYTES = 64 * 1024;
const CRUDE_SPLIT_RE = /[\s"'`()$;|&<>{}=]+/;

// Fallback when the cap is hit: split the unscanned text on whitespace, quotes,
// parens and operators, and return the first piece that is a secret path.
function crudeSecretToken(text) {
  for (const piece of text.split(CRUDE_SPLIT_RE)) {
    if (piece && isSecretPathArg(piece)) return piece;
  }
  return null;
}

// #435: the unmodelled-hit shape for a `case` inside a command substitution.
const CASE_SUBSTITUTION_UNMODELLED = (sample) => ({
  id: 'case-in-substitution',
  label: 'a `case` inside a command substitution (its `)` closes the substitution early)',
  hint: 'move the `case` out of the substitution, or use if/elif',
  sample,
});

// #435: does a substitution body run a `case` as a command? Only at command position: the first
// word of one of its statements (after reserved words), never in prose or a heredoc body (the
// splitter keeps heredoc bodies out of the statements).
function bodyRunsCase(body) {
  if (!/\bcase\b/.test(body)) return false;
  for (const stmt of splitStatementsWithSeparators(body)) {
    const tokens = tokenize(stmt.text);
    let i = 0;
    while (i < tokens.length && (LEADING_KEYWORDS.has(tokens[i]) || tokens[i] === '{' || tokens[i] === '(')) i++;
    if (i < tokens.length && unquoteWord(tokens[i]) === 'case') return true;
  }
  return false;
}

// #223: shells that read a script from stdin (closed set, no wrappers).
const STDIN_SCRIPT_INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
// Reserved words that may precede the command word (no grouping, no wrappers).
const LEADING_KEYWORDS = new Set(['then', 'do', 'else', 'time', '!']);
// `env` options whose value is the next token (separate form, no `=`).
const ENV_VALUE_OPTIONS = new Set(['-u', '-C', '--unset', '--chdir']);

// Index of the shell the statement runs (after leading NAME=value assignments, an optional
// `env` with its NAME=value and -option words), or -1: the command word's basename is in the
// set. Flags after it do not matter. `glued`: a command word glued to a redirection
// (`bash<<<'x'`) counts as the word before the `<` (#435).
function interpreterIndex(tokens, glued) {
  let i = 0;
  while (i < tokens.length && LEADING_KEYWORDS.has(tokens[i])) i++;
  i += skipEnvPrefix(tokens.slice(i));
  if (i < tokens.length && basename(unquoteWord(tokens[i])) === 'env') {
    i++;
    while (i < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]) || tokens[i].startsWith('-'))) {
      i += ENV_VALUE_OPTIONS.has(tokens[i]) ? 2 : 1;
    }
  }
  if (i >= tokens.length) return -1;
  const word = glued ? unquoteWord(tokens[i]).replace(/<[^]*$/, '') : unquoteWord(tokens[i]);
  return STDIN_SCRIPT_INTERPRETERS.has(basename(word)) ? i : -1;
}

// True when the statement runs one of those shells.
function invokesInterpreter(stmt) {
  return interpreterIndex(tokenize(stmt), false) !== -1;
}

// #435: shell options that take the next word as a value (not a script).
const SHELL_VALUE_OPTIONS = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file']);

// #435: does the shell at tokens[idx] read its script from stdin, i.e. no `-c` and no script
// file operand (`-s` keeps reading stdin whatever operands follow, they are its arguments)?
function readsScriptFromStdin(tokens, idx) {
  const after = tokens.slice(idx + 1);
  if (after.some((t) => t.startsWith('<('))) return true; // `bash <(cmd)`: the script is that text
  let stdinFlag = false;
  const operands = [];
  const args = stripRedirections(after);
  for (let k = 0; k < args.length; k++) {
    const t = unquoteWord(args[k]);
    if (t === '--') { operands.push(...args.slice(k + 1)); break; }
    if (SHELL_VALUE_OPTIONS.has(t)) { k++; continue; }
    if (t.startsWith('--')) continue;
    if (/^[-+][A-Za-z]+$/.test(t)) {
      if (t.startsWith('-') && t.slice(1).includes('c')) return false; // `-c 'cmd'`: the string is followed elsewhere
      if (t.startsWith('-') && t.slice(1).includes('s')) stdinFlag = true;
      if (/[oO]$/.test(t)) k++; // a cluster ending in o / O (`-euo pipefail`) takes the next word as its value
      continue;
    }
    if (t === '-') continue;
    operands.push(args[k]);
  }
  return stdinFlag || operands.length === 0;
}

// #435: the unmodelled-hit shape for a shell that runs text it reads from stdin.
const STDIN_SCRIPT_UNMODELLED = (sample) => ({
  id: 'shell-script-on-stdin',
  label: 'a shell reading its script from a here-string, piped text or a process substitution',
  hint: 'run the commands directly instead of feeding them to a shell',
  sample,
});

// #435: a pipeline (`pipe` = [{ text, docs }]) holding a shell with no `-c` and no script file
// that is fed by a here-string, by an earlier statement of the pipe, or by `<(..)`; with a
// secret-looking piece in the statements' text it is blocked. Heredoc bodies stay on the precise
// #223 path. Null when none.
function stdinScriptHit(pipe) {
  let texts;
  let piece;
  for (let n = 0; n < pipe.length; n++) {
    const tokens = tokenize(pipe[n].text);
    const idx = interpreterIndex(tokens, true);
    if (idx === -1 || !readsScriptFromStdin(tokens, idx)) continue;
    const fed = n > 0 || tokens.slice(idx).some((t) => /<<</.test(t) || t.startsWith('<('));
    if (!fed) continue;
    if (texts === undefined) { // the joined text and its piece are computed once per pipe
      texts = pipe.map((p) => p.text).join(' | ');
      piece = secretPiece(texts);
    }
    if (piece) return { path: piece, unmodelled: STDIN_SCRIPT_UNMODELLED(texts) };
  }
  return null;
}

// Walk the command's top-level statements (quote-aware; `|`, `;`, `&&`,
// `||`, and newlines all split, even with no surrounding whitespace, e.g.
// `cat .env|grep KEY`) looking for a secret path used as a plain positional,
// an option value, or a `<` redirect target. Returns the offending token
// (quotes/punctuation not necessarily stripped) or null. Best-effort: not a
// full shell parser.
function scanBashForSecretPath(cmd, ctx, opts) {
  const work = [{ text: String(cmd), depth: 0 }];
  let bytes = 0;
  for (let w = 0; w < work.length; w++) {
    const { text, depth } = work[w];
    if (depth > 0) bytes += text.length;
    if (depth > MAX_SUB_DEPTH || bytes > MAX_SUB_BYTES) {
      const hit = crudeSecretToken(text);
      if (hit) return hit;
      continue;
    }
    const bodies = heredocBodies(text);
    const entries = splitStatementsWithSeparators(text);
    let next = 0;
    const pushed = new Set(); // bodies already scanned whole as commands
    let pipe = []; // consecutive statements joined by `|`
    const flush = () => {
      if (pipe.some((p) => invokesInterpreter(p.text))) {
        for (const doc of pipe.flatMap((p) => p.docs)) {
          work.push({ text: doc.body, depth: depth + 1 });
          pushed.add(doc);
        }
      }
      const stdinHit = stdinScriptHit(pipe); // #435
      pipe = [];
      return stdinHit;
    };
    for (const entry of entries) {
      // #376: solo il testo di primo livello (w === 0) puo' essere esentato; un cd lo spegne
      if (ctx && CD_RE.test(entry.text)) ctx.cdSeen = true;
      const hit = scanStatementForSecretPath(entry.text, w === 0 ? ctx : null, opts);
      if (hit) return hit;
      const docs = bodies.slice(next, next + countHeredocs(entry));
      next += docs.length;
      pipe.push({ text: entry.text, docs });
      if (entry.sep !== '|') {
        const stdinHit = flush();
        if (stdinHit) return stdinHit;
      }
    }
    const lastHit = flush();
    if (lastHit) return lastHit;
    // #214: a statement cut inside `"$(..)"` loses the closing context, and a
    // double-quoted token hides its body from the per-token walk; scan each
    // outermost substitution body as a command of its own (nested ones next).
    let casePiece; // #435: computed once per text, only when a body runs a `case`
    for (const body of substitutionBodies(text)) {
      work.push({ text: body, depth: depth + 1 });
      if (casePiece === undefined && bodyRunsCase(body)) {
        // the secret-looking piece sits in the statements, not in a heredoc body (data)
        const stmts = splitStatementsWithSeparators(text).map((e) => e.text).join(' ');
        casePiece = crudeSecretPiece(stmts) || null;
        if (casePiece) return { path: casePiece, unmodelled: CASE_SUBSTITUTION_UNMODELLED(stmts) };
        casePiece = null;
      }
    }
    // #218: an unquoted heredoc body is data to the splitter, but the shell runs
    // the substitutions in it; a quoted delimiter makes the body literal.
    // (#223: a body already pushed whole as a command needs no second push.)
    for (const doc of bodies) {
      if (doc.quoted || pushed.has(doc)) continue;
      for (const body of heredocSubstitutionBodies(doc.body)) work.push({ text: body, depth: depth + 1 });
    }
  }
  return null;
}

// #455: a second pass only when the first one found a variable assigned a secret-looking
// value: assignments carry across statements and nested texts, whatever their order.
function scanCommand(cmd, ex, silent) {
  const found = new Set();
  const scan = (names, collect) => scanBashForSecretPath(cmd, ex && { ...ex }, { silent, names, found: collect });
  return scan(NO_NAMES, found) || (found.size ? scan(found, null) : null);
}

// --- unmodelled constructs (#227) ----------------------------------------------

// Does a text hold a secret-looking piece once live backslash-newlines are joined and
// quote characters dropped (`.e""nv` is `.env` to the shell)? Crude by design: the
// precise scan above is exact and runs first, this only has to catch what it cannot see.
function crudeSecretPiece(text) {
  return crudeSecretToken(String(text).replace(/\\\n/g, '').replace(/["'`]/g, ''));
}

// #455: the glob / brace rule over a text a gate cannot follow. Quotes still mark a pattern as
// text, one layer in: a quoted word holding spaces is read as a script (`bash -c 'cat .env*'`).
// A redirect operator or `name=` glued in front of a file name.
const PIECE_PREFIX_RE = /^(?:(?:\d*|&)[<>]+|[\w.-]+=)/;

function patternPiece(text, unwrap = true) {
  for (const { text: stmt } of splitStatementsWithSeparators(text)) {
    for (const word of tokenize(stmt).flatMap(splitInputRedirects)) {
      const script = unwrap ? shellUnquote(word) : '';
      const piece = /\s/.test(script)
        ? patternPiece(script, false)
        : indirectName(stripTrailingPunct(word).replace(PIECE_PREFIX_RE, ''), '', NO_NAMES, true)?.sample;
      if (piece) return piece;
    }
  }
  return null;
}

// What the gates look for: a literal secret piece, or a pattern that names a secret file.
const secretPiece = (text) => crudeSecretPiece(text) || patternPiece(text);

// A construct the guard cannot interpret (eval, source / `.`, a bash 5.3 `${ cmd; }`,
// printf -v, a function definition, an alias, a quoted gh api body key, a backslash-newline
// inside a word) next to a secret-looking piece: { hit, piece } or null. The piece only has
// to sit in the construct's own statement or in the code it hides, which is not proof of a
// read (`printf -v x %s .env` blocks too): the uncertain shape is blocked and the simple
// form asked for, not emulated.
function unmodelledSecretPiece(cmd) {
  let lib; // loaded lazily: a missing or broken lib only switches this gate off
  try {
    lib = require('./lib/unmodelled.js');
  } catch {
    return null;
  }
  for (const hit of lib.findUnmodelled(cmd)) {
    if (hit.id === 'api-field') continue; // a body-write concern (body-guard), not a read
    const piece = secretPiece(hit.stmt) || secretPiece(hit.payload);
    if (piece) return { hit, piece };
  }
  return null;
}

// --- top-level detection -----------------------------------------------------

// Detect a secret-file read across a Read or Bash tool call. Returns
// { path } on a hit, or null. Pure, exported for tests.
// `ctx` = { cwd } del payload (#376); senza, nessuna esenzione.
function detectSecretRead(toolName, toolInput, ctx) {
  const input = toolInput || {};
  const ex = exemptContext(ctx && ctx.cwd);
  if (toolName === 'Read') {
    const p = input.file_path;
    if (p && isSecretPathArg(String(p))) {
      if (ex && rawPathExempt(String(p), ex.cwd)) return null;
      return { path: String(p) };
    }
    return null;
  }
  if (toolName === 'Bash') {
    const cmd = input.command || '';
    const single = !MULTI_STATEMENT_RE.test(cmd);
    const hit = scanCommand(cmd, single ? ex : null, silentVerbsAllowed(cmd));
    if (hit) return typeof hit === 'object' ? hit : { path: hit }; // object: an unmodelled hit (#273)
    const um = unmodelledSecretPiece(cmd); // a final gate: the precise scan keeps priority
    return um ? { path: um.piece, unmodelled: um.hit } : null;
  }
  return null;
}

function blockUnmodelled(hit) {
  let redact; // the secret-guard's redactor; without it the message omits the sample
  try {
    ({ redact } = require('./trailhead-secret-guard.js'));
  } catch {
    redact = undefined;
  }
  const reason = require('./lib/unmodelled.js').unmodelledReason('secret-read guard', 'that it does not read a secret file (.env / .env.* / .secrets)', hit.unmodelled, redact);
  process.stdout.write(JSON.stringify({ decision: 'block', code: 'SECRET_READ_UNMODELLED_CONSTRUCT', reason }));
  process.exit(2);
}

function block(hit) {
  if (hit.unmodelled) blockUnmodelled(hit);
  const reason =
    `trailhead secret-read guard: blocked a read of secret file \`${hit.path}\` ` +
    '(.env / .env.* / .secrets). This replaces the Read() deny permission rules ' +
    "removed in #135 with a hook-level deny, so secrets stay unreadable without " +
    "arming Claude Code 2.1.259's cd-compound-read approval prompt. If this file " +
    'genuinely needs inspecting, do so outside the agent session. A tracked placeholder ' +
    'with dummy values can be listed under `secretRead.exempt` in .trailhead/config.json.';
  process.stdout.write(JSON.stringify({ decision: 'block', code: 'SECRET_READ_BLOCKED', reason }));
  process.exit(2);
}

function run(data) {
  let parsed;
  try {
    parsed = JSON.parse(data);
  } catch {
    process.exit(0); // unparseable input: nothing to gate
  }
  try {
    const hit = detectSecretRead(parsed.tool_name, parsed.tool_input, { cwd: parsed.cwd });
    if (hit) block(hit);
  } catch {
    // fall through to allow: a guard must never wedge the workflow
  }
  process.exit(0);
}

if (require.main === module) {
  let data = '';
  const timer = setTimeout(() => process.exit(0), 5000); // stdin never ends -> give up
  process.stdin.on('data', (c) => (data += c));
  process.stdin.on('end', () => {
    clearTimeout(timer);
    run(data);
  });
}

module.exports = { detectSecretRead };
