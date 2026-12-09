# bantou message protocol (MVP)

Work sessions talk to bantou through agent-messenger. bantou is registered
on the broker as a plain HTTP peer named `bantou-core`. The broker is found
with agent-messenger's own discovery order; bantou has no connection setting. Send with the messenger `send_message`
tool, `to = "bantou-core"`, and put **one JSON object** in the text.

This document covers two message families: work session ↔ `bantou-core`
(`task` / `ask` / `ping`), and agent ↔ center (MCP tools,
see "center tools").

## Common fields

| key | required | meaning |
|---|---|---|
| `bantou` | yes | protocol version, always `1` |
| `type` | yes | `ask` or `task` |
| `task_id` | yes | stable task id = frontmatter `id` of the task md. `[A-Za-z0-9_-]` only |
| `session` | no | session name (= tag). Defaults to the sender's messenger name |

## `task` — create / update a task

```json
{"bantou":1,"type":"task","task_id":"t-cr001","title":"xlsx 取込の列マッピング","status":"Doing"}
```

- Unknown `task_id`: a Cork-format md is created (`<title>.md`, frontmatter
  `id` / `status` / `order` / `tags: [session]` / `date`).
- `body` (what the work is: goal, concrete work, done condition) becomes the
  md body; sending it again replaces the body.
- Known `task_id`: `status` (and `body` if given) is updated. The title (= file name) is
  never changed by messages.

## `ask` — wait for the user's reply

```json
{
  "bantou": 1,
  "type": "ask",
  "task_id": "t-cr001",
  "title": "xlsx 取込の列マッピング",
  "question": "期間列の形式が混在している。どう扱うか。",
  "options": [
    {"label": "両形式をパースする", "description": "取込漏れなし"},
    {"label": "パース失敗行はスキップ", "description": "後で手直し"}
  ]
}
```

- The task shows a waiting icon. `options` may be empty (free answer only).
- The user can always answer with free text instead of an option.

## `ping` — work is running

While it works on a task registered to bantou, the session runs `/loop` with a
5 minute interval (`/loop 5m ...`) and calls the messenger `send_ping` tool,
`to = "bantou-core"`, every 5 minutes. The ping carries the `task_id` (or the
title) of the task being worked on. The session stops the loop when the task is
done.

- bantou finds the task by id, then by exact title, and sets a 5 minute timer
  for it. Each new ping resets the timer to 5 minutes.
- On the board, a working task with a live timer shows a spinning icon. The
  icon stops when the timer runs out.
- A ping without a task id / title, or naming no known task, is ignored.
- Timers are kept in memory only; they are gone after bantou restarts.
- The ping payload is read from the message `text`, then from `subject`
  (messenger has not fixed the field name yet; `ping_subject` in `broker.rs`).

## Reply from bantou

When the user decides, bantou sends plain text back to the asking peer
(`from_name` of the `ask`):

```
【ユーザー回答（原文）】
<the user's answer as typed / the chosen option label>

【bantou 指示】
<instruction written by the bantou responder>
```

## Non-JSON messages

Anything that is not a `bantou: 1` envelope is appended to
`~/.local/share/bantou/<workspace-key>/inbox.jsonl` and not shown on the board (MVP).
Pings (`mode: "ping"`) are never stored there.

## Storage

| path | content |
|---|---|
| `<workspace>/*.md` | Cork-format tasks (+ frontmatter `id`) |
| `<workspace>/.cork.json` | Cork status list (read only) |
| `~/.local/share/bantou/<workspace-key>/threads/<task_id>.json` | waiting thread + timeline + responder session id |
| `~/.local/share/bantou/<workspace-key>/inbox.jsonl` | non-envelope messages |

`<workspace-key>` is the workspace path with `/` replaced by `-`. bantou writes
nothing into the workspace except Cork task md files.

## Messenger protocol `bantou`

The protocol definition is `packages/protocol/messenger/protocol.json`
and `PROTOCOL.md`. It is the agent-messenger protocol version (`2.3.0`).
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

