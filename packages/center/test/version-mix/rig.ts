// 旧版混在の test の台。公開版の実物（npm の Server 0.13.0・git の tag・branch の Center）を、環境変数の置き場から読む。無ければ失敗（skip にしない）。
// broker は Server に内蔵の物（本物。loopback・discovery off・port は空いた物・state は作業 dir の中）。偽の claude は PATH でなく config の session.claude に置く。
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** 条件が成るまで待つ。時間切れの時は、何を待っていたか（what）と、Server の log の末尾（logs。待った後に評価する）を文に出す。 */
export async function until(f: () => boolean, ms: number, what: string, logs?: () => string): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`時間切れ: ${what}${logs ? `\n--- Server の log の末尾 ---\n${logs().slice(-1500)}` : ""}`);
    await sleep(50);
  }
}
export const here = fileURLToPath(new URL(".", import.meta.url));
export const FAKE_CLAUDE = join(here, "fake-claude.mjs");

export function need(name: string): string {
  const v = process.env[name];
  if (!v || !existsSync(v)) throw new Error(`${name} が無い（公開版の取得が済んでいない。npm run test:version-mix で流す）`);
  return resolve(v);
}
/** repo の root（この test file の 3 つ上: packages/center/test/version-mix → root）。 */
export const NEW_ROOT = resolve(here, "../../../..");

export async function freePort(): Promise<number> {
  return await new Promise((res, rej) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); s.on("error", rej); });
}

export interface Center {
  link: any; manager: any; createClient: (n: string, log: (m: string) => void, url?: string) => any; capSessionName: (p: string) => string;
}
/** root の checkout の Center の module を、test の中で直に使う（本物の process は Linux では起きない）。 */
export async function loadCenter(root: string, brokerUrl: string, opts: { selection?: (owner: string) => { server: string; pluginId: string; modelId: string } | undefined } = {}): Promise<Center> {
  const m = async (f: string): Promise<any> => import(pathToFileURL(join(root, "packages/center/src", f)).href);
  const [sl, rm_, wk, sn] = await Promise.all([m("server-link.ts"), m("remotes.ts"), m("worker-ws.ts"), m("session-name.ts")]);
  const log = (_: string): void => {};
  const link = sl.createServerLink({ name: `bantou-center-vmix-${Math.random().toString(36).slice(2, 6)}`, log, brokerUrl, retryMs: 500 });
  let saved: unknown[] = [];
  // 選択の渡し方は fc 以降 agentSelections: (owner) => 記録（readRemoteAgents の答え）。古い名前（agentSelectionOf）を渡すと黙って選択なしで動くので、記録の module が無い Center に選択は渡させない
  let agentSelections: ((owner: string) => unknown) | undefined;
  if (opts.selection) {
    if (!existsSync(join(root, "packages/center/src/remote-agent-record.ts"))) throw new Error("この Center には選択の記録（remote-agent-record.ts）が無い");
    const { readRemoteAgents } = await m("remote-agent-record.ts");
    agentSelections = (owner) => { const s = opts.selection!(owner); return readRemoteAgents(s === undefined ? undefined : [s]); };
  }
  const manager = rm_.createRemoteManager({
    link, log, tracker: wk.createWorkerTracker({ now: () => 1, silentMs: 60_000 }),
    store: { load: async () => structuredClone(saved), save: async (x: unknown[]) => void (saved = structuredClone(x)) },
    wsUrl: () => "ws://127.0.0.1:9/ws/worker?token=t", workerArgs: () => [], ...(agentSelections !== undefined ? { agentSelections } : {}), summaryCheckMs: 0,
  });
  // manager は定期の確認の timer（setInterval）を持つ。link.close と一緒に閉じる（閉じないと test の process が終わらない）
  const linkClose = link.close.bind(link);
  link.close = async (): Promise<void> => { manager.close?.(); await linkClose(); };
  await link.connect();
  await manager.restore();
  return { link, manager, createClient: sl.createClient, capSessionName: sn.capSessionName };
}

/** 台が起こした Server の handle（exit の知らせが来ていない物だけ）。落ちた時・SIGINT・SIGTERM・終了の時に、その group だけを控えた番号で止める（番号の使い回しに当たらない）。名前・path で process を探さない。 */
const liveChildren = new Set<ChildProcess>();
const killGroup = (c: ChildProcess): void => { if (c.exitCode === null && c.signalCode === null && c.pid) { try { process.kill(-c.pid, "SIGKILL"); } catch { /* もう無い */ } } };
const sweepAll = (): void => { for (const c of liveChildren) killGroup(c); };
let hooked = false;
function hook(): void {
  if (hooked) return; hooked = true;
  process.on("exit", sweepAll);
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { sweepAll(); process.exit(sig === "SIGINT" ? 130 : 143); });
}

export interface Rig { dir: string; ws: string; ctl: string; count: string; port: number; configPath: string; brokerUrl: string; write(config?: Record<string, unknown>): Promise<void>; setCtl(v: string): Promise<void>; calls(): Promise<number>; pathHits(): string[]; done(): Promise<void> }
export async function mkRig(maxParallel = 2): Promise<Rig> {
  const base = process.env.VMIX_TMP ? resolve(process.env.VMIX_TMP) : join(NEW_ROOT, ".vmix-tmp");
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, "rig-"));
  const ws = join(dir, "ws");
  await mkdir(ws, { recursive: true });
  const port = await freePort();
  hook();
  // PATH の先頭に、偽の claude・codex（起動されたら記録する）。Server が PATH の本物を拾わない事を、記録で確かめる
  const bin = join(dir, "bin"); await mkdir(bin, { recursive: true });
  const hitLog = join(dir, "pathhit.log"); writeFileSync(hitLog, "");
  for (const n of ["claude", "codex"]) { const f = join(bin, n); writeFileSync(f, `#!/bin/sh\necho "${n} $*" >> "${hitLog}"\nif [ "$1" = "--version" ]; then echo "0.0.0 (fake-path)"; exit 0; fi\nexit 1\n`); chmodSync(f, 0o755); }
  const r: Rig = {
    dir, ws, ctl: join(dir, "ctl"), count: join(dir, "count"), port, configPath: join(dir, "config.json"), brokerUrl: `http://127.0.0.1:${port}`,
    write: async (extra = {}) => writeFile(r.configPath, JSON.stringify({
      workspace: ws, broker: { port, bind: "127.0.0.1", discovery: "off" }, mcp: { port: 0, bind: "127.0.0.1" },
      session: { claude: FAKE_CLAUDE, maxParallel, env: { FAKE_CTL: r.ctl, FAKE_COUNT: r.count } },
      update: { checkIntervalMs: 86_400_000 }, ...extra,
    })),
    setCtl: (v) => writeFile(r.ctl, v),
    calls: async () => { try { return (await import("node:fs/promises")).readFile(r.count, "utf8").then((s) => s.length); } catch { return 0; } },
    pathHits: () => readFileSync(hitLog, "utf8").split("\n").filter((l) => l && !/ --version$/.test(l)),
    done: async () => {
      const hits = r.pathHits(); // PATH の偽の claude・codex が（--version の確かめ以外で）起動されていれば、Server が PATH の CLI を拾った
      await rm(dir, { recursive: true, force: true });
      if (hits.length) throw new Error(`Server が PATH の claude・codex を起動した: ${hits.join(" | ")}`);
    },
  };
  await r.write();
  await r.setCtl("ok");
  await writeFile(r.count, "");
  return r;
}

const envOf = (rig: Rig, extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({ ...extra, PATH: `${join(rig.dir, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin`, LANG: "en_US.UTF-8", HOME: rig.dir, TMPDIR: rig.dir, AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(rig.port), AGENT_MESSENGER_DISCOVERY: "off", BANTOU_SERVER_HOST_LOCK: join(rig.dir, "host.lock") });

export interface Srv { name: string; pid: number; stop(): Promise<void>; kill(): Promise<void>; log(): string }
/** Server を別の process で起こす（起きない時・止める時は group ごと掃く）。 */
async function spawnServer(rig: Rig, cmd: string, args: string[], cwd: string, extraEnv: Record<string, string> = {}): Promise<Srv> {
  const child: ChildProcess = spawn(cmd, args, { cwd, env: envOf(rig, extraEnv), stdio: ["ignore", "pipe", "pipe"], detached: true });
  // Server とその子は 1 つの process group。自分の handle が生きている間だけ、group ごと SIGKILL で止める（偽の CLI は自分でも終わる）
  liveChildren.add(child); child.once("exit", () => liveChildren.delete(child));
  const sweep = (): void => killGroup(child);
  let out = "";
  child.stdout?.on("data", (d) => (out += d)); child.stderr?.on("data", (d) => (out += d));
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  const end = Date.now() + 90_000;
  try {
    while (!out.includes("常駐開始")) { if (child.exitCode !== null || Date.now() > end) throw new Error(`Server が起きない: ${out.slice(-600)}`); await sleep(100); }
  } catch (e) { sweep(); throw e; }
  const name = /名前: (\S+)/.exec(out)?.[1] ?? "";
  const stop = async (sig: NodeJS.Signals): Promise<void> => { if (child.exitCode === null) { child.kill(sig); await Promise.race([exited, sleep(30_000)]); } sweep(); };
  return { name, pid: child.pid!, stop: () => stop("SIGTERM"), kill: () => stop("SIGKILL"), log: () => out };
}
/** 公開版の Server（npm の bantou 0.13.0）を別の process で起こす。 */
export const startNpmServer = (rig: Rig, extraEnv: Record<string, string> = {}): Promise<Srv> => spawnServer(rig, join(need("VMIX_NPM"), "node_modules/.bin/bantou"), ["--config", rig.configPath], rig.dir, extraEnv);
/** 今の Server（develop の daemon）を別の process で起こす（同じ process だと、同じ pid の登録を broker が入れ替える）。 */
export const startNewServer = (rig: Rig, extraEnv: Record<string, string> = {}, root = NEW_ROOT): Promise<Srv> => spawnServer(rig, process.execPath, ["--import", "tsx", join(here, "server-main.ts"), rig.configPath, root], join(root, "packages/center"), extraEnv);
