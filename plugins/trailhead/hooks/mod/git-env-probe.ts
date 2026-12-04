// Which repo-location variables the mod's own env has set (#401), so a spawn is wrapped in
// `env -u` only when something needs removing. `$.env.get` wants a string literal, so every
// name is spelled out, in GIT_LOCATION_VARS order; tests/git-env-probe.test.ts keeps the two equal.
import type { EngineInterface } from 'claude-code'

import { GIT_LOCATION_VARS, gitArgv, scrubGitEnv } from './git-env'

// The names set (even to an empty string: git sees those too), in GIT_LOCATION_VARS order.
export async function probeGitEnv($: EngineInterface): Promise<string[]> {
  const values = await Promise.all([
    $.env.get('GIT_ALTERNATE_OBJECT_DIRECTORIES'),
    $.env.get('GIT_OBJECT_DIRECTORY'),
    $.env.get('GIT_DIR'),
    $.env.get('GIT_WORK_TREE'),
    $.env.get('GIT_IMPLICIT_WORK_TREE'),
    $.env.get('GIT_GRAFT_FILE'),
    $.env.get('GIT_INDEX_FILE'),
    $.env.get('GIT_NO_REPLACE_OBJECTS'),
    $.env.get('GIT_REPLACE_REF_BASE'),
    $.env.get('GIT_PREFIX'),
    $.env.get('GIT_SHALLOW_FILE'),
    $.env.get('GIT_COMMON_DIR'),
  ])
  return GIT_LOCATION_VARS.filter((_, i) => values[i] !== undefined)
}

// `argv`, scrubbed of the repo-location variables that are set right now.
export async function scrubbedArgv($: EngineInterface, argv: readonly string[]): Promise<string[]> {
  return scrubGitEnv(argv, await probeGitEnv($))
}

// `git <args>` that never acts on an inherited repo-location variable.
// `args` is an array and these are function declarations: the host follows `$` only into a declaration,
// and refuses it in a call with a spread argument.
export async function gitCmd($: EngineInterface, args: readonly string[]): Promise<string[]> {
  return gitArgv(await probeGitEnv($), ...args)
}
