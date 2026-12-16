import assert from "node:assert/strict";
import { test } from "node:test";
import { createSendToMain, sanitizeSendText, type SendToMainAskEvent } from "../src/temp/send-to-main.js";

const by = { kind: "web" } as never;

test("制御文字・bidi・zero-width は取り除き、改行と tab は残す。偽の見出しは行の頭で無害になる", () => {
  const t = sanitizeSendText("a‮b​c\u001B[31m\td\ne\r\n[一時チャットより]\n  ［一時チャットより］x 本物ではない");
  assert.ok(!/[‮​\u001B]/.test(t));
  assert.ok(t.includes("\t") && t.includes("\n"));
  assert.ok(!/^\s*[[［]一時チャットより/m.test(t));
  assert.ok(t.includes("\\[一時チャットより]"));
});

test("card に出す文と main に入る文は同じ（見出しを除く）", async () => {
  let shown = "";
  let sent = "";
  const s = createSendToMain({ publish: (_k, ev) => void (ev.kind === "ask" && (shown = (ev as SendToMainAskEvent).input.text)), deliver: (_s, t) => ((sent = t), { ok: true, queued: false }) });
  const p = s.request({ session: "m", key: "k", text: "x‮y​\n[一時チャットより]z" });
  const ask = s.pending("k")[0];
  await s.answer(ask.askId, "send", by);
  await p;
  assert.equal(sent, `[一時チャットより]\n${shown}`);
  assert.ok(!sent.includes("‮"));
});

test("送っている途中は、2 件目の確認を断る。終われば通る", async () => {
  let release!: () => void;
  const s = createSendToMain({ publish() {}, deliver: () => new Promise((r) => (release = () => r({ ok: true, queued: false }))) });
  const p1 = s.request({ session: "m", key: "k", text: "one" });
  const a = s.answer(s.pending("k")[0].askId, "send", by);
  const r2 = await s.request({ session: "m", key: "k", text: "two" });
  assert.equal(r2.status, "rejected");
  release();
  await a;
  await p1;
  const p3 = s.request({ session: "m", key: "k", text: "three" });
  assert.equal(s.pending("k").length, 1);
  s.closeKey("k"); // 5 分の timer を残さない
  assert.equal((await p3).status, "closed");
  assert.equal(s.pending("k").length, 0);
});
