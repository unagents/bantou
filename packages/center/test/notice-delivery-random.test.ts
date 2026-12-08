import assert from "node:assert/strict";
import { test } from "node:test";
import { NUDGE_TEXT } from "../src/notice-delivery.js";
import { makeRig } from "./fake-codex.js";

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RUNS = Number(process.env.NOTICE_RANDOM_RUNS ?? 5000);

test(`乱数の列 ${RUNS} 本: ちょうど 1 回処理・取りこぼし無し・端末に書かない・書きかけに混ぜない`, async () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const rnd = rng(seed);
    const pick = (n: number) => Math.floor(rnd() * n);
    const r = makeRig();
    r.c.delayFn = () => 20 + Math.floor(rnd() * 2980); // 記録に本文が出るまで 20 ms〜3 秒
    let sameBody = 0;
    let sameAllowed = 0;
    let renames = 0;
    const okRows = (t: string) => t.split("\nOK").length - 1;
    const trace: string[] = [];
    const sent: number[] = [];
    const terminalKilled = new Set<number>();
    let sleeping = false;
    let wakes = 0;
    const wake = async (why: string) => {
      trace.push(`wake(${why})`);
      wakes++;
      r.c.wake(rnd() < 0.4);
      sleeping = false;
      r.d.setStopping(r.session, false);
      await r.d.poke(r.session, { wake: true });
    };
    const n = 8 + pick(30);
    for (let i = 0; i < n; i++) {
      const ev = pick(24);
      trace.push(String(ev));
      switch (ev) {
        case 0: case 1: case 2: {
          const id = sent.length + 1;
          if (rnd() < 0.3) {
            sameBody++; trace.push("OK");
            r.d.submit(r.session, { from: "p", text: "OK" });
          } else {
            sent.push(id);
            r.d.submit(r.session, { from: "p", text: `T${id}.` });
          }
          if (sleeping) await wake("message");
          break;
        }
        case 3: if (!sleeping) r.c.userSpeak(); break;
        case 4: r.c.userAbort(); break;
        case 5: r.c.permission(); break;
        case 6: r.c.approve(); break;
        case 7: r.c.askSelect(); break;
        case 8: r.c.dismiss(); break;
        case 9: r.c.type(); break;
        case 10: if (!sleeping && r.c.running && r.c.state() === "idle") {
          sleeping = true;
          r.d.setStopping(r.session, true);
          await r.d.poke(r.session);
          r.c.sleep();
          await r.d.settle(r.session);
          trace.push(`sleep pending=${r.d.pendingCount(r.session)}`);
          if (r.d.pendingCount(r.session) > 0) await wake("pending");
        } break;
        case 11: if (sleeping) await wake("user"); break;
        case 12: {
          for (const x of r.d.snapshot(r.session)) if (x.status === "handed" && x.route === "terminal") { sameAllowed += okRows(x.text); for (const m of x.text.matchAll(/T(\d+)\./g)) terminalKilled.add(Number(m[1])); }
          r.killCenter();
          trace.push("kill");
          break;
        }
        case 14: if (renames < 3) { r.rename(`s${++renames}`); trace.push("rename"); } break;
        case 15: // 停止の依頼 → 取り消し
          if (!sleeping) { r.d.setStopping(r.session, true); trace.push("stop-req"); await r.advance(pick(1500)); r.d.setStopping(r.session, false); await r.d.poke(r.session); trace.push("stop-cancel"); }
          break;
        case 16: if (rnd() < 0.5) { r.c.startupPending = true; r.c.ready = rnd() < 0.5; r.c.changed = true; trace.push("startup"); } break;
        case 17: r.c.startupPending = false; r.c.ready = true; r.c.changed = true; break;
        case 18: r.c.failNext = "fail"; break;
        case 19: r.c.failNext = "timeout-ok"; break;
        case 20: r.c.type(); trace.push("type"); await r.advance(pick(3000)); r.c.eraseTyped(); trace.push("erase"); break; // 打って消す
        case 21: if (rnd() < 0.5) { r.c.cancelNext = true; trace.push("cancel"); } else { r.c.userAbort(); r.c.type(); trace.push("abort-draft"); await r.advance(100_000 + pick(60_000)); } break; // 取りやめ / 中断の後の書きかけ（2 分前後）
        default: break;
      }
      await r.advance(pick(4) === 0 ? 100 : pick(9000));
    }
    // 利用者が何もしない待機中に置く
    r.c.startupPending = false;
    r.c.ready = true;
    r.c.failNext = null;
    r.c.cancelNext = false;
    r.c.dismiss();
    if (r.c.perm) r.c.userAbort();
    if (sleeping) await wake("final");
    r.c.userSpeak(); // 利用者が残った文を送って発言する
    r.c.clearDraft();
    await r.d.poke(r.session, { wake: true }); // 入れ直しを尽くして預かった物は、起き直した時に試す
    await r.advance(200_000);
    await r.d.poke(r.session, { wake: true });
    await r.advance(200_000);
    const ctx = `seed=${seed} trace=${trace.join(",")}${process.env.DBG ? "\nLOGS " + r.logs.join("\n") + "\nPROC " + JSON.stringify(r.c.processed) + JSON.stringify(r.d.snapshot(r.session)) + JSON.stringify(r.c.probe()) + r.c.draft : ""}`;
    assert.deepEqual(r.c.violations, [], ctx);
    for (const id of sent) {
      const c = r.c.count(`T${id}.`);
      assert.ok(c >= 1, `0 回: T${id} ${ctx}`);
      assert.ok(c === 1 || terminalKilled.has(id), `${c} 回: T${id} ${ctx}`);
    }
    const okCount = r.c.processed.filter((t) => t !== NUDGE_TEXT).reduce((a, t) => a + okRows(t), 0);
    assert.ok(okCount >= sameBody, `0 回（同じ本文）: ${okCount}/${sameBody} ${ctx}`);
    assert.ok(okCount <= sameBody + sameAllowed, `${okCount} 回（同じ本文 ${sameBody}）: ${ctx}`);
    assert.equal(r.d.pendingCount(r.session), 0, `残り ${ctx} ${JSON.stringify(r.d.snapshot(r.session))}`);
    assert.equal(r.c.state(), "idle", ctx);
  }
});
