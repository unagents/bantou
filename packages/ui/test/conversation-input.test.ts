import { oneLineOf } from "../composables/conversationView";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  resessionBlockOf,
  applyCommand,
  canInterrupt,
  commandCandidatesOf,
  contextLabelOf,
  escInterrupts,
  commitComposition,
  createCommitGate,
  COMMIT_PENDING_MS,
  keyActionOf,
  pastedImagesOf,
  queuedCountOf,
  sendBlockOf,
  sendNoticeOf,
  statusOf,
} from "../composables/conversationInput";
import { composerAfterSent, composerDraftOf, dropComposerDraft, peekComposerDraft, pruneComposerDrafts } from "../composables/composerDrafts";
import { composerOverrideOf, composerVariantOf, PC_BROWSER_VARIANT } from "../composables/composerVariant";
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
    assert.match(bar, /canInterrupt\(status\.value\.work, props\.info\?\.background\?\.subagents \?\? 0\)/);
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
    // 中断で取りやめた・動いているが渡せなかった時は、「動いていない」と言わない
    assert.equal(sendNoticeOf("interrupted"), "中断したので送りませんでした");
    assert.equal(sendNoticeOf("refused"), "送れませんでした。理由は会話に出ています");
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
  test("文字と画像の両方: 空（文だけを貼る）", () => {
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

describe("commitComposition (送信の釦, 変換中は確定してから)", () => {
  const fake = (over: Record<string, unknown> = {}) => ({ disabled: false, readOnly: false, selectionStart: 3, selectionEnd: 3, ...over });
  test("変換中でなければ何もせず true", () => {
    const log: string[] = [];
    const el = fake({ blur() { log.push("blur"); }, focus() { log.push("focus"); } });
    assert.equal(commitComposition(el as unknown as HTMLTextAreaElement, false), true);
    assert.deepEqual(log, []);
  });
  test("変換中 → blur, focus, caret を戻して true（確定した）", () => {
    const log: string[] = [];
    let comp = true;
    const el = fake({ blur() { log.push("blur"); comp = false; }, focus() { log.push("focus"); }, setSelectionRange(a: number, b: number) { log.push(`sel:${a}-${b}`); } });
    assert.equal(commitComposition(el as unknown as HTMLTextAreaElement, () => comp, () => log.push("pending")), true);
    assert.deepEqual(log, ["blur", "focus", "sel:3-3"]);
  });
  test("確定後もまだ変換中 → pending を 1 回、false", () => {
    const log: string[] = [];
    const el = fake({ blur() { log.push("blur"); }, focus() { log.push("focus"); }, setSelectionRange() {} });
    assert.equal(commitComposition(el as unknown as HTMLTextAreaElement, () => true, () => log.push("pending")), false);
    assert.deepEqual(log, ["blur", "focus", "pending"]);
  });
  test("disabled は false", () => {
    assert.equal(commitComposition(fake({ disabled: true }) as unknown as HTMLTextAreaElement), false);
  });
});

describe("createCommitGate", () => {
  function setup() {
    const timers: { fn: () => void; ms: number; id: number }[] = [];
    let n = 0;
    const runs: string[] = [];
    // el が compositionFlag を見る fake: 変換中は blur しても変換中のまま（IME が確定しない環境）
    const el = { disabled: false, readOnly: false, selectionStart: 0, selectionEnd: 0, blur() {}, focus() {}, setSelectionRange() {} } as unknown as HTMLTextAreaElement;
    const gate = createCommitGate({
      el: () => el,
      run: () => runs.push("run"),
      setTimer: (fn, ms) => (timers.push({ fn, ms, id: ++n }), n),
      clearTimer: (t) => {
        const i = timers.findIndex((x) => x.id === t);
        if (i >= 0) timers.splice(i, 1);
      },
    });
    return { gate, timers, runs };
  }
  test("変換中でなければすぐ 1 回 run", () => {
    const { gate, runs } = setup();
    gate.press();
    assert.deepEqual(runs, ["run"]);
  });
  test("blur で composing が false になる", () => {
    const { gate } = setup();
    gate.start();
    gate.blur();
    assert.equal(gate.composing, false);
  });
  test("compositionend が来なくても保留は 300ms で 1 回だけ run（二重に押しても 1 回）", () => {
    const { gate, timers, runs } = setup();
    gate.start();
    gate.press();
    gate.press();
    assert.equal(gate.pending, true);
    assert.equal(timers.length, 1);
    assert.equal(timers[0]!.ms, COMMIT_PENDING_MS);
    timers[0]!.fn();
    assert.deepEqual(runs, ["run"]);
    assert.equal(gate.pending, false);
  });
  test("compositionend が先に来れば 1 回だけ run し、300ms の timer は消える", () => {
    const { gate, timers, runs } = setup();
    gate.start();
    gate.press();
    gate.end();
    assert.equal(timers.length, 1);
    assert.equal(timers[0]!.ms, 0);
    timers[0]!.fn();
    assert.deepEqual(runs, ["run"]);
  });
  test("cancel で保留が消える", () => {
    const { gate, timers, runs } = setup();
    gate.start();
    gate.press();
    gate.cancel();
    assert.equal(gate.pending, false);
    assert.equal(timers.length, 0);
    assert.deepEqual(runs, []);
  });
});

describe("入力欄の版の判定 (composerVariantOf)", () => {
  test("既定: Tauri と PC のブラウザ = desktop、スマホ・touch = web", () => {
    assert.equal(composerVariantOf({ desktopApp: true }), "desktop");
    assert.equal(composerVariantOf({ desktopApp: false }), "web");
    assert.equal(composerVariantOf({ desktopApp: false, pcBrowser: true }), "desktop");
    assert.equal(composerVariantOf({ desktopApp: false, pcBrowser: false }), "web");
    assert.equal(PC_BROWSER_VARIANT, "desktop");
  });
  test("PC のブラウザの扱いは 1 つの定数で選べる（web / desktop の両方）", () => {
    assert.equal(composerVariantOf({ desktopApp: false, pcBrowser: true }, "web"), "web");
    assert.equal(composerVariantOf({ desktopApp: false, pcBrowser: true }, "desktop"), "desktop");
    assert.equal(composerVariantOf({ desktopApp: false, pcBrowser: false }, "desktop"), "web");
    assert.equal(composerVariantOf({ desktopApp: true, pcBrowser: false }, "web"), "desktop");
    assert.equal(composerVariantOf({ desktopApp: false, pcBrowser: true, override: "web" }, "desktop"), "web");
  });
  test("override（test から指定）が先。不正な値は無視", () => {
    assert.equal(composerVariantOf({ desktopApp: false, override: "desktop" }), "desktop");
    assert.equal(composerVariantOf({ desktopApp: true, override: "web" }), "web");
    assert.equal(composerVariantOf({ desktopApp: true, override: "x" }), "desktop");
    assert.equal(composerOverrideOf("?composer=desktop"), "desktop");
    assert.equal(composerOverrideOf(""), null);
  });
  test("web 版は Enter・Shift+Enter とも送らない、desktop 版は Enter = 送信", () => {
    assert.equal(keyActionOf({ key: "Enter", shiftKey: false }, "web"), null);
    assert.equal(keyActionOf({ key: "Enter", shiftKey: true }, "web"), null);
    assert.equal(keyActionOf({ key: "Enter", shiftKey: false }, "desktop"), "send");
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
  // center が起き直しの区切りに足す attempt を知らなくても、同じ行になる
  assert.equal(oneLineOf(ev({ kind: "divider", reason: "restart", attempt: 1 } as never)), "— 再起動 —");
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
  assert.match(src, /v-if="bodyText\.trim\(\) !== ''"/);
  assert.match(src, /data-testid="message-user-image"/);
  assert.match(src, /data-testid="message-user-image-missing"/);
});

describe("入力欄の下書き（session ごと）", () => {
  test("session ごとに別、戻れば元の下書き、送れた分だけ消す、一覧に無い session は捨てる", () => {
    const a = composerDraftOf("A");
    a.text = "hello";
    a.attachments = [{ id: "1.png", name: "1.png" }];
    assert.equal(composerDraftOf("B").text, "");
    // a copy: Bun's deepEqual does not take a reactive array for a plain one
    assert.deepEqual([...composerDraftOf("B").attachments], []);
    assert.equal(composerDraftOf("A").text, "hello");
    // 送信中に打ち足した文・添付は残る
    a.text = "hello world";
    a.attachments = [...a.attachments, { id: "2.png", name: "2.png" }];
    composerAfterSent(a, "hello", ["1.png"]);
    assert.equal(a.text, " world");
    assert.deepEqual(a.attachments.map((x) => x.id), ["2.png"]);
    pruneComposerDrafts(["B"]);
    assert.equal(peekComposerDraft("A"), undefined);
    assert.ok(peekComposerDraft("B"));
    dropComposerDraft("B");
  });
  test("空の一覧・送信中・待ち中の下書きは捨てない", () => {
    composerDraftOf("X").text = "keep";
    pruneComposerDrafts([]);
    assert.equal(peekComposerDraft("X")?.text, "keep");
    composerDraftOf("W").waiting = true;
    composerDraftOf("S").sending = true;
    pruneComposerDrafts(["Y"]);
    assert.equal(peekComposerDraft("X"), undefined);
    assert.ok(peekComposerDraft("W"));
    assert.ok(peekComposerDraft("S"));
    dropComposerDraft("W");
    dropComposerDraft("S");
  });
  test("保留が時間切れの時は onTimeout で画面の側の印も戻す", () => {
    const timers: Array<() => void> = [];
    let timedOut = 0;
    const el = { value: "x", blur() {}, focus() {} } as unknown as HTMLTextAreaElement;
    const gate = createCommitGate({ el: () => el, run: () => {}, onTimeout: () => timedOut++, setTimer: (fn) => timers.push(fn), clearTimer: () => {} });
    gate.start();
    gate.press();
    assert.equal(gate.pending, true);
    timers.at(-1)!();
    assert.equal(timedOut, 1);
    assert.equal(gate.composing, false);
  });
});

describe("resessionBlockOf (K-0110)", () => {
  test("only a connected, awake, reachable session can be asked", () => {
    assert.equal(resessionBlockOf({ sleeping: false, state: "connected" }, false), null);
    assert.match(resessionBlockOf({ sleeping: true, state: "stopped" }, false)!, /スリープ中/);
    assert.match(resessionBlockOf({ state: "starting" }, false)!, /起動中/);
    assert.match(resessionBlockOf({ state: "stopped" }, false)!, /動いていない/);
    assert.match(resessionBlockOf({ state: "error" }, false)!, /動いていない/);
    assert.match(resessionBlockOf({ state: "connected" }, true)!, /つながっていない/);
    assert.notEqual(resessionBlockOf(null, false), null);
  });

  test("a center that sent no state (null or undefined): blocked, and the reason shows no raw value", () => {
    assert.equal(resessionBlockOf({ sleeping: false, state: null }, false), "動いていない");
    assert.equal(resessionBlockOf({}, false), "動いていない");
  });
});
