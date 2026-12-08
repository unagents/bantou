import assert from "node:assert/strict";
import { test } from "node:test";
import { makeRig } from "./fake-codex.js";

const S = "s";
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

const RUNS = Number(process.env.NOTICE_RANDOM_RUNS ?? 3000);

test(`乱数の列 ${RUNS} 本: ちょうど 1 回処理・取りこぼし無し・端末に書かない・書きかけに混ぜない`, async () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const rnd = rng(seed);
    const pick = (n: number) => Math.floor(rnd() * n);
    const r = makeRig();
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
      r.d.setStopping(S, false);
      await r.d.poke(S, { wake: true });
    };
    const n = 8 + pick(30);
    for (let i = 0; i < n; i++) {
      const ev = pick(14);
      trace.push(String(ev));
      switch (ev) {
        case 0: case 1: case 2: {
          const id = sent.length + 1;
          sent.push(id);
          r.d.submit(S, { from: "p", text: `T${id}.` });
          if (sleeping) await wake("message");
          break;
        }
        case 3: if (!sleeping && !r.c.turn && r.c.state() === "idle") (r.c.turn = { text: "user", endAt: r.c.now + 2000 + pick(5000) }), (r.c.afterAbort = false), (r.c.firstTurn ||= false), (r.c.changed = true), r.c.convId || void 0; break;
        case 4: r.c.userAbort(); break;
        case 5: r.c.permission(); break;
        case 6: r.c.approve(); break;
        case 7: r.c.askSelect(); break;
        case 8: r.c.dismiss(); break;
        case 9: r.c.type(); break;
        case 10: if (!sleeping && r.c.running && r.c.state() === "idle") {
          sleeping = true;
          r.d.setStopping(S, true);
          await r.d.poke(S);
          r.c.sleep();
          await r.d.settle(S);
          trace.push(`sleep pending=${r.d.pendingCount(S)}`);
          if (r.d.pendingCount(S) > 0) await wake("pending");
        } break;
        case 11: if (sleeping) await wake("user"); break;
        case 12: {
          for (const x of r.d.snapshot(S)) if (x.status === "handed" && x.route === "terminal") for (const m of x.text.matchAll(/T(\d+)\./g)) terminalKilled.add(Number(m[1]));
          r.killCenter();
          trace.push("kill");
          break;
        }
        default: break;
      }
      await r.advance(pick(4) === 0 ? 100 : pick(9000));
    }
    // 利用者が何もしない待機中に置く
    r.c.clearDraft();
    r.c.dismiss();
    if (r.c.perm) r.c.userAbort();
    if (sleeping) await wake("final");
    await r.advance(400_000);
    const ctx = `seed=${seed} trace=${trace.join(",")}${process.env.DBG ? "\nLOGS " + r.logs.join("\n") + "\nPROC " + JSON.stringify(r.c.processed) + JSON.stringify(r.d.snapshot(S)) + JSON.stringify(r.c.probe()) + r.c.draft : ""}`;
    assert.deepEqual(r.c.violations, [], ctx);
    for (const id of sent) {
      const c = r.c.count(`T${id}.`);
      assert.ok(c >= 1, `0 回: T${id} ${ctx}`);
      assert.ok(c === 1 || terminalKilled.has(id), `${c} 回: T${id} ${ctx}`);
    }
    assert.equal(r.d.pendingCount(S), 0, `残り ${ctx} ${JSON.stringify(r.d.snapshot(S))}`);
    assert.equal(r.c.state(), "idle", ctx);
  }
});
