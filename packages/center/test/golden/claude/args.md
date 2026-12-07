## mode=acceptEdits resume=false prompt=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "acceptEdits"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","acceptEdits","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=acceptEdits resume=false prompt=yes
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "acceptEdits"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--"
  "最初の指示\n二行目 -- --flag"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","acceptEdits","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--","<19 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=acceptEdits resume=true prompt=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "acceptEdits"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","acceptEdits","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=acceptEdits resume=true prompt=yes
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "acceptEdits"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
  "--"
  "最初の指示\n二行目 -- --flag"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","acceptEdits","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue","--","<19 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=auto resume=false prompt=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "auto"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","auto","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=auto resume=false prompt=yes
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "auto"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--"
  "最初の指示\n二行目 -- --flag"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","auto","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--","<19 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=auto resume=true prompt=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "auto"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","auto","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=auto resume=true prompt=yes
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "auto"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
  "--"
  "最初の指示\n二行目 -- --flag"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","auto","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue","--","<19 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=bypassPermissions resume=false prompt=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "bypassPermissions"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","bypassPermissions","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=bypassPermissions resume=false prompt=yes
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "bypassPermissions"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--"
  "最初の指示\n二行目 -- --flag"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","bypassPermissions","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--","<19 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=bypassPermissions resume=true prompt=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "bypassPermissions"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","bypassPermissions","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=bypassPermissions resume=true prompt=yes
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "bypassPermissions"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
  "--"
  "最初の指示\n二行目 -- --flag"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","bypassPermissions","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue","--","<19 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=default resume=false prompt=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "default"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","default","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=default resume=false prompt=yes
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "default"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--"
  "最初の指示\n二行目 -- --flag"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","default","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--","<19 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=default resume=true prompt=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "default"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","default","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=default resume=true prompt=yes
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "default"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
  "--"
  "最初の指示\n二行目 -- --flag"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","default","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue","--","<19 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=dontAsk resume=false prompt=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "dontAsk"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","dontAsk","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=dontAsk resume=false prompt=yes
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "dontAsk"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--"
  "最初の指示\n二行目 -- --flag"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","dontAsk","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--","<19 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=dontAsk resume=true prompt=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "dontAsk"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","dontAsk","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=dontAsk resume=true prompt=yes
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "dontAsk"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
  "--"
  "最初の指示\n二行目 -- --flag"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","dontAsk","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue","--","<19 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=plan resume=false prompt=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=plan resume=false prompt=yes
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--"
  "最初の指示\n二行目 -- --flag"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--","<19 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=plan resume=true prompt=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue"]
status.instructions: false  systemInstructions: ["fake@1"]

## mode=plan resume=true prompt=yes
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
  "--"
  "最初の指示\n二行目 -- --flag"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue","--","<19 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## model=opus resume=false
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--model"
  "opus"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--model","opus","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## model=opus resume=true
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--model"
  "opus"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--model","opus","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue"]
status.instructions: false  systemInstructions: ["fake@1"]

## add-dir none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## add-dir 1 (common only)
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"],\"additionalDirectories\":[\"/ref/a\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## add-dir 1 (own only)
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"],\"additionalDirectories\":[\"/ref/b\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## add-dir many (common + own, overlap /ref/a)
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"],\"additionalDirectories\":[\"/ref/a\",\"/ref/c\",\"/ref/b\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## output-style own
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"outputStyle\":\"bantou\",\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## output-style common only
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"outputStyle\":\"bantou\",\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## output-style own wins over common
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"outputStyle\":\"bantou\",\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## instructions none system=fake
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## instructions common-only system=fake
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]\n\ncommon rule"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<21 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: true  systemInstructions: ["fake@1"]

## instructions own-only system=fake
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]\n\nown rule"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<18 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: true  systemInstructions: ["fake@1"]

## instructions both system=fake
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]\n\ncommon rule\n\nown rule\n二行目"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<35 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: true  systemInstructions: ["fake@1"]

## instructions none system=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: null

## instructions common-only system=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "common rule"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<11 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: true  systemInstructions: null

## instructions own-only system=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "own rule"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: true  systemInstructions: null

## instructions both system=none
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "common rule\n\nown rule\n二行目"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<25 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: true  systemInstructions: null

## no mcp url (stdio)
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger>","--settings","{\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## no mcp url + output-style
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger>","--settings","{\"outputStyle\":\"bantou\",\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## real system + instructions both
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "<SYSTEM-INSTRUCTIONS {\"session\":\"pm1\",\"memory\":true,\"coordinator\":false,\"resession\":true,\"servers\":[\"srv-a\"]}>\n\ncommon rule\n\nown rule"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<6247 文字>","--mcp-config","<mcp: bantou-messenger, bantou, memory>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\",\"mcp__memory__*\"]}}"]
status.instructions: true  systemInstructions: ["base-spec@1","master-cap-role@8","master-cap-availability@2","memory@1","resession@3"]

## fallback: --continue early exit -> plain start
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
launch 2: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}"]
status.instructions: false  systemInstructions: ["fake@1"]

## fallback with prompt (prompt carried over)
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
  "--"
  "引き継ぐ指示"
launch 2: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--"
  "引き継ぐ指示"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--","<6 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## auto restart (new conversation, continueOnRestart default)
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
launch 2: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue"]
status.instructions: false  systemInstructions: ["fake@1"]

## auto restart: unwritten prompt is carried over
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--"
  "一回だけの指示"
launch 2: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--"
  "一回だけの指示"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--","<7 文字>"]
status.instructions: false  systemInstructions: ["fake@1"]

## auto restart after the prompt was written: prompt not carried
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--"
  "一回だけの指示"
launch 2: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "plan"
  "--append-system-prompt"
  "SYS[pm1]"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","plan","--append-system-prompt","<8 文字>","--mcp-config","<mcp: bantou-messenger, bantou>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\"]}}","--continue"]
status.instructions: false  systemInstructions: ["fake@1"]

## everything
launch 1: command=/fake/bantou-pty-wrapper cwd=<PROJECT>
args:
  "--cols"
  "120"
  "--rows"
  "40"
  "--"
  "fake-claude"
  "--remote-control"
  "pm1-cap"
  "--permission-mode"
  "bypassPermissions"
  "--model"
  "sonnet"
  "--append-system-prompt"
  "SYS[pm1]\n\nC\n\nO"
  "--mcp-config"
  <json>
  "--settings"
  <json>
  "--continue"
  "--"
  "go"
status.args: ["--cols","120","--rows","40","--","fake-claude","--remote-control","pm1-cap","--permission-mode","bypassPermissions","--model","sonnet","--append-system-prompt","<14 文字>","--mcp-config","<mcp: bantou-messenger, bantou, memory>","--settings","{\"statusLine\":{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'status-line' '--url' 'http://127.0.0.1:4567/sessions/pm1/status-line'\"},\"hooks\":{\"SessionStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"UserPromptSubmit\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PreToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUse\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PostToolUseFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionRequest\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"PermissionDenied\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Notification\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"StopFailure\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"timeout\":10}]}],\"SubagentStart\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}],\"SubagentStop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"'/fake/bantou-center' 'hook' '--url' 'http://127.0.0.1:4567/sessions/pm1/hook'\",\"async\":true,\"timeout\":10}]}]},\"outputStyle\":\"bantou\",\"permissions\":{\"allow\":[\"mcp__bantou-messenger__*\",\"mcp__bantou__*\",\"mcp__memory__*\"],\"additionalDirectories\":[\"/ref/a\",\"/ref/b\"]}}","--continue","--","<2 文字>"]
status.instructions: true  systemInstructions: ["fake@1"]
