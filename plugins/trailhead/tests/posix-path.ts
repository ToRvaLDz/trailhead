// Test helper: on Windows the engine resolves `$.fs` / `process.run` paths to the host's native
// absolute form (`/repo/x` -> `C:\repo\x`, `/` -> `C:\`) before the `on(...)` fake sees them. This maps
// them back to the POSIX spelling the fakes are keyed on; it is a no-op on POSIX input (#430).
export const posixPath = (path: string): string => path.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/')

// The same for an optional cwd (a `process.run` with no cwd of its own stays undefined).
export const posixCwd = (cwd: string | undefined): string | undefined => (cwd === undefined ? undefined : posixPath(cwd))
