import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  applyCommand,
  canInterrupt,
  commandCandidatesOf,
  contextLabelOf,
  escInterrupts,
  keyActionOf,
  pastedImagesOf,
  queuedCountOf,
  sendBlockOf,
  sendNoticeOf,
  statusOf,
} from "../composables/conversationInput";
import type { ConversationEvent } from "../types/conversation";

let seq = 0;
const ev = (body: Record<string, unknown>): ConversationEvent => ({ seq: ++seq, at: seq, sessionId: "s", ...body }) as ConversationEvent;

describe("status bar (UI5)", () => {
  test("events win over Session fields; model / mode from the last status that has them", () => {
    const events = [
      ev({ kind: "status", state: "idle", model: "opus", permissionMode: "default" }),
      ev({ kind: "context", totalTokens: 12000, percentage: 6 }),
      ev({ kind: "status", state: "running" }),
    ];
    assert.deepEqual(statusOf({ activity: "idle", contextUsage: null }, events), {
      work: "working",
      model: "opus",
      permissionMode: "default",
      context: { totalTokens: 12000, percentage: 6 },
    });
  });
  test("real sequence: status running → assistant → turn_end is idle; next turn working; open ask is waiting_ask", () => {
    const run = ev({ kind: "status", state: "running", model: "opus" });
    const end = ev({ kind: "turn_end", result: "success" });
    const a = ev({ kind: "assistant_block", block: { kind: "text", text: "x" } });
    const sess = { activity: "idle", contextUsage: null } as const;
    assert.equal(statusOf(sess, [run, a, end]).work, "idle");
    assert.equal(statusOf(sess, [run, a, end]).model, "opus");
    assert.equal(statusOf({ activity: "working", contextUsage: null }, [run, a, end, ev({ kind: "status", state: "running" })]).work, "working");
    const ask = ev({ kind: "ask", askId: "k1", type: "permission", toolName: "Bash", input: {} });
    assert.equal(statusOf(sess, [run, ask]).work, "waiting_ask");
    assert.equal(statusOf(sess, [run, ask, ev({ kind: "ask_resolved", askId: "k1", decision: "allow", by: { kind: "web" } })]).work, "working");
    assert.equal(statusOf(sess, [run, ask, end]).work, "idle");
  });
  test("without events, falls back to Session.activity and contextUsage; nothing known → nulls", () => {
    const s = statusOf({ activity: "needs-input", contextUsage: { usedTokens: 500, windowTokens: null, percent: null, updatedAt: null } }, []);
    assert.equal(s.work, "waiting_ask");
    assert.deepEqual(s.context, { totalTokens: 500, percentage: null });
    assert.equal(contextLabelOf(s.context), "context 500");
    assert.deepEqual(statusOf(null, []), { work: null, model: null, permissionMode: null, context: null });
    assert.equal(statusOf({ activity: "unknown", contextUsage: null }, []).work, null);
    assert.equal(contextLabelOf(null), null);
    assert.equal(contextLabelOf({ totalTokens: 12345, percentage: 6.4 }), "context 6%（12k）");
  });
  test("interrupt button only while working", () => {
    assert.equal(canInterrupt("working"), true);
    assert.equal(canInterrupt("idle"), false);
    assert.equal(canInterrupt("waiting_ask"), false);
    assert.equal(canInterrupt(null), false);
  });
  test("queued count is the queued user messages after the last turn_end", () => {
    const u = (queued: boolean) => ev({ kind: "user_message", text: "x", from: { kind: "web" }, queued });
    assert.equal(queuedCountOf([u(true), ev({ kind: "turn_end", result: "success" }), u(false), u(true), u(true)]), 2);
    assert.equal(queuedCountOf([]), 0);
  });
});

describe("composer (UI5)", () => {
  test("send / cannot send", () => {
    assert.equal(sendBlockOf({ text: "hi", locked: false, sending: false }), null);
    assert.equal(sendBlockOf({ text: "  \n", locked: false, sending: false }), "empty");
    assert.equal(sendBlockOf({ text: "", locked: false, sending: false, attachments: 1 }), null);
    assert.equal(sendBlockOf({ text: "hi", locked: true, sending: false }), "locked");
    assert.equal(sendBlockOf({ text: "hi", locked: false, sending: true }), "sending");
  });
  test("result notices", () => {
    assert.equal(sendNoticeOf("ok"), null);
    assert.match(sendNoticeOf("not_running")!, /動いていない/);
    assert.match(sendNoticeOf("locked")!, /止められて/);
  });
  test("Esc interrupts only while working, not while composing or with candidates shown", () => {
    assert.equal(escInterrupts({ key: "Escape" }, "working", false), true);
    assert.equal(escInterrupts({ key: "Escape" }, "idle", false), false);
    assert.equal(escInterrupts({ key: "Escape", isComposing: true }, "working", false), false);
    assert.equal(escInterrupts({ key: "Escape", keyCode: 229 }, "working", false), false);
    assert.equal(escInterrupts({ key: "Escape" }, "working", true), false);
    assert.equal(escInterrupts({ key: "a" }, "working", false), false);
    assert.equal(escInterrupts({ key: "Escape", repeat: true }, "working", false), false);
    assert.equal(escInterrupts({ key: "Escape", repeat: false }, "working", false), true);
  });
  test("Enter sends, Shift+Enter newline, IME composing does nothing", () => {
    assert.equal(keyActionOf({ key: "Enter", shiftKey: false }), "send");
    assert.equal(keyActionOf({ key: "Enter", shiftKey: true }), "newline");
    assert.equal(keyActionOf({ key: "Enter", shiftKey: false, isComposing: true }), null);
    assert.equal(keyActionOf({ key: "Enter", shiftKey: false, keyCode: 229 }), null);
    assert.equal(keyActionOf({ key: "a", shiftKey: false }), null);
  });
  test("slash command candidates: prefix first, then contains; none without / or after a space", () => {
    const cmds = [{ name: "compact" }, { name: "clear" }, { name: "model" }, { name: "/mcp-clear" }];
    assert.deepEqual(commandCandidatesOf("/c", cmds).map((c) => c.name), ["compact", "clear", "/mcp-clear"]);
    assert.deepEqual(commandCandidatesOf("/CLE", cmds).map((c) => c.name), ["clear", "/mcp-clear"]);
    assert.equal(commandCandidatesOf("/", cmds).length, 4);
    assert.deepEqual(commandCandidatesOf("c", cmds), []);
    assert.deepEqual(commandCandidatesOf("/clear x", cmds), []);
    assert.deepEqual(commandCandidatesOf("/c", []), []);
    assert.equal(applyCommand({ name: "/mcp-clear" }), "/mcp-clear ");
  });
});

test("R36 low5 入力欄は添付の数を送れるかの判断に渡す（添付だけでも送れる）", () => {
  const src = readFileSync(new URL("../components/conversation/Composer.vue", import.meta.url), "utf8");
  assert.match(src, /sendBlockOf\(\{[^}]*attachments: attachments\.value\.length[^}]*\}\)/);
  assert.equal(sendBlockOf({ text: "", locked: false, sending: false, attachments: 2 }), null);
  assert.equal(sendBlockOf({ text: "", locked: false, sending: false, attachments: 0 }), "empty");
});

describe("pastedImagesOf", () => {
  const img = { type: "image/png" } as File;
  const txt = { type: "text/plain" } as File;
  test("文字と画像の両方: 文字を貼る（画像は足さない）", () => {
    assert.deepEqual(pastedImagesOf({ files: [img], getData: (t) => (t === "text/plain" ? "a\tb" : "") }), []);
  });
  test("画像だけ: 画像を返す（画像以外は除く）", () => {
    assert.deepEqual(pastedImagesOf({ files: [img, txt], getData: () => "" }), [img]);
  });
  test("文字だけ・何も無い: 空", () => {
    assert.deepEqual(pastedImagesOf({ files: [], getData: () => "hello" }), []);
    assert.deepEqual(pastedImagesOf(null), []);
  });
});
