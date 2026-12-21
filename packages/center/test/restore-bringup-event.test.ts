/**
 * #11 AP11-19: center の起動の続き（bringUp）で、順番を待っていた session の作業 dir を作れない時（外付けの disk を外した時など）。
 * 読み終えた時（changed ""）には「起動中」と見せているので、外した後にその session の changed を出し、画面に「止まっている」を取り直させる。
 * 見え方は PR #33 の前（305fb102）と同じ: 状態は stopped、眠りでない、lastError は無い（理由は log に出る）。
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { def, HandoverCenter, type Row } from "./helpers/handover-center.js";

/** ok は作業 dir を作れる。bad は作業 dir の親が file なので作れない（ENOTDIR）。 */
function seedBad(h: HandoverCenter): void {
  h.seed({ agents: [def("a-1")], defaultAgentId: "a-1", main: [{ name: "ok", agentId: "a-1" }, { name: "bad", agentId: "a-1" }] });
  writeFileSync(join(h.dir, "notdir"), "x");
  h.writeMain(h.main().map((r) => (r.name === "bad" ? { ...r, path: join(h.dir, "notdir", "bad") } : r)));
}

test("起動の続きで作業 dir を作れない session は、「起動中」と見せた後に、起動中でなくなった事を画面へ知らせる", async () => {
  const h = new HandoverCenter("usable");
  try {
    seedBad(h);
    const c = await h.boot();
    const at = c.events.findIndex((e) => e.reason === "changed" && e.name === "");
    assert.ok(at >= 0);
    assert.notEqual(c.mgr.list().find((s: Row) => s.name === "bad").state, "starting");
    assert.ok(c.events.slice(at + 1).some((e) => e.name === "bad"), JSON.stringify(c.events));
  } finally { await h.close(); }
});

test("作業 dir を作れなかった session は、知らせを受けて取り直した一覧で、PR #33 の前と同じく「止まっている」（眠りでない・lastError 無し）。理由は log に残り、他の session は起きる", async () => {
  const h = new HandoverCenter("usable");
  /** 知らせの時に画面が取り直す一覧の、bad の見え方。 */
  const seen: Row[] = [];
  const events: Row[] = [];
  const pick = (s: Row | undefined): Row => ({ state: s?.state, sleeping: s?.sleeping, lastError: s?.lastError });
  try {
    seedBad(h);
    const publish = (e: Row): void => {
      events.push(e);
      if (e.name === "bad" || e.name === "") seen.push({ reason: e.reason, name: e.name, ...pick(h.last?.mgr.list().find((s: Row) => s.name === "bad")) });
    };
    const c = await h.boot({ manager: { events: { publish } } });
    // 読み終えた時は「起動中」（順番待ち）
    assert.deepEqual(seen.find((v) => v.reason === "changed" && v.name === ""), { reason: "changed", name: "", state: "starting", sleeping: false, lastError: undefined }, JSON.stringify(seen));
    // 最後の知らせの時に取り直した一覧も、今の一覧も、止まっている（PR #33 の前と同じ見え方）
    const last = seen.at(-1)!;
    assert.deepEqual(last, { reason: "changed", name: "bad", state: "stopped", sleeping: false, lastError: undefined }, JSON.stringify(seen));
    assert.deepEqual(pick(c.mgr.list().find((s: Row) => s.name === "bad")), { state: "stopped", sleeping: false, lastError: undefined });
    assert.equal(events.filter((e) => e.name === "bad" && e.reason === "changed").length, 1, JSON.stringify(events));
    // 理由は log に出る
    assert.ok(h.logs.some((l) => l.startsWith("session 復帰失敗: bad") && l.includes("ENOTDIR")), h.logs.join("\n"));
    // 記録は消えない。他の session は順番どおり起きる
    assert.ok(h.main().some((r) => r.name === "bad"));
    assert.notEqual(c.mgr.list().find((s: Row) => s.name === "ok").state, "starting");
    assert.ok(events.some((e) => e.reason === "changed" && e.name === "ok"), JSON.stringify(events));
  } finally { await h.close(); }
});
