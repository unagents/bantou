# bantou message protocol (MVP)

Work sessions talk to bantou through agent-messenger. bantou is registered
on the broker as a plain HTTP peer named `bantou-core`. The broker is found
with agent-messenger's own discovery order; bantou has no connection setting. Send with the messenger `send_message`
tool, `to = "bantou-core"`, and put **one JSON object** in the text.

This document covers the messenger protocol `bantou` and agent ↔ center
(MCP tools, see "center tools"). The Cork-format task messages
(`task` / `ask` / `ping`) and their storage were removed.

## Messenger protocol `bantou`

The protocol definition is `packages/protocol/messenger/protocol.json`
and `PROTOCOL.md`. It is the agent-messenger protocol version (`2.6.0`).
Changing the definition needs a new protocol
`version` (same name and version with other content is `PROTOCOL_CONFLICT`).

**Version rule.** The registered definition is `messenger/protocol.json` (compared after parsing, so whitespace does not count) plus `messenger/PROTOCOL.md` (every byte counts). The hash is `sha256(canonicalJSON({manifest, doc}))`, the same as the broker computes. Any change to either file, even an optional field or a wording fix, changes the hash: raise `version` in `protocol.json` and `MESSENGER_PROTOCOL.version` (`src/server.ts`) and add one `"<version>": "<hash>"` line to `messenger/versions.json`. `packages/protocol/test/versions.test.mjs` fails when the current definition does not match the hash recorded for the current version. A change that touches neither file (types, guards, this document) needs no new version. Why: on 2026-11-11 two servers registered `bantou@1.8.0` with different hashes and the broker refused the later one (`PROTOCOL_CONFLICT`), which then dropped out of discovery.

- Registration: on start the server calls `setProtocol(<dir>)` with the
  `protocol/` directory shipped in the npm package, and `unsetProtocol` on exit.
  If the registration fails, the server logs it and keeps serving by name.
- Discovery: `list_peers` with `protocol: "bantou"` returns the server. Peer
  ids change on re-registration, so resolve before each send.
- `meta`: send with `meta: {protocol: "bantou", version}` (version = the
  version the discovered peer declares). The server replies to the sender with
  the same meta. The server processes messages whose `meta.protocol` is
  `bantou`.
- If the versions differ, agent-messenger prefixes the text of the server's
  messages to the center with a line `[agent-messenger warning] ...`; the
  center strips such lines before parsing. The text a server receives is not
  prefixed (`packages/server/test/server/utils/bantou/protocol-compat.test.ts`
  checks it against a real broker with the bundled client 0.10.0; the same
  scenario gave the same result with client and broker 0.12.3 on 2026-12-02,
  run once by hand and not kept as a test; rerun the test when the messenger
  libraries are upgraded).

### 2.1.0: where the center is (`center`, `center-info`)

Design and decisions: `docs/design/protocol-center-endpoint.md`. 2.1.0 only adds to 2.0.0.

| item | meaning |
|---|---|
| launch `ws` | Required, unchanged: one URL of the center's worker ws. A 2.0.0 server uses only this. A 2.1.0 server uses it only when `center` is absent. Its host is the center's `publicHost` when set, otherwise the first candidate |
| launch `center` (optional) | A `center` with another shape does not drop the launch: the server logs one line and handles it as a launch without `center` (uses `ws`). `{ hosts, port, token }`: every address the center can be reached at (IP strings; IPv6 without brackets), the center's http port, and the token of the worker ws (the derived token, the same value as in `ws`). The ws URL of a host is `ws://<host>:<port>/ws/worker?token=<token>`; the path is fixed |
| `center-info` (center → server) | `{protocol, callType: "status", order: "center-info", center}`. Sent to the servers in the center's records (`remotes.json`) when the center starts and when its addresses change, and as the answer to the question below. No answer |
| `center-info` (server → center) | The same without `center`: the server asks where the center is. Sent when the server starts (to every center it remembers) and when it could not connect to any candidate (once, until it connects again or the candidates change). The center answers only servers in its records |

- The server keeps the latest `center` per center name (the sender of the message) in `<workspace>/centers.json`. A launch with `center` and a `center-info` replace it; a launch without `center` removes it.
- Each time the worker's tracker connects, it opens the ws on all candidates at once, uses the first that opens and closes the others. Running workers and workers resumed by `answer` / `approve` / `reject` use the latest candidates too: when the kept `center` is replaced and the URL in use is not among the new candidates, the tracker closes that connection and reconnects at once.
- A sender without a name is not remembered (its `center` is used for that launch only).
- Compatibility: a 2.0.0 server ignores `center` and `center-info` and writes to `ws`; a 2.1.0 server with a 2.0.0 center uses `ws` as the only candidate. Servers of both versions register side by side on one broker and both appear in `server_list`.
- Not changed: the `schema` URL of a launch has one host (the same as `ws`) and is not resolved through the candidates.

### 2.2.0: `schema` without the token

2.2.0 only drops a requirement of 2.1.0.

- launch `schema` is `{type: "http", url, headers?}`: `type` and `url` are required, `headers` is optional (an object when present). `headers.Authorization` is no longer required.
- The center no longer puts `headers.Authorization` in the `schema` of a launch and its `/mcp/schemas` accepts requests with or without `Authorization`.
- The server accepts `schema` with or without `headers` and passes only the `url` of the received `schema` to openspec as the `schemaSource` query of its connection URL (openspec-mcp 10.0.0). `schema.headers` is not forwarded. The old `x-schema-discovery` header is removed everywhere (openspec-mcp 10.0.0 no longer reads it, and sending both is an error); the center gives openspec the same `schemaSource` query on the connection URL it puts in a session's mcp-config and on its own connection for the change list. A `schemaSource` already written in `openspecUrl` is replaced by the center's value, and none is added when the center's host is not decided.
- Compatibility: a 2.1.0 server does not take a launch whose `schema` has no `headers.Authorization` as a launch and drops it (`packages/protocol/test/compat.test.mjs`). A 2.2.0 server takes a launch from a 2.1.0 center (`schema` with `Authorization`).

### 2.3.0: `workerArgs` (arguments added to the worker's claude)

User's decision D60. 2.3.0 only adds to 2.2.0.

- launch `workerArgs` (optional): an array of strings (none contains NUL; an empty string is allowed). A launch whose `workerArgs` has another shape is not a launch (like `model` and `schema`).
- The center keeps one line of text in the center-wide settings (`workerArgs` in `center-settings.json`, GraphQL `CenterSettings.workerArgs` / `CenterSettingsInput.workerArgs`, the settings screen). On each launch it splits the text on spaces, tabs and newlines; text in `'…'` or `"…"` stays in one argument (`--settings '{"a":1}'` is two arguments), quotes next to other text join it (`--x="a b"` is `--x=a b`), `''` is one empty argument, `\` is not special. An unclosed quote or NUL is refused on save and, if it is in the file, stops the launch with an error. Empty or only spaces: the launch has no `workerArgs` (the item is left out, so the launch is the same as from a 2.2.0 center).
- The server adds the arguments as-is after `session.extraArgs` and before `--model`, `--session-id` / `--resume` and `--` (never after `--`). An argument that takes one value (`--settings` and so on) given again in `workerArgs` comes later than the server's own and the extraArgs one; the launch `model` (`--model`) comes after `workerArgs`. The server keeps `workerArgs` in the worker's record (`state.json` `worker_args`) and adds the same arguments when it resumes that worker (`answer` / `approve` / `reject`), even if the center-wide value changed since.
- No check of the content: anyone who can change the center-wide settings can pass any argument to claude on the servers' hosts.
- Compatibility: a 2.2.0 server takes a launch with `workerArgs` as a launch and does not use it (`additionalProperties: true`; `packages/protocol/test/compat.test.mjs` with `test/fixtures/v2.2.0`). A 2.3.0 server with a 2.2.0 center (no `workerArgs`) starts claude with the same arguments as before.

## center tools

The center is an MCP server (stdio transport). An
agent calls its tools to run `claude remote-control` per project and to operate
caps and workers on servers. Config: `~/.config/bantou/center.json`.
Tool outputs are JSON text. A failure sets `isError`.

| tool | input | output |
|---|---|---|
| `rc_list` | none | list of remote-control records |
| `rc_start` | `project`, `resume?` (`true`: `--continue`, plain start when it cannot resume) | remote-control record |
| `rc_stop` | `project` | remote-control record |
| `rc_status` | `project` | remote-control record |
| `server_list` | none | `[{ name, connected, reachable, peerId, serverPeer }]` |
| `remote_send` | `server`, `model?`, `prompt` | `{ remote_id, server, model, sent: true }` |
| `remote_create` | same | alias of `remote_send` (same handling) |
| `worker_reply` | `server`, `session_id`, `order`, `content?` | `{ server, session_id, order, sent: true }` (also on `/mcp` for the desktop) |
| `remote_stop` | `server` | `{ remote_id, server, sent, forgotten, note? }`. `sent: false, forgotten: true` (with `note`): the server's name is not in the table of the broker the center is connected to (the server is stopped, is off the broker for a moment, or its name changed), so the stop was not sent and only the center's record was removed. The worker was not stopped; when the server is back under the same name, another `remote_stop` stops it |
| `remote_list` | `include_out_of_scope?` (`owner?` on `/mcp`) | `RemoteView[]`: `remote_id`, `session`, `server`, `serverName`, `server_label`, `state`, `finishedAt?`, `model`, `createdAt`, `owners` |
| `remote_wait` | `remote_id?` (`<parent-id>@<server>`), `server?`, `timeout_sec?` | the `RemoteView` |
| `approval_request` | `question`, `options[]`, `operation`, `target?` (string map) | the new record, status `asked`. Accepts and returns at once. One waiting question per session (a second is refused with `BUSY`). `/mcp/session` only |
| `approval_get` | `id?` (default: the session's latest) | the record `{ id, status, option?, resolvedBy?, resolvedAt?, digest, ... }`, re-verified against the ledger. Does not wait. The only thing a cap treats as an approval is a record with `status: "approved"` whose chosen `option` is the go-ahead option (any option chosen gives `approved`, including "no"). `/mcp/session` only (own records) |
| `approval_ack` | `id`, `action` (`act` \| `decline`), `reason?` (`mismatch` \| `superseded` \| `unclear` \| `safety` \| `blocked`; required for `decline`) | the record, status `acted` or `declined`. `/mcp/session` only |
| `approval_check` | `operation`, `target?`, `option` (required: the option that means "go ahead") | `{ found, approvals: [{ id, option, resolvedAt, digest }] }`: approved (or acted) records of this session whose operation and target match exactly. `/mcp/session` only |
| `approval_withdraw` | `id` | the record, status `withdrawn` (only while `asked`). `/mcp/session` only |
| `approval_list` | `status[]?` (default `asked`), `session?` | the ledger records. Read only; `/mcp` (every key kind). There is no tool to confirm or revoke: that is the GraphQL mutations `resolveApproval` / `rejectApproval` / `revokeApproval`, callable only with a `desktop` key |

Approval ledger record: `id`, `session`, `question`, `options`, `operation`, `target`, `digest` (SHA-256 of question, options, operation, target), `status` (`asked` → `approved` / `rejected` → `acted` / `declined`; `withdrawn`; `revoked`), `askedAt`, and when set `option`, `resolvedBy` (`{ kind: desktop | mcp, id }`), `resolvedAt`, `revokedBy`, `revokedAt`, `withdrawnAt`, `ackedAt`, `declineReason`, `sessionGoneAt` (set when the session was deleted: the record is no longer reachable by name and never matches `approval_check`; the row stays). The ledger is `approvals.jsonl` in the center's state dir (append only). See `docs/design/approval-via-center.md`.

The `ws` and the `center` in a launch carry a token derived from the center token (HMAC, valid on `/ws/worker` only); the raw center token is still accepted on `/ws/worker` for older servers and workers.

Client keys have a kind: `POST /auth/key` with no body (or `{"kind":"desktop"}`) issues a `desktop` key, `{"kind":"mcp"}` an `mcp` key. The configured token and keys issued before kinds existed are `desktop`. Outside the configured IP range the request is refused, except that a caller authenticated as `desktop` may obtain an `mcp` key.

Remote-control record:

| key | meaning |
|---|---|
| `project` | project name |
| `path` | project directory |
| `state` | `stopped`, `starting`, `connected` or `error` |
| `pid` | process id of `claude remote-control` |
| `sessionUrl` / `environmentUrl` | URLs reported by remote-control |
| `restarts` | restart count |
| `lastExit` | last exit information |
| `lastError` | last error. Optional |
| `startedAt` | start time |
| `args` | arguments of the process |
| `auth` | the claude's auth state read from the pty (wrapper sessions): `ok`, `login_required` (`Please run /login` shown), `keychain_locked` (`/login` could not be saved). Back to `ok` at each start |
| `loginUrl` | the `/login` URL while a login is in progress, else null |
| `loginError` | why the last `/login` failed (`Invalid code`, `Couldn't save your login`), else null |

Session login (`session_login` `{ name }` → `{ name, loginUrl }`, `session_login_code` `{ name, code }` → `{ name, ok, auth, error }`)
types `/login` into the session's pty and waits for the URL, then for the result; see `packages/center/README.md`.
The center's `GET /events` reports `{"reason":"changed","name"}` when `auth` / `loginUrl` / `loginError` change.


### 2.5.0: `agentSelection` of launch, `workerCapabilities` of server-info (Issue #42)

Adds only optional items. Spec of record: `packages/protocol/messenger/PROTOCOL.md`; types and guards in `packages/protocol/src`. 2.4.0's definition and hash are unchanged.

- server-info `workerCapabilities?: { launchSchemaVersion: 1, agents: [{ pluginId, models: [{ modelId, label }], defaultModelId? }] }`. Only what the server can use now, `agents` in pluginId order, `models` in the catalog's order. At most 16 agents and 200 models each. The server puts no credential, external path or process setup in it, under any key. `defaultModelId` is in `models`; ids are valid and unique.
- Keys of `workerCapabilities` the receiver does not know are ignored (a later version may add some); a known key in another shape makes the whole value invalid, the same as absent. `readWorkerCapabilities(v)` returns a copy with the known keys only (or `undefined`): the center uses it before it shows, stores or checks the value. `agentSelection` stays strict (an unknown key is refused).
- **No `workerCapabilities` = a server that cannot be sent a selection.** The center judges by this, not by a version number: a server can declare 2.5.0 without it (the contract is in, the server's wiring of Issue #9 is not), and such a server runs a launch with `agentSelection` as Claude. So do not publish a release with protocol 2.5.0 before the server's wiring (#9) is in.
- launch `agentSelection?: { version: 1, pluginId, modelId, agentOptions?: {} }`. Both ids required; `agentOptions` only empty; unknown keys, `version` other than 1, and `model` / `workerArgs` together with it (whatever their value, also a malformed one) are refused. No place for raw CLI arguments, env, executable path, credential or permission. A launch without `agentSelection` is the 2.4.0 launch, same meaning.
- **A present but invalid `agentSelection` is never run as an old launch.** `classifyLaunch(v)` / `parseLaunch(text)` return `launch` / `invalid-selection { parentId, reason }` / `not-launch`. The server answers the parent `parentId` with a failure and `reason` (`AgentSelectionRejectReason`): `malformed`, `unsupported-version`, `unknown-plugin`, `unavailable-plugin`, `unknown-model`, `legacy-conflict`. The guard returns `malformed` / `unsupported-version` / `legacy-conflict`; `checkAgentSelection` returns `unknown-plugin` / `unknown-model`; `unavailable-plugin` is for the server when a listed plugin cannot start. `isLaunchMessage` / `parseServerMessage` are false / `undefined` for an invalid selection (as for any non-launch), so a server that wants to answer must use `parseLaunch`.
- `checkAgentSelection(capabilities, selection)` → `{ ok: true }` or `{ ok: false, reason }`, used by the center before sending and by the server on receipt. `capabilities` absent or malformed → `unsupported-server`: do not send. **An explicit selection is never rewritten into `model`**; only a launch without selection is sent in the old form.
- Compatibility: an older server (2.3.0 / 2.4.0) does not refuse a launch with `agentSelection`: it reads it as a launch, ignores the item and runs Claude. So the center sends it only after server-info showed the pair in `workerCapabilities`. An older reader of server-info ignores `workerCapabilities`. Checked in `packages/protocol/test/compat.test.mjs` with `test/fixtures/v2.3.0` / `v2.4.0`.


### 2.6.0: launch schema version 2 and catalog sync shells (external plugin catalog, Issue #80)

Adds only optional items and new orders. Spec of record: `packages/protocol/messenger/PROTOCOL.md`; types and guards in `packages/protocol/src`; the catalog spec is `packages/agent-bridge/docs/external-plugin-catalog.md` §2.3 / §4 / §5. 2.5.0's definition and hash are unchanged (fixed in `packages/protocol/test/fixtures/v2.5.0`); `agentSelection` version 1 and `workerCapabilities.launchSchemaVersion` 1 stay as they are. The protocol only types the JSON shell and the required keys; the catalog body is checked by agent-bridge's contract (protocol does not import agent-bridge).

- launch `agentSelection` version 2: `{ version: 2, pluginId, modelId, pluginVersion (exact SemVer, required), catalogRevision (integer, required), agentOptions?: {} (allowed set empty) }`. No config body, source, credential or start command. Unknown keys are refused.
- launch `requestId` (required with a version 2 selection): the request id the server uses to prevent a double start. Without it the launch is `invalid-selection` / `malformed`.
- server-info `workerCapabilities.launchSchemaVersions?: number[]` (contains 1; 2 = accepts the version 2 selection) and `catalogSync?: { version: 1 }`. `checkAgentSelection` returns `unsupported-server` for a version 2 selection unless `launchSchemaVersions` has 2; `supportsLaunchSchema` / `supportsCatalogSync` judge by capabilities, not by a version number. An older server does not refuse a version 2 launch by itself: never send it without the capability.
- sync: `catalog-sync` (center → server notice `{ catalogId, revision }`), `catalog-query` (server → center; first time no catalogId/revision, after that the applied pair), `catalog-response` (center → server, same `requestId`: `unchanged` / `delta` (`fromRevision` < `revision`, `changes` with `upsert` / `disable` / `remove`) / `snapshot`; `delta` and `snapshot` carry the required `schemaVersion` = the catalog body's schema version, the same value as Center's CatalogV1 `schemaVersion`, now 1; `unchanged` carries none), `catalog-state` (server → center: applied `catalogId` / `revision` and per plugin `ready` / `preparing` / `failed` + `reason`, apart). A notice received is not an applied state.
- launch refusal reasons (`LaunchRefusalReason`, `isLaunchRefusalReason`): `preparing`, `revision-unmatched` (re-check with the same `requestId`), `model-retired`, `unsupported`, `fetch-failed`, `disabled`, `auth-missing`. The message that carries them is not defined in this version.
- catalog entry body (Issue #84, types and guards only; the wire shell and the 2.6.0 hash were unchanged at that point; Issue EP-84 then added `schemaVersion` to the 2.6.0 definition, which is unpublished, so the 2.6.0 hash was updated): `CatalogEntry` / `isCatalogEntry` has the same shape as Center's catalog entry (`CatalogPlugin` of agent-bridge `contract/catalog-v1.ts`; Center is the master and protocol follows it). `enabled`, `source` = `{ type: "https", url }` (HTTPS version-list URL, no userinfo / query / fragment; unknown fields refused; the same one form as Center's source), exact SemVer `pluginVersion`, `artifacts` (`{ target: { os, cpu, libc?, runtime? }, artifactId, sha256 }`; `artifactId` = the version list's `archive` string as written (relative, not starting with `//`; or absolute: starts with `https://`, parses with `new URL`, has a host, no userinfo; `//…` and any other scheme are refused, `https://` / `https://[bad` / `https://h:99999/a` too), 1..2048 chars, no whitespace / control chars, no `?` / `#`; `os` = `aix` / `android` / `darwin` / `freebsd` / `linux` / `openbsd` / `sunos` / `win32` (the same 8 words as Kuroco contract target.ts; others such as `cygwin` / `haiku` / `netbsd` are refused), `cpu` = `arm` / `arm64` / `ia32` / `loong64` / `mips` / `mipsel` / `ppc64` / `riscv64` / `s390x` / `x64` (the same 10 words as Kuroco; others such as `ppc` / `s390` are refused), `libc` = `glibc` / `musl` (only when `os` is `linux`; any other `os` with `libc` is refused), `runtime` = `node` / `bun`, `libc` / `runtime` optional (absent = any), unknown keys refused; SHA-256 = 64 lowercase hex; at least one; each target (same os / cpu / libc / runtime) once; still required when `enabled` is false), SemVer `contractVersion`, typed `execution` (`modes` = `interactive` / `worker` without duplicates, `startupTimeoutMs` = integer 1000..600000, `settingsSchemaVersion` = 1, `settings` = non-secret string / number / boolean values (a string value that looks like a secret, e.g. `sk-…`, is refused: the same `SECRET_VALUE_RE` as Center); no env / shell / command / path / credential / apiKey / ref). There is no `info` on the wire (Issue #80: Center keeps info; the Server prepares the same source / version / hash itself). There is no per-entry `schemaVersion` (Center's entry has none): the catalog's own schema version is the `schemaVersion` of the snapshot / delta response (not of an entry), checked by `checkCatalogResponse`. The keys are checked at any depth, case-insensitively: `env` / `path` / `ref` / `shell` / `command` / `executablepath` / `auth` are refused on an exact match after normalizing (lower case, without `_` `-` `.` and whitespace; `pathPrefix` passes); other secret-like names follow Center's `isSecretKey` word by word (camelCase / snake_case / kebab-case split into words): `secret(s)` / `password(s)` / `passwd` / `passphrase(s)` / `credential(s)` / `auth` / `authorization` / `apikey` / `api key` / `privatekey` / `private key` / `accesskey` / `access key` and a trailing `token(s)` are refused (`apiToken`, `clientSecret`, `authMode`), while a token count / limit (`maxTokens`, `tokenLimit`, `maxOutputTokens`) passes. The keys are closed (Issue #80 §2: an unknown field is not applied): entry = `pluginId` / `enabled` / `source` / `pluginVersion` / `artifacts` / `contractVersion` / `execution` (no `info`); each artifact = `target` / `artifactId` / `sha256` (no `url`: the artifact id is the version list's archive reference, resolved against `source`); `execution` = `modes` / `startupTimeoutMs` / `settingsSchemaVersion` / `settings`; `target` = `os` / `cpu` / `libc` / `runtime`. Fetch, verification, placement and manifest reading are not here: they belong to the host's Kuroco runtime.
- who and which revision may be applied (Issue #84): `checkCatalogResponse` (only the registered center; the `requestId` in flight; not older than the applied revision; a `snapshot` / `delta` whose `schemaVersion` is not the supported one (`CATALOG_SCHEMA_VERSION` = 1) is `unsupported-schema` and not applied; `unchanged` only for the applied pair; `delta` only on the exact applied `fromRevision`, else `needs-snapshot`) and `checkCatalogSyncNotice` (only the registered center; the same catalog with a revision not newer than the applied one is `up-to-date`). Applied `catalog-state.revision` and the plugins' `state` are separate fields: a notice or a ready plugin is not an applied revision.
- Compatibility: checked in `packages/protocol/test/compat.test.mjs` with `test/fixtures/v2.5.0`.
