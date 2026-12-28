/** mode の受け渡しの対照（Issue #221）: 本物の実行子（entry.ts）+ 合成の SDK。permissionPolicy が auto の時だけ、SDK の query の options に mode: "auto" が入る。 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, type RunRequest } from "@agent-hand/bantou-agent-bridge/runtime";
import type { RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime/events";
import { testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { createJaiPlugin } from "../../../src/plugins/jai/plugin.ts";

const PKG = join(import.meta.dirname, "..", "..", "..");
const root = mkdtempSync(join(tmpdir(), "jai-mode-"));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "dist"), { recursive: true });
writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@jai-tools/agent-sdk", version: "9.9.9", type: "module" }));
// query が受けた options の mode を、MODE_OUT の file へ書くだけ
writeFileSync(join(root, "dist", "index.js"), `import { writeFileSync } from "node:fs";
export function query({ prompt, options }) {
  writeFileSync(process.env.MODE_OUT, JSON.stringify({ has: Object.hasOwn(options, "mode"), mode: options.mode ?? null }));
  return { close() {}, async interrupt() {}, async setModel() {},
    async *[Symbol.asyncIterator]() {
      yield { type: "query.ready", sessionId: "s" };
      let n = 0;
      for await (const i of prompt) {
        const runId = "r" + ++n; let seq = 0; const ev = (e) => ({ ...e, runId, seq: seq++ });
        yield ev({ type: "run.started", inputIds: [i.id] });
        yield ev({ type: "run.completed", inputIds: [i.id], text: "done:" + i.text });
      }
    } };
}
`);

async function seenMode(name: string, permissionPolicy: RunRequest["permissionPolicy"]): Promise<{ has: boolean; mode: string | null }> {
  const out = join(root, `${name}.json`);
  const seen: RuntimeEvent[] = [];
  const childEnv = { PATH: process.env.PATH ?? "", HOME: root, XDG_CONFIG_HOME: root, XDG_DATA_HOME: root, JAI_SDK_DIR: root, MODE_OUT: out };
  const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1" }] };
  const plugin = createJaiPlugin({ sdk: { env: {}, execPath: "/x", exists: () => false, readText: () => null, packageDir: () => null }, launch: { command: process.execPath, args: ["--import", "tsx", join(PKG, "src", "plugins", "jai", "entry.ts")], env: childEnv }, catalog });
  const h = createRegistry([plugin]).create("jai", testDeps()).start({ mode: "interactive", cwd: PKG, profileRef: "p", modelValue: null, env: {}, permissionPolicy, input: { text: "" }, closeGraceMs: 2000 }, new AbortController().signal);
  const all = (async () => { for await (const e of h.events) seen.push(e); })();
  await h.send({ text: "1" });
  const end = Date.now() + 15_000;
  while (!seen.some((e) => e.kind === "turn_end")) { assert.ok(Date.now() < end, "timeout"); await new Promise((r) => setTimeout(r, 50)); }
  await h.close();
  await all;
  return JSON.parse(readFileSync(out, "utf8")) as { has: boolean; mode: string | null };
}

test("permissionPolicy が auto の時だけ、SDK の query の options に mode: auto が入る", async () => {
  assert.deepEqual(await seenMode("auto", { mode: "auto" }), { has: true, mode: "auto" });
  assert.deepEqual(await seenMode("default", { mode: "default" }), { has: false, mode: null });
  assert.deepEqual(await seenMode("bypass", { mode: "bypassPermissions" }), { has: false, mode: null });
});
