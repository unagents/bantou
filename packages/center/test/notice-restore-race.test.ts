/**
 * center の起動の時: 身代わりの控えの受け直し（deliverAwake → submit → file に書く）と、預かりの file の復元（restoreStored）の順。
 * どの順でも、知らせは 1 件ごとに 1 回だけ積まれ、file に在ってまだ読んでいない物を上書きで消さない。
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createHash } from "node:crypto";
import { createStandInBridge } from "../src/stand-in-bridge.js";
import { createNoticeStore } from "../src/notice-store.js";
import type { LinkInbound } from "../src/server-link.js";

// 組ごとに別の dir（.gitignore 済みの .test-tmp の下）。同じ checkout で並べて流しても、互いの dir を消さない
const tmpBase = join(import.meta.dirname, "..", ".test-tmp");
mkdirSync(tmpBase, { recursive: true });
const tmpRoot = mkdtempSync(join(tmpBase, "notice-restore-"));
after(() => rmSync(tmpRoot, { recursive: true, force: true }));

function rig() {
  const dir = mkdtempSync(join(tmpRoot, "r-"));
  const store = createNoticeStore(dir, () => {});
  const bridge = createStandInBridge({
    gate: { sync: async () => {}, drop: async () => {} },
    isStandIn: () => true,
    isSleeping: () => false,
    // 渡さない（積まれた数だけを見る）
    stateOf: () => "working",
    enqueue: async () => ({ ok: false, reason: "test" }) as never,
    probe: () => ({ running: true, afterAbort: false, firstTurnStarted: true, conversationId: "c1" }),
    store,
    sessionNames: () => ["s1"],
    log: () => {},
  });
  const msg = (id: number, text: string) => ({ id, from_id: "x", from_name: "o-cap", text, mode: "pull", meta: null }) as unknown as LinkInbound;
  const fileTexts = (): string[] => readdirSync(dir).filter((f) => f.endsWith(".json")).flatMap((f) => (JSON.parse(readFileSync(join(dir, f), "utf8")) as { records: { text: string }[] }).records.map((r) => r.text.replace(/^\[messenger message from o-cap\]\n/, "")));
  const writeOld = (texts: string[]) =>
    writeFileSync(join(dir, `${createHash("sha256").update("s1").digest("hex").slice(0, 32)}.json`), JSON.stringify({ v: 2, session: "s1", records: texts.map((text) => ({ text, status: "held", resends: 0 })) }));
  return { bridge, msg, fileTexts, writeOld, store };
}

test("起動の順 1: 控えの受け直しが復元の前に来ても、1 回だけ積む", () => {
  const r = rig();
  r.bridge.deliverAwake("s1", r.msg(9, "hello"));
  r.bridge.restoreStored();
  assert.equal(r.bridge.delivery.pendingCount("s1"), 1);
  assert.deepEqual(r.fileTexts(), ["hello"]);
});

test("起動の順 2: 前の center が残した物（同じ id）を、復元の前に受け直しても後に受け直しても 1 回", () => {
  for (const order of ["before", "after"] as const) {
    const r = rig();
    // 前の center: 受けて file に残したが、控えを消す前に落ちた
    const prev = rig();
    prev.bridge.deliverAwake("s1", prev.msg(5, "hello"));
    const recs = prev.store.loadAll()[0].records;
    r.store.save("s1", recs);
    if (order === "before") r.bridge.deliverAwake("s1", r.msg(5, "hello"));
    r.bridge.restoreStored();
    if (order === "after") r.bridge.deliverAwake("s1", r.msg(5, "hello"));
    assert.equal(r.bridge.delivery.pendingCount("s1"), 1, order);
  }
});

test("起動の順 3: 0.1.82 の file（id が無い）を読め、復元の前の受け直しで上書きして消さない。全件が 1 回ずつ", () => {
  const r = rig();
  r.writeOld(["a", "b"]);
  r.bridge.deliverAwake("s1", r.msg(7, "c"));
  assert.deepEqual(r.fileTexts().sort(), ["a", "b", "c"]);
  r.bridge.restoreStored();
  assert.equal(r.bridge.delivery.pendingCount("s1"), 3);
  assert.deepEqual(r.fileTexts().sort(), ["a", "b", "c"]);
});

test("起動の順 4: 本文が同じでも id が違えば別の知らせ（本文の一致で除かない）", () => {
  const r = rig();
  r.bridge.deliverAwake("s1", r.msg(1, "same"));
  r.bridge.restoreStored();
  r.bridge.deliverAwake("s1", r.msg(2, "same"));
  assert.equal(r.bridge.delivery.pendingCount("s1"), 2);
});

test("起動の順 5: broker が起き直して id を振り直した（前の center の預かりと同じ id で別の本文）。別の知らせとして積む", () => {
  for (const order of ["before", "after"] as const) {
    const r = rig();
    const prev = rig();
    prev.bridge.deliverAwake("s1", prev.msg(3, "old"));
    r.store.save("s1", prev.store.loadAll()[0].records);
    if (order === "before") r.bridge.deliverAwake("s1", r.msg(3, "new"));
    r.bridge.restoreStored();
    if (order === "after") r.bridge.deliverAwake("s1", r.msg(3, "new"));
    assert.equal(r.bridge.delivery.pendingCount("s1"), 2, order);
    assert.deepEqual(r.fileTexts().sort(), ["new", "old"], order);
  }
});

test("起動の順 6: 停止で切れた turn に促す 1 行（cont）も id を持ち、復元の前の書き込みで消えず、復元で 1 回だけ積む", () => {
  const r = rig();
  const cont = { nid: "c:cont-1", text: "続き", status: "handed", resends: 1, cont: true };
  r.store.save("s1", [cont as never]);
  r.bridge.deliverAwake("s1", r.msg(8, "x"));
  const file = () => r.store.loadAll()[0].records as { nid?: string; cont?: boolean }[];
  assert.equal(file().filter((x) => x.cont).length, 1, "復元の前の書き込みで消えない・増えない");
  r.bridge.restoreStored();
  r.bridge.restoreStored();
  assert.equal(r.bridge.delivery.pendingCount("s1"), 2);
  assert.deepEqual(file().filter((x) => x.cont).map((x) => x.nid), ["c:cont-1"]);
});
