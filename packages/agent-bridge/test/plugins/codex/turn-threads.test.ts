/** 子の thread（subagent）の turn の知らせを、親の turn と取り違えない（対話と worker）。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { RunEnd, RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";
import { baseRequest } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { createCodexPlugin } from "../../../src/plugins/codex/index.ts";
import { startCodexWorker } from "../../../src/plugins/codex/run.ts";
import { CHILD, openRun, settle, watch } from "./helpers/manual-app-server.ts";

test("親の作業中に子の turn が始まって終わっても、親は作業中のまま。中断は親の turn に届き、追加の発言は親の turn に入る", async () => {
  const t = await openRun();
  const p = await t.working();
  p.started("tu-child", CHILD); await settle();
  const more = watch(t.h.send({ text: "more" })); await settle();
  assert.equal(p.call("steer:more").params.expectedTurnId, "tu-0", "子の turn への追加にしない");
  p.call("steer:more").ok(); await settle();
  assert.equal(more.r, "渡した");
  p.completed("tu-child", CHILD); await settle();
  assert.deepEqual(t.states(), ["idle", "running"], "待機に戻らない");
  assert.equal(t.seen.filter((e) => e.kind === "turn_end").length, 0, "子の turn の終わりで、親の turn を閉じない");
  const stop = t.h.interrupt(); await settle();
  p.call("interrupt:tu-0").ok(); p.completed("tu-0", undefined, "interrupted"); await stop; await settle();
  assert.deepEqual(t.states(), ["idle", "running", "idle"]);
  assert.deepEqual(t.seen.flatMap((e) => (e.kind === "turn_end" ? [e.result] : [])), ["interrupted"]);
  await t.h.close();
});

test("子の文・道具の枠は、今までどおり出る（子の turn が終わった後も）", async () => {
  const t = await openRun();
  const p = await t.working();
  p.started("tu-child", CHILD);
  p.text("c1", "子の文", CHILD); p.tool("ct1", "started", CHILD); p.tool("ct1", "completed", CHILD);
  p.completed("tu-child", CHILD); p.text("m1", "親の文"); await settle();
  assert.deepEqual(t.seen.flatMap((e) => (e.kind === "assistant_block" ? [e.text] : e.kind === "tool_call" || e.kind === "tool_result" ? [`${e.kind}:${e.toolUseId}`] : [])), ["子の文", "tool_call:ct1", "tool_result:ct1", "親の文"]);
  await t.h.close();
});

test("親が待機中に子の turn が始まっても、次の発言は新しい turn として出る。子の許可の問いに答えた後は待機に戻る", async () => {
  const t = await openRun();
  const p = await t.working();
  p.completed("tu-0"); p.started("tu-child", CHILD); await settle();
  assert.deepEqual(t.states(), ["idle", "running", "idle"]);
  await p.ask(CHILD); await settle();
  assert.deepEqual(t.states(), ["idle", "running", "idle", "waiting_ask", "idle"]);
  const next = watch(t.h.send({ text: "next" })); await settle();
  p.call("start:next").ok({ turn: { id: "tu-1" } }); await settle();
  assert.equal(next.r, "渡した");
  await t.h.close();
});

test("親が待機中に子の問いを待つ間、利用者の発言で始まった親の turn の running は、画面の記録に入る（状態だけの扱いにしない）", async () => {
  const t = await openRun({}, { deps: { approval: () => new Promise(() => {}) } });
  const p = await t.working();
  p.completed("tu-0"); await settle();
  void p.ask(CHILD); await settle();
  assert.deepEqual(t.states(), ["idle", "running", "idle", "waiting_ask"]);
  void t.h.send({ text: "next" }); await settle();
  const last = t.seen.filter((e) => e.kind === "status").at(-1);
  assert.deepEqual([last?.kind === "status" && last.state, last?.kind === "status" && last.stateOnly], ["running", undefined]);
  await t.h.close();
});

test("親の作業中に問いに答えて同じ turn へ戻った running は、状態だけの扱い（記録は turn の始まりの 1 つ）", async () => {
  const t = await openRun();
  const p = await t.working();
  await p.ask(); await settle();
  const runs = t.seen.flatMap((e) => (e.kind === "status" && e.state === "running" ? [e.stateOnly ?? false] : []));
  assert.deepEqual([t.states(), runs], [["idle", "running", "waiting_ask", "running"], [false, true]]);
  await t.h.close();
});

test("子の turn の知らせを、turn/start の答えを待つ発言に当てない", async () => {
  const t = await openRun();
  const first = watch(t.h.send({ text: "first" })); const more = watch(t.h.send({ text: "more" })); await settle();
  const p = t.p;
  p.started("tu-child", CHILD); await settle();
  assert.deepEqual([first.r, more.r, p.names()], ["渡した", "待ち", ["start:first"]]);
  p.started("tu-0"); await settle();
  assert.equal(p.call("steer:more").params.expectedTurnId, "tu-0");
  await t.h.close();
});

test("threadId の無い知らせ（古い Codex）は、自分の turn と見る", async () => {
  const t = await openRun();
  void t.h.send({ text: "first" }); await settle();
  t.p.started("tu-0", null); await settle();
  t.p.completed("tu-0", null); await settle();
  assert.deepEqual(t.states(), ["idle", "running", "idle"]);
  await t.h.close();
});

test("子の使用量を、親の使用量として出さない", async () => {
  const t = await openRun();
  const p = await t.working();
  const usage = (threadId: string, totalTokens: number) => p.notify("thread/tokenUsage/updated", { threadId, turnId: "x", tokenUsage: { total: { totalTokens }, modelContextWindow: 1000 } });
  usage("th-1", 500); usage(CHILD, 10); await settle();
  assert.deepEqual(t.seen.flatMap((e) => (e.kind === "context" ? [e.totalTokens] : [])), [500]);
  await t.h.close();
});

async function worker(env: Record<string, string> = {}) {
  const fake = fileURLToPath(new URL("./fixtures/fake-codex-worker.mjs", import.meta.url));
  const plugin = createCodexPlugin({ catalog: { schemaVersion: 1, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1" }] } });
  const h = startCodexWorker(baseRequest(plugin, { modelValue: "m1", env: { PATH: process.env.PATH ?? "", FAKE_MODE: "child", FAKE_TEXT: "親の答え", ...env } }), new AbortController().signal, { codexPath: process.execPath, prefixArgs: [fake] });
  const seen: RuntimeEvent[] = [];
  for await (const e of h.events) seen.push(e);
  await h.close();
  return { seen, result: (seen.at(-1) as RunEnd).result };
}

test("worker: 子の turn が失敗で終わっても run は続き、結果は親の文・親の使用量。子の文は event に出る", async () => {
  const { seen, result } = await worker();
  assert.deepEqual([result.outcome, result.finalText, result.usage?.contextTokens], ["ok", "親の答え", 500]);
  assert.deepEqual(seen.flatMap((e) => (e.kind === "assistant_block" ? [e.text] : e.kind === "turn_end" ? [e.result] : [])), ["親の答え", "子の文", "success"]);
});

test("worker: 親の turn の失敗の理由に、子の error を使わない", async () => {
  const { result } = await worker({ FAKE_PARENT_FAILS: "1" });
  assert.deepEqual([result.error?.code, result.error?.message], ["provider_error", "親の失敗"]);
});
