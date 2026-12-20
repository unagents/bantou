# bantou protocol v2

A center sends messages to a server, and the server answers or asks the center. The only destinations are a center and a server. The body never names a server or a worker. All messages are one JSON object in the message text. The schemas are in `protocol.json`.

## Meta

Send every message with `meta: {protocol: "bantou", version: "<protocol version>"}`. `version` is the registered protocol version (`protocol.json`, now `2.4.0`). The body field `protocol` is always `"bantou"`.

## Messages (center to server)

- `launch`: `{"protocol":"bantou","callType":"invoke","order":"launch","parent-id":"<cap name>","model":"<worker model>","prompt":"<the work>","ws":"<destination of the center's ws>","center":{"hosts":["<address>"],"port":<port>,"token":"<token>"},"schema":{"type":"http","url":"<URL of the center's /mcp/schemas>"},"workerArgs":["<argument>"]}`. Starts a worker. `ws` is required: one URL of the center's worker ws. `center` is optional (see Center below); when present the server uses it and not `ws`, and when absent (a 2.0.0 center) the server uses `ws` as the only candidate. A `center` with another shape is ignored: the launch is handled as a launch without `center` (the server uses `ws`). `model` is optional; when present it matches `^[A-Za-z0-9._\[\]][A-Za-z0-9._\[\]-]*$`, and when absent the server does not pass `--model`. `schema` is optional; when present it is where the center's schema server is (`type` is `http`, `url` is a non-empty string, `headers` is optional and, when present, an object); the server passes only `url` to openspec-mcp, as the `schemaSource` query of its connection URL. A launch whose `schema` has another shape is not a launch. `workerArgs` is optional; when present it is an array of strings (none contains NUL), and the server adds them as-is to the worker's claude (each item is one argument) after its own extra arguments and before `--model`, `--session-id` / `--resume` and `--`; the server uses the same `workerArgs` when it resumes that worker. A launch whose `workerArgs` has another shape is not a launch.
- `stop`: `{"protocol":"bantou","callType":"invoke","order":"stop","parent-id":"<cap name>"}`.
- `max-parallel` (2.4.0): `{"protocol":"bantou","callType":"invoke","order":"max-parallel","requestId":"<unique id>","maxParallel":<integer 1-32 or null>}`. `requestId` is required: a non-empty string the center makes unique per request; the server returns it in the answer, and the center takes only the answer with the same `requestId` as the answer to that request. Sets the worker parallelism of the server (`session.maxParallel` in its config.json; `null` removes the key = back to the default 6). The server writes config.json (other keys kept) and uses the new value from the next decision to start a worker, without a restart; lowering it does not stop running workers, raising it starts waiting work at once. Any other value (out of range, not an integer, a string) is not written: the server answers `ok: false`. The server answers with the message below.
- `answer`: `{"protocol":"bantou","callType":"reply","order":"answer","session-id":"<id>","content":"<the answer>"}`.
- `approve`: `{"protocol":"bantou","callType":"reply","order":"approve","session-id":"<id>"}`.
- `reject`: `{"protocol":"bantou","callType":"reply","order":"reject","session-id":"<id>"}`.
- `server-info`: `{"protocol":"bantou","callType":"status","order":"server-info"}`. The server answers with the message below.
- `center-info`: `{"protocol":"bantou","callType":"status","order":"center-info","center":{"hosts":["<address>"],"port":<port>,"token":"<token>"}}`. Where the center is now. The center sends it when it starts, when its addresses change, and as the answer to the server's `center-info` question. The server does not answer.

## Messages (server to center)

- `server-info` answer (to the sender of server-info): `{"protocol":"bantou","callType":"status","order":"server-info","version":"<npm bantou version, x.y.z>","maxParallel":{"setting":<integer or null>,"default":6,"effective":<integer>}}`. `maxParallel` (2.4.0) is the worker parallelism: `setting` is `session.maxParallel` in config.json (`null` when not set), `default` is the value when not set, `effective` is the value in effect. A server without `maxParallel` (older than 2.4.0) does not understand `max-parallel`.
- `max-parallel` answer (2.4.0, to the sender of max-parallel): `{"protocol":"bantou","callType":"invoke","order":"max-parallel","requestId":"<the requestId of the order>","ok":true,"maxParallel":{"setting":<integer or null>,"default":6,"effective":<integer>}}`, or when not changed `{"protocol":"bantou","callType":"invoke","order":"max-parallel","requestId":"<the requestId of the order>","ok":false,"error":"<why>","maxParallel":{...the unchanged state}}`.
- `center-info` question (to a center the server remembers): `{"protocol":"bantou","callType":"status","order":"center-info"}` (no `center`). The server sends it when it starts and when it could not connect to any candidate. The center answers with `center-info` above.

## Center

`center` is where the center is: `hosts` is the list of candidate addresses (at least one non-empty string; IP addresses, IPv6 without brackets; a DNS name only when the user configured one), `port` is the center's http port (1-65535), `token` is the token of the worker ws. The worker ws URL of a host is `ws://<host>:<port>/ws/worker?token=<token>` (an IPv6 host in brackets). The path `/ws/worker` is fixed.

The server keeps the latest `center` per center name (the name of the sender of the message). A `launch` with `center` and a `center-info` both replace it; a `launch` without `center` removes it. Every time the worker's tracker connects, it opens the ws on all candidates at once, uses the first that opens and closes the others.

## callType

`callType` is `invoke`, `reply`, `status` or `exec`. `exec` is accepted as a callType but its `order` is not defined: a message with it is ignored.

## Notes

- A message that does not match one of the 11 shapes above is ignored (this includes every message of protocol 1.x).
- The peer id changes when a peer re-registers; answers go to the sender's current peer id.
- Changing this definition requires a new `version` (same name and version with different content is a PROTOCOL_CONFLICT).
