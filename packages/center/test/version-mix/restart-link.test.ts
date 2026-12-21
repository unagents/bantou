// Center をつないだまま Server だけを起こし直す場面（Issue #14・#9・#40）。受け口は、cap の名前の身代わり（製品の stand-in の子 process。sleeping session の受け取りと同じ物）。
// 作業中 1（選択なし・claude）・待ち 1（codex を選択）を持たせ、Server に SIGTERM → 一定時間止めて → 同じ workspace で起こし直す。値は RECORD の行に出る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_CLAUDE, freePort, loadCenter, mkRig, NEW_ROOT, sleep, startNewServer, until, type Srv } from "./rig";

const save = (scene: string, v: unknown): void => console.log(`RECORD ${scene}: ${JSON.stringify(v)}`);
const startOf = (pid: number): string | null => { try { const t = readFileSync(`/proc/${pid}/stat`, "utf8"); return t.slice(t.lastIndexOf(")") + 2).split(" ")[19] ?? null; } catch { return null; } };
interface Got { t: number; from: string; text: string }
interface StandIn { name: string; child: ChildProcess; start: string | null; got: Got[]; err: string }

async function scene(downMs: number, label: string): Promise<Record<string, unknown>> {
  const rig = await mkRig(1);
  const gate = join(rig.dir, "gate"), fakeLog = join(rig.dir, "fake.log"); writeFileSync(fakeLog, "");
  await rig.write({ agents: { allowed: ["claude", "codex"] }, session: { claude: FAKE_CLAUDE, maxParallel: 1, env: { FAKE_CTL: rig.ctl, FAKE_COUNT: rig.count, FAKE_LOG: fakeLog, FAKE_PIDS: join(rig.dir, "fakepids") } } });
  await rig.setCtl(`gate:${gate}`);
  // つなぐ先は台の broker（loopback・port は台の物。本物の既定 7901 でない事）
  assert.ok(rig.brokerUrl.startsWith("http://127.0.0.1:") && !rig.brokerUrl.endsWith(":7901"), "つなぐ先は台の broker");
  // 付け替え先（messenger の local fallback）を、台の別の空き port の「おとり」にする（本物の 7901 には繋がせない）。おとりに来た接続の数を数える。SI_PORT=1 の時だけ台の broker の port にする（旧の確認）
  const decoyPort = await freePort(); const decoyHits: string[] = [];
  const decoy = createServer((req, res) => { decoyHits.push(`${req.method} ${req.url}`); res.statusCode = 503; res.end("decoy"); });
  await new Promise<void>((ok) => decoy.listen(decoyPort, "127.0.0.1", ok));
  // test の process 内の Center の client も、付け替え先をおとりにする（既定の 7901 に落とさない）
  process.env.AGENT_MESSENGER_PORT = String(decoyPort); process.env.AGENT_MESSENGER_DISCOVERY = "off";
  const servers: Srv[] = []; const sis: StandIn[] = []; const r: Record<string, unknown> = { label, downMs };
  const wk = await import(pathToFileURL(join(NEW_ROOT, "packages/center/src/worker-ws.ts")).href);
  const tracker = wk.createWorkerTracker({ now: () => Date.now(), silentMs: 600_000 });
  const http = createServer(); const wsh = wk.attachWorkerWs(http, { token: "tok", tracker, log: () => {} });
  await new Promise<void>((ok) => http.listen(0, "127.0.0.1", ok));
  const wsUrl = `ws://127.0.0.1:${(http.address() as { port: number }).port}/ws/worker?token=tok`;
  let c: any;
  try {
    const up = async (): Promise<Srv> => { const s = await startNewServer(rig, { FAKE_LOG: fakeLog, FAKE_GATE: gate }); servers.push(s); return s; };
    const s1 = await up();
    c = await loadCenter(NEW_ROOT, rig.brokerUrl, { wsUrl, tracker, selection: (o) => (o === "rsX" ? { server: s1.name, pluginId: "codex", modelId: "m1" } : undefined) });
    for (const owner of ["rsS", "rsX"]) {
      const name = `${owner}-cap`; const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "stand-in", "--name", name, "--broker-url", rig.brokerUrl, "--spool-dir", join(rig.dir, `spool-${owner}`)], { cwd: join(NEW_ROOT, "packages/center"), env: { PATH: process.env.PATH, HOME: rig.dir, TMPDIR: rig.dir, AGENT_MESSENGER_DISCOVERY: "off", AGENT_MESSENGER_PORT: String(process.env.SI_PORT === "1" ? rig.port : decoyPort) }, stdio: ["pipe", "pipe", "pipe"] });
      const si: StandIn = { name, child, start: child.pid ? startOf(child.pid) : null, got: [], err: "" }; sis.push(si);
      let buf = ""; child.stdout!.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const j = JSON.parse(l); if (j.message) si.got.push({ t: Date.now(), from: j.message.from_name, text: String(j.message.text).slice(0, 400) }); } catch { /* 他の行 */ } } });
      child.stderr!.on("data", (d) => { si.err += d; for (const l of String(d).split("\n").filter(Boolean)) console.log(`STDERR ${label} ${name} ${new Date().toISOString()} ${l.slice(0, 160)}`); });
      child.once("exit", (code, sig) => console.log(`STANDIN-EXIT ${label} ${name} ${new Date().toISOString()} code=${code} sig=${sig}`));
    }
    await sleep(3000); // stand-in の登録
    await c.manager.send({ owner: "rsS", server: s1.name, prompt: "rsS" });
    await until(() => readFileSync(fakeLog, "utf8").includes(" claude "), 20_000, "作業中の claude の起動", () => s1.log());
    await c.manager.send({ owner: "rsX", server: s1.name, prompt: "rsX" });
    await sleep(1000);
    const T0 = Date.now(); console.log(`TIME ${label} stop-begin ${new Date(T0).toISOString()}`); await s1.stop(); const Tstop = Date.now(); console.log(`TIME ${label} stopped ${new Date(Tstop).toISOString()}`);
    await sleep(downMs);
    const s2 = await up(); const Tup = Date.now(); console.log(`TIME ${label} up ${new Date(Tup).toISOString()}`); writeFileSync(gate, ""); save(label + " 起こし直した", { at: new Date(Tup).toISOString() }); for (const s of sis) s.child.stdout!.on("data", () => save(label + " 受け取り", { name: s.name, at: new Date().toISOString(), afterUpSec: (Date.now() - Tup) / 1000 }));
    const pk = setInterval(async () => { const p: any = await peers(); console.log(`PEERS ${label} ${new Date().toISOString()} alive=${sis.map((x) => x.child.exitCode === null)} ${JSON.stringify(p)}`); }, 5000);
    const ob = setInterval(() => { for (const l of s2.log().split("\n").filter((l) => /送信箱|cap へ返信|繋ぎ直|送り直/.test(l))) if (!seenOb.has(l)) { seenOb.add(l); console.log(`OUTBOX ${label} ${new Date().toISOString()} ${l.slice(0, 200)}`); } }, 1000); const seenOb = new Set<string>();
    const peers = async (): Promise<unknown> => { try { const j: any = await (await fetch(`${rig.brokerUrl}/list-peers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope: "all" }) })).json(); return (Array.isArray(j) ? j : j.peers ?? []).map((p: any) => `${p.name}#${p.pid}@${p.registered_at}`); } catch (e) { return String(e); } };
    let relinkS: number | string = "未";
    const rl = (async () => { for (let i = 0; i < 200 && relinkS === "未"; i++) { const a = await c.link.freshServerInfo(s2.name, 1500).catch(() => ({ ok: false })); if (a.ok) relinkS = (Date.now() - Tup) / 1000; else await sleep(500); } })();
    await sleep(3000); r.peersAt3s = await peers();
    const deadline = Date.now() + 210_000;
    await until(() => sis.every((s) => s.got.length >= 1) || Date.now() > deadline, 215_000, "両方の返信", () => s2.log());
    clearInterval(pk); clearInterval(ob);
    await sleep(8000);
    await rl;
    const sec = (t: number): number => Math.round((t - Tup) / 100) / 10;
    r.stoppedSec = (Tstop - T0) / 1000; r.relinkSec = relinkS;
    r.received = Object.fromEntries(sis.map((s) => [s.name, s.got.map((g) => ({ afterUpSec: sec(g.t), from: g.from, text: g.text }))]));
    r.peersEnd = await peers(); r.decoyHits = decoyHits.length; r.decoyFirst = decoyHits.slice(0, 3);
    r.outboxLog = servers.map((s) => s.log().split("\n").filter((l) => /送信箱|cap へ返信|繋ぎ直|送り直/.test(l)).map((l) => l.slice(0, 200)).slice(-20));
    r.fakeCli = readFileSync(fakeLog, "utf8").split("\n").filter(Boolean).map((l) => l.split(" ")[1]);
    save(label, r);
    assert.equal(decoyHits.length, 0, `付け替え先（おとり）へ接続しない: ${JSON.stringify(decoyHits.slice(0, 5))}`);
    for (const s of sis) assert.ok(s.got.length > 0 && (s.got[0]!.t - Tup) / 1000 <= 20, `${s.name} は Server が戻ってから 20 秒以内に受ける: ${JSON.stringify(s.got.map((g) => (g.t - Tup) / 1000))}`);
    for (const s of sis) assert.equal(s.got.length, 1, `${s.name} が受けた数は 1（届かない・2 重でない）: ${JSON.stringify(s.got)}`);
    return r;
  } catch (e) { r.error = String(e); save(`${label}（失敗）`, r); throw e; }
  finally {
    for (const s of sis) { if (s.start && s.child.pid && startOf(s.child.pid) === s.start) { try { s.child.kill("SIGTERM"); } catch { /* 無い */ } } }
    await sleep(1500);
    for (const s of sis) { if (s.start && s.child.pid && startOf(s.child.pid) === s.start) { try { s.child.kill("SIGKILL"); } catch { /* 無い */ } } }
    wsh.close(); http.close(); decoy.close(); await c?.link.close?.();
    for (const s of servers) await s.kill();
    await rig.done();
  }
}

const SEC = Number(process.env.DOWN_SEC ?? 40);
test(`止める ${SEC} 秒`, { timeout: 330_000 }, async () => { await scene(SEC * 1000, `止める${SEC}秒`); });
