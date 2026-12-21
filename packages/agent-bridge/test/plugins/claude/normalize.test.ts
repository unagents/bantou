import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createNormalizer, TRUNCATE_KEEP_BYTES, type NormalizedOutput, type UnsequencedEvent } from "../../../src/plugins/claude/normalize.ts";
import { classifyStreamLine } from "../../../src/plugins/claude/stream-types.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", "conversation", name), "utf8").split("\n");
const events = (out: NormalizedOutput[]) => out.flatMap((o) => (o.type === "event" ? [o.event] : []));
const strip = (e: UnsequencedEvent) => {
  const { at: _a, sessionId: _s, ...rest } = e;
  return rest;
};

function runFixture() {
  const n = createNormalizer({ now: () => 1000 });
  const out = fixture("stream-basic.jsonl").flatMap((l) => n.pushText(l));
  return { n, out };
}

test("fixture の行の列から期待の event 列（seq は付けない）", () => {
  const { out } = runFixture();
  const evs = events(out);
  for (const e of evs) {
    assert.equal(e.sessionId, "s-1");
    assert.equal(e.at, 1000);
    assert.equal("seq" in e, false);
  }
  assert.deepEqual(evs.map(strip), [
    { kind: "status", state: "running", model: "claude-test", permissionMode: "default" },
    { kind: "assistant_block", messageId: "msg_1", index: 0, block: "thinking", text: "", thinkingTokens: 42 },
    { kind: "assistant_block", messageId: "msg_1", index: 1, block: "text", text: "見てみます" },
    { kind: "tool_call", toolUseId: "toolu_1", name: "Task", input: { description: "調べ物", prompt: "作り物" } },
    { kind: "task", taskId: "task_a", phase: "started", toolUseId: "toolu_1", summary: "調べ物" },
    { kind: "tool_call", toolUseId: "toolu_2", name: "Bash", input: { command: "ls" }, parentToolUseId: "toolu_1" },
    { kind: "tool_result", toolUseId: "toolu_2", content: "a.txt", isError: false, parentToolUseId: "toolu_1" },
    { kind: "task", taskId: "task_a", phase: "notification", toolUseId: "toolu_1", summary: "終わった" },
    { kind: "tool_result", toolUseId: "toolu_1", content: [{ type: "text", text: "結果" }], isError: false },
    { kind: "ask", askId: "req_1", type: "question", toolName: "AskUserQuestion", input: { questions: [{ question: "どれ？" }] } },
    { kind: "ask", askId: "req_2", type: "plan", toolName: "ExitPlanMode", input: { plan: "作り物" } },
    { kind: "ask", askId: "req_3", type: "permission", toolName: "Bash", input: { command: "rm x" }, description: "消す", suggestions: [{ type: "addRules" }] },
    { kind: "ask_resolved", askId: "req_3", decision: "cancelled", by: { kind: "claude" } },
    { kind: "notice", level: "warn", code: "permission_denied", text: "道具 Write が拒否された" },
    { kind: "turn_end", result: "success" },
  ]);
});

test("partial の合成: 差分は partial で出し、確定の assistant で消える", () => {
  const n = createNormalizer();
  const lines = fixture("stream-basic.jsonl");
  const partials: NormalizedOutput[] = [];
  for (const l of lines.slice(0, 8)) partials.push(...n.pushText(l).filter((o) => o.type === "partial"));
  assert.deepEqual(
    partials.map((o) => (o.type === "partial" ? o.partial : null)),
    [
      { kind: "partial", sessionId: "s-1", messageId: "msg_1", index: 1, textDelta: "見て" },
      { kind: "partial", sessionId: "s-1", messageId: "msg_1", index: 1, textDelta: "みます" },
    ],
  );
  // 進行中の block の今の姿は差分を合わせた文
  assert.deepEqual(n.partials(), [{ kind: "partial", sessionId: "s-1", messageId: "msg_1", index: 1, textDelta: "見てみます" }]);
  const done = events(n.pushText(lines[8]!));
  assert.equal(done.length, 1);
  assert.equal(done[0]!.kind, "assistant_block");
  assert.deepEqual(n.partials(), []);
});

test("tool_call と tool_result の id が対になり、subagent の子は親の tool_use_id を持つ", () => {
  const evs = events(runFixture().out);
  const calls = evs.filter((e) => e.kind === "tool_call");
  const results = evs.filter((e) => e.kind === "tool_result");
  assert.deepEqual(calls.map((e) => e.kind === "tool_call" && e.toolUseId).sort(), results.map((e) => e.kind === "tool_result" && e.toolUseId).sort());
  const child = evs.filter((e) => (e.kind === "tool_call" || e.kind === "tool_result") && e.parentToolUseId === "toolu_1");
  assert.equal(child.length, 2);
  // 親の Task の tool_use と task の印
  assert.ok(evs.some((e) => e.kind === "task" && e.phase === "started"));
});

test("64 KiB 超の tool_result・tool_call.input は先頭 16 KiB と truncated", () => {
  const n = createNormalizer({ sessionId: "s-2" });
  const big = "あ".repeat(30000); // 90000 byte
  const [r] = events(
    n.push(classifyStreamLine({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: big, is_error: true }] } })),
  );
  assert.ok(r && r.kind === "tool_result");
  assert.equal(r.truncated, true);
  assert.equal(r.originalBytes, 90000);
  assert.equal(r.isError, true);
  assert.ok(typeof r.content === "string" && Buffer.byteLength(r.content) <= TRUNCATE_KEEP_BYTES);
  assert.equal((r.content as string).length, Math.floor(TRUNCATE_KEEP_BYTES / 3)); // 文字の途中で切らない
  assert.equal(r.sessionId, "s-2");

  const input = { content: "x".repeat(70 * 1024) };
  const [c] = events(n.push(classifyStreamLine({ type: "assistant", message: { id: "m", content: [{ type: "tool_use", id: "t2", name: "Write", input }] } })));
  assert.ok(c && c.kind === "tool_call");
  assert.equal(c.truncated, true);
  assert.equal(typeof c.input, "string");
  assert.equal(Buffer.byteLength(c.input as string), TRUNCATE_KEEP_BYTES);

  // 64 KiB 丁度は切らない
  const [ok] = events(n.push(classifyStreamLine({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t3", content: "y".repeat(64 * 1024) }] } })));
  assert.ok(ok && ok.kind === "tool_result");
  assert.equal(ok.truncated, undefined);
});

test("未知の行・JSON でない行・知らない system は notice（落とさない）、空行・hook は出さない", () => {
  const n = createNormalizer();
  const out = [
    ...n.pushText('{"type":"brand_new","x":1}'),
    ...n.pushText("not json"),
    ...n.pushText("[1,2]"),
    ...n.pushText('{"type":"system","subtype":"some_new_subtype"}'),
    ...n.pushText('{"type":"assistant"}'),
    ...n.pushText('{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","isUsingOverage":false,"overageStatus":"rejected"}}'),
    ...n.pushText("   "),
    ...n.pushText('{"type":"system","subtype":"hook_response"}'),
  ];
  assert.deepEqual(
    events(out).map((e) => (e.kind === "notice" ? [e.level, e.code, e.text] : e.kind)),
    [
      ["info", "unknown_line", "brand_new"],
      ["info", "unparsed_line", "not json"],
      ["info", "unknown_line", "(type 無し)"],
      ["info", "system:some_new_subtype", "some_new_subtype"],
      ["info", "unknown_line", "assistant"],
    ],
  );
});

test("login 切れ: assistant の authentication_failed は notice auth_required、result は turn_end error", () => {
  const n = createNormalizer();
  const evs = events([
    ...n.pushText('{"type":"assistant","message":{"id":"m9","content":[{"type":"text","text":"Not logged in"}]},"error":"authentication_failed","session_id":"s-3"}'),
    ...n.pushText('{"type":"result","subtype":"success","is_error":true,"result":"Not logged in","session_id":"s-3"}'),
    ...n.pushText('{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_streaming","session_id":"s-3"}'),
  ]).map(strip);
  assert.deepEqual(evs, [
    { kind: "notice", level: "error", code: "auth_required", text: "claude の login が切れている（authentication_failed）" },
    { kind: "assistant_block", messageId: "m9", index: 0, block: "text", text: "Not logged in" },
    { kind: "turn_end", result: "error", reason: "auth" },
    { kind: "turn_end", result: "interrupted", reason: "aborted_streaming" },
  ]);
});

test("答えた ask は後の control_cancel_request で cancelled にしない", () => {
  const n = createNormalizer();
  n.pushText('{"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{}}}');
  n.forgetAsk("r1");
  assert.deepEqual(n.pushText('{"type":"control_cancel_request","request_id":"r1"}'), []);
  // can_use_tool 以外の control_request は driver の物なので出さない
  assert.deepEqual(n.pushText('{"type":"control_request","request_id":"r2","request":{"subtype":"hook_callback"}}'), []);
});

test("system/status は notice にしない: permissionMode が在れば status（turn の途中は running、待機中は idle）、無ければ出さない", () => {
  const n = createNormalizer();
  const mode = '{"type":"system","subtype":"status","status":null,"permissionMode":"plan","session_id":"x"}';
  const idle = { kind: "status", state: "idle", permissionMode: "plan" };
  assert.deepEqual(events(n.pushText('{"type":"system","subtype":"status","status":"compacting","session_id":"x"}')), []);
  assert.deepEqual(events(n.pushText(mode)).map(strip), [idle]);
  n.pushText('{"type":"system","subtype":"init","session_id":"x"}');
  assert.deepEqual(events(n.pushText(mode)).map(strip), [{ kind: "status", state: "running", permissionMode: "plan" }]);
  n.pushText('{"type":"result","subtype":"success","session_id":"x"}');
  assert.deepEqual(events(n.pushText(mode)).map(strip), [idle]);
});

test("task: 実測の形（task_id と tool_use_id は別。task_updated は覚えた対応で toolUseId を埋める）", () => {
  const n = createNormalizer({ now: () => 1 });
  const put = (o: Record<string, unknown>) => events(n.pushText(JSON.stringify({ type: "system", session_id: "s", ...o }))).map(strip);
  assert.deepEqual(put({ subtype: "task_started", task_id: "a81055", run_id: "r", tool_use_id: "toolu_01K", description: "調べ物", subagent_type: "general-purpose" }), [
    { kind: "task", taskId: "a81055", phase: "started", toolUseId: "toolu_01K", summary: "調べ物" },
  ]);
  assert.deepEqual(put({ subtype: "task_updated", task_id: "a81055", patch: { status: "completed" } }), [
    { kind: "task", taskId: "a81055", phase: "updated", toolUseId: "toolu_01K" },
  ]);
  assert.deepEqual(put({ subtype: "task_notification", task_id: "a81055", tool_use_id: "toolu_01K", status: "completed", summary: "4" }), [
    { kind: "task", taskId: "a81055", phase: "notification", toolUseId: "toolu_01K", summary: "4", taskStatus: "completed" },
  ]);
  // 知らない task の updated は toolUseId 無し
  assert.deepEqual(put({ subtype: "task_updated", task_id: "zzz", patch: {} }), [{ kind: "task", taskId: "zzz", phase: "updated" }]);
});

test("知らない行の notice は type の名前だけ（生の JSON・利用制限の値を本文に入れない）、rate_limit_event は読み捨て", () => {
  const n = createNormalizer();
  const raw = '{"type":"rate_limit_event","rate_limit_info":{"overageStatus":"rejected","secret":"zzz"}}';
  assert.deepEqual(n.pushText(raw), []);
  const out = events(n.pushText('{"type":"brand_new","rate_limit_info":{"overageStatus":"rejected"}}'));
  assert.equal(out.length, 1);
  assert.equal(out[0]!.kind === "notice" && out[0]!.text, "brand_new");
});

test("system init の status は running（turn の始めに idle を出さない）", () => {
  const n = createNormalizer();
  const evs = events(n.pushText('{"type":"system","subtype":"init","model":"m","permissionMode":"default","session_id":"s-1"}'));
  assert.equal(evs.length, 1);
  assert.equal(evs[0]!.kind === "status" && evs[0]!.state, "running");
});

test("assistant の知らない block の notice は type の名前だけ（生の JSON を入れない）", () => {
  const n = createNormalizer();
  const out = events(n.pushText('{"type":"assistant","message":{"id":"m1","content":[{"type":"server_tool_use","secret":"SECRET-BODY"}]}}'));
  const notices = out.filter((e) => e.kind === "notice");
  assert.deepEqual(notices.map((e) => e.kind === "notice" && [e.code, e.text]), [["assistant_block:server_tool_use", "server_tool_use"]]);
  assert.ok(!JSON.stringify(out).includes("SECRET-BODY"));
});

test("isExternalUserLine: origin.kind human は自分の発言（外ではない）。live の normalizer も出さない", async () => {
  const { isExternalUserLine } = await import("../../../src/plugins/claude/normalize.ts");
  assert.equal(isExternalUserLine({ type: "user", origin: { kind: "human" } }), false);
  assert.equal(isExternalUserLine({ type: "user", origin: { kind: "peer" } }), true);
  assert.equal(isExternalUserLine({ type: "user", isSynthetic: true, origin: { kind: "human" } }), true);
});

test("system permission_check_status は text に status（checking / done）を入れる。知らない system は他の項目を text に添える", () => {
  const n = createNormalizer({ now: () => 1000 });
  const out = [
    ...n.pushText('{"type":"system","subtype":"permission_check_status","tool_use_id":"t","status":"checking","uuid":"u","session_id":"x"}'),
    ...n.pushText('{"type":"system","subtype":"permission_check_status","tool_use_id":"t","status":"done"}'),
    ...n.pushText('{"type":"system","subtype":"brand_new_one","foo":1,"uuid":"u"}'),
  ];
  assert.deepEqual(
    events(out).map((e) => (e.kind === "notice" ? [e.code, e.text] : e.kind)),
    [["system:permission_check_status", "checking"], ["system:permission_check_status", "done"], ["system:brand_new_one", "brand_new_one"]],
  );
});

test("知らない system の level（warning / error）は notice の level に残す", () => {
  const n = createNormalizer({ now: () => 1000 });
  const out = [
    ...n.pushText('{"type":"system","subtype":"new_a","level":"warning"}'),
    ...n.pushText('{"type":"system","subtype":"new_b","level":"error"}'),
    ...n.pushText('{"type":"system","subtype":"new_c","level":"info"}'),
    ...n.pushText('{"type":"system","subtype":"new_d"}'),
  ];
  assert.deepEqual(events(out).map((e) => (e.kind === "notice" ? e.level : e.kind)), ["warn", "error", "info", "info"]);
});

test("permission_check_status は tool_use_id・agent_id を添える（無ければ付けない）", () => {
  const n = createNormalizer({ now: () => 1 });
  const out = events([
    ...n.pushText('{"type":"system","subtype":"permission_check_status","tool_use_id":"t1","agent_id":"ag","status":"checking"}'),
    ...n.pushText('{"type":"system","subtype":"permission_check_status","status":"done"}'),
  ]);
  const [a, b] = out as unknown as Array<Record<string, unknown>>;
  assert.equal(a!.toolUseId, "t1");
  assert.equal(a!.agentId, "ag");
  assert.equal("toolUseId" in b!, false);
});

test("知らない system は決めた項目だけ（512 文字まで）。memory_* は名前だけ", () => {
  const n = createNormalizer({ now: () => 1 });
  const out = events([
    ...n.pushText(JSON.stringify({ type: "system", subtype: "new_x", content: "c", secret: "S", filename: "f.txt", reason: "r".repeat(2000) })),
    ...n.pushText(JSON.stringify({ type: "system", subtype: "memory_saved", content: "private", text: "t" })),
  ]) as unknown as Array<{ text: string }>;
  assert.ok(out[0]!.text.length <= 512);
  assert.ok(out[0]!.text.includes("content=c") && out[0]!.text.includes("filename=f.txt"));
  assert.equal(out[0]!.text.includes("S"), false);
  assert.equal(out[1]!.text, "memory_saved");
});

test("file_attachments_missing・files_persisted・plugin_install・圧縮の失敗は独立して出る", () => {
  const n = createNormalizer({ now: () => 1 });
  const pick = (o: object) => events(n.pushText(JSON.stringify({ type: "system", ...o }))) as unknown as Array<{ kind: string; level?: string; code?: string; text?: string }>;
  const miss = pick({ subtype: "file_attachments_missing", missing: [{ filename: "a.png", error: "too big" }] });
  assert.equal(miss[0]!.code, "system:file_attachments_missing");
  assert.ok(miss[0]!.text!.includes("添付を claude に渡せなかった") && miss[0]!.text!.includes("a.png") && miss[0]!.text!.includes("too big"));
  assert.deepEqual(pick({ subtype: "files_persisted", files: [{ filename: "ok" }], failed: [] }), []);
  const fp = pick({ subtype: "files_persisted", failed: [{ filename: "b.txt", error: "denied" }] });
  assert.equal(fp[0]!.level, "error");
  assert.ok(fp[0]!.text!.includes("file を保存できなかった") && fp[0]!.text!.includes("b.txt"));
  assert.equal(pick({ subtype: "plugin_install", status: "failed", error: "e" })[0]!.level, "error");
  assert.equal(pick({ subtype: "plugin_install", status: "installed" })[0]!.level, "info");
  const cf = pick({ subtype: "status", compact_error: "too long" });
  assert.equal(cf[0]!.code, "system:compact_failed");
  assert.ok(cf[0]!.text!.includes("会話の圧縮に失敗した") && cf[0]!.text!.includes("too long"));
  assert.equal(pick({ subtype: "status", compact_result: "failed" }).length, 1);
  assert.deepEqual(pick({ subtype: "status", compact_result: "success" }), []);
});

test("rate_limit_event: allowed は出さず、allowed 以外は日本語 1 行で、同じ状態が続く間は 1 回だけ", () => {
  const tz = process.env.TZ;
  process.env.TZ = "Asia/Tokyo"; // 戻る時刻は center の host の時間帯で出す。時間帯を固定して確かめる
  try {
  const n = createNormalizer();
  const line = (status: string, extra = "") => `{"type":"rate_limit_event","rate_limit_info":{"status":"${status}"${extra}}}`;
  assert.deepEqual(n.pushText(line("allowed")), []);
  const w1 = events(n.pushText(line("allowed_warning", ',"rateLimitType":"five_hour","resetsAt":1800000000')));
  assert.equal(w1.length, 1);
  const e1 = w1[0]!;
  assert.ok(e1.kind === "notice" && e1.level === "warn" && e1.code === "rate_limit");
  assert.equal(e1.kind === "notice" && e1.text, "使用量の上限に近い（01-15 17:00 に戻る）");
  assert.deepEqual(n.pushText(line("allowed_warning", ',"rateLimitType":"five_hour"')), []);
  const r = events(n.pushText(line("rejected", ',"rateLimitType":"five_hour"')));
  assert.equal(r.length, 1);
  assert.equal(r[0]!.kind === "notice" && r[0]!.text, "使用量の上限に達した");
  assert.deepEqual(n.pushText(line("allowed")), []);
  assert.equal(events(n.pushText(line("rejected", ',"rateLimitType":"five_hour"'))).length, 1);
  } finally {
    if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
  }
});

test("D132-3: result が空で errors だけの時も、errors を結んだ文で理由の種類を決める（提供元の文は reason に載せない）", () => {
  const refuse = "There's an issue with the selected model (m-x). It may not exist or you may not have access to it. PROVIDERWORD";
  const turnEnd = (o: Record<string, unknown>, modelValue: string | null = "m-x") => {
    const n = createNormalizer({ now: () => 1000, modelValue });
    const evs = events(n.pushText(JSON.stringify({ type: "result", subtype: "success", is_error: true, session_id: "s-1", ...o })));
    return evs.find((e) => e.kind === "turn_end") as { reason?: string } | undefined;
  };
  assert.equal(turnEnd({ result: refuse })?.reason, "model_refused:not_found");
  assert.equal(turnEnd({ result: "", errors: [refuse] })?.reason, "model_refused:not_found");
  assert.equal(turnEnd({ errors: ["x", refuse] })?.reason, "model_refused:not_found");
  assert.equal(turnEnd({ errors: ["Not logged in · Please run /login"] })?.reason, "auth");
  assert.equal(turnEnd({ result: "  ", errors: [refuse] })?.reason, "model_refused:not_found");
  assert.ok(!/PROVIDERWORD/.test(JSON.stringify(turnEnd({ errors: [refuse] }))));
});
