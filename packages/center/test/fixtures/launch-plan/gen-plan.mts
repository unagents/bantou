// 使い方: node --import tsx gen-plan.ts <center の root> <出力 file>。0.1.110 の既定の agent の起動の計画（command・args・env）を書き出す。
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
const root = resolve(process.argv[2]!);
const out = resolve(process.argv[3]!);
const m = async (p: string) => import(join(root, "src", p));
const { createCodexAdapter } = await m("agents/codex/adapter.ts");
const { parseConfig } = await m("config.ts");
const { createCore } = await m("core.ts");
const { createRemoteControlSupervisor } = await m("remote-control.ts");
const { createSessionTokens } = await m("session-auth.ts");
const dir = mkdtempSync(join(resolve(process.argv[4] ?? "."), "gen-"));
const res: Record<string, unknown> = {};
for (const agent of ["claude", "codex"]) {
  const proj = join(dir, "proj"); mkdirSync(proj, { recursive: true });
  const cfg = parseConfig({ remoteControl: { restartDelayMs: 30, maxRestarts: 0, stopGraceMs: 200 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const sup = createRemoteControlSupervisor({ config: cfg, log: () => {}, adapters: { codex: createCodexAdapter({ log: () => {} }) }, executables: { claude: { path: "/fake/default-claude", source: "test" }, codex: { path: "/fake/default-codex", source: "test" } }, wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => null } });
  sup.add({ name: "s1", path: proj, spawn: "same-dir", permissionMode: "default", autostart: false }, { wrapper: true, agent });
  const r = await sup.conversationLaunch("s1");
  await sup.shutdown();
  if (!r.ok) throw new Error(r.error);
  const tok = String(r.env.BANTOU_SESSION_TOKEN ?? "");
  const norm = (s: string) => { let x = tok ? s.split(tok).join("<TOKEN>") : s; x = x.split(proj).join("<PROJECT>").split(dir).join("<DIR>").split(homedir()).join("<HOME>"); return x.replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:<PORT>").replace(/\b[0-9a-f]{32,}\b/g, "<HEX>"); };
  res[agent] = { command: r.command, args: r.args.map(norm), env: Object.fromEntries(Object.entries(r.env).filter(([k, v]) => v !== undefined && process.env[k] !== v && !["NODE_TEST_CONTEXT", "_"].includes(k)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, norm(String(v))])) };
}
rmSync(dir, { recursive: true, force: true });
writeFileSync(out, JSON.stringify(res, null, 2) + "\n");
