import { expect, test } from 'claude-code/testing'

import { GIT_LOCATION_VARS, gitArgv, scrubGitEnv } from '../hooks/mod/git-env'
import { unscrub } from './unscrub'

test('with no location variable set the argv stays bare', () => {
  expect(gitArgv([], '-C', '/repo', 'status')).toEqual(['git', '-C', '/repo', 'status'])
  expect(scrubGitEnv(['gh', 'api', 'graphql'], [])).toEqual(['gh', 'api', 'graphql'])
})

test('env -u names only the variables that are set', () => {
  const argv = gitArgv(['GIT_DIR', 'GIT_INDEX_FILE'], '-C', '/repo', 'status')
  expect(argv).toEqual(['env', '-u', 'GIT_DIR', '-u', 'GIT_INDEX_FILE', 'git', '-C', '/repo', 'status'])
  expect(unscrub(argv)).toEqual(['git', '-C', '/repo', 'status'])
})

test('every repo-location variable can be scrubbed, GIT_CONFIG* is not one', () => {
  const argv = scrubGitEnv(['gh', 'api', 'graphql'], GIT_LOCATION_VARS)
  for (const name of GIT_LOCATION_VARS) expect(argv).toContain(name)
  expect(argv).toContain('GIT_DIR')
  expect(argv).toContain('GIT_WORK_TREE')
  expect(argv.some(a => a.startsWith('GIT_CONFIG'))).toBe(false)
  expect(unscrub(argv)).toEqual(['gh', 'api', 'graphql'])
})
