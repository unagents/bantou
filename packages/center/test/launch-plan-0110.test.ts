/**
 * 0.1.111 C5: 起動の計画を 0.1.110（develop 53c5ea59）の実測で固定する。
 * fixtures/launch-plan/0.1.110-53c5ea59.json は、その commit を別の dir に出して、既定の claude・codex の session の起動の計画（command・args・env）を
 * 書き出した物（時刻・port・乱数・path の根は <TOKEN>・<PORT>・<HEX>・<PROJECT>・<DIR> に置き換えてある）。
 * env は center の process から引き継いだ値（process.env と同じ値の物）を除いた、center が足した物だけを比べる。
 * この branch で「引き継いだ claude・codex の行（terminal）」から組んだ計画が、それと同じである事を見る。
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createCodexAdapter } from "../src/agents/codex/adapter.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { migrateAgentsV2 } from "../src/agents-migrate.js";
import { createNamedAgentStore } from "../src/named-agents.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";

let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "plan-"));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

async function plan(agent: "claude" | "codex", row: string) {
  const store = createNamedAgentStore({ dir });
  const proj = join(dir, "proj");
  await mkdir(proj, { recursive: true });
  const cfg = parseConfig({ remoteControl: { restartDelayMs: 30, maxRestarts: 0, stopGraceMs: 200 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const sup = createRemoteControlSupervisor({
    config: cfg, log: () => {}, claude: { path: "/fake/default-claude", source: "test" }, // 既定の claude も明示（PATH・HOME の host の claude に頼らない）
    adapters: { codex: createCodexAdapter({ log: () => {} }) } as never,
    executables: { claude: { path: "/fake/default-claude", source: "test" }, codex: { path: "/fake/default-codex", source: "test" } },
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => null },
  });
  sup.add({ name: "s1", path: proj, spawn: "same-dir", permissionMode: "default", autostart: false }, { wrapper: true, agent, namedResolve: () => store.launchFor(row) ?? undefined });
  const r = await sup.conversationLaunch!("s1");
  await sup.shutdown();
  assert.ok(r.ok, r.ok ? "" : r.error);
  const tok = String(r.env.BANTOU_SESSION_TOKEN ?? "");
  const norm = (s: string) => (tok ? s.split(tok).join("<TOKEN>") : s).split(proj).join("<PROJECT>").split(dir).join("<DIR>").split(homedir()).join("<HOME>").replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:<PORT>").replace(/\b[0-9a-f]{32,}\b/g, "<HEX>");
  return { command: r.command, args: r.args.map(norm), env: Object.fromEntries(Object.entries(r.env).filter(([k, v]) => v !== undefined && process.env[k] !== v && !["NODE_TEST_CONTEXT", "_"].includes(k)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, norm(String(v))])) };
}

test("引き継いだ claude・codex の行の起動の計画は、0.1.110 の既定の agent の実測（fixture）と同じ", async () => {
  const golden = JSON.parse(await readFile(join(import.meta.dirname ?? ".", "fixtures/launch-plan/0.1.110-53c5ea59.json"), "utf8")) as Record<string, unknown>;
  // v1（own の claude が 1 つ）→ 移行 → claude・codex の行（端末と同じログイン）
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 1, agents: [{ id: "a-7k2q", name: "work", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z" }] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ name: "x", path: "/w/x" }]));
  assert.equal(migrateAgentsV2({ dir, codexExecutableOk: () => true }), "migrated");
  for (const k of ["claude", "codex"] as const) assert.deepEqual(await plan(k, k), golden[k], `${k} の計画が 0.1.110 と違う`);
});
