#!/usr/bin/env node
// Tests for trailhead-commit-guard.js. Run: node trailhead-commit-guard.test.js
// No framework: plain asserts + child_process for the end-to-end hook behaviour.
const assert = require('assert');
const { execFileSync } = require('child_process');
const path = require('path');

// TRAILHEAD_GUARD_HOOK re-runs this suite through the merged trailhead-bash-guards.js.
const HOOK = process.env.TRAILHEAD_GUARD_HOOK || path.join(__dirname, 'trailhead-commit-guard.js');

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };

// Run the hook end-to-end: pipe tool_input JSON on stdin, capture {code, out}.
function runHook(command) {
  const input = JSON.stringify({ tool_input: { command } });
  try {
    const out = execFileSync('node', [HOOK], { input });
    return { code: 0, out: out.toString() };
  } catch (e) {
    return { code: e.status, out: (e.stdout || '').toString(), err: (e.stderr || '').toString() };
  }
}

// --- regression #121: a command-substitution / heredoc -m carrying a VALID
// conventional message must be ALLOWED, not blocked on the literal heredoc
// syntax the guard cannot statically expand.
const heredocCmd = [
  'git commit -m "$(cat <<\'EOF\'',
  'feat: something valid',
  'EOF',
  ')"',
].join('\n');
const r1 = runHook(heredocCmd);
ok('command-substitution/heredoc -m with a valid message is allowed (exit 0)', r1.code === 0 && r1.out.trim() === '');

// --- a backtick-containing -m value is allowed (fail open) ---
const r2 = runHook('git commit -m "`echo feat: something valid`"');
ok('backtick -m value is allowed (exit 0)', r2.code === 0 && r2.out.trim() === '');

// --- a plain quoted VALID -m is still allowed ---
const r3 = runHook('git commit -m "feat: something valid"');
ok('plain quoted valid -m is allowed (exit 0)', r3.code === 0 && r3.out.trim() === '');

// --- a plain quoted INVALID -m is still BLOCKED ---
const r4 = runHook('git commit -m "not a conventional subject"');
ok('plain quoted invalid -m is blocked (exit 2)', r4.code === 2 && /CONVENTIONAL_COMMITS_VIOLATION/.test(r4.out));

// --- a Co-Authored-By trailer anywhere is still BLOCKED ---
const r5 = runHook('git commit -m "feat: ok\n\nCo-Authored-By: Someone <a@b.c>"');
ok('Co-Authored-By trailer is blocked (exit 2)', r5.code === 2 && /CO_AUTHORED_BY_FORBIDDEN/.test(r5.out));

// --- a non-git-commit command is allowed ---
const r6 = runHook('ls -la');
ok('non-git-commit command is allowed (exit 0)', r6.code === 0 && r6.out.trim() === '');

// --- code review follow-up (#121): single-quoted values are shell-literal,
// so `$(` / backtick text inside single quotes is NOT expanded and must be
// validated like any other message. A single-quoted bad message containing
// `$(` must still be BLOCKED.
const r7 = runHook("git commit -m '$(not a conventional subject)'");
ok('single-quoted bad -m with $( is blocked (exit 2)', r7.code === 2 && /CONVENTIONAL_COMMITS_VIOLATION/.test(r7.out));

// --- single-quoted bad message containing a backtick must still be BLOCKED ---
const r8 = runHook("git commit -m 'has a ` backtick and is not conventional'");
ok('single-quoted bad -m with a backtick is blocked (exit 2)', r8.code === 2 && /CONVENTIONAL_COMMITS_VIOLATION/.test(r8.out));

// --- the `<<` sub-pattern was redundant and caused false negatives on
// ordinary text like "a<<b"; it must be removed so this is BLOCKED ---
const r9 = runHook('git commit -m "a<<b is not a conventional subject"');
ok('double-quoted bad -m containing a<<b is blocked (exit 2)', r9.code === 2 && /CONVENTIONAL_COMMITS_VIOLATION/.test(r9.out));

// --- regression guard: a single-quoted VALID conventional message is
// still allowed ---
const r10 = runHook("git commit -m 'feat: valid subject'");
ok('single-quoted valid -m is allowed (exit 0)', r10.code === 0 && r10.out.trim() === '');

// --- re-review follow-up (#121): a backslash-escaped `\$(` / `` \` `` inside
// double quotes is a LITERAL, fully-static message (bash does not expand an
// escaped marker), so it must be validated like any other message, not
// fail-opened. A bad message using the escaped form must still be BLOCKED.
const r11 = runHook('git commit -m "\\$(x) not conventional"');
ok('double-quoted bad -m with escaped \\$( is blocked (exit 2)', r11.code === 2 && /CONVENTIONAL_COMMITS_VIOLATION/.test(r11.out));

const r12 = runHook('git commit -m "\\`x\\` not conventional"');
ok('double-quoted bad -m with escaped backticks is blocked (exit 2)', r12.code === 2 && /CONVENTIONAL_COMMITS_VIOLATION/.test(r12.out));

const r13 = runHook('git commit --message="\\$(x) not conventional"');
ok('--message= bad value with escaped \\$( is blocked (exit 2)', r13.code === 2 && /CONVENTIONAL_COMMITS_VIOLATION/.test(r13.out));

// --- positive-path guard for the guard's HARD invariant (never a false
// positive): a VALID conventional message that merely contains an escaped
// `\$(` / `` \` `` marker must stay ALLOWED. Without these, a future regex
// tweak could reintroduce the #121 false positive on the escaped-literal path
// and no test would catch it.
const r14 = runHook('git commit -m "fix: escape \\$(VAR) safely"');
ok('double-quoted valid -m with escaped \\$( is allowed (exit 0)', r14.code === 0 && r14.out.trim() === '');

const r15 = runHook('git commit -m "fix: rename \\`getUser\\` to \\`fetchUser\\`"');
ok('double-quoted valid -m with escaped backticks is allowed (exit 0)', r15.code === 0 && r15.out.trim() === '');

// --- #375: le opzioni globali di git con valore non vanno lette come sottocomando.
// Ogni opzione con valore, in forma separata e `--opt=value` (le corte -C/-c solo separate).
const GLOBAL_VALUE_FORMS = [
  ['-C', ['-C .']],
  ['-c', ['-c core.x=1']],
  ['--git-dir', ['--git-dir .git', '--git-dir=.git']],
  ['--work-tree', ['--work-tree .', '--work-tree=.']],
  ['--namespace', ['--namespace ns', '--namespace=ns']],
  ['--config-env', ['--config-env core.x=V', '--config-env=core.x=V']],
  ['--attr-source', ['--attr-source HEAD', '--attr-source=HEAD']],
  ['--super-prefix', ['--super-prefix x/', '--super-prefix=x/']],
];
for (const [name, forms] of GLOBAL_VALUE_FORMS) {
  for (const f of forms) {
    const bad = runHook(`git ${f} commit -m "bad subject"`);
    ok(`git ${f} commit with a bad subject is blocked (${name})`, bad.code === 2 && /CONVENTIONAL_COMMITS_VIOLATION/.test(bad.out));
    const good = runHook(`git ${f} commit -m "feat: ok subject"`);
    ok(`git ${f} commit with a good subject is allowed (${name})`, good.code === 0 && good.out.trim() === '');
  }
}
const rCombo = runHook('git -C . --config-env core.x=V commit -m "bad subject"');
ok('-C then --config-env then commit with a bad subject is blocked', rCombo.code === 2);
const rStatus = runHook('git --config-env core.x=V status');
ok('--config-env value followed by a non-commit subcommand is allowed', rStatus.code === 0 && rStatus.out.trim() === '');
const rBogus = runHook('git --bogus commit -m "bad subject"');
ok('an unknown global option is skipped as a flag, commit still checked', rBogus.code === 2);

// --- #378: un `git commit` dietro separatore, subshell o wrapper va validato come quello nudo.
const isBlock = (r) => r.code === 2 && /CONVENTIONAL_COMMITS_VIOLATION/.test(r.out);
const isAllow = (r) => r.code === 0 && r.out.trim() === '';
const BAD = 'git commit -m "bad subject"';
const GOOD = 'git commit -m "feat: ok subject"';
const SHAPES = [
  ['&&', (c) => `git status && ${c}`],
  ['||', (c) => `false || ${c}`],
  [';', (c) => `git add . ; ${c}`],
  ['; glued', (c) => `git add .;${c}`],
  ['|', (c) => `echo x | ${c}`],
  ['&', (c) => `sleep 1 & ${c}`],
  ['newline', (c) => `git add .\n${c}`],
  ['subshell', (c) => `(${c})`],
  ['subshell after &&', (c) => `cd x && (${c})`],
  ['second of two commits', (c) => `git commit -m "feat: first" && ${c}`],
  ['env prefix', (c) => `FOO=bar ${c}`],
  ['sudo', (c) => `sudo ${c}`],
  ['sudo -u root', (c) => `sudo -u root ${c}`],
  ['sudo NAME=v', (c) => `sudo FOO=bar ${c}`],
  ['env', (c) => `env FOO=bar ${c}`],
  ['env -u', (c) => `env -u FOO ${c}`],
  ['env -S', (c) => `env -S '${c}'`],
  ['nice -n', (c) => `nice -n 5 ${c}`],
  ['timeout', (c) => `timeout 30 ${c}`],
  ['timeout -s', (c) => `timeout -s KILL 30 ${c}`],
  ['command', (c) => `command ${c}`],
  ['exec', (c) => `exec ${c}`],
  ['doas', (c) => `doas ${c}`],
  ['ionice', (c) => `ionice -c 3 ${c}`],
  ['stdbuf', (c) => `stdbuf -o0 ${c}`],
  ['nohup', (c) => `nohup ${c}`],
  ['builtin', (c) => `builtin ${c}`],
  ['time', (c) => `time ${c}`],
  ['setsid', (c) => `setsid ${c}`],
  ['xargs', (c) => `echo x | xargs ${c}`],
  ['nested wrappers', (c) => `sudo nice -n 5 env FOO=bar ${c}`],
  ['wrapper in a later statement', (c) => `git status && sudo ${c}`],
  ['wrapper then git global', (c) => `sudo ${c.replace('git ', 'git -C . ')}`],
  ['full path wrapper', (c) => `/usr/bin/sudo ${c}`],
];
for (const [name, wrap] of SHAPES) {
  ok(`#378 ${name}: bad subject is blocked`, isBlock(runHook(wrap(BAD))));
  ok(`#378 ${name}: good subject is allowed`, isAllow(runHook(wrap(GOOD))));
}
ok('#378 Co-Authored-By behind a separator is blocked',
  runHook('git add . && git commit -m "feat: ok\n\nCo-Authored-By: A <a@b.c>"').out.includes('CO_AUTHORED_BY_FORBIDDEN'));
ok('#378 no commit statement, Co-Authored-By text is allowed', isAllow(runHook('echo "Co-Authored-By: A" && git status')));
ok('#378 a heredoc -m behind && stays allowed', isAllow(runHook('git add . && git commit -m "$(cat <<\'EOF\'\nfeat: something valid\nEOF\n)"')));
ok('#378 a separator inside the message does not split it', isAllow(runHook('git add . && git commit -m "feat: a && b ; c"')));

ok('#378 env -S with an escaped-quote payload (good subject) fails open', isAllow(runHook('env -S "git commit -m \\"feat: ok subject\\""')));
ok('#378 env -S with an escaped-quote payload (bad subject) fails open by design', isAllow(runHook('env -S "git commit -m \\"bad subject\\""')));
ok('#378 xargs -I replacement message fails open', isAllow(runHook('printf "feat: x" | xargs -I{} git commit -m "{}"')));
ok('#378 xargs --replace message fails open', isAllow(runHook('printf "feat: x" | xargs --replace git commit -m "{}"')));

// Fuori scopo per scelta: forme che il guard non vede e lascia passare.
ok('#378 bash -c stays allowed', isAllow(runHook('bash -c "git commit -m \'bad subject\'"')));
ok('#378 sh -c stays allowed', isAllow(runHook('sh -c "git commit -m \'bad subject\'"')));
ok('#378 eval stays allowed', isAllow(runHook('eval "git commit -m \'bad subject\'"')));
ok('#378 command substitution stays allowed', isAllow(runHook('echo $(git commit -m "bad subject")')));
ok('#378 command -v git commit is a lookup, allowed', isAllow(runHook('command -v git commit -m "bad subject"')));
ok('#378 git status with -m text is allowed', isAllow(runHook('git status && echo git commit -m "bad subject"')));
ok('#378 a wrapper not followed by git is allowed', isAllow(runHook('sudo ls && echo "git commit -m bad"')));

console.log(`✓ commit-guard: ${passed} assertions passed`);
