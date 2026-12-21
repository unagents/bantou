# Managed runner: known limits

The managed runner (`src/runner/`) runs an external plugin in a child process of the same OS user as the host.

## Known limit: package-read credential files

The package-fetch credential files (`~/.config/bantou/package-read.json`, `~/.npmrc`) can be read by the execution child, because it runs as the same OS user.
The runner removes these credentials from the child's environment (names, patterns, values equal to the file's secrets, and `scheme://user[:pass]@host` values), but it does **not** isolate them by OS permissions.

## What the runner does narrow

The child asks the host for `deps` over a pipe. The host only answers within the run's scope. This keeps the host's own authority from widening to the child:

- hooks: only functions the host marked (`$fn` paths), found through own properties only.
- `credentials.resolve`: only the run's `profileRef`.
- `resolveExecutable`: only the manifest's `entrypoint.cliName` (cli-adapter) and the names the host passes in `allowedExecutables` (e.g. `claude`, `codex`). Any other name is `permission_denied`. If the host has no `deps.resolveExecutable`, the host resolves the name itself (Claude: its usual PATH → login-shell search; others: PATH), so a plugin that finds its CLI on its own is still launched through the host's resolution.
- `cli.launch`: only a command the host resolved (above) or the cli-adapter's manifest `cliName` resolved on the child's PATH (the name is the manifest's, never the child's claim); cwd within `request.cwd`; env within `request.env`.
- `fs`: `plan.dir` and `request.cwd` (read, write, exists); `exists` only for host-resolved executables. The path must be absolute and have no `..` segment. It is checked after resolving symlinks, and the **resolved** path (not the original string) is what is passed to `deps.fs`.
- capabilities come from the manifest and the host, never from the child's reply.

## Known limit: check-then-use (TOCTOU)

The fs check and the use are two steps. Between the check and `deps.fs`, the child (same OS user) can replace a path component in `plan.dir` / `request.cwd` with a symlink that leaves the roots. The runner passes the resolved path, which narrows the window to the components of that resolved path, but it does not hold a file descriptor or use `O_NOFOLLOW`/`openat` for the check and the use together. The same applies to a resolved executable that is replaced after resolution. This is not isolated by OS permissions either; the child can read what the same OS user can read.

## Host requirement: `allowedExecutables` per plugin

When Center / Server pass `deps.resolveExecutable`, they must also pass `allowedExecutables` for each plugin. Without it the probe fails with `permission_denied`.

| plugin | `allowedExecutables` |
|--------|----------------------|
| claude | `["claude"]` |
| codex  | `["codex"]` |
