// AP14-8 A: 起動の依頼の届き方の見分け（手元用。.test.ts でない）。順を替えて 1 件ずつ送り、broker の登録（相手の id）と Server の log の受信を見る。
// 使い方: VMIX_TMP=<作業 dir> ORDER=none,claude,codex [CENTER_ROOT=<別の Center の checkout>] node --import tsx a-order.ts（packages/center で）
import { mkRig, loadCenter, NEW_ROOT, sleep, here } from "./rig";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
const order = (process.env.ORDER ?? "none,claude,codex").split(",");
const centerRoot = process.env.CENTER_ROOT ?? NEW_ROOT;
const rig = await mkRig(1);
const gate = join(rig.dir, "gate"), fakeLog = join(rig.dir, "fake.log"); writeFileSync(fakeLog, "");
await rig.write({ agents: { allowed: ["claude", "codex"] }, session: { claude: join(here, "fake-gate-claude.mjs"), maxParallel: 4, env: { FAKE_LOG: fakeLog, FAKE_GATE: gate } } });
const t0 = Date.now();
const rec = (k: string, v: unknown): void => console.log(`REC ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
const peers = async (): Promise<unknown> => { const r = await fetch(`${rig.brokerUrl}/list-peers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope: "all", cwd: "/", git_root: null }) }); const j: any = await r.json(); return (Array.isArray(j) ? j : j.peers ?? j).map((p: any) => `${p.name}=${p.id}`); };
const env = { PATH: process.env.PATH, LANG: "en_US.UTF-8", HOME: rig.dir, TMPDIR: rig.dir, AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(rig.port), AGENT_MESSENGER_DISCOVERY: "off", BANTOU_SERVER_HOST_LOCK: join(rig.dir, "host.lock"), FAKE_LOG: fakeLog, FAKE_GATE: gate };
const child = spawn(process.execPath, ["--import", "tsx", join(here, "server-main-gate.ts"), rig.configPath, NEW_ROOT], { cwd: join(NEW_ROOT, "packages/center"), env, stdio: ["ignore", "pipe", "pipe"], detached: true });
let out = ""; child.stdout?.on("data", (d) => (out += d)); child.stderr?.on("data", (d) => (out += d));
while (!out.includes("常駐開始")) await sleep(100);
const srv = { name: /名前: (\S+)/.exec(out)?.[1] ?? "", log: () => out, kill: () => { try { process.kill(-child.pid!, "SIGKILL"); } catch {} } };
const sel = new Map<string, string>(); let models: Record<string, string> = {};
const c = await loadCenter(centerRoot, rig.brokerUrl, { selection: (o) => (sel.has(o) ? { server: srv.name, pluginId: sel.get(o)!, modelId: models[sel.get(o)!] ?? "m1" } : undefined) });
const caps = process.env.WARM === "0" ? [] : (await c.link.freshServerInfo(srv.name, 8000)).info?.workerCapabilities?.agents ?? [];
models = { claude: caps.find((a: any) => a.pluginId === "claude")?.models?.[0]?.modelId ?? "", codex: caps.find((a: any) => a.pluginId === "codex")?.models?.[0]?.modelId ?? "m1" };
rec("caps", caps);
rec("Server 名・登録", { name: srv.name, peers: await peers() });
let n = 0;
for (const k of order) {
  n++; const owner = `o${n}${k}`; if (k !== "none") sel.set(owner, k);
  const seenBefore = srv.log().split("\n").length;
  const sent = await c.manager.send({ owner, server: srv.name, prompt: owner });
  const end = Date.now() + 20_000; const key = `to=${owner}-cap`;
  let got = false;
  while (Date.now() < end) { if (srv.log().split("\n").slice(seenBefore - 1).some((l) => l.includes(`指示受信: invoke/launch`) && l.includes(`parent-id=${owner}-cap`))) { got = true; break; } await sleep(100); }
  rec(`${n}件目 ${k}`, { sent, 届いた: got, 秒: (Date.now() - t0) / 1000, 送った相手: String((sent as any).server), peers: await peers(), Serverの新しいlog: srv.log().split("\n").slice(seenBefore - 1).filter(Boolean).map((l) => l.slice(0, 200)) });
}
{ const { execSync } = await import("node:child_process"); rec("failed の中身", execSync(`grep -rl failed ${rig.ws} | head -5 | xargs -r -I{} sh -c "echo {}; head -c 1500 {}"`).toString()); }
rec("fake.log", (await import("node:fs")).readFileSync(fakeLog, "utf8"));
rec("Server log 全部", srv.log().split("\n").filter(Boolean).map((l) => l.slice(0, 220)));
await c.link.close?.(); srv.kill(); await sleep(300); await rig.done(); process.exit(0);
