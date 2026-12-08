#!/usr/bin/env node
// trailhead-canvas-link-guard.js: PreToolUse(Bash) guard, run by trailhead-bash-guards.js.
// Structural backstop for the Prototype technique's "Deep links" rule
// (_shared/techniques/prototype.md): under `design: artifacts` every link trailhead
// records for a mockup points at the page or artboard it means, never at the bare
// canvas. The prose rule alone was skipped in the ticket record ("DESIGN approvato
// (canvas <url>, versione …)"), so this guard blocks a `gh` tracker write (issue/PR
// create, comment, edit, review, or a `gh api` body) whose text links the project's
// canvas (`design.project` in the project `.trailhead/config.json`) only bare: at
// least one bare link and no deep one (`#page-…`, `#artboard-…`, `#play-…`).
//   - No `design.project`, or one that is not a claude.ai Artifact URL -> allow.
//   - Text scanned: the command itself (a quoted heredoc stays literal there) plus every
//     body source the shared resolver finds (--body, --body-file, files written earlier
//     in the same command, `gh api` body fields).
//   - A body source that cannot be resolved or read is skipped: the secret guard already
//     fails closed on it, and this guard must never block on what it cannot see.
// Crash-safe: any internal error -> allow. Not registered on Codex (no `artifacts` mode
// there). Pure functions are exported for tests and the merged runner.

const path = require('path');
const { gitTop, readJson } = require('./trailhead-test-guard.js');
const { canvasId, bareCanvasOnly, canvasBlockReason } = require('./lib/mockup-link.js');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// The project's canvas URL (`design.project`, nested or flat key), or null.
function readCanvas(cwd) {
  const top = gitTop(cwd);
  const cfg = top ? readJson(path.join(top, '.trailhead', 'config.json')) : null;
  if (!cfg) return null;
  const nested = isObject(cfg.design) ? cfg.design.project : undefined;
  const value = nested !== undefined ? nested : cfg['design.project'];
  return typeof value === 'string' && canvasId(value) ? value : null;
}

// The text of every resolvable body source of the gh writes in `cmd`.
function bodyTexts(writes, env, cwd) {
  const { bodySources, readBodyFile } = require('./lib/body-sources.js');
  const texts = [];
  for (const w of writes) {
    if (w.kind === 'opaque') continue;
    for (const item of bodySources(w, { env, cwd, history: w.history })) {
      if (item.unresolved) continue;
      if (item.text !== undefined) { texts.push(item.text); continue; }
      try {
        texts.push(readBodyFile(item.path, item.optional));
      } catch {
        // unreadable: the secret guard reports it
      }
    }
  }
  return texts;
}

// Pure verdict for one command: {kind:'allow'} or {kind:'block', payload}.
function evaluate(cmd, { env = process.env, cwd } = {}) {
  try {
    if (typeof cmd !== 'string' || !cmd.includes('gh')) return { kind: 'allow' };
    const url = readCanvas(cwd);
    if (!url) return { kind: 'allow' };
    const { ghWrites } = require('./trailhead-secret-guard.js');
    const writes = ghWrites(cmd, env);
    if (writes.length === 0) return { kind: 'allow' };
    const text = [cmd, ...bodyTexts(writes, env, cwd)].join('\n');
    if (!bareCanvasOnly(text, canvasId(url))) return { kind: 'allow' };
    return {
      kind: 'block',
      payload: { decision: 'block', code: 'CANVAS_LINK_BARE', reason: canvasBlockReason('this tracker write', url) },
    };
  } catch {
    return { kind: 'allow' }; // a guard must never wedge the workflow
  }
}

function run(data) {
  let cmd = '';
  let cwd;
  try {
    const input = JSON.parse(data);
    cmd = (input.tool_input || {}).command || '';
    cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined;
  } catch {
    process.exit(0);
  }
  const v = evaluate(cmd, { cwd });
  if (v.kind === 'block') {
    process.stdout.write(JSON.stringify(v.payload));
    process.exit(2);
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

module.exports = { readCanvas, evaluate };
