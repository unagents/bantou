#!/usr/bin/env node
// 合成試験用の偽 claude（stream-json）。本物の claude は起動しない。
//
// 起動:
//   --resume <id>  → session_id をその id にする。id が missing なら stderr に
//     "No conversation found with session ID: missing" を書いて code 1（stdout は出さない）。
//   --session-id <id> → --resume が無いとき session_id にする。
//   どちらも無ければ session_id は sess-new。
//
// 制御（agent-bridge の control-channel / 既存 fake-claude-*.mjs と同じ行）:
//   起動直後に system/init。control_request initialize は success（capabilities）。
//   その他の control_request は success。ただし hold 中の interrupt は success のあと
//   result(subtype error_during_execution, terminal_reason aborted_streaming, is_error true)。
//   normalize.ts はこの形を interrupted と見なす。公開 I/F では type:'aborted' に写し、'interrupted' は出さない。
//
// 発言（user.message.content の文字列、または text block の連結）:
//   ask      Bash の can_use_tool（permission_suggestions 付き）。control_response の behavior と
//            updatedPermissions の有無を assistant の文にして result(success)。
//   question AskUserQuestion の can_use_tool。updatedInput.answers を assistant の文にして result(success)。
//   hold     assistant を 1 つ出して result を返さない。interrupt 後は以降の発言に通常どおり答える。
//   usage    assistant のあと result(success)。usage と context_window を載せる。
//            実装は contextTokens = input_tokens + cache_creation_input_tokens + cache_read_input_tokens
//            （111+4+3=118）、contextWindow = context_window（200000）に写す。
//   __newsession__ session_id を sess-2 に替えて init を出し直し、result(success)。以後の行は sess-2。
//   __argv__ 受けた argv（process.argv.slice(2)）を assistant の文にする。
//   その他   echo:<text> して result(success)。
//
// 観測: BANTOU_FAKE_STATE があれば {script, argv, sessionId, controls, pid} を書く。
// controls には受けた control_request / control_response を順に足す。
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const resume = flag("--resume");
if (resume === "missing") {
  process.stderr.write("No conversation found with session ID: missing\n");
  process.exit(1);
}
let sid = resume ?? flag("--session-id") ?? "sess-new";
const statePath = process.env.BANTOU_FAKE_STATE;
const controls = [];
const persist = () => {
  if (!statePath) return;
  writeFileSync(statePath, JSON.stringify({
    script: process.argv[1],
    argv,
    sessionId: sid,
    controls,
    pid: process.pid,
  }));
};
persist();

const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
let n = 0;
const asst = (t) => out({
  type: "assistant",
  session_id: sid,
  message: { id: "m" + (++n), role: "assistant", content: [{ type: "text", text: t }] },
});
const success = (result) => out({
  type: "result", subtype: "success", is_error: false, session_id: sid, result,
});

out({ type: "system", subtype: "init", session_id: sid, model: "fake", permissionMode: "default", argv });

let holding = false;
let ask = null;

function textOf(v) {
  const m = v.message;
  if (typeof m === "string") return m;
  const c = (m && typeof m === "object" ? m.content : undefined) ?? v.content ?? v.prompt ?? v.text;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("");
}

function replyOf(v) {
  const body = v.response && typeof v.response === "object" ? v.response.response ?? v.response : {};
  const raw = JSON.stringify(v);
  return {
    behavior: typeof body.behavior === "string" ? body.behavior : undefined,
    hasPerm: Object.prototype.hasOwnProperty.call(body, "updatedPermissions") || raw.includes('"updatedPermissions"'),
    answers: body.updatedInput && typeof body.updatedInput === "object" ? body.updatedInput.answers : undefined,
  };
}

function ack(v, response) {
  out({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: response ?? {} } });
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (trimmed === "") return;
  let v;
  try { v = JSON.parse(trimmed); } catch { return; }
  if (v.type === "control_request") {
    controls.push(v);
    persist();
    const sub = v.request && v.request.subtype;
    if (sub === "interrupt" && holding) {
      holding = false;
      ack(v, {});
      out({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        session_id: sid,
        terminal_reason: "aborted_streaming",
        result: "aborted",
      });
      return;
    }
    ack(v, sub === "initialize" ? { capabilities: ["msg_lifecycle_v1"], commands: [] } : {});
    return;
  }
  if (v.type === "control_response") {
    controls.push(v);
    persist();
    if (!ask) return;
    const id = v.response && v.response.request_id;
    if (ask.id && id && id !== ask.id) return;
    const info = replyOf(v);
    const kind = ask.kind;
    ask = null;
    if (kind === "question") {
      asst("answers:" + JSON.stringify(info.answers === undefined ? null : info.answers));
      success("answers");
    } else {
      asst("behavior:" + (info.behavior ?? "missing") + " updatedPermissions:" + (info.hasPerm ? "yes" : "no"));
      success("asked");
    }
    return;
  }
  if (v.type !== "user") return;
  const t = textOf(v).trim();
  if (t === "ask") {
    const id = "cu-" + (++n);
    ask = { id, kind: "ask" };
    out({
      type: "control_request",
      request_id: id,
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "ls" },
        tool_use_id: "tu-ask",
        description: "list files",
        permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "session" }],
      },
    });
    return;
  }
  if (t === "question") {
    const id = "cu-q-" + (++n);
    ask = { id, kind: "question" };
    out({
      type: "control_request",
      request_id: id,
      request: {
        subtype: "can_use_tool",
        tool_name: "AskUserQuestion",
        input: { questions: [{ question: "Q1" }] },
        tool_use_id: "tu-q",
      },
    });
    return;
  }
  if (t === "hold") {
    holding = true;
    asst("holding");
    return;
  }
  if (t === "usage") {
    asst("usage");
    out({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: sid,
      result: "usage",
      usage: { input_tokens: 111, output_tokens: 22, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 },
      context_window: 200000,
    });
    return;
  }
  if (t === "__newsession__") {
    // /clear 相当: 以後の行を新しい session_id で出す
    sid = "sess-2";
    out({ type: "system", subtype: "init", session_id: sid, model: "fake", permissionMode: "default" });
    asst("switched");
    success("switched");
    return;
  }
  if (t === "__argv__") {
    asst("argv:" + JSON.stringify(argv));
    success("argv");
    return;
  }
  asst("echo:" + t);
  success("echo:" + t);
});
rl.on("close", () => process.exit(0));
