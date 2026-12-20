// 旧版混在: 公開版の実物と新しい版を混ぜた時の確かめ（Issue #14・#40）。流し方は docs/ops/ci.md の「旧版混在の test」。
// 実物 = 内蔵の本物の broker（loopback・discovery off）・npm の Server 0.13.0（別の process）・git の tag / branch の Center の module。
// 写し・偽 = 偽の claude（config の session.claude）と、worker の ws（つながない）だけ。本物の Center の process は Linux で起きないので、module を直に使う。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { countReplies, loadCenter, mkRig, need, NEW_ROOT, sleep, startNewServer, startNpmServer, until, type Rig, type Srv } from "./rig";

const OLD = (): string => need("VMIX_OLD");
const SID = "00000000-0000-4000-8000-000000000001";
const rec = (k: string, v: unknown): void => console.log(`RECORD ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);

async function capOf(c: Awaited<ReturnType<typeof loadCenter>>, rig: Rig, owner: string) {
  const msgs: Array<Record<string, unknown>> = [];
  const cap = c.createClient(c.capSessionName(owner), () => {}, rig.brokerUrl);
  cap.onMessage((m: { text: string }) => { try { msgs.push(JSON.parse(m.text)); } catch { /* 無視 */ } });
  await cap.connect();
  return { msgs, close: async () => { await cap.close?.(); } };
}

/** 通しの場面: 質問 → 返答 → 承認の依頼 → 承認 → report、別の作業の stop。 */
async function flow(centerRoot: string, startServer: (r: Rig) => Promise<Srv>, label: string): Promise<void> {
  const rig = await mkRig();
  const srv = await startServer(rig);
  const c = await loadCenter(centerRoot, rig.brokerUrl);
  const cap1 = await capOf(c, rig, "pm1");
  try {
    await rig.setCtl("chain");
    await c.manager.send({ owner: "pm1", server: srv.name, prompt: "do" });
    await until(() => cap1.msgs.length >= 1, 20_000, `${label}: 質問`, srv.log);
    assert.deepEqual([cap1.msgs[0]!.status, cap1.msgs[0]!.content], ["ask", "Q1?"]);
    await c.manager.reply({ owner: "pm1", server: srv.name, session_id: cap1.msgs[0]!["session-id"], order: "answer", content: "A1" });
    await until(() => cap1.msgs.length >= 2, 20_000, `${label}: 承認の依頼`, srv.log);
    assert.equal(cap1.msgs[1]!.status, "request_approve");
    await c.manager.reply({ owner: "pm1", server: srv.name, session_id: cap1.msgs[1]!["session-id"], order: "approve" });
    await until(() => cap1.msgs.length >= 3, 20_000, `${label}: 結果`, srv.log);
    assert.deepEqual([cap1.msgs[2]!.lastType ?? "report", cap1.msgs[2]!.status, cap1.msgs[2]!.content], ["report", "success", "claude done"]);
    await sleep(500);
    assert.equal(cap1.msgs.length, 3, "結果は 1 回だけ");
    assert.equal(await rig.calls(), 3, "claude は 3 回（質問・承認の依頼・結果）");
    // stop: 終わらない作業を止める。結果は届かない
    await rig.setCtl("hang");
    cap1.msgs.length = 0;
    await c.manager.send({ owner: "pm1", server: srv.name, prompt: "long" });
    await until(() => srv.log().includes("w-") && srv.log().includes("claude 起動") && (srv.log().match(/claude 起動/g) ?? []).length >= 4, 20_000, `${label}: 2 つ目の起動`, srv.log);
    const st = await c.manager.stop({ owner: "pm1", server: srv.name });
    assert.equal(st.sent, true);
    await sleep(1500);
    assert.equal(cap1.msgs.length, 0, "stop した作業の結果は届かない");
    rec(`${label} flow`, "ask→answer→approve→report→stop 全部 ok");
  } finally { await c.link.close?.(); await cap1.close(); await srv.stop(); await rig.done(); }
}

test("1. 旧 Center（v0.1.121 の実物）→ 新しい Server（develop の daemon）", { timeout: 120_000 }, () => flow(OLD(), (r) => startNewServer(r), "旧Center→新Server"));
test("1'. 旧 Center（v0.1.121）→ 公開版 Server 0.13.0（基準）", { timeout: 120_000 }, () => flow(OLD(), startNpmServer, "旧Center→0.13.0"));
test("2. 新しい Center（develop）→ 公開版 Server 0.13.0（npm の実物）。選択なし", { timeout: 120_000 }, () => flow(NEW_ROOT, startNpmServer, "develop Center→0.13.0"));

test("3. 新しい Center（develop。選択つき）→ 公開版 Server 0.13.0。選択の在る起動は依頼 0 通で非対応", { timeout: 120_000 }, async () => {
  const rig = await mkRig();
  const srv = await startNpmServer(rig);
  const c = await loadCenter(NEW_ROOT, rig.brokerUrl, { selection: () => ({ server: srv.name, pluginId: "claude", modelId: "m1" }) });
  try {
    let err = "";
    try { await c.manager.send({ owner: "pm1", server: srv.name, prompt: "do" }); err = "(投げなかった)"; } catch (e) { err = e instanceof Error ? e.message : String(e); }
    rec("develop Center→0.13.0 選択あり", err);
    await sleep(2000);
    assert.notEqual(err, "(投げなかった)", "送れない事が利用者に出る");
    assert.match(err, /対応|非対応|unsupported|能力/i, "理由が出る");
    assert.equal(await rig.calls(), 0, "claude は動かない");
    assert.doesNotMatch(srv.log(), /claude 起動/, "Server に依頼が 0 通");
    const info = await c.link.freshServerInfo?.(srv.name, 5000);
    rec("develop の freshServerInfo(0.13.0)", info ? { ok: info.ok, why: info.why, unreadable: info.info?.capabilitiesUnreadable, version: info.info?.version } : "(関数なし)");
  } finally { await c.link.close?.(); await srv.stop(); await rig.done(); }
});

test("4. 状態の file: 旧 Server の待ち・途中の作業 → 新しい Server で起こし直し → 旧 Server へ戻す", { timeout: 180_000 }, async () => {
  const rig = await mkRig(1); // 同時 1: 1 つ目が途中、2 つ目が待ち
  const gate = join(rig.dir, "gate");
  await rig.setCtl(`gate:${gate}`);
  const old = await startNpmServer(rig);
  const c = await loadCenter(OLD(), rig.brokerUrl);
  const capA = await capOf(c, rig, "pmA");
  const all: Srv[] = [];
  const allLogs = (): string => all.map((s) => s.log()).join("\n=====\n");
  const placed = (o: string, status?: string): number => countReplies(rig.ws, all.map((s) => s.log()), o, status);
  all.push(old);
  let cur: Srv = old;
  try {
    await c.manager.send({ owner: "pmA", server: old.name, prompt: "A" });
    await until(() => /claude 起動.*parent_id=pmA-cap/.test(old.log()), 20_000, "A の起動", () => allLogs());
    await c.manager.send({ owner: "pmB", server: old.name, prompt: "B" });
    await sleep(1500);
    assert.equal(await rig.calls(), 1, "B は待ち（同時 1）");
    const files = async (): Promise<string[]> => { const out: string[] = []; const walk = async (d: string): Promise<void> => { for (const e of await readdir(d, { withFileTypes: true })) { if (e.name === "broker.json") continue; if (e.isDirectory()) await walk(join(d, e.name)); else if (/\.json$/.test(e.name)) out.push(join(d, e.name).slice(rig.ws.length)); } }; await walk(rig.ws); return out.sort(); };
    rec("旧Server停止前の state file", await files());
    await old.stop();
    rec("旧Server SIGTERM 後の state file", await files());
    // 新しい Server で起こし直す（同じ workspace・port）。gate はまだ閉じている
    const nu = await startNewServer(rig); cur = nu; all.push(nu);
    await sleep(3000);
    rec("新Server 起動 3 秒後の claude の回数", await rig.calls());
    await writeFile(gate, "");
    await until(() => capA.msgs.length >= 1 && placed("pmB") >= 1, 40_000, "新Server で A・B の結果", allLogs);
    await sleep(2000);
    rec("新Server後の結果", { A: capA.msgs.map((m) => m.status), B置いた: placed("pmB"), claudeCalls: await rig.calls() });
    assert.equal(capA.msgs.length, 1, "A の結果は 1 回");
    assert.equal(placed("pmB"), 1, "B の結果は 1 回");
    // 新しい選択の記録が在る状態: develop の Center が選択つきで新Server へ起動 → 途中で旧 Server へ戻す
    await rm(gate, { force: true });
    await c.link.close?.(); await capA.close();
    let modelId = "";
    const fc = await loadCenter(NEW_ROOT, rig.brokerUrl, { selection: (o) => (o === "pmE" ? undefined : { server: nu.name, pluginId: "claude", modelId }) });
    const caps = (await fc.link.freshServerInfo(nu.name, 8000)).info?.workerCapabilities?.agents?.find((a: { pluginId: string }) => a.pluginId === "claude");
    modelId = caps?.models?.[0]?.modelId ?? "";
    rec("新Server の claude のモデル", modelId);
    try {
      await fc.manager.send({ owner: "pmC", server: nu.name, prompt: "C" });
      await until(() => /claude 起動.*parent_id=pmC-cap/.test(nu.log()), 20_000, "C の起動", allLogs);
      await fc.manager.send({ owner: "pmD", server: nu.name, prompt: "D" });
      await sleep(1500);
      const before = await rig.calls();
      rec("選択つきの state file（新Server 稼働中）", await files());
      await nu.stop(); cur = old;
      const old2 = await startNpmServer(rig); cur = old2; all.push(old2);
      await sleep(3000);
      const afterBack = await rig.calls();
      rec("旧Server へ戻した 3 秒後の claude の回数（前→後）", [before, afterBack]);
      assert.equal(afterBack, before, "旧 Server は選択つきの待ちを動かさない（claude の回数が増えない）");
      const ver = (await fc.link.freshServerInfo(old2.name, 8000)).info?.version;
      rec("戻した Server の version", ver);
      assert.equal(ver, "0.13.0", "戻した Server は 0.13.0");
      await writeFile(gate, "");
      // 「選択つきの待ちが動かない」を見る固定の待ちの代わり: 後から足した選択なしの依頼が終わるのを条件にする
      await fc.manager.send({ owner: "pmE", server: old2.name, prompt: "E" });
      await until(() => placed("pmE") >= 1, 40_000, "選択なしの依頼 E の完了", allLogs);
      rec("旧Server へ戻した後の結果", { C置いた: placed("pmC"), D置いた: placed("pmD"), E置いた: placed("pmE"), claudeCalls: await rig.calls() });
      assert.equal(placed("pmD"), 0, "選択つきの待ち D の結果は 0 件");
    } finally { await fc.link.close?.(); }
  } finally { await cur.stop().catch(() => {}); await rig.done(); }
});

/** usage（利用量）: 偽の claude の result の usage・費用が、親（cap）へ届く report に今までどおり載るか。 */
async function usageFlow(centerRoot: string, startServer: (r: Rig) => Promise<Srv>, label: string): Promise<void> {
  const rig = await mkRig();
  const srv = await startServer(rig);
  const c = await loadCenter(centerRoot, rig.brokerUrl);
  const cap1 = await capOf(c, rig, "pmU");
  try {
    await rig.setCtl("ok");
    await c.manager.send({ owner: "pmU", server: srv.name, prompt: "do" });
    await until(() => cap1.msgs.length >= 1, 20_000, `${label}: 結果`, srv.log);
    const m = cap1.msgs[0]!;
    rec(`${label} usage の載り`, { status: m.status, keys: Object.keys(m), usage: m.usage ?? m["usage"], cost: m["cost-usd"] ?? m.cost_usd ?? m.total_cost_usd });
    assert.deepEqual(Object.keys(m).sort(), ["content", "report-id", "status", "worker-id"], "report の項目は 0.13.0 でも同じ（cap への report に usage は載らない）");
  } finally { await c.link.close?.(); await cap1.close(); await srv.stop(); await rig.done(); }
}
test("5. usage: 旧 Center（v0.1.121）→ 新しい Server", { timeout: 120_000 }, () => usageFlow(OLD(), (r) => startNewServer(r), "旧Center→新Server"));
test("5'. usage: 新しい Center（develop）→ 公開版 Server 0.13.0", { timeout: 120_000 }, () => usageFlow(NEW_ROOT, startNpmServer, "develop Center→0.13.0"));

test("6. 基準: 公開版 0.13.0 同士の起こし直し。途中の作業は failed で 1 回、待ちは 1 回動く", { timeout: 120_000 }, async () => {
  const rig = await mkRig(1);
  const gate = join(rig.dir, "gate");
  await rig.setCtl(`gate:${gate}`);
  const a = await startNpmServer(rig);
  const c = await loadCenter(OLD(), rig.brokerUrl);
  const all: Srv[] = [a];
  const n = (owner: string, status?: string): number => countReplies(rig.ws, all.map((s) => s.log()), owner, status);
  let cur: Srv = a;
  try {
    await c.manager.send({ owner: "pmA", server: a.name, prompt: "A" });
    await until(() => /claude 起動.*parent_id=pmA-cap/.test(a.log()), 20_000, "A の起動", a.log);
    await c.manager.send({ owner: "pmB", server: a.name, prompt: "B" });
    await sleep(1500);
    await a.stop();
    const b = await startNpmServer(rig); cur = b; all.push(b);
    await sleep(3000);
    await writeFile(gate, "");
    await until(() => n("pmB") >= 1, 30_000, "B の結果", () => all.map((s) => s.log()).join("\n=====\n"));
    await sleep(2000);
    const r = { A_failed: n("pmA", "failed"), A_全部: n("pmA"), A_success: n("pmA", "success"), B_置いた: n("pmB"), claudeCalls: await rig.calls() };
    rec("0.13.0 同士の起こし直し", r);
    assert.equal(r.A_failed, 1, "途中の作業の結果（failed）は 1 回");
    assert.equal(r.A_success, 0, "成功は 0 回");
    assert.equal(r.A_全部, 1, "返信はこの 1 回だけ");
    assert.equal(r.B_置いた, 1, "待ちは 1 回だけ動く");
  } finally { await c.link.close?.(); await cur.stop().catch(() => {}); await rig.done(); }
});

