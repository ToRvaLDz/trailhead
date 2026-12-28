'use strict';
// indirect-secret-names.js (#455): a secret file named without its literal name, by a glob or
// brace pattern (`.env*`, `.env{,.local}`) or by a variable assigned one (`f=.env; cat "$f"`).
// Pure predicates for trailhead-secret-read-guard.js: nothing is emulated (no value substitution,
// no ordering) and the guard keeps its own judgement of literal names. Words arrive raw (quotes
// kept). The guard loads this module lazily: without it only these two checks are lost.

// --- quote-aware word reading ------------------------------------------------------

// A word as [{ c, q }]: `q` is null (unquoted), 'd' (in double quotes: expands, never globs) or
// 's' (single-quoted, ANSI-C or escaped: literal text).
function readChars(word) {
  const chars = [];
  let quote = null; // `'`, `"`, or `$` for an ANSI-C `$'..'`
  for (let i = 0; i < word.length; i++) {
    const c = word[i];
    const next = word[i + 1] || '';
    const escapes = c === '\\' && next && quote !== "'" && (quote !== '"' || '"\\$`'.includes(next));
    if (escapes) { chars.push({ c: next, q: 's' }); i++; }
    else if (quote === "'" || quote === '$') {
      if (c === "'") quote = null;
      else chars.push({ c, q: 's' });
    } else if (c === '"') quote = quote ? null : '"';
    else if (quote === '"') chars.push({ c, q: 'd' });
    else if (c === "'") quote = "'";
    else if (c === '$' && (next === "'" || next === '"')) { quote = next === "'" ? '$' : '"'; i++; }
    else if (c === '$' && '?*#@!-$'.includes(next || ' ')) { chars.push({ c, q: 's' }, { c: next, q: 's' }); i++; }
    else chars.push({ c, q: null });
  }
  return chars;
}

const plain = (chars) => chars.map((x) => x.c).join('');
const isLive = (x, c) => !!x && x.q === null && x.c === c;

// The guard strips a trailing `}` as grouping punctuation: how many it cut from this word.
function cutBraces(chars) {
  const count = (brace) => chars.filter((x) => x.q !== 's' && x.c === brace).length;
  return Math.max(0, count('{') - count('}'));
}

// The part after the last `/` that is not inside a brace group.
function lastSegment(chars) {
  let depth = 0;
  let start = 0;
  chars.forEach((x, i) => {
    if (isLive(x, '{')) depth++;
    else if (isLive(x, '}') && depth > 0) depth--;
    else if (x.c === '/' && depth === 0) start = i + 1;
  });
  return chars.slice(start);
}

// --- brace groups ------------------------------------------------------------------

const SEQUENCE_RE = /^(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])(\.\.-?\d+)?$/;
const MAX_ALTERNATIVES = 64;

// The group opening at `open` as { close, parts }, or null when it is literal text.
function braceGroup(chars, open) {
  let depth = 0;
  let from = open + 1;
  const parts = [];
  for (let i = open; i < chars.length; i++) {
    if (isLive(chars[i], '{')) depth++;
    else if (isLive(chars[i], ',') && depth === 1) { parts.push(chars.slice(from, i)); from = i + 1; }
    else if (isLive(chars[i], '}') && --depth === 0) {
      const last = chars.slice(from, i);
      if (parts.length) return { close: i, parts: [...parts, last] };
      // a sequence (`{1..3}`) is read as a `*`
      return SEQUENCE_RE.test(plain(last)) ? { close: i, parts: [[{ c: '*', q: null }]] } : null;
    }
  }
  return null;
}

// The first brace group of the word, `${..}` excluded.
function firstGroup(chars) {
  for (let i = 0; i < chars.length; i++) {
    if (!isLive(chars[i], '{') || isLive(chars[i - 1], '$')) continue;
    const group = braceGroup(chars, i);
    if (group) return { open: i, ...group };
  }
  return null;
}

// Every word the brace groups expand to, or null past the cap.
function expandBraces(chars) {
  const done = [];
  const todo = [chars];
  while (todo.length) {
    if (done.length + todo.length > MAX_ALTERNATIVES) return null;
    const word = todo.pop();
    const group = firstGroup(word);
    if (!group) { done.push(word); continue; }
    for (const part of group.parts) todo.push([...word.slice(0, group.open), ...part, ...word.slice(group.close + 1)]);
  }
  return done;
}

// --- glob patterns -----------------------------------------------------------------

// The `[..]` class opening at `open` as { close, matches }, or null when it never closes.
function bracketClass(chars, open) {
  let i = open + 1;
  const negated = isLive(chars[i], '!') || isLive(chars[i], '^');
  if (negated) i++;
  const from = i;
  while (i < chars.length && (i === from || !isLive(chars[i], ']'))) i++;
  if (i >= chars.length) return null;
  const body = plain(chars.slice(from, i)).toLowerCase();
  if (body.includes('[:')) return { close: i, matches: () => true }; // POSIX class: any char
  const has = (c) => {
    for (let k = 0; k < body.length; k++) {
      if (body[k + 1] === '-' && k + 2 < body.length) {
        if (c >= body[k] && c <= body[k + 2]) return true;
        k += 2;
      } else if (body[k] === c) return true;
    }
    return false;
  };
  return { close: i, members: [...body], matches: (c) => has(c) !== negated };
}

// Glob tokens: { star } or { matches(c), live }, `live` marking a real wildcard.
function globTokens(chars) {
  const tokens = [];
  for (let i = 0; i < chars.length; i++) {
    const x = chars[i];
    const cls = isLive(x, '[') ? bracketClass(chars, i) : null;
    if (cls) { tokens.push({ matches: cls.matches, members: cls.members, live: true }); i = cls.close; }
    else if (isLive(x, '*')) tokens.push({ star: true, live: true });
    else if (isLive(x, '?')) tokens.push({ matches: () => true, live: true });
    else { const c = x.c.toLowerCase(); tokens.push({ matches: (d) => d === c, literal: c }); }
  }
  return tokens;
}

// --- can a pattern name a secret file? ---------------------------------------------

// The names are walked as a finite automaton: a state is a shortened name that stays in the same
// class (secret, template, neither) as the name read so far, whatever comes next.
const TEMPLATE_WORDS = ['example', 'sample', 'template', 'dist'];
const HEAD = '.env.';

function nextState(state, c) {
  const name = state + c;
  if (!name.startsWith(HEAD)) return HEAD.startsWith(name) || '.secrets'.startsWith(name) ? name : null;
  if (name === HEAD) return name;
  const dot = name.lastIndexOf('.');
  const tail = name.slice(dot + 1);
  const kept = TEMPLATE_WORDS.some((w) => w.startsWith(tail)) ? tail : '#';
  return dot === HEAD.length - 1 ? HEAD + kept : `${HEAD}#.${kept}`;
}

const ALPHABET = [...new Set(`.envsecrets${TEMPLATE_WORDS.join('')}0_-`)];

function canNameSecret(tokens, isSecretName) {
  // the pattern's own characters too, or a class (`[1-9]`) could match none of the alphabet
  const own = tokens.flatMap((t) => t.members || (t.literal ? [t.literal] : []));
  const alphabet = [...new Set([...ALPHABET, ...own])];
  const seen = new Set();
  const todo = [[0, '']];
  const visit = (at, state) => {
    const key = `${at} ${state}`;
    if (!seen.has(key)) { seen.add(key); todo.push([at, state]); }
  };
  while (todo.length) {
    const [at, state] = todo.pop();
    if (at === tokens.length) {
      if (isSecretName(state)) return true;
      continue;
    }
    const token = tokens[at];
    if (token.star) visit(at + 1, state);
    for (const c of alphabet) {
      if (!token.star && !token.matches(c)) continue;
      const next = nextState(state, c);
      if (next !== null) visit(token.star ? at : at + 1, next);
    }
  }
  return false;
}

// A segment that starts with the literal `.env` / `.secrets`, goes on with an unquoted glob or
// brace group, and can name a secret file.
function isSecretPattern(segment, isSecretName) {
  const head = /^\.(env|secrets)/i.exec(plain(segment));
  if (!head) return false;
  const rest = segment.slice(head[0].length);
  if (!firstGroup(rest) && !globTokens(rest).some((t) => t.live)) return false;
  const words = expandBraces(rest);
  if (!words) return true; // too many alternatives to judge: fail closed
  const start = segment.slice(0, head[0].length);
  return words.some((w) => canNameSecret(globTokens([...start, ...w]), isSecretName));
}

// --- operands ----------------------------------------------------------------------

const VARIABLE_RE = /^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))$/;

function isSecretVariable(segment, names) {
  const m = VARIABLE_RE.exec(plain(segment));
  return !!m && segment[0].q !== 's' && names.has(m[1] || m[2]);
}

// The texts an operand may name a file with: the whole word, or the file part of an upload
// operand (`markers` are the guard's `@f` / `name=@f` shapes), each also past a `<rev>:` / `host:`.
function fileParts(chars, markers) {
  const text = plain(chars);
  const m = markers.map((re) => re.exec(text)).find(Boolean);
  let file = chars;
  if (m) {
    const tail = chars.slice(chars.length - m[1].length);
    const semi = plain(tail).indexOf(';');
    file = semi === -1 ? tail : tail.slice(0, semi);
  }
  const colon = plain(file).indexOf(':');
  return colon === -1 ? [file] : [file, file.slice(colon + 1)];
}

// What makes `word` name a secret file: { kind: 'glob' | 'variable', sample } or null. `glob`
// false skips the pattern rule (operands of `ls` / `find`).
function indirectSecretName(word, { names, markers, glob, isSecretName }) {
  const chars = readChars(word);
  const cut = cutBraces(chars);
  const whole = [...chars, ...Array.from({ length: cut }, () => ({ c: '}', q: null }))];
  const sample = word + '}'.repeat(cut);
  for (const part of fileParts(whole, markers)) {
    const segment = lastSegment(part);
    if (glob && isSecretPattern(segment, isSecretName)) return { kind: 'glob', sample };
    if (names.size && isSecretVariable(segment, names)) return { kind: 'variable', sample };
  }
  return null;
}

// --- assignments -------------------------------------------------------------------

const KEYWORDS = new Set(['if', 'elif', 'then', 'else', 'while', 'until', 'do', 'time', '!', '{', '(']);
const DECLARERS = new Set(['export', 'local', 'declare', 'readonly', 'typeset']);
const ASSIGNMENT_RE = /^\(*([A-Za-z_]\w*)\+?=([^]*)$/;

// Quotes do not matter in an assigned value: `p=".env*"; cat $p` expands where `$p` is used.
function isSecretValue(value, isSecretName, isSecretPath) {
  if (isSecretPath(value)) return true;
  const chars = readChars(value).map((x) => ({ c: x.c, q: null }));
  const whole = [...chars, ...Array.from({ length: cutBraces(chars) }, () => ({ c: '}', q: null }))];
  return isSecretPattern(lastSegment(whole), isSecretName);
}

// The names one statement assigns a secret-looking value, literal or pattern.
function secretAssignments(words, { isSecretName, isSecretPath }) {
  const names = [];
  let commandStart = true;
  let declaring = false;
  for (const word of words) {
    const m = (commandStart || declaring) && ASSIGNMENT_RE.exec(word);
    if (m) {
      const value = m[2].replace(/[)`]+$/, ''); // `(f=.env)`
      if (isSecretValue(value, isSecretName, isSecretPath)) names.push(m[1]);
      continue;
    }
    const bare = word.replace(/^\(+/, '');
    if (commandStart && DECLARERS.has(bare)) declaring = true;
    else if (declaring && word.startsWith('-')) continue;
    // a keyword or a `case` pattern (`a)`) is followed by a command
    commandStart = (commandStart && (KEYWORDS.has(bare) || bare === '')) || /^[^('"]*\)$/.test(word);
  }
  return names;
}

// --- `ls` / `find` operands --------------------------------------------------------

const LISTING_VERBS = new Set(['ls', 'find']);
// A verb may be glued to what opens it: `$(ls`, `x=$(ls`, `<(find`, `(ls`, `` `ls ``.
const OPENED_VERB_RE = /^(?:[A-Za-z_]\w*=)?(\$\(|<\(|\(|`)(.*)$/;

// The words from `from` that are still operands of the verb: up to the `)` or backtick that
// closes what the verb was opened in. A word that goes on past it (`x)/.env*`) is not one.
function operandsFrom(words, from, opener) {
  const found = [];
  let depth = 0;
  for (let i = from; i < words.length; i++) {
    const chars = readChars(words[i]);
    for (let k = 0; k < chars.length; k++) {
      if (isLive(chars[k], '(')) depth++;
      const closes = opener === '`' ? isLive(chars[k], '`') : isLive(chars[k], ')') && depth-- === 0;
      if (!closes) continue;
      return chars.slice(k + 1).every((x) => isLive(x, ')')) ? [...found, i] : found;
    }
    found.push(i);
  }
  return found;
}

// An opening that stands as its own word: `$( ls`, `x=$( find`, `` ` ls ``.
const LONE_OPENER_RE = /^(?:[A-Za-z_]\w*=)?(\$\(|<\(|\(|`)$/;
const FUNCTION_HEADER_RE = /^[\w-]+\(\)$/; // `f() {`
const OUTPUT_RE = /^(?:\d*|&)>/; // a redirect may precede the verb
const OPEN_OUTPUT_RE = /^(?:\d*|&)>[>|&]?$/; // and its target may be the next word

// Follows the statement's parentheses and backticks word by word; true when the word holds a `)`
// nothing opened: a `case` pattern, so a command follows.
function closesPattern(word, open) {
  let unmatched = false;
  for (const x of readChars(word)) {
    if (isLive(x, '`')) open.ticks++;
    else if (isLive(x, '(')) open.parens++;
    else if (isLive(x, ')')) {
      if (open.parens) open.parens--;
      else unmatched = true;
    }
  }
  return unmatched;
}

// The indices of `words` (one statement) that are operands of `ls` or `find`.
function listingOperands(words) {
  const indices = new Set();
  const open = { parens: 0, ticks: 0 };
  let commandStart = true;
  let opener = null; // set by an opening word just before
  let target = false; // the word is the target of a leading redirect
  words.forEach((word, i) => {
    const opened = OPENED_VERB_RE.exec(word);
    const verb = opened ? opened[2] : word;
    const by = opened ? opened[1] : opener;
    if ((by || commandStart) && LISTING_VERBS.has(verb.slice(verb.lastIndexOf('/') + 1))) {
      for (const k of operandsFrom(words, i + 1, by)) indices.add(k);
    }
    const pattern = closesPattern(word, open);
    const lone = LONE_OPENER_RE.exec(word);
    opener = lone && (lone[1] !== '`' || open.ticks % 2 === 1) ? lone[1] : null;
    const redirect = commandStart && (target || OUTPUT_RE.test(word));
    target = commandStart && !target && OPEN_OUTPUT_RE.test(word);
    const prefix = KEYWORDS.has(word) || FUNCTION_HEADER_RE.test(word) || (ASSIGNMENT_RE.test(word) && !opened) || (word === '-p' && words[i - 1] === 'time');
    commandStart = pattern || (commandStart && (prefix || redirect));
  });
  return indices;
}

module.exports = { indirectSecretName, secretAssignments, listingOperands };
