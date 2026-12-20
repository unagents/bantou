/** turn の id の当てはめ: 始まりの知らせ・終わりの知らせ・turn/start の答えが、どの順で来ても、今の turn と発言の相手を取り違えない。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHILD, openRun, settle, watch } from "./helpers/manual-app-server.ts";

/** host に出た turn の終わり（center はここで道具の枠を閉じる） */
const ends = (t: { seen: { kind: string; result?: unknown }[] }) => t.seen.flatMap((e) => (e.kind === "turn_end" ? [e.result] : []));

/** 追加の発言 2 つが終わった turn への追加として断られ、同時に送り直された所（どちらも turn/start の答えを待つ） */
async function resent() {
  const t = await openRun();
  const p = await t.working();
  const m1 = watch(t.h.send({ text: "m1" })); const m2 = watch(t.h.send({ text: "m2" })); await settle();
  p.completed("tu-0"); p.call("steer:m1").refuse(); p.call("steer:m2").refuse(); await settle();
  assert.deepEqual(p.names(), ["start:zero", "steer:m1", "steer:m2", "start:m1", "start:m2"]);
  return { t, p, m1, m2 };
}

test("答えで分かった今の turn の、始まりの知らせが後から来ても、まだ答えの無い次の発言に当てない", async () => {
  const { t, p } = await resent();
  p.call("start:m1").ok({ turn: { id: "tu-1" } }); await settle();
  p.started("tu-1"); await settle();
  // m2 の turn はまだ分からない。ここで tu-1 と取り違えると、次の発言が m2 の答えを待たずに tu-1 への追加になる
  const next = watch(t.h.send({ text: "next" })); await settle();
  assert.deepEqual([next.r, p.names().at(-1)], ["待ち", "start:m2"]);
  p.completed("tu-1"); p.started("tu-2"); await settle();
  assert.equal(p.call("steer:next").params.expectedTurnId, "tu-2");
  assert.equal(next.r, "渡した");
  await t.h.close();
});

test("同時に送り直した 2 つの答えが来た後の、始まりの知らせは、どの発言にも当てない。次の発言は余計に待たない", async () => {
  const { t, p, m1, m2 } = await resent();
  p.call("start:m1").ok({ turn: { id: "tu-1" } }); p.call("start:m2").ok({ turn: { id: "tu-2" } }); await settle();
  p.started("tu-1"); p.completed("tu-1"); p.started("tu-2"); await settle();
  const next = watch(t.h.send({ text: "next" })); await settle();
  assert.deepEqual([m1.started, m2.started, next.r], ["始まった", "始まった", "渡した"]);
  assert.equal(p.call("steer:next").params.expectedTurnId, "tu-2");
  await t.h.close();
});

test("同時に送り直した 2 つの答えが逆の順（m2 が先）で来ても、2 つ目の turn の終わりは host に届く", async () => {
  const { t, p } = await resent();
  p.call("start:m2").ok({ turn: { id: "tu-2" } }); await settle();
  p.started("tu-1"); p.call("start:m1").ok({ turn: { id: "tu-1" } }); await settle();
  p.completed("tu-1"); await settle();
  assert.equal(t.states().at(-1), "idle");
  // 答えで id が分かっただけの tu-2 は、tu-1 が始まっても終わっていない。始まりの知らせで作業中に戻る（m2 の turn なので cause は付けない）
  p.started("tu-2"); await settle();
  assert.deepEqual(t.seen.filter((e) => e.kind === "status").at(-1), { kind: "status", state: "running" });
  p.completed("tu-2"); await settle();
  assert.deepEqual([ends(t), t.states().at(-1)], [["success", "success", "success"], "idle"]);
  await t.h.close();
});

test("終わった turn の始まりの知らせが遅れて来ても、作業中に戻らず、次の発言にも当てない", async () => {
  const t = await openRun();
  void t.h.send({ text: "a" }); await settle();
  const p = t.p;
  p.call("start:a").ok({ turn: { id: "tu-1" } }); p.completed("tu-1"); p.started("tu-1"); await settle();
  assert.deepEqual(t.states(), ["idle", "running", "idle"]);
  void t.h.send({ text: "b" }); await settle();
  p.started("tu-1"); const c = watch(t.h.send({ text: "c" })); await settle();
  assert.deepEqual([c.r, p.names()], ["待ち", ["start:a", "start:b"]]);
  p.started("tu-2"); await settle();
  assert.equal(p.call("steer:c").params.expectedTurnId, "tu-2");
  await t.h.close();
});

test("次の turn が始まった後に、前の turn の終わりが遅れて来ても、今の turn を終わりにしない", async () => {
  const t = await openRun();
  const p = await t.working();
  p.started("tu-1"); p.completed("tu-0"); await settle();
  assert.deepEqual(t.states(), ["idle", "running"]);
  const stop = t.h.interrupt(); await settle();
  p.call("interrupt:tu-1").ok(); await stop;
  await t.h.close();
});

test("次の turn が始まった後に来た、前の turn の遅れた終わりで、host に turn の終わりを出さない", async () => {
  const t = await openRun();
  const p = await t.working();
  p.started("tu-1"); p.completed("tu-0"); await settle();
  assert.deepEqual(ends(t), []);
  p.completed("tu-1"); await settle();
  assert.deepEqual([ends(t), t.states()], [["success"], ["idle", "running", "idle"]]);
  await t.h.close();
});

test("終わった turn の終わりが、次の turn の間にもう 1 度来ても、host に turn の終わりを出さず、今の turn も終わりにしない", async () => {
  const t = await openRun();
  const p = await t.working();
  p.completed("tu-0"); await settle();
  void t.h.send({ text: "next" }); await settle();
  p.call("start:next").ok({ turn: { id: "tu-1" } }); p.started("tu-1"); await settle();
  p.completed("tu-0"); await settle();
  assert.deepEqual([ends(t), t.states()], [["success"], ["idle", "running", "idle", "running"]]);
  const more = watch(t.h.send({ text: "more" })); await settle();
  assert.deepEqual([more.r, p.call("steer:more").params.expectedTurnId], ["渡した", "tu-1"]);
  await t.h.close();
});

test("次の発言の turn の id が分かる前に、終わった turn の終わりがもう 1 度来ても、待機に戻さず、turn の終わりも出さない", async () => {
  const t = await openRun();
  const p = await t.working();
  p.completed("tu-0"); await settle();
  void t.h.send({ text: "next" }); await settle();
  p.completed("tu-0"); await settle();
  assert.deepEqual([ends(t), t.states()], [["success"], ["idle", "running", "idle", "running"]]);
  p.call("start:next").ok({ turn: { id: "tu-1" } }); await settle();
  const more = watch(t.h.send({ text: "more" })); await settle();
  assert.deepEqual([more.r, p.call("steer:more").params.expectedTurnId], ["渡した", "tu-1"]);
  await t.h.close();
});

test("知らない turn の終わりで、host に turn の終わりを出さず、今の turn も終わりにしない（待機中も）", async () => {
  const t = await openRun();
  t.p.completed("tu-x"); await settle();
  assert.deepEqual([ends(t), t.states()], [[], ["idle"]]);
  const p = await t.working();
  p.completed("tu-y"); await settle();
  assert.deepEqual([ends(t), t.states()], [[], ["idle", "running"]]);
  p.completed("tu-0"); await settle();
  assert.deepEqual([ends(t), t.states()], [["success"], ["idle", "running", "idle"]]);
  await t.h.close();
});

test("相手が自分で始めた turn の知らせを先に当てても、turn/start の答えが来たら、答えの id に直す", async () => {
  const t = await openRun();
  void t.h.send({ text: "a" }); await settle();
  const p = t.p;
  p.started("tu-self"); p.completed("tu-self"); await settle();
  p.call("start:a").ok({ turn: { id: "tu-1" } }); p.started("tu-1"); await settle();
  const more = watch(t.h.send({ text: "more" })); await settle();
  assert.deepEqual([more.r, p.call("steer:more").params.expectedTurnId], ["渡した", "tu-1"]);
  await t.h.close();
});

test("答えより先に終わった turn を、遅れた答えで今の turn に戻さない（始まりの知らせが在る時も、無い時も）", async () => {
  for (const told of [true, false]) {
    const t = await openRun();
    void t.h.send({ text: "a" }); await settle();
    const p = t.p;
    if (told) p.started("tu-1");
    p.completed("tu-1"); await settle();
    void t.h.send({ text: "b" }); await settle(); // 始まりの知らせが無い時は、a の答えを待つ
    p.call("start:a").ok({ turn: { id: "tu-1" } }); await settle();
    assert.ok(p.names().includes("start:b"), `${told}: ${p.names().join()}`);
    await assert.rejects(t.h.interrupt(), { code: "turn_starting" }, `${told}: 中断を、終わった turn へ向けない`);
    const c = watch(t.h.send({ text: "c" })); await settle();
    assert.equal(c.r, "待ち", `${told}: 終わった turn への追加にしない`);
    p.started("tu-2"); await settle();
    assert.equal(p.call("steer:c").params.expectedTurnId, "tu-2");
    await t.h.close();
  }
});

test("動いている turn が在る間の turn/start の失敗で、待機に戻さない", async () => {
  const t = await openRun();
  const p = await t.working();
  const m1 = watch(t.h.send({ text: "m1" })); await settle();
  p.call("steer:m1").refuse(); await settle(); // 断られたが、tu-0 はまだ動いている
  p.call("start:m1").refuse(-32000, "boom"); await settle();
  assert.deepEqual([m1.started, t.states()], ["boom", ["idle", "running"]]);
  const stop = t.h.interrupt(); await settle();
  p.call("interrupt:tu-0").ok(); await stop;
  await t.h.close();
});

test("同時に送り直した 2 つのうち 1 つが失敗しても、残りが始まるまで待機に戻さない", async () => {
  const { t, p } = await resent();
  const before = t.states().length;
  p.call("start:m1").refuse(-32000, "boom"); await settle();
  assert.deepEqual(t.states().slice(before), []);
  p.call("start:m2").refuse(-32000, "boom"); await settle();
  assert.deepEqual(t.states().slice(before), ["idle"]);
  await t.h.close();
});

test("R1: m2 の turn の始まりの知らせが答えより先に来ても、相手が自分で始めた turn（cause: output）にしない", async () => {
  const { t, p, m2 } = await resent();
  p.started("tu-1"); await settle();
  p.call("start:m1").ok({ turn: { id: "tu-1" } }); await settle();
  p.completed("tu-1"); await settle();
  p.started("tu-2"); await settle();
  assert.deepEqual(t.seen.filter((e) => e.kind === "status").at(-1), { kind: "status", state: "running" });
  p.call("start:m2").ok({ turn: { id: "tu-2" } }); p.completed("tu-2"); await settle();
  assert.deepEqual([m2.started, ends(t), t.states().at(-1)], ["始まった", ["success", "success", "success"], "idle"]);
  await t.h.close();
});

test("R2: m2 の答えだけが先に来た所（m1 の turn の id はまだ分からない）の中断は、まだ始まっていない tu-2 へ向けず turn_starting", async () => {
  const { t, p } = await resent();
  p.call("start:m2").ok({ turn: { id: "tu-2" } }); await settle();
  const stop = t.h.interrupt().then(() => "ok", (e) => e.code as string); await settle();
  const sent = p.names().filter((n) => n.startsWith("interrupt:"));
  for (const n of sent) p.call(n).ok();
  assert.deepEqual([sent, await stop], [[], "turn_starting"]);
  // m1 の答えで id が分かれば、今の turn は先に出した m1 の tu-1
  p.call("start:m1").ok({ turn: { id: "tu-1" } }); await settle();
  const again = t.h.interrupt(); await settle();
  p.call("interrupt:tu-1").ok(); await again;
  await t.h.close();
});

test("R3: m2 の答えが m1 の答えより先に来ても、次の発言を、まだ始まっていない tu-2 への追加にしない", async () => {
  const { t, p } = await resent();
  p.call("start:m2").ok({ turn: { id: "tu-2" } }); await settle();
  const next = watch(t.h.send({ text: "next" })); await settle();
  assert.deepEqual([next.r, p.names().at(-1)], ["待ち", "start:m2"]); // m1 の turn の id がまだ分からない
  p.call("start:m1").ok({ turn: { id: "tu-1" } }); await settle();
  assert.deepEqual([next.r, p.call("steer:next").params.expectedTurnId], ["渡した", "tu-1"]);
  await t.h.close();
});

test("m2 の答えが先に来た後で m1 の turn/start が失敗したら、答えで分かった tu-2 を今の turn にする（待機に戻さない）", async () => {
  const { t, p } = await resent();
  const before = t.states().length;
  p.call("start:m2").ok({ turn: { id: "tu-2" } }); await settle();
  p.call("start:m1").refuse(-32000, "boom"); await settle();
  assert.deepEqual(t.states().slice(before), []);
  const next = watch(t.h.send({ text: "next" })); await settle();
  assert.deepEqual([next.r, p.call("steer:next").params.expectedTurnId], ["渡した", "tu-2"]);
  const stop = t.h.interrupt(); await settle();
  p.call("interrupt:tu-2").ok(); await stop;
  await t.h.close();
});

// ---- 答え（a1・a2）と、始まり・終わりの知らせ（s1 c1 s2 c2）の順の総当たり ----
type Step = "a1" | "a2" | "s1" | "c1" | "s2" | "c2" | "cs" | "cc";
/** s1 c1 s2 c2 の順は変えず、a1・a2 をどこに挟むか（30 通り） */
const ORDERS: Step[][] = [];
for (let i = 0; i <= 4; i++) for (let j = 0; j <= 5; j++) {
  const x: Step[] = ["s1", "c1", "s2", "c2"];
  x.splice(i, 0, "a1"); x.splice(j, 0, "a2");
  ORDERS.push(x);
}
/** 子の thread の turn（cs = 始まり、cc = 終わり）を at・to の所に挟む */
const withChild = (o: Step[], at: number, to: number): Step[] => { const x = [...o]; x.splice(at, 0, "cs"); x.splice(to, 0, "cc"); return x; };
const play = (p: Awaited<ReturnType<typeof resent>>["p"], s: Step) => {
  if (s === "a1" || s === "a2") p.call(`start:m${s[1]}`).ok({ turn: { id: `tu-${s[1]}` } });
  else if (s === "s1" || s === "s2") p.started(`tu-${s[1]}`);
  else if (s === "c1" || s === "c2") p.completed(`tu-${s[1]}`);
  else if (s === "cs") p.started("tu-c", CHILD);
  else p.completed("tu-c", CHILD);
};
/** 来た物（子の turn は数えない）から、中断の当て先と次の発言の出し方を決める */
const expected = (seen: Set<Step>) => {
  const running = seen.has("s1") && !seen.has("c1") ? "tu-1" : seen.has("s2") && !seen.has("c2") ? "tu-2" : null;
  const unknown = (!seen.has("a1") && !seen.has("s1")) || (!seen.has("a2") && !seen.has("s2")); // id のまだ分からない turn/start が在る
  // 中断: 動いている turn へ。m1 の turn が始まる前は、答えで分かった tu-1 へ（m1 の id が分からなければ届かない）。tu-1 の後は、m2 の id が分からなければ届かない、分かれば待機
  const interrupt = running ? `interrupt:${running}` : !seen.has("c1") ? (seen.has("a1") ? "interrupt:tu-1" : "turn_starting") : !seen.has("a2") && !seen.has("s2") ? "turn_starting" : "not_running";
  // 次の発言: id の分からない turn/start が在れば待つ。作業中は今の turn への追加（tu-1 が始まる前は答えで分かった tu-1）、待機は turn/start
  const next = unknown ? "待ち" : running ? `steer:${running}` : !seen.has("c1") ? "steer:tu-1" : "start";
  return { interrupt, next };
};
const label = (o: Step[]) => o.join(" ");

test("総当たり: a1・a2 を s1 c1 s2 c2 のどこに挟んでも（子の thread の turn を挟んでも）、終わりは 3 つ・最後は待機・cause は付かない", { timeout: 300_000 }, async () => {
  const runs = [...ORDERS, ...ORDERS.flatMap((o) => Array.from({ length: 7 }, (_, at) => Array.from({ length: 7 - at }, (_, k) => withChild(o, at, at + 1 + k))).flat())];
  const bad: string[] = [];
  for (const o of runs) {
    const { t, p, m1, m2 } = await resent();
    for (const s of o) { play(p, s); await settle(); }
    const got = { ends: ends(t), last: t.states().at(-1), causes: t.seen.filter((e) => e.kind === "status" && "cause" in e).length, started: [m1.started, m2.started] };
    const want = { ends: ["success", "success", "success"], last: "idle", causes: 0, started: ["始まった", "始まった"] };
    try { assert.deepEqual(got, want); } catch { bad.push(`${label(o)} → ${JSON.stringify(got)}`); }
    await t.h.close();
  }
  assert.deepEqual([runs.length, new Set(runs.map(label)).size], [870, 870]); // 30 通り + 子の始まり・終わりを挟む所（8 つから 2 つ = 28）× 30
  assert.deepEqual(bad, [], `${bad.length} / ${runs.length} 通りが違う`);
});

test("総当たり: どの途中でも、中断は動いている turn（無ければ届かない・待機）へ向き、次の発言は今の turn への追加か、id の分かるまで待つ", { timeout: 300_000 }, async () => {
  const seqs = [...ORDERS, ...ORDERS.map((o) => withChild(o, 1, 5))];
  const bad: string[] = [];
  for (const o of seqs) for (let cut = 0; cut <= o.length; cut++) {
    const part = o.slice(0, cut);
    const want = expected(new Set(part));
    {
      const { t, p } = await resent();
      for (const s of part) { play(p, s); await settle(); }
      const before = p.names().length;
      const stop = t.h.interrupt().then(() => "ok", (e) => e.code as string); await settle();
      const sent = p.names().slice(before).filter((n) => n.startsWith("interrupt:"));
      for (const n of sent) p.call(n).ok();
      const code = await stop;
      const got = sent.length === 1 && code === "ok" ? sent[0] : sent.length === 0 ? code : `${sent.join()}/${code}`;
      if (got !== want.interrupt) bad.push(`中断 [${label(part)}] → ${got}（期待 ${want.interrupt}）`);
      await t.h.close();
    }
    {
      const { t, p } = await resent();
      for (const s of part) { play(p, s); await settle(); }
      const next = watch(t.h.send({ text: "next" })); await settle();
      const issued = p.calls.find((c) => c.name.endsWith(":next"));
      const got = !issued ? (next.r === "待ち" ? "待ち" : `出さずに ${next.r}`) : issued.name === "start:next" ? "start" : `steer:${issued.params.expectedTurnId}`;
      if (got !== want.next) bad.push(`次の発言 [${label(part)}] → ${got}（期待 ${want.next}）`);
      await t.h.close();
    }
  }
  assert.deepEqual(bad, [], `${bad.length} 件が違う`);
});
