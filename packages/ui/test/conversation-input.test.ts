import { oneLineOf } from "../composables/conversationView";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  applyCommand,
  canInterrupt,
  commandCandidatesOf,
  contextLabelOf,
  escInterrupts,
  insertNewline,
  createNewlineGate,
  NEWLINE_PENDING_MS,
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
  test("interrupt button while idle only with running subagents (background Bash alone does not count)", () => {
    assert.equal(canInterrupt("idle", 1), true);
    assert.equal(canInterrupt("idle", 0), false);
    assert.equal(canInterrupt("waiting_ask", 2), false);
    assert.equal(canInterrupt(null, 2), false);
    assert.equal(escInterrupts({ key: "Escape" }, "idle", false, 1), true);
    assert.equal(escInterrupts({ key: "Escape" }, "idle", false, 0), false);
  });
  test("subagent count null/undefined from an old center counts as 0 (callers StatusBar and Composer included)", () => {
    for (const n of [null, undefined]) {
      const count = (n as number | null | undefined) ?? 0;
      assert.equal(canInterrupt("idle", count), false);
      assert.equal(canInterrupt("working", count), true);
      assert.equal(escInterrupts({ key: "Escape" }, "idle", false, count), false);
      assert.equal(canInterrupt("idle", n as unknown as number), false);
      assert.equal(escInterrupts({ key: "Escape" }, "idle", false, n as unknown as number), false);
    }
    const bar = readFileSync(new URL("../components/conversation/StatusBar.vue", import.meta.url), "utf8");
    const composer = readFileSync(new URL("../components/conversation/Composer.vue", import.meta.url), "utf8");
    assert.match(bar, /canInterrupt\(status\.work, info\?\.background\?\.subagents \?\? 0\)/);
    assert.match(composer, /escInterrupts\(e, work\.value, list\.length > 0, props\.info\?\.background\?\.subagents \?\? 0\)/);
  });
  test("statusOf stops scanning once everything needed is found, same result as a full scan", () => {
    const events: ConversationEvent[] = [
      ev({ kind: "status", state: "running", model: "old", permissionMode: "plan" }),
      ev({ kind: "turn_end", result: "success" }),
      ev({ kind: "status", state: "idle", model: "opus", permissionMode: "default" }),
      ev({ kind: "context", totalTokens: 9, percentage: 1 }),
      ev({ kind: "turn_end", result: "success" }),
    ];
    const sess = { activity: "idle", contextUsage: null } as const;
    assert.deepEqual(statusOf(sess, events), { work: "idle", model: "opus", permissionMode: "default", context: { totalTokens: 9, percentage: 1 } });
    // an old open ask before an ended turn is never waiting
    const old = [ev({ kind: "ask", askId: "z", type: "permission", toolName: "Bash", input: {} }), ...events];
    assert.equal(statusOf(sess, old).work, "idle");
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

describe("insertNewline (N1)", () => {
  const fake = (over: Record<string, unknown> = {}) => {
    const el = { disabled: false, readOnly: false, value: "abcd", selectionStart: 2, selectionEnd: 2, focused: 0, events: [] as string[],
      focus() { this.focused++; },
      setRangeText(t: string, a: number, b: number) { this.value = this.value.slice(0, a) + t + this.value.slice(b); this.selectionStart = this.selectionEnd = a + t.length; },
      dispatchEvent(e: { type: string }) { this.events.push(e.type); return true; }, ...over };
    return el;
  };
  const withDoc = (exec: (c: string, s: boolean, v: string) => boolean, run: () => void) => {
    const g = globalThis as unknown as { document?: unknown };
    const old = g.document;
    g.document = { execCommand: exec };
    try { run(); } finally { g.document = old; }
  };
  test("uses execCommand insertText first", () => {
    const calls: string[] = [];
    const el = fake();
    withDoc((c, _s, v) => (calls.push(`${c}:${JSON.stringify(v)}`), true), () => assert.equal(insertNewline(el as unknown as HTMLTextAreaElement), true));
    assert.deepEqual(calls, ['insertText:"\\n"']);
    assert.equal(el.focused, 1);
    assert.equal(el.value, "abcd");
  });
  test("falls back to setRangeText + input event (selection replaced)", () => {
    const el = fake({ selectionStart: 1, selectionEnd: 3 });
    withDoc(() => false, () => insertNewline(el as unknown as HTMLTextAreaElement));
    assert.equal(el.value, "a\nd");
    assert.deepEqual(el.events, ["input"]);
  });
  test("a throwing execCommand also falls back", () => {
    const el = fake();
    withDoc(() => { throw new Error("x"); }, () => insertNewline(el as unknown as HTMLTextAreaElement));
    assert.equal(el.value, "ab\ncd");
  });
  test("does nothing while disabled", () => {
    const el = fake();
    withDoc(() => true, () => assert.equal(insertNewline(fake({ disabled: true }) as unknown as HTMLTextAreaElement), false));
    assert.equal(el.focused, 0);
  });
  test("N2: composing → blur, focus, caret restored, then one newline (order checked)", () => {
    const log: string[] = [];
    let comp = true;
    const el = fake({ selectionStart: 3, selectionEnd: 3,
      blur() { log.push("blur"); comp = false; },
      focus() { log.push("focus"); },
      setSelectionRange(a: number, b: number) { log.push(`sel:${a}-${b}`); } });
    withDoc((c, _s, v) => (log.push(`${c}:${JSON.stringify(v)}`), true), () =>
      assert.equal(insertNewline(el as unknown as HTMLTextAreaElement, () => comp, () => log.push("pending")), true));
    assert.deepEqual(log, ["blur", "focus", "sel:3-3", "focus", 'insertText:"\\n"']);
  });
  test("N2: still composing after the commit → pending once, no newline inserted", () => {
    const log: string[] = [];
    const el = fake({ blur() { log.push("blur"); }, focus() { log.push("focus"); }, setSelectionRange() {} });
    withDoc((c) => (log.push(c), true), () =>
      assert.equal(insertNewline(el as unknown as HTMLTextAreaElement, () => true, () => log.push("pending")), false));
    assert.deepEqual(log, ["blur", "focus", "pending"]);
  });
});

describe("createNewlineGate (I2-3)", () => {
  function setup() {
    const timers: { fn: () => void; ms: number; id: number }[] = [];
    let n = 0;
    const inserts: string[] = [];
    const el = {} as HTMLTextAreaElement;
    const gate = createNewlineGate({
      el: () => el,
      insert: (_e, composing, onPending) => {
        const c = typeof composing === "function" ? composing() : !!composing;
        if (c) {
          onPending?.();
          return false;
        }
        inserts.push("nl");
        return true;
      },
      setTimer: (fn, ms) => (timers.push({ fn, ms, id: ++n }), n),
      clearTimer: (t) => {
        const i = timers.findIndex((x) => x.id === t);
        if (i >= 0) timers.splice(i, 1);
      },
    });
    return { gate, timers, inserts };
  }
  test("blur で composing が false になる", () => {
    const { gate } = setup();
    gate.start();
    gate.blur();
    assert.equal(gate.composing, false);
  });
  test("compositionend が来なくても保留は 300ms で入る（1 回だけ）", () => {
    const { gate, timers, inserts } = setup();
    gate.start();
    gate.press();
    assert.equal(gate.pending, true);
    assert.equal(timers[0]!.ms, NEWLINE_PENDING_MS);
    timers[0]!.fn();
    assert.deepEqual(inserts, ["nl"]);
    assert.equal(gate.pending, false);
    gate.press();
    assert.deepEqual(inserts, ["nl", "nl"]);
  });
  test("compositionend が先に来れば 1 回だけ入り、300ms の timer は消える", () => {
    const { gate, timers, inserts } = setup();
    gate.start();
    gate.press();
    gate.end();
    assert.equal(timers.length, 1);
    assert.equal(timers[0]!.ms, 0);
    timers[0]!.fn();
    assert.deepEqual(inserts, ["nl"]);
  });
});

describe("turn_end の文（中断の意味）", () => {
  test("再起動の中断と利用者の中断を分ける", () => {
    assert.equal(oneLineOf(ev({ kind: "turn_end", result: "interrupted", reason: "restart" })), "再起動で中断した");
    assert.equal(oneLineOf(ev({ kind: "turn_end", result: "interrupted" })), "中断した");
    assert.equal(oneLineOf(ev({ kind: "turn_end", result: "error", reason: "x" })), "エラーで終わった: x");
  });
});

import { test as t8 } from "node:test";
t8("I8: 残る英語", () => {
  assert.equal(oneLineOf(ev({ kind: "divider", reason: "resession" })), "— リセッション —");
  assert.equal(oneLineOf(ev({ kind: "notice", level: "warn", code: "x", text: "遅い" })), "遅い");
  assert.equal(oneLineOf(ev({ kind: "notice", level: "error", code: "x", text: "壊れた" })), "壊れた");
  assert.equal(oneLineOf(ev({ kind: "notice", level: "info", code: "system:compact", text: "compact" })), "— 会話を圧縮した —");
  assert.equal(oneLineOf(ev({ kind: "turn_end", result: "error", reason: "error_max_turns" })), "エラーで終わった: 回数の上限");
  assert.equal(oneLineOf(ev({ kind: "turn_end", result: "error", reason: "zzz" })), "エラーで終わった: zzz");
});

import { backgroundMarksOf } from "../composables/conversationInput";
test("I8-6: 状態の印の隣に 裏の数（0 と不明は出さない）", () => {
  assert.deepEqual(backgroundMarksOf({ subagents: 2, tasks: 1 }), ["サブエージェント 2", "裏の実行 1"]);
  assert.deepEqual(backgroundMarksOf({ subagents: 0, tasks: 3 }), ["裏の実行 3"]);
  assert.deepEqual(backgroundMarksOf({ subagents: 0, tasks: 0 }), []);
  assert.deepEqual(backgroundMarksOf(null), []);
  assert.deepEqual(backgroundMarksOf(undefined), []);
  assert.deepEqual(backgroundMarksOf({ subagents: NaN, tasks: -1 } as never), []);
  const bar = readFileSync(new URL("../components/conversation/StatusBar.vue", import.meta.url), "utf8");
  assert.match(bar, /backgroundMarksOf\(props\.info\?\.background\)/);
  assert.match(bar, /status-background/);
});

test("I12 画像だけの発言（文が空）は MessageUser が添付の印を出し、空の文の行を出さない", () => {
  const src = readFileSync(new URL("../components/conversation/MessageUser.vue", import.meta.url), "utf8");
  assert.match(src, /v-if="message\.text\.trim\(\) !== ''"/);
  assert.match(src, /data-testid="message-user-attachment"/);
});
