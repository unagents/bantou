/**
 * Codex の対話: 失敗の理由が決まってから、子を止める間（driver.stop・session.stop）に close が来ても、error のまま（中断にならない）。
 * 間は deferred で決める（固定の時間待ちを使わない）。決まりの本文は docs/design/agent-plugins.md「閉じる時」。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, after } from "node:test";
import { guardHandle, type RunEnd, type RuntimeEvent } from "../../../src/runtime/index.ts";
import { startInteractive } from "../../../src/plugins/codex/interactive.ts";
import { startCodexAppServer } from "../../../src/plugins/codex/app-server-driver.ts";

const TMP = mkdtempSync(join(tmpdir(), "codex-close-decided-"));
const HANG = join(TMP, "hang.mjs");
writeFileSync(HANG, "setInterval(() => {}, 1000);\n");
after(() => rmSync(TMP, { recursive: true, force: true }));

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 5)); }
};
function deferred() { let go!: () => void; const p = new Promise<void>((r) => { go = r; }); return { p, go }; }
const runEnd = (seen: RuntimeEvent[]) => seen.filter((e): e is RunEnd => e.kind === "run_end");

/** driver.stop の返りを gate で止める。 */
function gatedFactory(gate: Promise<void>, onStop: () => void): typeof startCodexAppServer {
  return ((o: Parameters<typeof startCodexAppServer>[0]) => {
    const d = startCodexAppServer(o);
    const stop = d.stop.bind(d);
    return Object.assign(Object.create(Object.getPrototypeOf(d)), d, {
      get pid() { return d.pid; }, get exited() { return d.exited; },
      stop: () => { onStop(); return gate.then(() => stop()); },
    });
  }) as typeof startCodexAppServer;
}

for (const via of ["raw", "guard"] as const) {
  test(`Codex 対話: 起動の失敗（initialize）の後の driver.stop の間に close が来ても、error のまま（${via}）`, async () => {
    const gate = deferred();
    let stopCalled = false;
    const ctl = new AbortController();
    const inner = startInteractive(
      { approval: async () => ({ decision: "deny" }), codexPath: process.execPath, prefixArgs: [HANG], initializeTimeoutMs: 50, driverFactory: gatedFactory(gate.p, () => { stopCalled = true; }) },
      { mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: "m1", env: { PATH: process.env.PATH ?? "" }, permissionPolicy: { mode: "default" }, input: { text: "" }, closeGraceMs: 300 },
      ctl.signal,
    );
    const h = via === "guard" ? guardHandle(inner, ctl.signal, { closeGraceMs: 3000 }) : inner;
    const seen: RuntimeEvent[] = [];
    const reading = (async () => { for await (const e of h.events) seen.push(e); })();
    await until(() => stopCalled); // 失敗の理由は決まり、driver.stop の返りを待っている
    const closing = h.close(); // この間に close
    gate.go();
    await closing;
    await reading;
    assert.equal(runEnd(seen).length, 1);
    assert.equal(runEnd(seen)[0].result.outcome, "error", "失敗が中断に替わらない");
  });
}
