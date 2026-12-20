// AP14-7: 選択つきの作業を持ったまま 0.13.0 へ戻し、また上げる場面（Issue #14・#9・#40）。新しい Center（module）・新しい Server・npm の bantou 0.13.0（実物）。偽の CLI は門の file ができるまで終わらない。
// 流し方: VMIX_NPM=<bantou 0.13.0 を入れた dir> VMIX_TMP=<作業 dir> bun/tsx で node --test。結果は results/ に書く。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadCenter, mkRig, need, NEW_ROOT, sleep, here, type Rig } from "./rig";

const RESULTS = join(here, "results");
const sha = (p: string): string => (existsSync(p) ? createHash("sha256").update(readFileSync(p)).digest("hex") : "(無い)");
const save = (scene: string, v: unknown): void => { writeFileSync(join(RESULTS, `${scene}.json`), JSON.stringify(v, null, 2) + "\n"); console.log(`RECORD ${scene}: ${JSON.stringify(v)}`); };
async function until(f: () => boolean, ms: number, what: string): Promise<void> { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error(`時間切れ: ${what}`); await sleep(50); } }

interface S { name: string; pid: number; child: ChildProcess; log(): string; stop(): Promise<{ ms: number; exited: boolean }>; kill(): void }
async function start(rig: Rig, kind: "new" | "npm", fakeLog: string, gate: string): Promise<S> {
  const env = { PATH: process.env.PATH, LANG: "en_US.UTF-8", HOME: rig.dir, TMPDIR: rig.dir, AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(rig.port), AGENT_MESSENGER_DISCOVERY: "off", BANTOU_SERVER_HOST_LOCK: join(rig.dir, "host.lock"), FAKE_LOG: fakeLog, FAKE_GATE: gate };
  const [cmd, args, cwd] = kind === "npm" ? [join(need("VMIX_NPM"), "node_modules/.bin/bantou"), ["--config", rig.configPath], rig.dir] : [process.execPath, ["--import", "tsx", join(here, "server-main-gate.ts"), rig.configPath, NEW_ROOT], join(NEW_ROOT, "packages/center")];
  const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let out = ""; child.stdout?.on("data", (d) => (out += d)); child.stderr?.on("data", (d) => (out += d));
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  const end = Date.now() + 90_000;
  while (!out.includes("常駐開始")) { if (child.exitCode !== null || Date.now() > end) throw new Error(`Server が起きない(${kind}): ${out.slice(-600)}`); await sleep(100); }
  const name = /名前: (\S+)/.exec(out)?.[1] ?? "";
  return {
    name, pid: child.pid!, child, log: () => out,
    stop: async () => { const t = Date.now(); if (child.exitCode === null) { child.kill("SIGTERM"); await Promise.race([exited, sleep(30_000)]); } return { ms: Date.now() - t, exited: child.exitCode !== null || child.signalCode !== null }; },
    kill: () => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* 済 */ } },
  };
}
const logLines = (p: string): string[] => (existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean) : []);
const cliCounts = (p: string): Record<string, number> => { const o: Record<string, number> = {}; for (const l of logLines(p)) { const k = l.split(" ")[1]!; o[k] = (o[k] ?? 0) + 1; } return o; };
const wsFiles = (rig: Rig): Record<string, string> => { const o: Record<string, string> = {}; const walk = (d: string): void => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.json$/.test(e.name) && e.name !== "broker.json") o[p.slice(rig.ws.length)] = sha(p).slice(0, 12); } }; walk(rig.ws); return o; };

async function mk() {
  const rig = await mkRig(1);
  await rig.write({ agents: { allowed: ["claude", "codex"] } });
  const gate = join(rig.dir, "gate"); const fakeLog = join(rig.dir, "fake.log"); writeFileSync(fakeLog, "");
  rig.configPath; // 偽の claude は gate 版へ
  await rig.write({ agents: { allowed: ["claude", "codex"] }, session: { claude: join(here, "fake-gate-claude.mjs"), maxParallel: 1, env: { FAKE_LOG: fakeLog, FAKE_GATE: gate } } });
  const all: S[] = []; let cur = { name: "" }; const sel = new Map<string, string>(); let models: Record<string, string> = {};
  let c: any;
  const mkC = async (): Promise<void> => { c = await loadCenter(NEW_ROOT, rig.brokerUrl, { selection: (o) => (sel.has(o) ? { server: cur.name, pluginId: sel.get(o)!, modelId: models[sel.get(o)!] ?? "m1" } : undefined) }); };
  const placed = (o: string): number => all.reduce((n, s) => n + (s.log().match(new RegExp(`cap (?:への返信を送信箱に置いた|へ返信): to=${o}-cap`, "g")) ?? []).length, 0);
  const up = async (kind: "new" | "npm"): Promise<S> => { const s = await start(rig, kind, fakeLog, gate); all.push(s); cur = s; if (!c) await mkC(); return s; };
  const send = (owner: string, selection?: string): Promise<unknown> => { if (selection) sel.set(owner, selection); return c.manager.send({ owner, server: cur.name, prompt: owner }); };
  const finish = async (): Promise<void> => { await c?.link.close?.(); for (const s of all) s.kill(); await rig.done(); };
  return { rig, gate, fakeLog, all, get c() { return c; }, placed, up, send, finish, setModels: (m: Record<string, string>) => (models = m), cur: () => cur };
}
const pend = (rig: Rig): { main: string; plug: string; n: number } => {
  const g = (f: string): string => join(rig.ws, f);
  const cnt = (f: string, k: string): number => { try { const j = JSON.parse(readFileSync(g(f), "utf8")); return Array.isArray(j[k]) ? j[k].length : 0; } catch { return 0; } };
  return { main: sha(g("pending-jobs.json")), plug: sha(g("pending-plugin-jobs.json")), n: cnt("pending-jobs.json", "jobs") + cnt("pending-plugin-jobs.json", "pluginJobs") };
};
const MODELS = { claude: "", codex: "m1" };

test("場面 1・2: 待ち（選択なし・claude・codex）を持ったまま 0.13.0 → 新しい Server に上げ直す", { timeout: 300_000 }, async () => {
  const t = await mk(); const r: Record<string, unknown> = {};
  try {
    const nu = await t.up("new");
    console.log("SENDR", JSON.stringify(await (async () => { if (process.env.PMR_SEL) { t.setModels({ claude: ((await t.c.link.freshServerInfo(nu.name, 8000)).info?.workerCapabilities?.agents ?? []).find((a: { pluginId: string }) => a.pluginId === "claude")?.models?.[0]?.modelId ?? "", codex: "m1" }); } return t.send("pmS", process.env.PMR_SEL); })()));
    await until(() => logLines(t.fakeLog).length >= 1, 20_000, "途中の作業の claude の起動 " + "\n" + nu.log().split("\n").filter((l) => /受信|launch|起動|拒否|失敗|返信/.test(l)).join(" // ").slice(-2500));
    const caps = (await t.c.link.freshServerInfo(nu.name, 8000)).info?.workerCapabilities?.agents ?? [];
    const cm = caps.find((a: { pluginId: string }) => a.pluginId === "claude")?.models?.[0]?.modelId ?? "";
    t.setModels({ claude: cm, codex: MODELS.codex });
    await sleep(300); const dbg = (): void => console.log("DBG", t.cur().name, String((t.all[0] as any)?.log().split("\n").filter((l: string) => /受信|launch|起動|拒否|失敗/.test(l)).join("|")).slice(-1500));
    if (!logLines(t.fakeLog).length) { await sleep(3000); dbg(); }
    await t.send("pmN"); await t.send("pmC", "claude"); await t.send("pmX", "codex");
    await until(() => pend(t.rig).n >= 3, 20_000, "待ちの file に 3 件");
    await sleep(500);
    r.stateBefore = wsFiles(t.rig); r.pendBefore = pend(t.rig);
    r.pendingFiles = { main: readFileSync(join(t.rig.ws, "pending-jobs.json"), "utf8").length, plug: existsSync(join(t.rig.ws, "pending-plugin-jobs.json")) ? JSON.parse(readFileSync(join(t.rig.ws, "pending-plugin-jobs.json"), "utf8")).pluginJobs.length : 0 };
    const callsNewBefore = logLines(t.fakeLog).length;
    r.newStop = await nu.stop();
    r.pendAfterNewStop = pend(t.rig); r.cliAfterNewStop = cliCounts(t.fakeLog);
    const old = await t.up("npm"); // 同じ workspace
    await sleep(3000);
    r.oldStartLog = old.log().slice(-800);
    r.cliAfterOldStart = cliCounts(t.fakeLog); r.pendAfterOldStart = pend(t.rig);
    const plugBefore = sha(join(t.rig.ws, "pending-plugin-jobs.json"));
    writeFileSync(t.gate, "");
    await sleep(6000);
    r.cliOld = logLines(t.fakeLog).slice(callsNewBefore); r.cliCountOld = cliCounts(t.fakeLog);
    r.repliesOld = { pmS: t.placed("pmS"), pmN: t.placed("pmN"), pmC: t.placed("pmC"), pmX: t.placed("pmX") };
    r.pendAfterOldRun = pend(t.rig);
    // 選択なしの依頼を 1 件足す
    const before = sha(join(t.rig.ws, "pending-plugin-jobs.json"));
    await t.send("pmY");
    await until(() => t.placed("pmY") >= 1, 20_000, "pmY の結果");
    r.pluginFileSha = { before: plugBefore, beforeAdd: before, after: sha(join(t.rig.ws, "pending-plugin-jobs.json")) };
    r.stateOld = wsFiles(t.rig);
    save("scene1", r);
    assert.equal(r.pluginFileSha && (r.pluginFileSha as { before: string; after: string }).before, (r.pluginFileSha as { after: string }).after, "分けた file の sha256 は変わらない");
    // 場面 2: 0.13.0 を止め、新しい Server に上げ直す
    const s2: Record<string, unknown> = {};
    const mark = logLines(t.fakeLog).length;
    s2.oldStop = await old.stop();
    s2.filesAfterOldStop = wsFiles(t.rig); s2.pendAfterOldStop = pend(t.rig);
    const nu2 = await t.up("new");
    await sleep(8000);
    s2.cliNew = logLines(t.fakeLog).slice(mark); s2.cliCountNew = cliCounts(t.fakeLog);
    s2.replies = { pmS: t.placed("pmS"), pmN: t.placed("pmN"), pmC: t.placed("pmC"), pmX: t.placed("pmX"), pmY: t.placed("pmY") };
    s2.pend = pend(t.rig); s2.newLogTail = nu2.log().slice(-800);
    save("scene2", s2);
    assert.equal(s2.replies && (s2.replies as { pmC: number }).pmC, 1, "claude の待ちの結果は 1 回");
    assert.equal((s2.replies as { pmX: number }).pmX, 1, "codex の待ちの結果は 1 回");
    assert.equal(cliCounts(t.fakeLog).codex, 1, "codex は 1 回だけ起動");
  } catch (e) { r.error = String(e); save("scene1-error", r); throw e; } finally { await t.finish(); }
});

test("場面 3: 途中が codex を選んだ作業の時に新しい Server を止め、0.13.0 に戻す。また新しい版へ", { timeout: 300_000 }, async () => {
  const t = await mk(); const r: Record<string, unknown> = {};
  try {
    const nu = await t.up("new");
    t.setModels({ claude: "", codex: "m1" });
    await t.send("pmX", "codex"); // 途中（codex）
    await until(() => logLines(t.fakeLog).some((l) => l.includes(" codex ")), 20_000, "codex の起動");
    r.stateRunning = wsFiles(t.rig); r.cliBefore = logLines(t.fakeLog);
    r.newStop = await nu.stop(); r.stateAfterStop = wsFiles(t.rig);
    const mark = logLines(t.fakeLog).length;
    const old = await t.up("npm");
    await sleep(6000);
    r.cliOld = logLines(t.fakeLog).slice(mark); r.cliCountOld = cliCounts(t.fakeLog);
    r.repliesOld = { pmX: t.placed("pmX") }; r.oldLogTail = old.log().slice(-1500); r.stateOld = wsFiles(t.rig);
    writeFileSync(t.gate, ""); await sleep(3000);
    r.cliOldAfterGate = cliCounts(t.fakeLog); r.repliesOldAfterGate = t.placed("pmX");
    const mark2 = logLines(t.fakeLog).length;
    r.oldStop = await old.stop();
    const nu2 = await t.up("new"); await sleep(6000);
    r.cliNewAgain = logLines(t.fakeLog).slice(mark2); r.repliesNewAgain = t.placed("pmX"); r.newLogTail = nu2.log().slice(-1500); r.stateNew = wsFiles(t.rig);
    save("scene3", r);
    assert.equal(cliCounts(t.fakeLog).claude ?? 0, 0, "codex を選んだ作業が Claude で起こし直されない");
  } catch (e) { r.error = String(e); save("scene3-error", r); throw e; } finally { await t.finish(); }
});
void appendFileSync;
