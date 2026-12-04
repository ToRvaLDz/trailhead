import { expect, test } from 'claude-code/testing'

import { gitCmd, probeGitEnv, scrubbedArgv } from '../hooks/mod/git-env-probe'

const fake = (vars: Record<string, string>) =>
  ({ env: { get: async (name: string) => (name in vars ? vars[name] : undefined) } }) as never

test('the probe returns the set names, an empty value included', async () => {
  expect(await probeGitEnv(fake({}))).toEqual([])
  expect(await probeGitEnv(fake({ GIT_DIR: '/x', GIT_PREFIX: '', HOME: '/h' }))).toEqual(['GIT_DIR', 'GIT_PREFIX'])
})

test('argv is bare when nothing is set and env -u wrapped otherwise', async () => {
  expect(await gitCmd(fake({}), ['-C', '/r', 'status'])).toEqual(['git', '-C', '/r', 'status'])
  expect(await scrubbedArgv(fake({ GIT_DIR: '/x' }), ['gh', 'api'])).toEqual(['env', '-u', 'GIT_DIR', 'gh', 'api'])
})
