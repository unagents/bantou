# Managed runner: known limits

The managed runner (`src/runner/`) runs an external plugin in a child process of the same OS user as the host.

## Known limit: package-read credential files

The package-fetch credential files (`~/.config/bantou/package-read.json`, `~/.npmrc`) can be read by the execution child, because it runs as the same OS user.
The runner removes these credentials from the child's environment (names, patterns, values equal to the file's secrets, and `scheme://user[:pass]@host` values), but it does **not** isolate them by OS permissions.

## What the runner does narrow

The child asks the host for `deps` over a pipe. The host only answers within the run's scope. This keeps the host's own authority from widening to the child:

- hooks: only functions the host marked (`$fn` paths), found through own properties only.
- `credentials.resolve`: only the run's `profileRef`.
- `cli.launch`: only a command the host resolved (`deps.resolveExecutable`) or the cli-adapter's `cliName` resolved on the child's PATH; cwd within `request.cwd`; env within `request.env`.
- `fs`: `plan.dir` and `request.cwd` (read, write, exists); `exists` only for host-resolved executables.
- capabilities come from the manifest and the host, never from the child's reply.
