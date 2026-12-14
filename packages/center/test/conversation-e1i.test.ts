/**
 * E1i: R41 の直し（M1 restore の保存・M2 移行の最中の stop・M3 codex の孤児）。E1: 印の無い claude・codex の端末の session を、次に起こす時（restore・wake）に会話の道へ引き継ぐ。
 * 偽の claude（fake-claude-supervisor.mjs）・偽の codex app-server（fake-codex-conversation.mjs）だけで動かす。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-e1i-"));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
const oldPath = process.env.PATH;
before(() => {
  mkdirSync(join(ROOT, "bin"), { recursive: true });
  writeFileSync(join(ROOT, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  process.env.PATH = `${join(ROOT, "bin")}:${oldPath}`;
});
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  process.env.PATH = oldPath;
  rmSync(ROOT, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await sleep(10);
  }
};

function fakeTui(live: Set<string>, launchFail?: string) {
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  const mk = (p: ProjectConfig): RcStatus =>
    ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null }) as RcStatus;
  const st = (n: string): RcStatus => ({ ...map.get(n)!, state: live.has(n) ? "connected" : "stopped" }) as RcStatus;
  const base = {
    add: (p: ProjectConfig) => void map.set(p.name, mk(p)),
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => (calls.push(`start:${n}`), st(n)),
    reapOrphans: async (n: string) => void calls.push(`reap:${n}`),
    stop: async (n: string) => (calls.push(`stop:${n}`), st(n)),
    status: st,
    list: () => [...map.keys()].map(st),
  } as Record<string | symbol, unknown>;
  if (launchFail !== undefined) base.conversationLaunch = async () => ({ ok: false, error: launchFail });
  const sup = new Proxy(base, { get: (t, k) => (k in t ? t[k] : k === "then" || k === "conversationLaunch" ? undefined : () => {}) }) as unknown as RemoteControlSupervisor;
  return { sup, calls };
}

let n = 0;
async function rig(records: Partial<SavedSession>[], opt: { view?: boolean; live?: string[]; launchFail?: string; trust?: boolean; env?: Record<string, string> } = {}) {
  const dir = join(ROOT, `r${++n}`);
  mkdirSync(dir, { recursive: true });
  const full = records.map((r) => ({ path: join(dir, "ws", r.name!), permissionMode: "auto", createdAt: "2026-12-01T00:00:00Z", ...r })) as SavedSession[];
  const cl = full.filter((r) => r.agent !== "codex");
  const cx = full.filter((r) => r.agent === "codex");
  writeFileSync(join(dir, "sessions.json"), JSON.stringify(cl));
  writeFileSync(join(dir, "agent-sessions.json"), JSON.stringify(cx));
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: opt.view ?? true }, join(dir, "c.json"));
  const tui = fakeTui(new Set(opt.live ?? []), opt.launchFail);
  const logs: string[] = [];
  const agentSaves: string[][] = [];
  const mgr = createSessionManager({
    config,
    supervisor: tui.sup,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {}),
    agentStore: (() => {
      const inner = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
      return {
        lazy: inner.lazy,
        load: () => inner.load(),
        save: (items: SavedSession[] | (() => SavedSession[])) => {
          const v = typeof items === "function" ? items() : items;
          agentSaves.push(v.map((s) => s.name));
          return inner.save(v);
        },
      };
    })(),
    centerStore: createJsonObjectStore(join(dir, "center-settings.json"), () => {}),
    log: (m: string) => void logs.push(m),
    waitMs: 0,
    namedAgentInfo: (id: string) => (id === "claude" || id === "codex" ? { kind: id, name: id, isDefault: true } : null),
    conversation: { ...(opt.trust ? { trustFile: join(dir, "trust.json") } : {}), ...(opt.env ? { env: opt.env } : {}), claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE], codexPath: process.execPath, codexPrefixArgs: [FAKE_CODEX] },
  } as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => {
    for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {});
  });
  const sup = (name: string) => mgr.conversationOf?.(name)?.supervisor;
  const texts = (name: string) => (mgr.conversationOf?.(name)?.hub.page(name, { latest: true }, 200).events ?? []).map((e) => (e as { text?: string }).text ?? "");
  const saved = (name: string): SavedSession | undefined =>
    ["sessions.json", "agent-sessions.json"].flatMap((f) => (existsSync(join(dir, f)) ? (JSON.parse(readFileSync(join(dir, f), "utf8")) as SavedSession[]) : [])).find((s) => s.name === name);
  const trustList = (): string[] => (existsSync(join(dir, "trust.json")) ? (Object.values(JSON.parse(readFileSync(join(dir, "trust.json"), "utf8")).agents).flat() as string[]) : []);
  return { agentSaves, dir, trustList, mgr, tui, logs, sup, texts, saved };
}


test("E1i M1: restore の途中の保存で、まだ起こしていない codex の記録が agent-sessions.json から落ちない", async () => {
  const r = await rig([{ name: "cl1" }, { name: "cx1", agent: "codex" }]);
  await r.mgr.restore();
  await until(() => r.sup("cl1")?.state === "ready");
  assert.ok(r.agentSaves.length > 0);
  for (const names of r.agentSaves) assert.ok(names.includes("cx1"), `agent-sessions.json の保存に cx1 が無い: ${names.join(",")}`);
  assert.ok(r.saved("cx1"));
});

function slowLaunch(r: Awaited<ReturnType<typeof rig>>, gate: { release?: () => void; entered: boolean }) {
  (r.tui.sup as unknown as Record<string, unknown>).conversationLaunch = async (name: string) => {
    gate.entered = true;
    await new Promise<void>((res) => (gate.release = res));
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.CLAUDECODE;
    return { ok: true, command: process.execPath, args: [FAKE_CLAUDE], env, cwd: join(r.dir, "ws", name) };
  };
}

test("E1i M2: 移行の最中（起動の組み立て中）に stop が来たら claude を起こさない", async () => {
  const r = await rig([{ name: "s1" }]);
  const gate: { release?: () => void; entered: boolean } = { entered: false };
  slowLaunch(r, gate);
  const p = r.mgr.restore();
  await until(() => gate.entered);
  await r.mgr.stop("s1");
  gate.release?.();
  await p;
  await sleep(500);
  assert.equal(r.sup("s1"), undefined);
});

test("E1i M2: 移行の最中に remove が来たら claude を起こさない・消えた session が残らない", async () => {
  const r = await rig([{ name: "d1" }]);
  const gate: { release?: () => void; entered: boolean } = { entered: false };
  slowLaunch(r, gate);
  const p = r.mgr.restore();
  await until(() => gate.entered);
  await r.mgr.delete("d1");
  gate.release?.();
  await p;
  await sleep(500);
  assert.equal(r.sup("d1"), undefined);
  assert.equal(r.mgr.list().some((s) => s.name === "d1"), false);
});

test("E1i M3: codex の孤児の回収は session 名が完全一致・ppid 1 の codex だけを止める", async () => {
  const { matchesCodexSession } = await import("../src/agents/codex/adapter.js");
  const { reapOrphans } = await import("../src/agents/claude/reap.js");
  const cmd = (n: string) => `/usr/bin/codex --no-daemon -C /w -c mcp_servers.bantou={url="http://x",http_headers={"X-Bantou-Session"="${n}"}}`;
  assert.equal(matchesCodexSession(cmd("foo"), "foo"), true);
  assert.equal(matchesCodexSession(cmd("foobar"), "foo"), false);
  assert.equal(matchesCodexSession(cmd("foo").replace("--no-daemon", ""), "foo"), false);
  const procs = [
    { pid: 10, ppid: 1, pgid: 10, command: cmd("foo") },
    { pid: 11, ppid: 1, pgid: 11, command: cmd("foobar") },
    { pid: 12, ppid: 99, pgid: 12, command: cmd("foo") },
  ];
  const killed: number[] = [];
  const n = await reapOrphans("foo", { list: async () => procs, kill: (pid) => void killed.push(pid), isAlive: () => false, match: { matchCommand: matchesCodexSession, selfPid: 1 } });
  assert.equal(n, 1);
  assert.deepEqual(killed, [-10]);
});
