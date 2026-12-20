/** 合成の SDK で、Node の独立 entry と compile した binary の自己起動の両方から、plugin の worker run を 1 回ずつ通す。bun が無ければ飛ばす。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createRegistry } from "@agent-hand/bantou-agent-bridge/runtime";
import type { RunEnd, RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime/events";
import { testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { createJaiPlugin } from "../../../src/plugins/jai/plugin.ts";
import { nodeJaiSessionLaunch } from "../../../src/plugins/jai/session-launch.ts";

const PKG = join(import.meta.dirname, "..", "..", "..");
const hasBun = spawnSync("bun", ["--version"]).status === 0;

function syntheticSdk(root: string): string {
  const dir = join(root, "sdk");
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@jai-tools/agent-sdk", version: "9.9.9", type: "module", exports: { ".": "./dist/index.js" } }));
  writeFileSync(join(dir, "dist", "index.js"), `export function query({ prompt, options }) {
  let closed = false;
  return { close() { closed = true; }, async interrupt() {}, async setModel() {},
    async *[Symbol.asyncIterator]() {
      yield { type: "query.ready", sessionId: "syn-1" };
      let seq = 0;
      for await (const i of prompt) {
        const runId = "r" + (seq + 1);
        const ev = (e) => ({ ...e, runId, seq: seq++ });
        yield ev({ type: "run.started", inputIds: [i.id] });
        yield ev({ type: "turn.started", turnId: "t1" });
        yield ev({ type: "text.delta", turnId: "t1", text: "syn:" + i.text });
        yield ev({ type: "run.completed", text: "syn:" + i.text });
        if (closed) return;
      }
    } };
}
`);
  return dir;
}

test("合成の SDK: Node の独立 entry と compile した binary の自己起動で、それぞれ 1 run が通る", { skip: !hasBun }, async (t) => {
  const root = mkdtempSync(join(PKG, ".tmp-jai-run-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sdk = syntheticSdk(root);
  const entry = join(root, "jai-session.mjs");
  const bin = join(root, "jai-bin");
  assert.equal(spawnSync("bun", ["scripts/jai/build-jai-session.mjs", entry], { cwd: PKG, encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("bun", ["build", "--compile", "src/plugins/jai/entry.ts", "--outfile", bin], { cwd: PKG, encoding: "utf8" }).status, 0);
  const env = { ...process.env, JAI_SDK_DIR: sdk };
  const catalog = { schemaVersion: 1 as const, recommendedModelId: "m", models: [{ id: "m", label: "M", value: "m" }] };
  for (const launch of [nodeJaiSessionLaunch(entry, env), { command: bin, args: [] as string[], env }]) {
    const plugin = createJaiPlugin({ sdk: { env, execPath: bin, exists: () => false, readText: () => null, packageDir: () => null }, launch, catalog });
    const inst = createRegistry([plugin]).create("jai", testDeps());
    const h = inst.start({ mode: "worker", cwd: process.cwd(), profileRef: "p", modelValue: "m", env: {}, permissionPolicy: { mode: "default" }, input: { text: "hi" }, timeoutMs: 20_000 }, new AbortController().signal);
    const evs: RuntimeEvent[] = [];
    for await (const e of h.events) evs.push(e);
    const r = (evs.at(-1) as RunEnd).result;
    assert.equal(r.outcome, "ok", JSON.stringify(r));
    assert.equal(r.finalText, "syn:hi");
    assert.equal(r.providerSessionId, "syn-1");
  }
});
