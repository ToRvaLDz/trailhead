// mockup-link.js: shared detection for the mockup-link guards.
// Consumers: trailhead-mockup-link-guard.js (Claude Code, PreToolUse on
// AskUserQuestion) and trailhead-mockup-link-stop.js (Codex, Stop on the
// final reply, where an ask is a plain-text numbered list, not a tool call).
// Pure functions, no dependencies.

const MOCKUP_WORD = /mock-?ups?|prototip|prototype|wireframe/i;
// The ask itself, second person (IT + EN): "approvi", "do you approve",
// "accetti", "quale variante". Kept narrow on purpose: "il mockup approvato"
// (a past approval) and the "want mockups first?" offer are not asks.
const APPROVAL_WORD = /\bapprovi\b|\bapprove\b|\baccetti\b|\bquale variante\b|\bwhich variant\b/i;

const URL_RE = /https?:\/\/\S+/i;
const FILE_RE = /[\w~.\-/]+\.(?:html?|png|jpe?g|svg|webp|gif|pdf)\b/i;

function hasLink(prose) {
  return typeof prose === 'string' && (URL_RE.test(prose) || FILE_RE.test(prose));
}

// One question's question, header and option labels. Option descriptions are
// left out: an offer like "Prima un mockup — attendo approvazione" describes
// a future approval, it does not ask for one.
function questionText(q) {
  const labels = Array.isArray(q.options) ? q.options.map((o) => o && o.label) : [];
  return [q.question, q.header, ...labels].filter((s) => typeof s === 'string').join('\n');
}

const questionsOf = (input) => ((input && Array.isArray(input.questions)) ? input.questions : []);

// Is this single question itself a mockup-approval ask?
function isApprovalQuestion(q) {
  const t = q ? questionText(q) : '';
  return MOCKUP_WORD.test(t) && APPROVAL_WORD.test(t);
}

// AskUserQuestion input: does any single question ask to approve a mockup?
function isMockupApprovalAsk(input) {
  return questionsOf(input).some(isApprovalQuestion);
}

// Does a mockup-approval question carry the link itself (question, header,
// option label or description)? A link in an unrelated question of the same
// ask does not count.
function askHasLink(input) {
  return questionsOf(input).some((q) => {
    if (!isApprovalQuestion(q)) return false;
    const opts = Array.isArray(q.options) ? q.options : [];
    const parts = [q.question, q.header, ...opts.flatMap((o) => [o && o.label, o && o.description])];
    return parts.some(hasLink);
  });
}

// A plain-text reply (Codex): it talks about a mockup and one of its
// question lines (a line holding "?") asks for the approval.
function isMockupApprovalMessage(text) {
  if (typeof text !== 'string' || !MOCKUP_WORD.test(text)) return false;
  return text.split('\n').some((l) => l.includes('?') && APPROVAL_WORD.test(l));
}

const BLOCK_REASON =
  'trailhead mockup-link: this asks to approve/react to a mockup, but the message carries ' +
  'no link to it. Write each mockup\'s clickable link (URL or file path, one line per ' +
  'screen/variant) in the plain prose immediately before the question, not the project ' +
  'name, then ask again. See "Surface the mockup" in _shared/techniques/prototype.md.';

// --- bare canvas links (design: artifacts) --------------------------------
// The Prototype technique's "Deep links" rule: a link to the map's Design canvas
// (`design.project`) points at the page or artboard it means, never at the bare
// canvas. These helpers tell a bare link from a deep one (`#page-…`,
// `#artboard-…`, `#play-…`, any fragment) for one canvas id.

// The canvas id of a `claude.ai/artifact/<id>` or `claude.ai/code/artifact/<id>`
// URL, or null for anything else (a Stitch project, a legacy design URL).
const CANVAS_URL_RE = /^https?:\/\/claude\.ai\/(?:code\/)?artifact\/([A-Za-z0-9-]+)\/?(?:[?#][^\s]*)?$/;
function canvasId(url) {
  const m = typeof url === 'string' ? CANVAS_URL_RE.exec(url.trim()) : null;
  return m ? m[1] : null;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// How the text links the canvas: { bare, deep } counts.
function canvasLinks(text, id) {
  const counts = { bare: 0, deep: 0 };
  if (typeof text !== 'string' || !id) return counts;
  const re = new RegExp(`https?://claude\\.ai/(?:code/)?artifact/${escapeRe(id)}(?![A-Za-z0-9_-])/?(?:\\?[^\\s#)\\]>"']*)?(#[A-Za-z0-9_-]+)?`, 'g');
  for (const m of text.matchAll(re)) {
    if (m[1]) counts.deep++;
    else counts.bare++;
  }
  return counts;
}

// Does the text link the canvas only bare (at least one bare link, no deep one)?
// A bare overview link next to deep links is allowed: the rule forbids the bare
// canvas URL standing alone.
function bareCanvasOnly(text, id) {
  const { bare, deep } = canvasLinks(text, id);
  return bare > 0 && deep === 0;
}

function canvasBlockReason(where, url) {
  return `trailhead canvas-link: ${where} links the Design canvas (${url}) with no deep link, ` +
    'so the reader lands on the whole canvas instead of the screens meant. Link each screen or ' +
    'variant as <canvas url>#artboard-<path> next to its visible name (and the ticket\'s page as ' +
    '<canvas url>#page-t<issue#> when the canvas has one), then try again. See "Deep links" in ' +
    '_shared/techniques/prototype.md.';
}

module.exports = {
  hasLink, isMockupApprovalAsk, askHasLink, isMockupApprovalMessage, BLOCK_REASON,
  canvasId, canvasLinks, bareCanvasOnly, canvasBlockReason,
};
