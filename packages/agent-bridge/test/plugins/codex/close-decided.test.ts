/**
 * Codex の worker: 失敗の turn（turn/completed failed）で理由が決まってから、子を止める間（stopAll）に close が来ても、error のまま。
 * 間は偽の子（fail-linger）が FAKE_RELEASE の file を待つ事で決める（固定の時間待ちを使わない）。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it, after } from "node:test";
import { createRegistry, type RunEnd, type RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";
import { baseRequest, testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { createCodexPlugin } from "../../../src/plugins/codex/index.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-codex-worker.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1" }] };
const tmp = mkdtempSync(join(tmpdir(), "codex-decided-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

it("Codex worker: 失敗の turn の後、子を止める間に close が来ても outcome は error（cancelled にならない）", async () => {
  const release = join(tmp, "release");
  const p = createCodexPlugin({ catalog, codexPath: process.execPath, prefixArgs: [FAKE], rpcTimeoutMs: 1500 });
  const h = createRegistry([p]).create("codex", testDeps()).start(
    baseRequest(p, { env: { ...(process.env as Record<string, string>), FAKE_MODE: "fail-linger", FAKE_RELEASE: release }, modelValue: "m1", closeGraceMs: 5000 }),
    new AbortController().signal,
  );
  const seen: RuntimeEvent[] = [];
  let sawFailedTurn!: () => void;
  const failedTurn = new Promise<void>((r) => { sawFailedTurn = r; });
  const reading = (async () => { for await (const e of h.events) { seen.push(e); if (e.kind === "turn_end" && e.result === "error") sawFailedTurn(); } })();
  await failedTurn; // 理由（失敗）が決まり、子の停止を待っている
  const closing = h.close(); // この間に close
  writeFileSync(release, "1"); // 子を終わらせる
  await closing;
  await reading;
  const ends = seen.filter((e): e is RunEnd => e.kind === "run_end");
  assert.equal(ends.length, 1);
  assert.equal(ends[0].result.outcome, "error");
  assert.match(ends[0].result.error?.message ?? "", /boom/);
});
