# bantou-web

The bantou web app: a Nitro (Nuxt) backend behind Cloudflare Access (the guard) that talks to a bantou center, plus the SPA.

## Install and run

Requires Node.js 22 or later.

```bash
npm install --prefix <install-dir> bantou-web
<install-dir>/node_modules/.bin/bantou-web --config /abs/path/to/web.json
```

- `bantou-web --config <path>` starts the server with the config file (the path is made absolute and passed in `BANTOU_WEB_CONFIG`; the values never go into the environment or the command line).
- `bantou-web --version`, `bantou-web --help`.
- A missing `--config`, or a config file that does not exist or cannot be read, prints one line with the reason and exits non-zero (token values are never printed).

## Config file

JSON, mode `600`. All values below are placeholders.

```json
{
  "center": { "url": "https://center.example.invalid/mcp", "token": "<center-token>" },
  "listen": { "host": "127.0.0.1", "port": 3000 },
  "guard": {
    "team": "<team>",
    "aud": "<aud-tag>",
    "allowedEmails": ["user@example.invalid"],
    "proxyKey": "<proxy-key>"
  }
}
```

| key | required | meaning |
|---|---|---|
| `center.url` / `center.token` | yes | the center (`http(s)` URL, no userinfo) and its Bearer token |
| `listen.host` / `listen.port` | set them | listen address and port. Set `127.0.0.1`; the Nitro default is all interfaces |
| `mcpAppSandbox` | optional | the origin that shows MCP Apps: `url`, `parentOrigin`, and `port` (served by this process) or `external: true` (served by the Cloudflare Worker of `build:sandbox-worker`). Without it the Web shows no App. See `docs/ops/web-setup/mcp-app-sandbox.md` before setting it |
| `guard.team` / `guard.aud` | yes | Cloudflare Access team name and application AUD tag |
| `guard.allowedEmails` | yes | allowed emails (array), checked in addition to Access |
| `guard.proxyKey` | yes | shared key the reverse proxy sends in `X-Bantou-Proxy-Key` |
| `guard.certsUrl` | no | override for the signing-key URL (tests only) |

`bantou-web --config` checks the file before starting: an invalid file (an unknown key, a missing `listen.port`, a `center.token` shorter than 12 characters, a bad URL, ...) prints one line per problem and exits with a non-zero code without listening. Every request fails with 500 (nothing runs unguarded) only when a guard value (`team`, `aud`, `allowedEmails`, `proxyKey`) is missing, or when `.output` is started directly without the bin; only in that direct start, with no config file, the server reads the env (`CENTER_URL`, `CF_TEAM`, ...). Every route, `/api/health` included, needs the proxy key and a valid Access JWT. Full setup (systemd, nginx, checks): `docs/ops/web-install.md` in the repository.

## Develop

`bun install`, then in `packages/web`: `bun run build`, `bun run test`, `bun run typecheck`.

## e2e

`bun run e2e` (in `packages/web`) builds the backend (`nuxt build`) and runs Playwright against it, with a fake center (`e2e/stack.ts`) answering GraphQL. Run it before publishing. The fake center is checked against the real center schema (`e2e/schema-check.ts`): a field that differs from the schema fails the run.
Set `CHROMIUM_PATH` to use an existing chromium (headless shell).
