// A の確かめ（手元用。.test.ts でないので通しには入らない）: 新しい Server が選択つきの待ち（claude・codex）を持って止まる → 公開版 0.13.0 を同じ workspace で起こす → 新しい Server へ戻す。
// 使い方: VMIX_FC VMIX_NPM VMIX_TMP を指して `node --import tsx a-probe.ts`（.vmix/new/packages/center で）。偽の claude・偽の codex（引数と回数を file に残す）だけ使う。
import { mkRig, loadCenter, startNewServer, startNpmServer, NEW_ROOT, sleep, need, type Srv } from "./rig";
import { readdir, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const rig = await mkRig(1);
const gate = join(rig.dir, "gate"), args = join(rig.dir, "claude-args"), codexLog = join(rig.dir, "codex-args");
await writeFile(args, ""); await writeFile(codexLog, "");
await rig.write({ agents: { allowed: ["claude", "codex"] }, session: { claude: join(NEW_ROOT, "packages/center/test/version-mix/fake-claude.mjs"), maxParallel: 1, env: { FAKE_CTL: rig.ctl, FAKE_COUNT: rig.count, FAKE_ARGS: args } } });
await rig.setCtl(`gate:${gate}`);
const lines = async (f: string): Promise<string[]> => (await readFile(f, "utf8")).split("\n").filter(Boolean);
const files = async (): Promise<Record<string, string>> => { const o: Record<string, string> = {}; for (const e of await readdir(rig.ws)) if (/^pending.*\.json$/.test(e)) o[e] = await readFile(join(rig.ws, e), "utf8"); return o; };
const shape = (o: Record<string, string>): unknown => Object.fromEntries(Object.entries(o).map(([k, v]) => { const j = JSON.parse(v); const arr = j.jobs ?? j.pluginJobs ?? []; return [k, arr.map((x: any) => `${x.input.parentId}:${x.kind}:${x.input.agentSelection ? x.input.agentSelection.pluginId + "/" + x.input.agentSelection.modelId : "-"}${x.seq !== undefined ? "@" + x.seq : ""}`)]; }));
const pids: number[] = [];
const rec = (k: string, v: unknown): void => console.log(`REC ${k}: ${JSON.stringify(v)}`);
const nu = await startNewServer(rig, NEW_ROOT, codexLog); pids.push(nu.pid);
rec("新Server pid・build", { pid: nu.pid, head: execFileSync("git", ["-C", NEW_ROOT, "log", "-1", "--format=%h"]).toString().trim() });
// cap の client は作らない（同じ process で作ると、Center の link の登録を broker が入れ替えて server-info の答えが届かなくなる）。親への返信は Server の log で数える。選択は送る時に変える（待ちの job は自分の選択を持つ）
let kind: "claude" | "codex" | "none" = "none"; let modelOf: Record<string, string> = {};
const c = await loadCenter(need("VMIX_FC"), rig.brokerUrl, { selection: () => (kind === "none" ? undefined : { server: nu.name, pluginId: kind, modelId: modelOf[kind]! }) });
const caps = (await c.link.freshServerInfo(nu.name, 8000)).info?.workerCapabilities?.agents ?? [];
rec("新Server の能力", caps.map((a: any) => [a.pluginId, (a.models ?? []).map((m: any) => m.modelId)]));
modelOf = { claude: caps.find((a: any) => a.pluginId === "claude")?.models?.[0]?.modelId, codex: caps.find((a: any) => a.pluginId === "codex")?.models?.[0]?.modelId };
const all: Srv[] = [nu];
const replies = (): unknown => ({ 置いた: all.reduce((n, x) => n + (x.log().match(/cap への返信を送信箱に置いた: to=pmX-cap/g) ?? []).length, 0), failed: all.reduce((n, x) => n + (x.log().match(/cap へ返信: to=pmX-cap .*status=failed/g) ?? []).length, 0) });
const counts = async (): Promise<unknown> => ({ claude: (await lines(args)).length, claudeArgs: (await lines(args)).map((l) => JSON.parse(l).join(" ").slice(0, 100)), codex: (await lines(codexLog)).length, codexArgs: (await lines(codexLog)).map((l) => l.slice(0, 40)), 親への返信: replies() });
const send = async (k: typeof kind): Promise<void> => { kind = k; for (let i = 0; ; i++) { try { await c.manager.send({ owner: "pmX", server: nu.name, prompt: k }); break; } catch (e) { rec(`send ${k} 失敗 ${i}`, String(e).slice(0, 160)); if (i >= 2) throw e; await sleep(1500); } } await sleep(800); };
for (const k of ["none", "claude", "codex", "none", "claude"] as const) await send(k); // 1 つ目が走り（gate）、残り 4 つが待ち: 選択なし・claude・codex・選択なし・claude
rec("止める前の state の待ち", shape(await files()));
await nu.stop();
const after1 = await files();
rec("新Server 停止直後: 待ちの file と中身", shape(after1));
const hash1 = JSON.stringify(after1);
const npm = await startNpmServer(rig); pids.push(npm.pid); all.push(npm);
await sleep(4000);
rec("0.13.0 起動 4 秒後（gate 閉）", await counts());
await writeFile(gate, "");
await sleep(6000);
rec("0.13.0 gate 開けた 6 秒後", await counts());
rec("0.13.0 稼働中の待ちの file", shape(await files()));
rec("0.13.0 稼働中に分けた file が同じか", JSON.stringify(await files()) === hash1);
rec("0.13.0 の log（待ち・launch 関連）", npm.log().split("\n").filter((l) => /待ち|pending|起こし|続き|claude 起動|plugin|agent/.test(l)).slice(0, 14));
await npm.stop();
rec("0.13.0 停止後の待ちの file", shape(await files()));
await rm(gate, { force: true });
const nu2 = await startNewServer(rig, NEW_ROOT, codexLog); pids.push(nu2.pid); all.push(nu2);
await sleep(9000);
rec("新Server へ戻した 9 秒後", await counts());
rec("戻した後の待ちの file", shape(await files()));
rec("pids", pids);
await c.link.close?.();
await nu2.stop(); await rig.done();
process.exit(0);
