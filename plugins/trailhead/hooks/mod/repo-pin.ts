// The repo the session works in, pinned (#268): the map pane and the band read their files and run
// `gh` against it, so a shell `cd` out of the repo (the session cwd moves) never loses them.
// Pure parts first, then the engine part that keeps the pin in an atom.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { RepoPin } from '../../types'
import { gitCmd } from './git-env-probe'
import { parseWorktreeBranches } from './worktree-porcelain'
import { sameValue } from './work-state-view'

type RepoRead = { root: string; remote: string | null }

// Host and owner/name are kept to the characters a link may carry: they reach the system prompt.
const URL_REMOTE = /^(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?([A-Za-z0-9.-]+)(?::\d+)?\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i
const SCP_REMOTE = /^(?:[^@/\s]+@)?([A-Za-z0-9.-]+):([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/

// Host and owner/name of a remote, any host (github.com or an Enterprise one; `gh` resolves the host
// itself from the pinned root). The host is lower-cased: DNS names are case-insensitive.
export const remoteId = (remote: string | null): { host: string; slug: string } | null => {
  if (remote === null) return null
  const text = remote.trim()
  const m = URL_REMOTE.exec(text) ?? (text.includes('://') ? null : SCP_REMOTE.exec(text))
  return m === null ? null : { host: m[1].toLowerCase(), slug: `${m[2]}/${m[3]}` }
}

// The repo as a pin: a working copy with a parseable remote. `toplevel` is the checkout's own root
// (a worktree's, where trailhead keeps its files); `repo.root` is the main working tree's.
export const pinOf = (repo: RepoRead | null, toplevel: string | null = null): RepoPin | null => {
  const id = remoteId(repo?.remote ?? null)
  return repo === null || id === null ? null : { root: toplevel ?? repo.root, ...id }
}

// What makes two pins the same repo (the root can differ between checkouts of it).
export const pinKey = (pin: RepoPin): string => `${pin.host}/${pin.slug}`
export const isSamePin = (a: RepoPin | null, b: RepoPin | null): boolean =>
  a === null || b === null ? a === b : sameRoot(a.root, b.root) && pinKey(a) === pinKey(b)

// Whether the checkout the session is in (what `session.repo()` and its toplevel read) is the pinned one.
export const isPinCheckout = (pin: RepoPin | null, repo: RepoRead | null, toplevel: string | null): boolean =>
  pin !== null && toplevel !== null && isSamePin(pin, pinOf(repo, toplevel))

// A check outside any repo, or in one with no usable remote, keeps the last pin; another repo moves it.
export const nextPin = (current: RepoPin | null, repo: RepoRead | null, toplevel: string | null = null): RepoPin | null => {
  const found = pinOf(repo, toplevel)
  if (found === null) return current
  return isSamePin(current, found) ? current : found
}

// The pinned checkout as the trailing word of a verb's args: `--in=` plus base64url of the root (alphabet
// [A-Za-z0-9_-], no padding), so a path with spaces, quotes or a leading `-` stays one shell-safe word, then `.` and
// base64url of `host/owner/name` (`.` is outside the alphabet, so it separates unambiguously). The verb decodes it
// with templates/trailhead-checkout-in.js and moves there first; when the root is gone, the repo part lets the
// helper find the checkout by its remote (#312, #329).
// No Buffer in the mod's runtime: UTF-8 bytes through btoa, then the url-safe alphabet.
const base64url = (text: string): string => {
  const binary = Array.from(new TextEncoder().encode(text), byte => String.fromCharCode(byte)).join('')
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export const checkoutArg = (pin: RepoPin): string => `--in=${base64url(pin.root)}.${base64url(pinKey(pin))}`

// A repo-relative path under the pinned root, absolute whatever the session cwd is.
export const pinPath = (pin: RepoPin, relative: string): string => `${pin.root.replace(/\/+$/, '')}/${relative}`

// An absolute root as git or the host prints it: POSIX `/...`, a Windows drive `C:/...` or `C:\...` (what
// `git rev-parse --show-toplevel` prints there, #429), or a UNC `//server/...` / `\\server\...`. A drive-relative
// `C:p` or a rooted-on-current-drive `\p` is not: it depends on where the process stands.
const ABSOLUTE_ROOT = /^(?:\/|\\\\|[A-Za-z]:[\\/])/
export const isAbsoluteRoot = (path: string): boolean => ABSOLUTE_ROOT.test(path)

// A root in one comparable form: every `\` as `/`, trailing separators dropped (a bare root `/` or `C:/` keeps
// its one), the drive letter upper-cased. The rest of the case stays: POSIX paths differ by case. For comparing
// only; a stored root is never rewritten (the verb decodes it as it is).
const comparableRoot = (path: string): string => {
  const slashed = path.replace(/\\/g, '/')
  const trimmed = slashed.replace(/\/+$/, '')
  const root = trimmed === '' ? (slashed === '' ? '' : '/') : /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}/` : trimmed
  return /^[A-Za-z]:/.test(root) ? root.charAt(0).toUpperCase() + root.slice(1) : root
}

// Whether two roots name the same checkout, whatever the separators, trailing separators or drive-letter case.
export const sameRoot = (a: string, b: string): boolean => comparableRoot(a) === comparableRoot(b)

// Whether `path` is `root` itself or sits inside it, compared like sameRoot (separators, drive-letter case).
export const isInsideRoot = (root: string, path: string): boolean => {
  const r = comparableRoot(root)
  const p = comparableRoot(path)
  return p === r || p.startsWith(r.endsWith('/') ? r : `${r}/`)
}

// The filesystem root a path lives under, for a probe that must not spawn inside the path itself: its drive
// (`C:/`) on Windows, `/` elsewhere.
export const fsRootOf = (path: string): string => {
  const drive = /^([A-Za-z]:)[\\/]/.exec(path)
  return drive === null ? '/' : `${drive[1]}/`
}

// The folder a path sits in, either separator, never climbing past its root (`/`, `C:/`).
export const parentOf = (path: string): string => {
  const trimmed = path.replace(/[\\/]+$/, '')
  const cut = trimmed.replace(/[\\/][^\\/]*$/, '')
  if (cut === trimmed) return fsRootOf(path)
  return /^[A-Za-z]:$/.test(cut) ? `${cut}/` : cut === '' ? '/' : cut
}

// Same {plugin, key} as the copies the pane declares: the module scan wants the atom spelled in the file that uses it.
export const repoPin = atom({ plugin: 'trailhead', key: 'repoPin' } as const, null as RepoPin | null)

// Machinery, not drawn: survives a /clear, which empties the atom while the session stays in its repo.
let remembered: RepoPin | null = null

// The checkout's own root: `git rev-parse --show-toplevel` in the session's directory, the same one
// `$.session.repo()` reads, so root and remote always name one checkout. null when it cannot be read;
// the caller falls back.
export async function toplevelOf($: EngineInterface): Promise<string | null> {
  try {
    const out = await $.process.run(await gitCmd($, ['rev-parse', '--show-toplevel']), { cwd: await $.session.cwd(), timeoutMs: 5_000 })
    const top = out.stdout.trim()
    return out.exitCode === 0 && isAbsoluteRoot(top) ? top : null
  } catch {
    return null
  }
}

// The repo as git answers it, for when the host's `session.repo()` has nothing (#299): the two outputs
// of `git rev-parse --show-toplevel` and `git remote get-url origin`. null outside a repo; a repo with
// no origin has a null remote (no usable pin, so the last one stays).
type GitOut = { exitCode: number; stdout: string }
export const repoFromGit = (top: GitOut | null, origin: GitOut | null): RepoRead | null => {
  const root = top !== null && top.exitCode === 0 ? top.stdout.trim() : ''
  if (!isAbsoluteRoot(root)) return null
  const remote = origin !== null && origin.exitCode === 0 ? origin.stdout.trim() : ''
  return { root, remote: remote === '' ? null : remote }
}

// The fallback read: null outside a repo (no second spawn then); `toplevel` is the root git just gave.
async function gitRepo($: EngineInterface): Promise<{ repo: RepoRead; toplevel: string } | null> {
  try {
    const cwd = await $.session.cwd()
    const run = async (args: string[]) => $.process.run(await gitCmd($, args), { cwd, timeoutMs: 5_000 })
    const top = await run(['rev-parse', '--show-toplevel'])
    if (repoFromGit(top, null) === null) return null
    const repo = repoFromGit(top, await run(['remote', 'get-url', 'origin']))
    return repo === null ? null : { repo, toplevel: repo.root }
  } catch {
    return null
  }
}

// The repo the session is in: the host's answer, else git's (#299). `toplevel` comes with it only on the
// git path, where it is already read; a throw of the host read reaches the caller. The git fallback covers
// a host whose `repo()` stays null for a repo created mid-session (anthropics/claude-code#104070): keep it
// while hosts without the upstream fix are supported, even once a fixed release ships.
export async function currentRepo($: EngineInterface): Promise<{ repo: RepoRead | null; toplevel: string | null }> {
  const host = await $.session.repo()
  if (host !== null) return { repo: host, toplevel: null }
  return (await gitRepo($)) ?? { repo: null, toplevel: null }
}

// github.com is served by gh as it is; any other host only once `gh auth status --hostname <host>` succeeds
// (an Enterprise host the person logged in to). A success is kept for the life of the module (the
// session's start hooks of the pane and the band both refresh, so it is not reset there). A failure is
// kept only HOST_RETRY_MS: it may be a network blip or a login still to come, so it is asked again
// later. A check that could not run at all is not kept, so it is tried again.
const GITHUB_HOST = 'github.com'
const HOST_RETRY_MS = 60_000
// true: served; a number: the time the last check failed.
const servedHosts = new Map<string, true | number>()

async function isServed($: EngineInterface, host: string, cwd: string): Promise<boolean> {
  if (host === GITHUB_HOST) return true
  const known = servedHosts.get(host)
  if (known === true) return true
  const now = await $.clock.now()
  if (known !== undefined && now - known < HOST_RETRY_MS) return false
  try {
    const out = await $.process.run(['gh', 'auth', 'status', '--hostname', host], { cwd, timeoutMs: 10_000 })
    servedHosts.set(host, out.exitCode === 0 ? true : now)
    return out.exitCode === 0
  } catch {
    return false
  }
}

// The pinned checkout deleted under the session (a finished worktree, a removed clone): the pin moves to a live
// checkout of the same repo (#347). Preferred in order: the main working tree, another worktree, the sibling
// clone itself. Candidates are the repo's root as the host knows it and the folders beside the dead root; every
// probe is `git -C <path>` from the filesystem root it lives under, never a spawn in the dead directory. null when
// nothing is left.
const MAX_SIBLINGS = 100

async function checkoutOf($: EngineInterface, path: string, key: string): Promise<string | null> {
  try {
    const run = async (args: string[]) => $.process.run(await gitCmd($, ['-C', path, ...args]), { cwd: fsRootOf(path), timeoutMs: 5_000 })
    const top = await run(['rev-parse', '--show-toplevel'])
    if (top.exitCode !== 0 || !isAbsoluteRoot(top.stdout.trim())) return null
    const origin = await run(['remote', 'get-url', 'origin'])
    const id = remoteId(origin.exitCode === 0 ? origin.stdout : null)
    return id !== null && `${id.host}/${id.slug}` === key ? top.stdout.trim() : null
  } catch {
    return null
  }
}

async function exists($: EngineInterface, path: string): Promise<boolean> {
  try {
    return await $.fs.exists(path)
  } catch {
    return true // unreadable: do not move the pin on a guess
  }
}

async function siblingsOf($: EngineInterface, dir: string): Promise<string[]> {
  try {
    const entries = await $.fs.list(dir)
    return entries.filter(e => e.kind === 'dir' && !e.name.startsWith('.')).slice(0, MAX_SIBLINGS).map(e => `${dir.replace(/\/+$/, '')}/${e.name}`)
  } catch {
    return []
  }
}

async function liveCheckout($: EngineInterface, pin: RepoPin): Promise<string | null> {
  const key = pinKey(pin)
  const seeds: string[] = []
  try {
    const host = await $.session.repo()
    if (host !== null && !sameRoot(host.root, pin.root)) seeds.push(host.root)
  } catch {
    // The host read failed: the neighbours still answer.
  }
  seeds.push(...(await siblingsOf($, parentOf(pin.root))))
  for (const seed of seeds) {
    if (sameRoot(seed, pin.root) || !(await exists($, seed))) continue
    const top = await checkoutOf($, seed, key)
    if (top === null) continue
    // The seed's own worktree list names the main tree first, then the others.
    const listed = await (async () => {
      try {
        return await $.process.run(await gitCmd($, ['-C', top, 'worktree', 'list', '--porcelain']), { cwd: fsRootOf(top), timeoutMs: 5_000 })
      } catch {
        return null
      }
    })()
    const paths = listed !== null && listed.exitCode === 0 ? parseWorktreeBranches(listed.stdout).map(w => w.path) : []
    for (const path of [...paths, top]) {
      if (sameRoot(path, pin.root) || !(await exists($, path))) continue
      const checkout = path === top ? top : await checkoutOf($, path, key)
      if (checkout !== null) return checkout
    }
  }
  return null
}

// The pin as it stands, or the live checkout of its repo when its root is gone. Both outcomes are cached per
// repo and dead root, since the host's memoized repo keeps naming the dead root and every refresh asks again: a hit
// is revalidated by one exists check, a miss is not searched again within RELOCATE_RETRY_MS (a search spawns git
// per sibling). Reset at a session start.
const RELOCATE_RETRY_MS = 60_000
const missed = new Map<string, number>()
const relocated = new Map<string, string>()
const relocationKey = (pin: RepoPin): string => `${pinKey(pin)}|${comparableRoot(pin.root)}`

export async function livePin($: EngineInterface, pin: RepoPin): Promise<RepoPin> {
  if (await exists($, pin.root)) return pin
  const key = relocationKey(pin)
  const known = relocated.get(key)
  if (known !== undefined) {
    if (await exists($, known)) return { ...pin, root: known }
    relocated.delete(key)
  }
  const now = await $.clock.now().catch(() => null)
  const last = missed.get(key)
  if (now !== null && last !== undefined && now - last < RELOCATE_RETRY_MS) return pin
  const root = await liveCheckout($, pin).catch(() => null)
  if (root === null) {
    if (now !== null) missed.set(key, now)
    return pin
  }
  missed.delete(key)
  relocated.set(key, root)
  return { ...pin, root }
}

// Checks the working copy now and pins what it finds; a failed read keeps the last pin. The host's
// `session.repo()` can stay null for a repo created mid-session, so git in the cwd answers then (#299). A session
// start begins from nothing: the pin of an earlier session is not this one's.
export async function refreshPin($: EngineInterface, init: { isStart?: boolean; onMove?: (pin: RepoPin | null) => Promise<void> } = {}): Promise<RepoPin | null> {
  if (init.isStart === true) {
    missed.clear()
    relocated.clear()
  }
  const stored = await read($, repoPin)
  const current = init.isStart === true ? null : (stored ?? remembered)
  let repo: RepoRead | null = null
  let toplevel: string | null = null
  try {
    const found = await currentRepo($)
    repo = found.repo
    const id = remoteId(repo?.remote ?? null)
    if (repo !== null && id !== null) {
      toplevel = found.toplevel ?? (await toplevelOf($))
      // A host gh cannot serve is no usable remote: the last pin stays.
      if (!(await isServed($, id.host, toplevel ?? repo.root))) repo = null
    }
  } catch {
    // Unreadable repo: keep the last pin.
  }
  const next = nextPin(current, repo, toplevel)
  // The pin, kept or freshly read (the host's memoized repo can keep naming a deleted root), may be gone.
  const pin = next === null ? null : await livePin($, next)
  remembered = pin
  if (!sameValue(stored, pin)) {
    // Right before the atom changes, whoever moves it, so what was read for the old pin goes no later than the change.
    await init.onMove?.(pin)
    await update($, repoPin, () => pin)
  }
  return pin
}
