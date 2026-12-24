#!/usr/bin/env node
// trailhead update check (SessionStart hook).
// Rileva il canale di installazione, confronta la versione installata con la
// latest della fonte coerente (npm registry per install npm; GitHub per plugin
// e dev-symlink), e scrive il risultato in una cache che la statusline e il
// comando /trailhead:update leggono. Gira in background, throttled, e non deve
// MAI far fallire l'avvio della sessione: ogni errore degrada in silenzio.

'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
// Un GIT_DIR ereditato batterebbe -C: le chiamate git non lo seguono (#349).
const { gitEnv } = require('./lib/trailhead-git-env.js');

const REPO = 'ToRvaLDz/trailhead';
const NPM_PKG = '@marcomigozzi/trailhead';
const THROTTLE_MS = 6 * 60 * 60 * 1000; // ricontrolla al massimo ogni 6h

function configDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}
// La cache è per-host: Claude e Codex possono essere installati per lo stesso
// utente a versioni diverse, quindi non devono condividere throttle e verdetto
// (altrimenti entro le 6h un host emetterebbe la versione dell'altro). Claude
// mantiene il file storico (la statusline lo legge lì); Codex ha il suo.
function cacheFile(host) {
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  const name = host === 'codex' ? 'update-check-codex.json' : 'update-check.json';
  return path.join(base, 'trailhead', name);
}
function readJSON(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}
function run(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', env: gitEnv(), timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return ''; }
}
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
function clean(v) { return String(v || '').trim().replace(/^v/, ''); }
// confronto semver: 1 se a>b, -1 se a<b, 0 uguali (ignora il pre-release finemente)
function cmp(a, b) {
  const pa = clean(a).split('-')[0].split('.').map(Number);
  const pb = clean(b).split('-')[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

// --- rileva canale + versione installata ---
function detect() {
  // 0) codex: lo script vive sotto <codexHome>/skills/trailhead/hooks/, un
  // percorso robusto e indipendente dall'env (non serve CODEX_HOME).
  const onCodex = /[\\/]skills[\\/]trailhead[\\/]hooks$/.test(__dirname);
  if (onCodex) {
    const ver = (readFileSafe(path.join(__dirname, '..', 'VERSION')) || '').trim();
    if (SEMVER.test(clean(ver))) {
      return { channel: 'codex', version: clean(ver), where: path.join(__dirname, '..'), host: 'codex' };
    }
  }
  const cfg = configDir();
  // 1) plugin: elencato in installed_plugins.json
  const ip = readJSON(path.join(cfg, 'plugins', 'installed_plugins.json'));
  if (ip && ip.plugins) {
    const key = Object.keys(ip.plugins).find((k) => /^trailhead@/.test(k) || k === 'trailhead');
    if (key) {
      const inst = (ip.plugins[key] || [])[0] || {};
      const where = inst.installPath || '';
      // Vale la versione dei file installati: il registro resta indietro quando la copia
      // viene aggiornata sul posto. Senza un plugin.json valido si usa il registro.
      const pj = where ? readJSON(path.join(where, '.claude-plugin', 'plugin.json')) : null;
      const onDisk = clean(pj && pj.version);
      return { channel: 'plugin', version: SEMVER.test(onDisk) ? onDisk : clean(inst.version), where };
    }
  }
  // 2) dev-symlink: skills/trailhead è un symlink al checkout
  const skill = path.join(cfg, 'skills', 'trailhead');
  let st = null;
  try { st = fs.lstatSync(skill); } catch { st = null; }
  if (st && st.isSymbolicLink()) {
    const target = fs.realpathSync(skill); // .../plugins/trailhead/skills/trailhead
    const pj = readJSON(path.join(target, '..', '..', '.claude-plugin', 'plugin.json'));
    const repoRoot = run('git', ['-C', target, 'rev-parse', '--show-toplevel']);
    return { channel: 'dev', version: clean(pj && pj.version), where: repoRoot || target };
  }
  // 3) npm-copy: la versione la scrive l'installer in trailhead/VERSION
  const ver = (readFileSafe(path.join(cfg, 'trailhead', 'VERSION')) || '').trim();
  return { channel: 'npm', version: clean(ver), where: cfg };
}
function readFileSafe(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } }

// --- latest dalla fonte coerente col canale ---
function latestNpm() {
  const v = run('npm', ['view', NPM_PKG, 'version']);
  return SEMVER.test(clean(v)) ? clean(v) : '';
}
function latestGitHub() {
  // preferisci l'ultima release taggata; fallback: la versione del plugin.json sul branch default
  const tag = run('gh', ['api', `repos/${REPO}/releases/latest`, '-q', '.tag_name']);
  if (SEMVER.test(clean(tag))) return clean(tag);
  const raw = run('gh', ['api', `repos/${REPO}/contents/plugins/trailhead/.claude-plugin/plugin.json`, '-q', '.content']);
  if (raw) {
    try {
      const pj = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
      if (SEMVER.test(clean(pj.version))) return clean(pj.version);
    } catch { /* ignore */ }
  }
  return '';
}

// The require is lazy and inside a try: a missing lib (partial install) must
// not crash the hook at load time. Fallback: "not active", so the notice shows
// (#398). The project dir is CLAUDE_PROJECT_DIR (set by Claude Code for hooks),
// else the session cwd, so a session started in a subdirectory still finds the
// root .claude/settings*.json.
function statuslineActive(cwd) {
  try {
    const projectDir = process.env.CLAUDE_PROJECT_DIR || cwd;
    return require('./lib/statusline-active.js').isTrailheadStatuslineActive({ projectDir, configDir: configDir() }) === true;
  } catch {
    return false;
  }
}

// Claude form of the update command, from the shared commandForm. Lazy require
// inside a try; if the lib is missing, fall back to a generic phrase with no
// command literal, so the notice still shows and the hook never fails (#398).
function claudeUpdateCommand() {
  try {
    const cmd = require('./lib/model-defaults-review.js').commandForm('claude', 'update');
    if (typeof cmd === 'string' && cmd) return cmd;
  } catch { /* fall through */ }
  return 'the trailhead update command';
}

// Computes the update notice. Codex: always (it has no statusline). Claude:
// only when trailhead's full statusline is not the active one, because it is
// the only one that shows the update flag (#398).
// Ritorna null se non c'è nulla da segnalare.
function updateNotice(cwd) {
  const info = detect();
  if (!SEMVER.test(clean(info.version))) return null; // versione installata sconosciuta: non azzardare
  const out = cacheFile(info.host); // cache per-host: Codex non eredita il verdetto di Claude

  // throttle: se la cache è fresca (<6h) riusa quel verdetto senza richiamare la rete
  let prev = null;
  try { prev = readJSON(out); } catch { prev = null; }

  let verdict;
  if (prev && prev.checkedAt && Date.now() - prev.checkedAt < THROTTLE_MS) {
    verdict = prev;
    // La versione installata e' cambiata dall'ultimo controllo (aggiornamento a mano + riavvio): il verdetto
    // in cache parla di quella vecchia. Lo si ricalcola dalla latest gia' nota, senza rete; checkedAt resta
    // quello dell'ultimo controllo di rete, cosi' il throttle non slitta (#400).
    if (SEMVER.test(clean(prev.latest)) && clean(prev.installed) !== clean(info.version)) {
      verdict = {
        ...prev,
        channel: info.channel,
        installed: clean(info.version),
        updateAvailable: cmp(prev.latest, info.version) > 0,
        where: info.where || '',
      };
      try {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out + '.tmp', JSON.stringify(verdict));
        fs.renameSync(out + '.tmp', out);
      } catch { /* ignore */ }
    }
  } else {
    const latest = (info.channel === 'npm' || info.channel === 'codex') ? latestNpm() : latestGitHub();
    if (!SEMVER.test(clean(latest))) return null; // rete/fonte non disponibile: lascia la cache com'è

    verdict = {
      channel: info.channel,
      installed: clean(info.version),
      latest: clean(latest),
      updateAvailable: cmp(latest, info.version) > 0,
      where: info.where || '',
      checkedAt: Date.now(),
    };
    try {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out + '.tmp', JSON.stringify(verdict));
      fs.renameSync(out + '.tmp', out);
    } catch { /* ignore */ }
  }

  const available = verdict && verdict.updateAvailable === true && SEMVER.test(clean(verdict.latest));
  if (!available) return null;
  // Codex has no statusline: the hook itself must report the available
  // update via additionalContext, on EVERY session (not only when the
  // throttle window reopens).
  if (info.host === 'codex') {
    return `Heads up: trailhead ${verdict.latest} is available (you have ${verdict.installed}). Run $trailhead update to install it.`;
  }
  // Claude Code: if trailhead's statusline is active it already shows the flag.
  if (statuslineActive(cwd)) return null;
  return `Heads up: trailhead ${verdict.latest} is available (you have ${verdict.installed}). Run ${claudeUpdateCommand()} to install it.`;
}

// Notice di revisione dei pin dei modelli (#186): calcolata PRIMA e a
// prescindere dall'update check, cosi' un early-return di quest'ultimo
// (versione ignota, rete assente) non la fa mai cadere. Il require è dentro
// un try: una lib mancante non deve mai rompere SessionStart. check() è di
// sola lettura (#187): non scrive l'ack, quindi ripropone la notice finche'
// l'agente non chiama la subcommand "ack" della stessa lib, dopo che
// l'utente ha risposto a una delle tre scelte della notice.
function reviewNotice(cwd) {
  try {
    return require('./lib/model-defaults-review.js').check(cwd) || null;
  } catch {
    return null;
  }
}

// Offerta di upgrade del label guard del repo (stesso schema della review dei
// modelli): solo quando il guard committato è la versione senza `if:` a
// livello di job e l'utente non ha già risposto per quel file. Lo script di
// sync vive in templates/: ../templates per plugin, dev e Codex, la copia npm
// sotto <configDir>/trailhead/templates. Sola lettura; ogni errore -> null.
function labelGuardNotice(cwd) {
  try {
    const candidates = [
      path.join(__dirname, '..', 'templates'),
      path.join(configDir(), 'trailhead', 'templates'),
    ];
    const dir = candidates.find((d) => fs.existsSync(path.join(d, 'trailhead-label-guard-sync.js')));
    if (!dir) return null;
    const repoDir = run('git', ['-C', cwd, 'rev-parse', '--show-toplevel']);
    if (!repoDir) return null;
    const scriptPath = path.join(dir, 'trailhead-label-guard-sync.js');
    const templateText = fs.readFileSync(path.join(dir, 'trailhead-label-guard.yml'), 'utf8');
    return require(scriptPath).sessionNotice({ repoDir, templateText, scriptPath }) || null;
  } catch {
    return null;
  }
}

// Preflight dell'auth di gh (#328): un GH_TOKEN/GITHUB_TOKEN non valido che
// oscura il login gh funzionante fa fallire ogni chiamata gh; lo segnaliamo
// una volta, all'avvio (la lib salta resume e compact). Come reviewNotice: il
// require e' nel try, ogni errore -> null.
function authNotice(input) {
  try {
    return require('./lib/gh-auth-preflight.js').check({
      env: process.env,
      source: input && typeof input.source === 'string' ? input.source : undefined,
    }) || null;
  } catch {
    return null;
  }
}

// Legge il JSON di SessionStart da stdin in modo asincrono, con timeout, come
// gli altri hook: una lettura sincrona di fd 0 si bloccherebbe per sempre su
// un TTY o su una pipe mai chiusa. Su TTY o input assente si prosegue con {}.
const STDIN_TIMEOUT_MS = 2000;
function readInput(done) {
  if (process.stdin.isTTY) return done({});
  let data = '';
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    try { process.stdin.destroy(); } catch { /* ignore */ }
    let input = {};
    try { input = JSON.parse(data || '{}'); } catch { input = {}; }
    done(input && typeof input === 'object' ? input : {});
  };
  const timer = setTimeout(finish, STDIN_TIMEOUT_MS);
  process.stdin.on('data', (c) => (data += c));
  process.stdin.on('end', finish);
  process.stdin.on('error', finish);
}

function main(input) {
  const cwd = (input && typeof input.cwd === 'string' && input.cwd) || process.cwd();

  const auth = authNotice(input);
  const review = reviewNotice(cwd);
  const guard = labelGuardNotice(cwd);
  const update = updateNotice(cwd);

  const parts = [auth, review, guard, update].filter(Boolean);
  if (!parts.length) return;

  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: parts.join('\n\n'),
    },
  }));
}

// L'hook non deve MAI far fallire SessionStart: ogni errore degrada in silenzio.
// Il lavoro (rete) è dentro main() con timeout brevi.
try {
  readInput((input) => { try { main(input); } catch { /* mai far fallire SessionStart */ } });
} catch { /* mai far fallire SessionStart */ }
