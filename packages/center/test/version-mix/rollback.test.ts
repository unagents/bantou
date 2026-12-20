// 待ちを持ったまま 0.13.0 へ戻し、また上げる場面（Issue #14・#9・#40）。新しい Center（module）・新しい Server・npm の bantou 0.13.0（実物）。
// 偽の CLI（claude・codex）は門の file ができるまで終わらない。起動した CLI は FAKE_LOG に残る（本物の claude・codex が起動されていない事の記録を兼ねる）。
// 流し方は docs/ops/ci.md の「旧版混在の test」。結果の値は RECORD の行に出る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { countReplies, fakesAlive, FAKE_CLAUDE, sweepFakes, loadCenter, mkRig, NEW_ROOT, sleep, startNewServer, startNpmServer, until, type Rig, type Srv } from "./rig";

const sha = (p: string): string => (existsSync(p) ? createHash("sha256").update(readFileSync(p)).digest("hex") : "(無い)");
const save = (scene: string, v: unknown): void => console.log(`RECORD ${scene}: ${JSON.stringify(v)}`);

const logLines = (p: string): string[] => (existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean) : []);
const cliCounts = (p: string): Record<string, number> => { const o: Record<string, number> = {}; for (const l of logLines(p)) { const k = l.split(" ")[1]!; o[k] = (o[k] ?? 0) + 1; } return o; };
const wsFiles = (rig: Rig): Record<string, string> => { const o: Record<string, string> = {}; const walk = (d: string): void => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.json$/.test(e.name) && e.name !== "broker.json") o[p.slice(rig.ws.length)] = sha(p).slice(0, 12); } }; walk(rig.ws); return o; };

async function mk() {
  const rig = await mkRig(1);
  const gate = join(rig.dir, "gate"); const fakeLog = join(rig.dir, "fake.log"); writeFileSync(fakeLog, "");
  await rig.write({ agents: { allowed: ["claude", "codex"] }, session: { claude: FAKE_CLAUDE, maxParallel: 1, env: { FAKE_CTL: rig.ctl, FAKE_COUNT: rig.count, FAKE_LOG: fakeLog, FAKE_PIDS: join(rig.dir, "fakepids") } } });
  await rig.setCtl(`gate:${gate}`);
  const all: Srv[] = []; let cur = { name: "" }; const sel = new Map<string, string>(); let models: Record<string, string> = {};
  let c: any;
  const mkC = async (): Promise<void> => { c = await loadCenter(NEW_ROOT, rig.brokerUrl, { selection: (o) => (sel.has(o) ? { server: cur.name, pluginId: sel.get(o)!, modelId: models[sel.get(o)!] ?? "m1" } : undefined) }); };
  const placed = (o: string, status?: string): number => countReplies(rig.ws, all.map((s) => s.log()), o, status);
  const up = async (kind: "new" | "npm"): Promise<Srv> => { const s = await (kind === "new" ? startNewServer : startNpmServer)(rig, { FAKE_LOG: fakeLog, FAKE_GATE: gate }); all.push(s); cur = s; if (!c) await mkC(); return s; };
  const logs = (): string => all.map((s) => s.log()).join("\n=====\n");
  const send = (owner: string, selection?: string): Promise<unknown> => { if (selection) sel.set(owner, selection); return c.manager.send({ owner, server: cur.name, prompt: owner }); };
  const finish = async (): Promise<void> => { await c?.link.close?.(); for (const s of all) await s.kill(); await rig.done(); };
  return { rig, gate, fakeLog, all, logs, get c() { return c; }, placed, up, send, finish, setModels: (m: Record<string, string>) => (models = m), cur: () => cur };
}
const pend = (rig: Rig): { main: string; plug: string; n: number } => {
  const g = (f: string): string => join(rig.ws, f);
  const cnt = (f: string, k: string): number => { try { const j = JSON.parse(readFileSync(g(f), "utf8")); return Array.isArray(j[k]) ? j[k].length : 0; } catch { return 0; } };
  return { main: sha(g("pending-jobs.json")), plug: sha(g("pending-plugin-jobs.json")), n: cnt("pending-jobs.json", "jobs") + cnt("pending-plugin-jobs.json", "pluginJobs") };
};
const MODELS = { claude: "", codex: "m1" };

test("待ち（選択なし・claude・codex）を持ったまま 0.13.0 → 新しい Server に上げ直す", { timeout: 300_000 }, async () => {
  const t = await mk(); const r: Record<string, unknown> = {};
  try {
    const nu = await t.up("new");
    await t.send("pmS");
    await until(() => logLines(t.fakeLog).length >= 1, 20_000, "途中の作業の claude の起動", t.logs);
    const caps = (await t.c.link.freshServerInfo(nu.name, 8000)).info?.workerCapabilities?.agents ?? [];
    const cm = caps.find((a: { pluginId: string }) => a.pluginId === "claude")?.models?.[0]?.modelId ?? "";
    t.setModels({ claude: cm, codex: MODELS.codex });
    await t.send("pmN"); await t.send("pmC", "claude"); await t.send("pmX", "codex");
    await until(() => pend(t.rig).n >= 3, 20_000, "待ちの file に 3 件", t.logs);
    await sleep(500);
    r.stateBefore = wsFiles(t.rig); r.pendBefore = pend(t.rig);
    r.pendingFiles = { main: readFileSync(join(t.rig.ws, "pending-jobs.json"), "utf8").length, plug: existsSync(join(t.rig.ws, "pending-plugin-jobs.json")) ? JSON.parse(readFileSync(join(t.rig.ws, "pending-plugin-jobs.json"), "utf8")).pluginJobs.length : 0 };
    const callsNewBefore = logLines(t.fakeLog).length;
    await nu.stop();
    r.pendAfterNewStop = pend(t.rig); r.cliAfterNewStop = cliCounts(t.fakeLog);
    const old = await t.up("npm"); // 同じ workspace
    await sleep(3000);
    r.oldStartLog = old.log().slice(-800);
    r.cliAfterOldStart = cliCounts(t.fakeLog); r.pendAfterOldStart = pend(t.rig);
    // 起動が増えるのは、選択なしの待ち（pmN）の claude 1 回だけ。選択つき（pmC=claude・pmX=codex）は動かない
    assert.deepEqual(r.cliAfterOldStart, { claude: ((r.cliAfterNewStop as Record<string, number>).claude ?? 0) + 1 }, "0.13.0 に戻した後、起動が増えるのは選択なしの待ち 1 件の claude だけ（codex は 0）");
    const oldVer = (await t.c.link.freshServerInfo(old.name, 8000)).info?.version;
    assert.equal(oldVer, "0.13.0", "戻した process は 0.13.0");
    const plugBefore = sha(join(t.rig.ws, "pending-plugin-jobs.json"));
    writeFileSync(t.gate, "");
    // 「選択つきの待ちが動かない」を固定の待ちで見る代わり: 後から足した選択なしの依頼の完了を条件にする
    const before = sha(join(t.rig.ws, "pending-plugin-jobs.json"));
    await t.send("pmY");
    await until(() => t.placed("pmY") >= 1, 40_000, "pmY の結果", t.logs);
    r.cliOld = logLines(t.fakeLog).slice(callsNewBefore); r.cliCountOld = cliCounts(t.fakeLog);
    r.repliesOld = { pmS: t.placed("pmS"), pmN: t.placed("pmN"), pmC: t.placed("pmC"), pmX: t.placed("pmX") };
    r.pendAfterOldRun = pend(t.rig);
    assert.equal((r.repliesOld as { pmC: number }).pmC + (r.repliesOld as { pmX: number }).pmX, 0, "0.13.0 は選択つきの待ち（claude・codex）を動かさない（結果 0 件）");
    assert.equal(t.fakeLog && (cliCounts(t.fakeLog).codex ?? 0), 0, "0.13.0 は codex を起動しない");
    r.pluginFileSha = { before: plugBefore, beforeAdd: before, after: sha(join(t.rig.ws, "pending-plugin-jobs.json")) };
    r.stateOld = wsFiles(t.rig);
    save("待ちを持ったまま 0.13.0 へ戻す", r);
    assert.equal(r.pluginFileSha && (r.pluginFileSha as { before: string; after: string }).before, (r.pluginFileSha as { after: string }).after, "分けた file の sha256 は変わらない");
    // 場面 2: 0.13.0 を止め、新しい Server に上げ直す
    const s2: Record<string, unknown> = {};
    const mark = logLines(t.fakeLog).length;
    await old.stop();
    s2.filesAfterOldStop = wsFiles(t.rig); s2.pendAfterOldStop = pend(t.rig);
    const nu2 = await t.up("new");
    await until(() => t.placed("pmC") >= 1 && t.placed("pmX") >= 1, 40_000, "新しい Server で pmC・pmX の結果", t.logs);
    await sleep(1500);
    s2.cliNew = logLines(t.fakeLog).slice(mark); s2.cliCountNew = cliCounts(t.fakeLog);
    s2.replies = { pmS: t.placed("pmS"), pmN: t.placed("pmN"), pmC: t.placed("pmC"), pmX: t.placed("pmX"), pmY: t.placed("pmY") };
    s2.pend = pend(t.rig); s2.newLogTail = nu2.log().slice(-800);
    save("0.13.0 から新しい Server へ上げ直す", s2);
    assert.equal(s2.replies && (s2.replies as { pmC: number }).pmC, 1, "claude の待ちの結果は 1 回");
    assert.equal((s2.replies as { pmX: number }).pmX, 1, "codex の待ちの結果は 1 回");
    assert.equal(cliCounts(t.fakeLog).codex, 1, "codex は 1 回だけ起動");
  } catch (e) { r.error = String(e); save("途中の記録（失敗）", r); throw e; } finally { await t.finish(); }
});

test("途中が codex を選んだ作業の時に新しい Server を止め、0.13.0 に戻す。また新しい版へ", { timeout: 300_000 }, async () => {
  const t = await mk(); const r: Record<string, unknown> = {};
  try {
    const nu = await t.up("new");
    t.setModels({ claude: "", codex: "m1" });
    await t.send("pmX", "codex"); // 途中（codex）
    await until(() => logLines(t.fakeLog).some((l) => l.includes(" codex ")), 20_000, "codex の起動", t.logs);
    r.stateRunning = wsFiles(t.rig); r.cliBefore = logLines(t.fakeLog);
    await nu.stop(); r.stateAfterStop = wsFiles(t.rig);
    const mark = logLines(t.fakeLog).length;
    const old = await t.up("npm");
    await sleep(6000);
    r.cliOld = logLines(t.fakeLog).slice(mark); r.cliCountOld = cliCounts(t.fakeLog);
    assert.equal((await t.c.link.freshServerInfo(old.name, 8000)).info?.version, "0.13.0", "戻した process は 0.13.0");
    // 約束（D104）: 0.13.0 に戻すと、途中の codex の作業は 失敗が 1 回・成功 0 回・claude の起動 0 回・codex の起動し直し 0 回。0.13.0 は起きた時に残っていた worker を止めて report status=failed を 1 回返す（製品の動き）
    const codexBefore = (cliCounts(t.fakeLog).codex ?? 0);
    await until(() => t.placed("pmX", "failed") >= 1, 30_000, "0.13.0 が返す failed の返信", t.logs);
    await sleep(2000); // 2 回目が来ないかを少し見る（結果が出た後の確かめ）
    r.repliesOld = { pmX_failed: t.placed("pmX", "failed"), pmX_success: t.placed("pmX", "success"), pmX_all: t.placed("pmX") };
    assert.equal(t.placed("pmX", "failed"), 1, "0.13.0 に戻すと、途中の codex の作業は失敗が 1 回返る");
    assert.equal(t.placed("pmX", "success"), 0, "成功は 0 回");
    assert.equal(t.placed("pmX"), 1, "返信はこの 1 回だけ（failed 以外が無い）");
    assert.equal(cliCounts(t.fakeLog).claude ?? 0, 0, "claude の起動は 0 回");
    assert.equal(cliCounts(t.fakeLog).codex ?? 0, codexBefore, "codex の起動し直しは 0 回"); r.oldLogTail = old.log().slice(-1500); r.stateOld = wsFiles(t.rig);
    writeFileSync(t.gate, ""); await sleep(3000);
    r.cliOldAfterGate = cliCounts(t.fakeLog); r.repliesOldAfterGate = { failed: t.placed("pmX", "failed"), success: t.placed("pmX", "success") };
    assert.equal(t.placed("pmX", "failed"), 1, "門を開けた後も failed は 1 回のまま");
    assert.equal(t.placed("pmX", "success"), 0, "門を開けた後も成功は 0 回");
    const mark2 = logLines(t.fakeLog).length;
    await old.stop();
    const nu2 = await t.up("new"); await sleep(6000);
    r.cliNewAgain = logLines(t.fakeLog).slice(mark2); r.repliesNewAgain = { failed: t.placed("pmX", "failed"), success: t.placed("pmX", "success") }; r.newLogTail = nu2.log().slice(-1500); r.stateNew = wsFiles(t.rig);
    save("途中が codex の作業で 0.13.0 へ戻す", r);
    assert.equal(cliCounts(t.fakeLog).claude ?? 0, 0, "codex を選んだ作業が Claude で起こし直されない");
  } catch (e) { r.error = String(e); save("途中の記録（失敗）", r); throw e; } finally { await t.finish(); }
});

test("途中が codex の作業で、新しい Server を止め、その worker の process も終わった後に 0.13.0 を起こす。失敗が 1 回返る", { timeout: 300_000 }, async () => {
  const t = await mk(); const r: Record<string, unknown> = {};
  try {
    const nu = await t.up("new");
    t.setModels({ claude: "", codex: "m1" });
    await t.send("pmZ", "codex");
    const pidsFile = join(t.rig.dir, "fakepids");
    await until(() => logLines(t.fakeLog).some((l) => l.includes(" codex ")) && logLines(pidsFile).length >= 1, 20_000, "codex の起動と番号の記録", t.logs);
    await nu.stop();
    // worker の process が Server を止めても残っている事を確かめてから、その物（番号と起動時刻が一致）だけを終える
    r.aliveAfterNewStop = fakesAlive(pidsFile).length;
    sweepFakes(pidsFile);
    await until(() => fakesAlive(pidsFile).length === 0, 10_000, "worker の process が終わる");
    const old = await t.up("npm");
    assert.equal((await t.c.link.freshServerInfo(old.name, 8000)).info?.version, "0.13.0", "戻した process は 0.13.0");
    // 製品の動き（記録）: worker が先に消えていても、0.13.0 は起きた時の残りの記録から失敗を返すはず。0 回なら親が待ち続ける
    try { await until(() => t.placed("pmZ", "failed") >= 1, 30_000, "0.13.0 が返す failed の返信", t.logs); } catch (e) { r.noFailed = String(e).split("\n")[0]; }
    await sleep(2000);
    r.replies = { failed: t.placed("pmZ", "failed"), success: t.placed("pmZ", "success"), all: t.placed("pmZ") }; r.oldLogTail = old.log().slice(-1500);
    save("worker が先に消えていた場面で 0.13.0 を起こす", r);
    assert.equal(t.placed("pmZ", "failed"), 1, "worker が先に消えていても、失敗が 1 回返る");
    assert.equal(t.placed("pmZ", "success"), 0, "成功は 0 回");
  } catch (e) { r.error = String(e); save("途中の記録（失敗）", r); throw e; } finally { await t.finish(); }
});
