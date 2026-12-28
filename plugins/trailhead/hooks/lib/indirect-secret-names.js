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

const closeBraces = (chars) => [...chars, ...Array.from({ length: cutBraces(chars) }, () => ({ c: '}', q: null }))];

// --- patterns ----------------------------------------------------------------------

const TEMPLATE_END_RE = /\.(example|sample|template|dist)$/i;

// One pass over a segment's unquoted characters: where its first glob (`*`, `?`, `[`) or comma brace
// group starts (Infinity: none), and the group that ends it. `${..}` and the parameter after a `$`
// are neither.
function scanPattern(segment) {
  const open = []; // { from, param, commas }
  let params = 0;
  let first = Infinity;
  let ending = null;
  for (let i = 0; i < segment.length; i++) {
    const x = segment[i];
    if (isLive(x, '$')) {
      if (isLive(segment[i + 1], '{')) { open.push({ param: true }); params++; }
      i++;
    } else if (isLive(x, '{')) open.push({ from: i + 1, commas: [] });
    else if (isLive(x, '}') && open.length) {
      const group = open.pop();
      if (group.param) params--;
      else if (group.commas.length && !params) {
        first = Math.min(first, group.from - 1);
        if (i === segment.length - 1) ending = group;
      }
    } else if (isLive(x, ',') && open.length) open[open.length - 1].commas?.push(i);
    else if (!params && x.q === null && '*?['.includes(x.c)) first = Math.min(first, i);
  }
  return { first, ending };
}

// Every name the segment stands for plainly is a template: it ends in a template suffix, or each
// alternative of the brace group that ends it does.
function isTemplate(segment, group) {
  if (!group) return TEMPLATE_END_RE.test(plain(segment));
  const head = plain(segment.slice(0, group.from - 1));
  const cuts = [group.from - 1, ...group.commas, segment.length - 1];
  return cuts.slice(1).every((to, k) => TEMPLATE_END_RE.test(head + plain(segment.slice(cuts[k] + 1, to))));
}

// A segment that starts with a pattern right after the literal `.env` / `.secrets`, or holds one
// anywhere after `.env.`: the only ones that can name a secret file.
function isSecretPattern(segment) {
  const head = /^\.(env|secrets)/i.exec(plain(segment));
  if (!head) return false;
  const { first, ending } = scanPattern(segment);
  const dotted = head[1].toLowerCase() === 'env' && segment[head[0].length]?.c === '.';
  const named = first === head[0].length || (dotted && first < Infinity);
  return named && !isTemplate(segment, ending);
}

const lastSegment = (chars) => chars.slice(chars.findLastIndex((x) => x.c === '/') + 1);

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
function indirectSecretName(word, { names, markers, glob }) {
  const chars = readChars(word);
  const whole = closeBraces(chars);
  const sample = word + '}'.repeat(whole.length - chars.length);
  for (const part of fileParts(whole, markers)) {
    const segment = lastSegment(part);
    if (glob && isSecretPattern(segment)) return { kind: 'glob', sample };
    if (names.size && isSecretVariable(segment, names)) return { kind: 'variable', sample };
  }
  return null;
}

// --- assignments -------------------------------------------------------------------

const KEYWORDS = new Set(['if', 'elif', 'then', 'else', 'while', 'until', 'do', 'time', '!', '{', '(']);
const DECLARERS = new Set(['export', 'local', 'declare', 'readonly', 'typeset']);
const ASSIGNMENT_RE = /^\(*([A-Za-z_]\w*)\+?=([^]*)$/;

// Quotes do not matter in an assigned value: `p=".env*"; cat $p` expands where `$p` is used.
function isSecretValue(value, isSecretPath) {
  if (isSecretPath(value)) return true;
  const chars = readChars(value).map((x) => ({ c: x.c, q: null }));
  return isSecretPattern(lastSegment(closeBraces(chars)));
}

// `(f=.env)`: the value without the closing punctuation (a loop: a regex would be quadratic here).
function withoutClosers(value) {
  let end = value.length;
  while (')`'.includes(value[end - 1] || ' ')) end--;
  return value.slice(0, end);
}

// The names one statement assigns a secret-looking value, literal or pattern.
function secretAssignments(words, { isSecretPath }) {
  const names = [];
  let commandStart = true;
  let declaring = false;
  for (const word of words) {
    const m = (commandStart || declaring) && ASSIGNMENT_RE.exec(word);
    if (m) {
      if (isSecretValue(withoutClosers(m[2]), isSecretPath)) names.push(m[1]);
      continue;
    }
    const bare = word.replace(/^\(+/, '');
    if (commandStart && DECLARERS.has(bare)) declaring = true;
    // a keyword or a `case` pattern (`a)`) is followed by a command
    commandStart = (commandStart && (KEYWORDS.has(bare) || bare === '')) || /^[^('"]*\)$/.test(word);
  }
  return names;
}

// --- `ls` / `find` operands --------------------------------------------------------

const LISTING_VERBS = new Set(['ls', 'find']); // the bare verb only
// A word may be glued to what opens it: `$(ls`, `x=$(ls`, `<(find`, `(ls`, `` `ls ``.
const OPENED_RE = /^(?:[A-Za-z_]\w*=)?(?:\$\(|<\(|\(|`)(.*)$/;
const FUNCTION_HEADER_RE = /^[\w-]+\(\)$/; // `f() {`
const REDIRECT_RE = /^(?:\d*|&)[<>](?!\()/; // a redirect may precede the verb
const OPEN_REDIRECT_RE = /^(?:\d*|&)(?:>[>|&]?|<>?)$/; // and its target may be the next word

// Follows one word through the statement's `(..)` and backtick frames, updating `state`: `pattern`
// is a `)` nothing opened (a `case` pattern), `closedAt` where the last listing frame closed.
function followFrames(chars, state) {
  let pattern = false;
  let closedAt = -1;
  chars.forEach((x, k) => {
    const top = state.frames[state.frames.length - 1];
    if (isLive(x, '(') || (isLive(x, '`') && !top.tick)) state.frames.push({ tick: x.c === '`', listing: false });
    else if (isLive(x, ')') || isLive(x, '`')) {
      if (state.frames.length === 1) pattern = true;
      const closed = state.frames.length > 1 ? state.frames.pop() : top;
      if (closed.listing && --state.listings === 0) closedAt = k;
      closed.listing = false;
    }
  });
  return { pattern, closedAt };
}

// The indices of `words` (one statement) that are operands of `ls` or `find`. One pass.
function listingOperands(words) {
  const indices = new Set();
  const state = { frames: [{ listing: false }], listings: 0 };
  let commandStart = true;
  let target = false; // the word is the target of a leading redirect
  words.forEach((word, i) => {
    const inside = state.listings > 0;
    const depth = state.frames.length;
    const chars = readChars(word);
    const { pattern, closedAt } = followFrames(chars, state);
    // a word that goes on past the close (`x)/.env*`) is not an operand
    if (inside && (closedAt === -1 || chars.slice(closedAt + 1).every((x) => isLive(x, ')')))) indices.add(i);
    const opened = OPENED_RE.exec(word);
    const core = opened ? opened[1] : word;
    const atCommand = (!!opened && state.frames.length > depth) || commandStart;
    const top = state.frames[state.frames.length - 1];
    if (atCommand && !target && LISTING_VERBS.has(core)) {
      top.listing = true;
      state.listings++;
    }
    const redirect = target || REDIRECT_RE.test(word);
    target = atCommand && !target && OPEN_REDIRECT_RE.test(word);
    const prefix = core === '' // a lone opener, `$( ls`
      || (ASSIGNMENT_RE.test(word) && state.frames.length === depth)
      || KEYWORDS.has(core) || FUNCTION_HEADER_RE.test(word) || (word === '-p' && words[i - 1] === 'time');
    commandStart = pattern || (atCommand && (prefix || redirect));
  });
  return indices;
}

module.exports = { indirectSecretName, secretAssignments, listingOperands };
