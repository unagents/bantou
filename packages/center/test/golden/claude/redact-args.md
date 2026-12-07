## args of a full launch -> redactSessionArgs (and status.args must be equal)
[
 "--cols",
 "120",
 "--rows",
 "40",
 "--",
 "fake-claude",
 "--remote-control",
 "pm1-cap",
 "--permission-mode",
 "plan",
 "--append-system-prompt",
 "<11 文字>",
 "--mcp-config",
 "<mcp: plain-http, plain-sse, plain-stdio, legacy-auth, own-extra, bantou-coordinator, openspec, bantou-messenger, bantou, memory>",
 "--settings",
 "{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"outputStyle\":\"bantou\",\"permissions\":{\"allow\":[\"mcp__plain-http__*\",\"mcp__plain-sse__*\",\"mcp__plain-stdio__*\",\"mcp__legacy-auth__*\",\"mcp__own-extra__*\",\"mcp__bantou-coordinator__*\",\"mcp__openspec__*\",\"mcp__bantou-messenger__*\",\"mcp__bantou__*\",\"mcp__memory__*\"],\"deny\":[\"mcp__legacy-auth__danger\",\"mcp__legacy-auth__wild*\"],\"additionalDirectories\":[\"/ref/a\"]}}",
 "--",
 "<12 文字>"
]
## no secrets
["--cols","120","--","claude","--remote-control","x"]
=> ["--cols","120","--","claude","--remote-control","x"]
## prompt after the 2nd `--`
["--cols","1","--","claude","--","秘密の指示"]
=> ["--cols","1","--","claude","--","<5 文字>"]
## only one `--` (not a prompt)
["--","claude","keep"]
=> ["--","claude","keep"]
## 2nd `--` is last (nothing to hide)
["--","claude","--"]
=> ["--","claude","--"]
## append-system-prompt
["--append-system-prompt","abc"]
=> ["--append-system-prompt","<3 文字>"]
## mcp-config valid
["--mcp-config","{\"mcpServers\":{\"a\":{\"url\":\"SECRETVAL\"},\"b\":{}}}"]
=> ["--mcp-config","<mcp: a, b>"]
## mcp-config invalid json
["--mcp-config","{not json SECRETVAL"]
=> ["--mcp-config","<mcp: ?>"]
## mcp-config array
["--mcp-config","[\"SECRETVAL\"]"]
=> ["--mcp-config","<mcp: ?>"]
## mcp-config servers is array
["--mcp-config","{\"mcpServers\":[1]}"]
=> ["--mcp-config","<mcp: ?>"]
## mcp-config without servers
["--mcp-config","{}"]
=> ["--mcp-config","<mcp: ?>"]
## flag at the end without value
["--x","--mcp-config"]
=> ["--x","--mcp-config"]
## settings is not redacted
["--settings","{\"statusLine\":1}"]
=> ["--settings","{\"statusLine\":1}"]
## multibyte length counted in characters
["--append-system-prompt","あいう"]
=> ["--append-system-prompt","<3 文字>"]
