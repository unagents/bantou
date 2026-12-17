/**
 * 0.1.111 C5: 暗黙の claude を無くした後の確かめ。
 * (a) 引き継いだ claude・codex の行（terminal・path 無し）の起動は、0.1.110 の既定の agent と同じ（実行 file・引数・env・置き場を足さない）
 * (b) Mac の形（v1 に own の claude が 1 つ・agentId の無い session 13・codex の実行 file 在り）を移行して、session から行を引けて起動の計画が組める
 * (d) 一時チャットの元になる行が 0 件・決まらない時は理由つきで断る
 * (e) 行を外した後、その id を持つ session の記録が残っていても行は「無い」と引ける（center は落ちない）
 */
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createCodexAdapter } from "../src/agents/codex/adapter.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { migrateAgentsV2 } from "../src/agents-migrate.js";
import { AGENT_UNDECIDED_REASON, createNamedAgentStore, NO_AGENT_REASON } from "../src/named-agents.js";
import { createRemoteControlSupervisor, type NamedLaunch, type NamedResolve } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";

let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "c5-"));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

interface Plan { cmd: string; args: string[]; env: Record<string, string> }

async function plan(agent: "claude" | "codex", namedResolve?: NamedResolve, named?: NamedLaunch): Promise<Plan> {
  const proj = join(dir, "proj");
  await mkdir(proj, { recursive: true });
  const cfg = parseConfig({ remoteControl: { restartDelayMs: 30, maxRestarts: 0, stopGraceMs: 200 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const sup = createRemoteControlSupervisor({
    config: cfg,
    log: () => {},
    adapters: { codex: createCodexAdapter({ log: () => {} }) } as never,
    executables: { claude: { path: "/fake/default-claude", source: "test" }, codex: { path: "/fake/default-codex", source: "test" } },
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => null },
  });
  sup.add({ name: "s1", path: proj, spawn: "same-dir", permissionMode: "default", autostart: false }, { wrapper: true, agent, ...(named ? { named } : {}), ...(namedResolve ? { namedResolve } : {}) });
  const r = await sup.conversationLaunch!("s1");
  await sup.shutdown();
  assert.ok(r.ok, r.ok ? "" : r.error);
  const tok = String(r.env.BANTOU_SESSION_TOKEN ?? "");
  const norm = (s: string) => (tok ? s.split(tok).join("<TOKEN>") : s).split(proj).join("<PROJECT>").split(dir).join("<DIR>");
  return { cmd: r.command, args: r.args.map(norm), env: Object.fromEntries(Object.entries(r.env).map(([k, v]) => [k, norm(String(v))])) };
}

const row = (id: string, kind: "claude" | "codex") => ({ id, name: id, kind, createdAt: "2026-01-01T00:00:00.000Z", home: "terminal" as const });

test("(a) 引き継いだ claude・codex の行（terminal・path 無し）の起動の計画は、0.1.110 の既定の agent と同じ", async () => {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [row("claude", "claude"), row("codex", "codex")] }));
  const store = createNamedAgentStore({ dir });
  for (const k of ["claude", "codex"] as const) {
    // 行は実行 file も env も足さない（launchFor は null = 0.1.110 の既定と同じ起動）
    assert.equal(store.launchFor(k), null);
    const viaRow = await plan(k, () => store.launchFor(k) ?? undefined);
    const base = await plan(k); // 0.1.110 の既定の agent（named 無し）の計画
    assert.deepEqual(viaRow, base);
    assert.equal(base.cmd.startsWith("/fake/default-"), true);
  }
});

test("(b) Mac の形を移行して、agentId の無い session 13 件が行を引け、起動の計画が組める（codex の session は無い）", async () => {
  const own = { id: "a-7k2q", name: "work-claude", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z" };
  const fakeCodex = join(dir, "codex");
  await writeFile(fakeCodex, "#!/bin/sh\necho 'codex-cli 0.130.0'\n");
  await chmod(fakeCodex, 0o755);
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 1, agents: [own] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify(Array.from({ length: 13 }, (_, i) => ({ name: `s${i}`, path: `/w/s${i}` }))));
  assert.equal(migrateAgentsV2({ dir, codexExecutableOk: () => true }), "migrated");
  const store = createNamedAgentStore({ dir });
  // agentId の無い session（agent も無い = 種類 claude）: id claude の行
  const p = store.pickFor({});
  assert.ok(p.ok && p.row.id === "claude");
  const viaRow = await plan("claude", () => store.launchFor(p.ok ? p.row.id : "") ?? undefined);
  assert.deepEqual(viaRow, await plan("claude"));
  // own の行は own の置き場（CLAUDE_CONFIG_DIR）だけが違う
  const ownPlan = await plan("claude", () => store.launchFor("a-7k2q") ?? undefined);
  assert.match(ownPlan.env.CLAUDE_CONFIG_DIR ?? "", /agent-homes[\\/]a-7k2q$/);
  assert.deepEqual(ownPlan.args, viaRow.args);
});

test("(d) 一時チャットなど行を引く側: 0 件は理由つきで断り、決まらない時も理由つきで断る（黙って claude にしない）", async () => {
  const empty = createNamedAgentStore({ dir });
  const none = empty.pickFor({ agent: "claude" });
  assert.deepEqual(none, { ok: false, why: "none", reason: NO_AGENT_REASON });
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [row("a-1", "claude"), row("a-2", "claude")] }));
  const und = createNamedAgentStore({ dir }).pickFor({ agent: "claude" });
  assert.deepEqual(und, { ok: false, why: "undecided", reason: AGENT_UNDECIDED_REASON });
});

test("(e) 行を外した後、その id を持つ session の記録が残っていても、引くと理由つきの断りになり（center は落ちない）、他の行は使える", async () => {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [row("claude", "claude"), row("a-9", "codex")] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ name: "x", path: "/w/x", agentId: "a-9" }]));
  const store = createNamedAgentStore({ dir });
  await store.remove("a-9", { runningSessions: () => [] } as never).catch(() => store.remove("a-9"));
  const gone = store.pickFor({ agentId: "a-9" });
  assert.ok(!gone.ok && gone.why === "missing");
  const le = store.launchFor("a-9");
  assert.ok(le && "error" in le);
  assert.ok(store.pickFor({ agent: "claude" }).ok);
});
