/** 使用量の取得の配線（Issue #23）: 本物の実行子（entry.ts）+ 合成の SDK。値は getUsage().context の直近のメインの 1 リクエストの実測だけで、event の列には流れない。 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, type RunRequest } from "@agent-hand/bantou-agent-bridge/runtime";
import type { RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime/events";
import { testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import type { JaiUsageReport } from "../../../src/plugins/jai/context-usage.ts";
import { createJaiPlugin } from "../../../src/plugins/jai/plugin.ts";

const PKG = join(import.meta.dirname, "..", "..", "..");
const root = mkdtempSync(join(tmpdir(), "jai-usage-"));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "dist"), { recursive: true });
writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@jai-tools/agent-sdk", version: "9.9.9", type: "module" }));
// 発言の文が、その run の後の getUsage の答えを決める。累計・推定は、混ざれば分かる大きい値
writeFileSync(join(root, "dist", "index.js"), `export function query({ prompt }) {
  let last = "";
  const usage = (context) => ({ total: { inputTokens: 999999 }, estimatedSentTokens: 888888, context });
  const q = { close() {}, async interrupt() {}, async setModel() {},
    async *[Symbol.asyncIterator]() {
      yield { type: "query.ready", sessionId: "s" };
      let n = 0;
      for await (const i of prompt) {
        const runId = "r" + ++n; let seq = 0; const ev = (e) => ({ ...e, runId, seq: seq++ });
        yield ev({ type: "run.started", inputIds: [i.id] });
        last = i.text;
        yield ev({ type: "run.completed", inputIds: [i.id], text: "done:" + i.text });
      }
    } };
  if (process.env.NO_USAGE !== "1") q.getUsage = async () => {
    if (last === "null") return usage(null);
    if (last === "multi") return usage({ inputTokens: 5, single: false });
    if (last === "throw") throw new Error("no usage");
    if (last === "never") return new Promise(() => {});
    return usage({ inputTokens: Number(last), single: true, model: "resolved-model" });
  };
  return q;
}
`);

function open(env: Record<string, string> = {}, request: Partial<RunRequest> = {}) {
  const reports: JaiUsageReport[] = [], seen: RuntimeEvent[] = [];
  let wake = () => {};
  const changed = () => { const w = wake; wake = () => {}; w(); };
  const childEnv = { PATH: process.env.PATH ?? "", HOME: root, XDG_CONFIG_HOME: root, XDG_DATA_HOME: root, JAI_SDK_DIR: root, ...env };
  const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1" }, { id: "m2", label: "M2", value: "m2" }] };
  const plugin = createJaiPlugin({ sdk: { env: {}, execPath: "/x", exists: () => false, readText: () => null, packageDir: () => null }, launch: { command: process.execPath, args: ["--import", "tsx", join(PKG, "src", "plugins", "jai", "entry.ts")], env: childEnv }, catalog });
  const h = createRegistry([plugin]).create("jai", testDeps()).start({ mode: "interactive", cwd: PKG, profileRef: "p", modelValue: null, env: {}, permissionPolicy: { mode: "default" }, input: { text: "" }, closeGraceMs: 2000, providerOptions: { jai: { onUsage: (r) => { reports.push(r); changed(); } } }, ...request }, new AbortController().signal);
  const all = (async () => { for await (const e of h.events) { seen.push(e); changed(); } })();
  const until = async (f: () => boolean) => {
    const end = Date.now() + 15_000;
    while (!f()) { assert.ok(Date.now() < end, "timeout"); await new Promise<void>((r) => { wake = r; setTimeout(r, 500); }); }
  };
  const turns = () => seen.filter((e) => e.kind === "turn_end").length;
  const say = async (text: string) => { const n = turns(); await h.send({ text }); await until(() => turns() > n); };
  return { h, all, reports, seen, until, say };
}

test("run の終わりごとに 1 回、直近の 1 リクエストの実測だけが届く。測れない時は「測れない」。会話の event には出ない", async () => {
  const t = open();
  for (const text of ["12440", "multi", "null", "throw", "0"]) {
    const n = t.reports.length;
    await t.say(text);
    await t.until(() => t.reports.length > n);
  }
  assert.deepEqual(t.reports.map((r) => (r.measured ? r.usedTokens : null)), [12440, null, null, null, 0]);
  assert.ok(t.reports.every((r) => r.runModel === null && typeof r.runAgeMs === "number" && r.runAgeMs >= 0), "既定のままの会話は runModel: null（SDK が解決した名前ではない）");
  await t.h.close();
  await t.all;
  assert.equal(t.reports.length, 5);
  assert.ok(!t.seen.some((e) => e.kind === "context"));
  assert.equal(/999999|888888|resolved-model/.test(JSON.stringify([t.seen, t.reports])), false, "累計・推定・実モデル名はどこにも出ない");
});

test("runModel は、その run を始めた時に設定されていたモデル（起動の指定 → setModel → 既定へ戻す）", async () => {
  const t = open({}, { modelValue: "m1" });
  const run = async (n: string) => { const c = t.reports.length; await t.say(n); await t.until(() => t.reports.length > c); };
  await run("1");
  await t.h.setModel("m2");
  await run("2");
  await t.h.setModel(null);
  await run("3");
  assert.deepEqual(t.reports.map((r) => r.runModel), ["m1", "m2", null]);
  await t.h.close();
});

test("答えの来ない getUsage は、run の終わりも次の発言も待たせず、閉じた後に知らせも来ない。getUsage の無い SDK は「測れない」", async () => {
  const t = open();
  await t.say("never");
  await t.say("7"); // 前の取得を待たずに次の run が済む
  await t.until(() => t.reports.some((r) => r.measured));
  assert.equal(t.reports.length, 1, "前の run の答えはまだ無い");
  await t.h.close();
  await t.all;
  assert.equal(t.reports.length, 1);
  const old = open({ NO_USAGE: "1" });
  await old.say("7");
  await old.until(() => old.reports.length === 1);
  assert.equal(old.reports[0]!.measured, false);
  await old.h.close();
});
