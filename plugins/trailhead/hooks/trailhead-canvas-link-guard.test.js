#!/usr/bin/env node
// Tests for trailhead-canvas-link-guard.js (+ lib/mockup-link.js canvas helpers).
// Run: node trailhead-canvas-link-guard.test.js
// TRAILHEAD_GUARD_HOOK re-runs the end-to-end cases through the merged trailhead-bash-guards.js.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { canvasId, canvasLinks, bareCanvasOnly } = require('./lib/mockup-link.js');
const { readCanvas, evaluate } = require('./trailhead-canvas-link-guard.js');

const HOOK = process.env.TRAILHEAD_GUARD_HOOK || path.join(__dirname, 'trailhead-canvas-link-guard.js');

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

const ID = 'JbmDx26b1MCYvVr5gY69z1';
const CANVAS = `https://claude.ai/artifact/${ID}`;

// --- lib helpers ---
ok('canvasId: short artifact URL', canvasId(CANVAS) === ID);
ok('canvasId: code/artifact uuid URL', canvasId('https://claude.ai/code/artifact/8e85e621-64ac-4fd6-90b9-5c03cd5a66a2') === '8e85e621-64ac-4fd6-90b9-5c03cd5a66a2');
ok('canvasId: a legacy design URL is not a canvas', canvasId('https://claude.ai/design/p/cb9fad6d') === null);
ok('canvasId: non-string', canvasId(undefined) === null);

const counts = canvasLinks(`a ${CANVAS} b ${CANVAS}#artboard-280a c [x](${CANVAS}#page-t280)`, ID);
ok('canvasLinks counts bare and deep links', counts.bare === 1 && counts.deep === 2);
ok('bare link in a markdown link is bare', bareCanvasOnly(`[canvas](${CANVAS})`, ID));
ok('bare link before a comma is bare', bareCanvasOnly(`(canvas ${CANVAS}, versione 1)`, ID));
ok('a deep link alone is fine', !bareCanvasOnly(`${CANVAS}#artboard-280b-esito`, ID));
ok('a bare overview link next to deep links is fine', !bareCanvasOnly(`${CANVAS}\n${CANVAS}#artboard-x`, ID));
ok('another artifact sharing a prefix is not the canvas', !bareCanvasOnly(`https://claude.ai/artifact/${ID}Zz`, ID));
ok('another artifact is not the canvas', !bareCanvasOnly('https://claude.ai/artifact/SfeEEXJAYidqi6ahVCbaU5', ID));

// --- scratch repos ---
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-link-guard-'));
const repo = (name, cfg) => {
  const d = path.join(tmp, name);
  fs.mkdirSync(path.join(d, '.git'), { recursive: true });
  if (cfg !== undefined) {
    fs.mkdirSync(path.join(d, '.trailhead'), { recursive: true });
    fs.writeFileSync(path.join(d, '.trailhead', 'config.json'), JSON.stringify(cfg));
  }
  return d;
};
const flat = repo('flat', { design: 'artifacts', 'design.project': CANVAS });
const nested = repo('nested', { design: { project: CANVAS } });
const stitch = repo('stitch', { design: 'stitch', 'design.project': 'projects/123' });
const none = repo('none');

ok('readCanvas: flat key', readCanvas(flat) === CANVAS);
ok('readCanvas: nested key', readCanvas(nested) === CANVAS);
ok('readCanvas: a stitch project is not a canvas', readCanvas(stitch) === null);
ok('readCanvas: no config', readCanvas(none) === null);
ok('readCanvas: from a subdirectory', (() => {
  const sub = path.join(flat, 'src', 'ui');
  fs.mkdirSync(sub, { recursive: true });
  return readCanvas(sub) === CANVAS;
})());

// --- evaluate ---
const blocked = (cmd, cwd) => evaluate(cmd, { cwd }).kind === 'block';
ok('inline comment with the bare canvas is blocked', blocked(`gh issue comment 280 --body "DESIGN approvato (canvas ${CANVAS}, versione 3)"`, flat));
ok('the block names the rule', /Deep links/.test(evaluate(`gh issue comment 1 --body "${CANVAS}"`, { cwd: flat }).payload.reason));
ok('nested config blocks too', blocked(`gh pr comment 3 --body "${CANVAS}"`, nested));
ok('inline comment with deep links passes', !blocked(`gh issue comment 280 --body "280A ${CANVAS}#artboard-280a-precheck"`, flat));
ok('a body with no canvas link passes', !blocked('gh issue comment 280 --body "fatto"', flat));
ok('not a tracker write: passes', !blocked(`echo ${CANVAS}`, flat));
ok('a read of the issue passes', !blocked('gh issue view 280 --comments', flat));
ok('no design.project: passes', !blocked(`gh issue comment 1 --body "${CANVAS}"`, none));
ok('a stitch project: passes', !blocked(`gh issue comment 1 --body "${CANVAS}"`, stitch));

// The real case: a quoted heredoc writes the body file, then --body-file reads it.
const bodyFile = path.join(tmp, 't280-approval.md');
const heredocCmd = `cat > ${bodyFile} <<'EOF'\n**DESIGN approvato** (canvas ${CANVAS}, versione 1796751114-3514)\n\n- 280A: Pre-check senza colonna.\nEOF\ngh issue comment 280 --repo o/r --body-file ${bodyFile}`;
ok('heredoc body file with the bare canvas is blocked', blocked(heredocCmd, flat));
fs.writeFileSync(bodyFile, `- [280A](${CANVAS}#artboard-280a-precheck-senza-colonna)\n`);
ok('an existing body file with deep links passes', !blocked(`gh issue comment 280 --body-file ${bodyFile}`, flat));
fs.writeFileSync(bodyFile, `Canvas: ${CANVAS}\n`);
ok('an existing body file with only the bare canvas is blocked', blocked(`gh issue comment 280 --body-file ${bodyFile}`, flat));
ok('an unreadable body file never blocks here', !blocked(`gh issue comment 280 --body-file ${path.join(tmp, 'missing.md')}`, flat));
ok('gh api body field with the bare canvas is blocked', blocked(`gh api repos/o/r/issues/1/comments -f body="${CANVAS}"`, flat));
ok('a crash-shaped input allows', evaluate(undefined, { cwd: flat }).kind === 'allow');

// --- end-to-end (exit code + JSON) ---
function runHook(command, cwd) {
  const r = spawnSync('node', [HOOK], { cwd, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd }) });
  return { code: r.status, out: r.stdout.toString() };
}
const e1 = runHook(`gh issue comment 280 --body "canvas ${CANVAS}"`, flat);
ok('hook: bare canvas comment exits 2 with CANVAS_LINK_BARE', e1.code === 2 && /CANVAS_LINK_BARE/.test(e1.out));
const e2 = runHook(`gh issue comment 280 --body "${CANVAS}#page-t280"`, flat);
ok('hook: deep-linked comment exits 0', e2.code === 0);
const e3 = runHook('not json at all', flat);
ok('hook: ordinary command exits 0', e3.code === 0);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`canvas-link-guard: ${passed} passed`);
