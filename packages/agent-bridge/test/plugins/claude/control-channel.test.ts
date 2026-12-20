/**
 * control の対応づけ（src/plugins/claude/control-channel.ts・capabilities.ts、計画の単位 B3）の test。
 * 本物の claude は起こさない。偽の claude（test/fixtures/fake-claude-control.mjs）を B2 の driver で起こす。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { startClaudeStream } from "../../../src/plugins/claude/stream-driver.ts";
import {
  createControlChannel,
  initializeControl,
  isUnsupportedResponse,
  type ControlChannelOptions,
  type IncomingControlRequest,
} from "../../../src/plugins/claude/control-channel.ts";
import { parseInitializeResponse } from "../../../src/plugins/claude/capabilities.ts";
import { classifyStreamLine, type ClassifiedStreamLine } from "../../../src/plugins/claude/stream-types.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-control.mjs", import.meta.url));

async function waitFor<T>(f: () => T | undefined, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("waitFor: 時間切れ");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function run(extra: Partial<ControlChannelOptions> = {}, env: Record<string, string> = {}) {
  const others: ClassifiedStreamLine[] = [];
  const holder: { ch?: ReturnType<typeof createControlChannel> } = {};
  const d = startClaudeStream({
    claudePath: process.execPath,
    prefixArgs: [FAKE],
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    onLine: (l) => {
      if (!holder.ch!.handleLine(l)) others.push(l);
    },
    onExit: (e) => holder.ch!.close(`exit ${e.code}`),
    closeGraceMs: 500,
    killGraceMs: 500,
  });
  const ch = createControlChannel({ send: (v) => d.send(v), ...extra });
  holder.ch = ch;
  const unknownOf = (type: string) => others.find((l) => l.kind === "unknown" && (l.line as { type?: unknown }).type === type)?.line as Record<string, unknown> | undefined;
  return { d, ch, others, unknownOf };
}

test("initialize → capabilities を覚え、interrupt・set_model・get_context_usage が往復する", async () => {
  const { d, ch } = run();
  try {
    const init = await initializeControl(ch);
    assert.equal(init.ok, true);
    if (!init.ok) return;
    const caps = init.response;
    assert.equal(ch.capabilities, caps);
    assert.equal(caps.account?.email, "a@example.invalid");
    assert.equal(caps.commands.length, 2);
    assert.equal(caps.remoteControlAvailable, false);
    assert.equal(caps.capabilitiesKnown, true);
    assert.equal(caps.version, "2.1.346");
    assert.equal(caps.hasFeature("interrupt_receipt_v1"), true);
    assert.equal(caps.hasFeature("lifecycle_idle_v1"), true);
    assert.equal(caps.hasFeature("interrupt"), false);
    // capabilities は機能の印。subtype の有無は呼ぶまで分からない
    assert.equal(caps.supports("interrupt"), "unknown");
    assert.equal(caps.supports("nope"), "unknown");

    assert.deepEqual(await ch.request("interrupt"), { ok: true, response: {} });
    assert.deepEqual(await ch.request("set_model", { model: "sonnet" }), { ok: true, response: { model: "sonnet" } });
    assert.deepEqual(await ch.request("get_context_usage"), { ok: true, response: { totalTokens: 1234, percentage: 5 } });
    assert.equal(ch.pendingCount, 0);
  } finally {
    await d.stop();
  }
});

test("unsupported_request は型どおりの unsupported になり、以後その機能は呼ばない", async () => {
  const { d, ch } = run({}, { FAKE_CAPS: "none" });
  try {
    const init = await initializeControl(ch);
    assert.equal(init.ok && init.response.capabilitiesKnown, false);
    assert.equal(ch.capabilities?.supports("get_session_messages"), "unknown");
    const r = await ch.request("get_session_messages");
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.kind, "unsupported");
      assert.equal(r.subtype, "get_session_messages");
    }
    assert.equal(ch.capabilities?.supports("get_session_messages"), "no");
  } finally {
    await d.stop();
  }
});

test("capabilities に interrupt の名前が無くても interrupt を送る", async () => {
  const writes: unknown[] = [];
  const ch = createControlChannel({ send: (v) => (writes.push(v), true) });
  ch.setCapabilities(parseInitializeResponse({ capabilities: ["interrupt_receipt_v1", "msg_lifecycle_v1"] }));
  const p = ch.request("interrupt");
  assert.deepEqual(writes, [{ type: "control_request", request_id: "c-1", request: { subtype: "interrupt" } }]);
  ch.handleLine({ kind: "control_response", line: { type: "control_response", response: { subtype: "success", request_id: "c-1", response: {} } } });
  assert.deepEqual(await p, { ok: true, response: {} });
  ch.close();
});

test("一度 unsupported_request が返った subtype だけ書かずに unsupported を返す（initialize は除く）", async () => {
  const writes: unknown[] = [];
  const ch = createControlChannel({ send: (v) => (writes.push(v), true) });
  ch.setCapabilities(parseInitializeResponse({ capabilities: ["interrupt_receipt_v1"] }));
  const p = ch.request("get_session_messages");
  ch.handleLine({
    kind: "control_response",
    line: {
      type: "control_response",
      response: { subtype: "error", request_id: "c-1", error: "Unsupported control request subtype: get_session_messages", error_code: "unsupported_request" },
    },
  });
  const r1 = await p;
  assert.equal(r1.ok, false);
  if (!r1.ok) assert.equal(r1.kind, "unsupported");
  const r2 = await ch.request("get_session_messages");
  assert.deepEqual(r2, { ok: false, kind: "unsupported", subtype: "get_session_messages", message: "unsupported_request が返った subtype" });
  assert.equal(writes.length, 1);
  // 他の subtype（capabilities に名前が無い set_model）は送る
  void ch.request("set_model", { model: "x" }, { timeoutMs: 10 });
  assert.equal(writes.length, 2);
  // initialize は unsupported の後でも呼ぶ
  ch.capabilities?.markUnsupported("initialize");
  void ch.request("initialize", {}, { timeoutMs: 10 });
  assert.equal(writes.length, 3);
  ch.close();
});

test("答えが来なければ timeout になる", async () => {
  const { d, ch } = run();
  try {
    await initializeControl(ch);
    const t0 = Date.now();
    const r = await ch.request("slow", {}, { timeoutMs: 100 });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.kind, "timeout");
    assert.ok(Date.now() - t0 >= 90);
    assert.equal(ch.pendingCount, 0);
  } finally {
    await d.stop();
  }
});

test("process が終わると待ちが全部 exited で解け、以後の request も exited", async () => {
  const { d, ch } = run();
  await initializeControl(ch);
  const slow = ch.request("slow");
  const die = ch.request("die");
  const [a, b] = await Promise.all([slow, die]);
  assert.equal(a.ok === false && a.kind, "exited");
  assert.equal(b.ok === false && b.kind, "exited");
  assert.equal(d.exited?.code, 1);
  const c = await ch.request("interrupt");
  assert.equal(c.ok === false && c.kind, "exited");
});

test("claude からの can_use_tool を handler に渡し、返事の control_response を書く", async () => {
  const seen: IncomingControlRequest[] = [];
  const { d, unknownOf } = run({
    onRequest: async (req) => {
      seen.push(req);
      return { ok: true, response: { behavior: "allow", updatedInput: req.request.input } };
    },
  });
  try {
    d.send({ type: "user", message: { role: "user", content: "ask" } });
    const echo = await waitFor(() => unknownOf("echo_reply"));
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.subtype, "can_use_tool");
    assert.equal(seen[0]!.requestId, "r-1");
    assert.equal(seen[0]!.request.tool_name, "Bash");
    assert.deepEqual(echo.response, { subtype: "success", request_id: "r-1", response: { behavior: "allow", updatedInput: { command: "ls" } } });
  } finally {
    await d.stop();
  }
});

test("handler が無い・投げた時は error の control_response を書く", async () => {
  const writes: { response?: Record<string, unknown> }[] = [];
  const line = { kind: "control_request", line: { type: "control_request", request_id: "r-9", request: { subtype: "can_use_tool" } } } as const;
  const noHandler = createControlChannel({ send: (v) => (writes.push(v as never), true) });
  assert.equal(noHandler.handleLine(line), true);
  assert.equal(writes[0]!.response!.subtype, "error");
  const throwing = createControlChannel({
    send: (v) => (writes.push(v as never), true),
    onRequest: () => {
      throw new Error("x");
    },
  });
  throwing.handleLine(line);
  await waitFor(() => (writes.length >= 2 ? true : undefined));
  assert.deepEqual(writes[1]!.response, { subtype: "error", request_id: "r-9", error: "handler failed" });
});

test("claude の control_cancel_request で handler が abort され、返事は書かない", async () => {
  let aborted = false;
  const { d, ch, unknownOf } = run({
    onRequest: (req) =>
      new Promise((resolve) => {
        req.signal.addEventListener("abort", () => {
          aborted = true;
          resolve({ ok: true, response: { behavior: "allow" } });
        });
      }),
  });
  try {
    d.send({ type: "user", message: { role: "user", content: "ask-cancel" } });
    await waitFor(() => (aborted ? true : undefined));
    assert.equal(ch.incomingCount, 0);
    // 後から来る行で、返事が書かれていない事を確かめる
    const r = await ch.request("interrupt");
    assert.equal(r.ok, true);
    assert.equal(unknownOf("echo_reply"), undefined);
  } finally {
    await d.stop();
  }
});

test("center の取り消し（AbortSignal）は cancelled になり、control_cancel_request を書く", async () => {
  const { d, ch, unknownOf } = run();
  try {
    const ac = new AbortController();
    const p = ch.request("slow", {}, { signal: ac.signal });
    ac.abort();
    const r = await p;
    assert.equal(r.ok === false && r.kind, "cancelled");
    const echo = await waitFor(() => unknownOf("echo_cancel"));
    assert.equal(echo.request_id, "c-1");
    assert.equal(ch.pendingCount, 0);
  } finally {
    await d.stop();
  }
});

test("error の答え（unsupported 以外）は error、知らない形の initialize の答えでも落ちない", async () => {
  // 実測の形（error_code で見分ける）
  assert.equal(
    isUnsupportedResponse({ subtype: "error", error: "Unsupported control request subtype: x", error_code: "unsupported_request" }),
    true,
  );
  // 予備: 文の一致
  assert.equal(isUnsupportedResponse({ subtype: "error", error: "Unsupported control request subtype: x" }), true);
  assert.equal(isUnsupportedResponse({ subtype: "error", error: "unsupported_request" }), true);
  assert.equal(isUnsupportedResponse({ subtype: "unsupported_request" }), true);
  assert.equal(isUnsupportedResponse({ subtype: "error", error: "boom" }), false);
  const writes: unknown[] = [];
  const ch = createControlChannel({ send: (v) => (writes.push(v), true) });
  const p = ch.request("interrupt");
  ch.handleLine({ kind: "control_response", line: { type: "control_response", response: { subtype: "error", request_id: "c-1", error: "boom" } } });
  assert.deepEqual(await p, { ok: false, kind: "error", subtype: "interrupt", message: "boom" });
  for (const v of [null, 3, [], { capabilities: 5, account: "x", commands: {} }]) {
    const c = parseInitializeResponse(v);
    assert.equal(c.capabilitiesKnown, false);
    assert.equal(c.account, null);
    assert.deepEqual(c.commands, []);
  }
  ch.close();
});

test("request.subtype が無い・文字列でない control_request にも error の control_response を書く（claude を待たせない）", () => {
  const writes: { response?: Record<string, unknown> }[] = [];
  const ch = createControlChannel({ send: (v) => (writes.push(v as never), true), onRequest: () => ({ ok: true }) });
  const bad1 = classifyStreamLine({ type: "control_request", request_id: "r-1", request: {} });
  const bad2 = classifyStreamLine({ type: "control_request", request_id: "r-2", request: { subtype: 3 } });
  const bad3 = classifyStreamLine({ type: "control_request", request_id: "r-3" });
  for (const l of [bad1, bad2, bad3]) {
    assert.equal(l.kind, "unknown");
    assert.equal(ch.handleLine(l), true);
  }
  assert.deepEqual(
    writes.map((w) => w.response),
    ["r-1", "r-2", "r-3"].map((id) => ({ subtype: "error", request_id: id, error: "malformed control_request" })),
  );
  // request_id が無い物・別の type の unknown は扱わない
  assert.equal(ch.handleLine(classifyStreamLine({ type: "control_request", request: { subtype: "x" } })), false);
  assert.equal(ch.handleLine(classifyStreamLine({ type: "mystery", request_id: "r-4" })), false);
  assert.equal(writes.length, 3);
});

test("error_code が在る時は文の一致で unsupported と見ない", () => {
  assert.equal(isUnsupportedResponse({ subtype: "error", error: "Unsupported control request subtype: x", error_code: "internal" }), false);
  assert.equal(isUnsupportedResponse({ subtype: "error", error: "Unsupported control request subtype: x" }), true);
  assert.equal(isUnsupportedResponse({ subtype: "error", error: "x", error_code: "unsupported_request" }), true);
});
