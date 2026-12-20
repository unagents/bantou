// A の確かめ: server-info の workerCapabilities を、起こした直後と 10 秒後で取る（手元用。.test.ts でないので通しには入らない）。
// 使い方: node --import tsx caps-probe.ts <src|test|npm> [npm の展開 dir]。環境変数: VMIX_TMP
import { mkRig, loadCenter, startNewServer, NEW_ROOT, sleep, here } from "./rig";
import { spawn } from "node:child_process";
import { join } from "node:path";
const [kind, npmDir] = process.argv.slice(2);
const rig = await mkRig();
const env = { PATH: process.env.PATH, LANG: "en_US.UTF-8", HOME: rig.dir, TMPDIR: rig.dir, AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(rig.port), AGENT_MESSENGER_DISCOVERY: "off", BANTOU_SERVER_HOST_LOCK: join(rig.dir, "host.lock") };
let name = ""; let stop = async () => {}; const t0 = Date.now(); let logf = () => "";
async function spawnLogged(cmd: string, args: string[], cwd: string) {
  const ch = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let out = ""; ch.stdout.on("data", (d) => (out += d)); ch.stderr.on("data", (d) => (out += d));
  while (!out.includes("常駐開始")) { if (ch.exitCode !== null || Date.now() - t0 > 90_000) throw new Error("起きない: " + out.slice(-500)); await sleep(50); }
  name = /名前: (\S+)/.exec(out)?.[1] ?? ""; logf = () => out; stop = async () => { ch.kill("SIGTERM"); await sleep(1000); };
  console.log("pid", ch.pid);
}
if (kind === "test") { const s = await startNewServer(rig); name = s.name; stop = s.stop; logf = s.log; }
else await spawnLogged(join(npmDir!, "package/bin/bantou.mjs"), ["--config", rig.configPath], rig.dir);
const startedMs = Date.now() - t0;
const c = await loadCenter(process.env.VMIX_FC!, rig.brokerUrl);
const get = async (label: string) => { const r = await c.link.freshServerInfo(name, 8000); console.log(label, JSON.stringify({ ok: r.ok, why: r.why, wc: r.info?.workerCapabilities, unreadable: r.info?.capabilitiesUnreadable, ver: r.info?.version })); };
console.log("kind", kind, "起動完了まで ms", startedMs);
await get("直後"); await sleep(10_000); await get("10秒後");
console.log((logf().match(/.*(agent|能力|probe).*/g) ?? []).slice(0, 10).join("\n"));
await c.link.close?.(); await stop(); await rig.done();
process.exit(0);
