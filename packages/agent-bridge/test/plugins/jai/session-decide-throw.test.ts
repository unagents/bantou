/**
 * 許可の問いの途中で、呼ぶ側の decide（plugin の approval・center の askBroker の口）が投げた時（session.ts の approve）。
 * 取り消しの無いまま投げても、子へ deny cancelled を 1 回だけ返す（fail closed）。会話は失敗にしない。偽の driver で子へ書いた物を見る。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createJaiSession, type JaiSessionOptions } from "../../../src/plugins/jai/session.ts";
import type { JaiSdkDriver, JaiSdkDriverOptions } from "../../../src/plugins/jai/sdk-driver.ts";
import type { JaiEvent } from "../../../src/plugins/jai/sdk-types.ts";

const tick = () => new Promise<void>((r) => setImmediate(r));

function harness(decide: JaiSessionOptions["decide"]) {
  const log: string[] = [];
  const failed: string[] = [];
  let opts!: JaiSdkDriverOptions;
  const driver: JaiSdkDriver = {
    pid: 4242, exited: null, writable: true,
    start: async () => ({ ok: true, sessionId: "s-1" }),
    input: () => true,
    interrupt: async () => ({ ok: true }),
    setModel: async () => ({ ok: true }),
    permit: (id, r) => { log.push(`permit ${id} ${r.behavior}${r.behavior === "deny" ? ` ${r.message}` : ""}`); return true; },
    stop: async () => ({ code: 0, signal: null }),
    descendants: () => [],
  };
  const s = createJaiSession({
    inputIdPrefix: "u-",
    command: "x", args: [], cwd: "/", env: {}, plan: () => ({ options: {} as never }),
    emit: () => {},
    decide,
    onFail: (code) => failed.push(code),
    driverFactory: (o) => { opts = o; return driver; },
  });
  let seq = 0;
  const ev = (runId: string, e: Record<string, unknown>) => opts.onEvent!({ runId, seq: ++seq, ...e } as unknown as JaiEvent);
  const ask = (id: string, toolUseID: string, runId: string) => opts.onPermission!({ id, toolName: "shell", input: { command: "rm x" }, toolUseID, runId, preview: "rm x" });
  return { s, log, failed, ev, ask };
}

for (const [label, decide] of [
  ["非同期で reject", async () => { throw new Error("broker down"); }],
  ["同期で throw", () => { throw new Error("broker down"); }],
] as const) {
  test(`decide が投げた（${label}）時は、子へ deny cancelled を 1 回だけ返し、会話は失敗にしない`, async () => {
    let calls = 0;
    const signals: AbortSignal[] = [];
    const t = harness((_ask, signal) => { calls++; signals.push(signal); return decide(); });
    assert.deepEqual(await t.s.start(), { ok: true });
    assert.equal(t.s.send("go", { text: "go", from: { kind: "user" } }), true);
    t.ev("r-1", { type: "run.started", inputIds: ["u-1"] });
    t.ask("p-1", "c-1", "r-1");
    await tick();
    assert.equal(calls, 1);
    assert.equal(signals[0]?.aborted, false, "取り消しの無いまま投げた");
    assert.deepEqual(t.log, ["permit p-1 deny cancelled"]);
    assert.equal(t.s.state, "busy");
    assert.deepEqual(t.failed, []);
    // run の終わり・停止の後でも、答えは二重にしない
    t.ev("r-1", { type: "run.completed", text: "denied", inputIds: ["u-1"] });
    assert.equal(t.s.state, "ready");
    await t.s.stop();
    assert.deepEqual(t.log, ["permit p-1 deny cancelled"]);
  });
}
