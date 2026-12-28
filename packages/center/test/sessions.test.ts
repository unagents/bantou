import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { parseConnections } from "../src/mcp-connections.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { fileURLToPath } from "node:url";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManagerReal } from "./helpers/started-manager.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];
/** 会話の道に偽の claude を注ぐ（本物の claude を起こさない）。 */
const createSessionManager = ((o: Parameters<typeof createSessionManagerReal>[0]) => {
  const m = createSessionManagerReal({ conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] }, ...o } as Parameters<typeof createSessionManagerReal>[0]);
  mgrs.push(m);
  return m;
}) as typeof createSessionManagerReal;

import { buildClaudeArgs } from "../src/agents/claude/launch.js";
import { createNamedAgentStore } from "../src/named-agents.js";
import { createMemoryFile } from "../src/memory-settings.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { centerSettingsPatchSchema, type ProjectSettings } from "../src/project-settings.js";
import { createEventHub, type SessionsEvent } from "../src/events.js";

/** supervisor の偽物。add / remove / start / list / status だけ持つ。 */
function fakeSupervisor(initial: ProjectConfig[]) {
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  /** start が投げる名前。 */
  const failStart = new Set<string>();
  const opts: { add: Record<string, unknown>; start: Record<string, unknown>; setInstr: Record<string, string>; setDirs: Record<string, string[]>; setStyle: Record<string, string>; setMem: Record<string, unknown>; setCoord: (string | null)[] } = { add: {}, start: {}, setInstr: {}, setDirs: {}, setStyle: {}, setMem: {} };
  const mk = (p: ProjectConfig): RcStatus => ({
    project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null,
    restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" },
    auth: "ok", loginUrl: null, loginError: null,
  });
  for (const p of initial) map.set(p.name, mk(p));
  const sup = {
    add: (p: ProjectConfig, o?: { wrapper?: boolean; instructions?: string; addDirs?: string[] }) => {
      opts.add[p.name] = o;
      if (map.has(p.name)) throw new Error("既に存在");
      calls.push(`add:${p.name}:${p.permissionMode}${o?.wrapper ? ":wrapper" : ""}`);
      map.set(p.name, mk(p));
    },
    remove: async (n: string) => {
      calls.push(`remove:${n}`);
      map.delete(n);
    },
    start: async (n: string, o?: { resume?: boolean; instructions?: string }) => {
      opts.start[n] = o;
      if (failStart.has(n)) throw new Error(`start 失敗: ${n}`);
      calls.push(`start:${n}${o?.resume ? ":resume" : ""}`);
      const s = map.get(n)!;
      s.state = "connected";
      s.sessionUrl = `https://claude.ai/code/session_${n}`;
      return { ...s };
    },
    setInstructions: (n: string, v: string) => {
      opts.setInstr[n] = v;
    },
    setAddDirs: (n: string, v: string[]) => {
      opts.setDirs[n] = v;
    },
    setOutputStyle: (n: string, v: string) => {
      opts.setStyle[n] = v;
    },
    setMemory: (n: string, v: unknown) => {
      opts.setMem[n] = v;
    },
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  return { sup, calls, opts, failStart, map };
}

let dir: string;
let config: Config;
const project = (name: string, path: string): ProjectConfig => ({ name, path, spawn: "same-dir", permissionMode: "auto", autostart: true });
beforeEach(async () => {
  // 実 path にする（macOS の tmpdir は /var → /private/var の symlink で、center は実行 file・cwd を実 path で返す）
  dir = await realpath(await mkdtemp(join(tmpdir(), "center-sess-")));
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [{ name: "cfg", path: join(dir, "cfgproj") }] }, join(dir, "c.json"));
});
afterEach(async () => {
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const setup = (extra: Partial<Parameters<typeof createSessionManager>[0]> = {}) => {
  const fs = fakeSupervisor(config.projects);
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const events = createEventHub();
  const seen: SessionsEvent[] = [];
  events.subscribe((e) => seen.push(e));
  const centerStore = createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fs.sup, store, centerStore, log: () => {}, waitMs: 0, events, ...extra });
  return { ...fs, store, centerStore, mgr, seen };
};

/**
 * リポジトリの定義の無い記録（#224 の前に作った session）を置く。最初の操作（restore）の前に呼ぶ。
 * path を「新しい path を作るだけ」で変える動きは、この記録でだけ残る（リポジトリを持つ session は move でだけ変えられる）。
 */
const seedLegacy = async (...names: string[]): Promise<void> => {
  for (const n of names) await mkdir(join(dir, "ws", n), { recursive: true });
  await writeFile(join(dir, "sessions.json"), JSON.stringify(names.map((n) => ({ name: n, conversation: true, path: join(dir, "ws", n), permissionMode: "auto", createdAt: new Date().toISOString() }))));
};

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("create: path 省略は <workspace>/<name> を作り、起動して保存する。config の projects には書かない", async () => {
  const { mgr, calls } = setup();
  const r = await mgr.create({ name: "pm1" });
  assert.equal(r.path, join(dir, "ws", "pm1"));
  assert.ok((await stat(r.path)).isDirectory());
  assert.equal(r.state, "connected");
  assert.equal(r.source, "session");
  assert.deepEqual(calls, ["add:pm1:auto:wrapper", "start:pm1"]);
  const saved = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.equal(saved.length, 1);
  assert.deepEqual({ name: saved[0].name, path: saved[0].path, permissionMode: saved[0].permissionMode }, { name: "pm1", path: r.path, permissionMode: "auto" });
  assert.equal(config.projects.length, 1);
  assert.deepEqual(config.projects.map((p) => p.name), ["cfg"]);
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("create: 1 回の作成で add / start は 1 回だけ。起動前に created event で一覧へ載り、その間の同名 create は重複で拒否される（クライアントは再送しない）", async () => {
  const events = createEventHub();
  const { mgr, calls } = setup({ events });
  const listed: string[][] = [];
  events.subscribe((e) => {
    if (e.reason === "created") listed.push(mgr.list().map((x) => x.name));
  });
  const first = mgr.create({ name: "pm1" });
  const second = mgr.create({ name: "pm1" });
  const [ok, dup] = await Promise.allSettled([first, second]);
  assert.equal(ok.status, "fulfilled");
  assert.equal(dup.status, "rejected");
  assert.match(String((dup as PromiseRejectedResult).reason), /name が既に使われている: pm1/);
  assert.deepEqual(calls, ["add:pm1:auto:wrapper", "start:pm1"]);
  assert.deepEqual(listed, [["cfg", "pm1"]]);
});

test("create: path と permissionMode を指定できる。相対 path は拒否", async () => {
  const { mgr, calls } = setup();
  const r = await mgr.create({ name: "a", path: join(dir, "elsewhere"), permissionMode: "plan" });
  assert.equal(r.path, join(dir, "elsewhere"));
  assert.ok(calls.includes("add:a:plan:wrapper"));
  await assert.rejects(mgr.create({ name: "b", path: "rel/x" }), /絶対パス/);
});

test("create: name の重複・既存 project 名（cfg）との衝突・path の重複・不正 name を拒否", async () => {
  const { mgr } = setup();
  await mgr.create({ name: "pm1" });
  await assert.rejects(mgr.create({ name: "pm1", path: join(dir, "o") }), /name が既に使われている/);
  await assert.rejects(mgr.create({ name: "cfg", path: join(dir, "o2") }), /name が既に使われている/);
  await assert.rejects(mgr.create({ name: "pm2", path: join(dir, "ws", "pm1") }), /path が既に使われている/);
  await assert.rejects(mgr.create({ name: "pm3", path: join(dir, "cfgproj") }), /path が既に使われている.*cfg/);
  await assert.rejects(mgr.create({ name: "a b" }), /英数字/);
});

test("create: config に workspace が無く path も無ければ拒否", async () => {
  config = parseConfig({ conversationView: false }, join(dir, "c.json"));
  const { mgr } = setup();
  await assert.rejects(mgr.create({ name: "x" }), /workspace/);
});

test("create: 同時の同名 create は片方だけ成功する", async () => {
  const { mgr } = setup();
  const rs = await Promise.allSettled([mgr.create({ name: "same" }), mgr.create({ name: "same", path: join(dir, "p2") })]);
  assert.deepEqual(rs.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
});

test("delete: session だけ消せる。config 由来・未定義は拒否。保存からも外れ path は残る", async () => {
  const { mgr, calls } = setup();
  const r = await mgr.create({ name: "pm1" });
  await assert.rejects(mgr.delete("cfg"), /config 由来/);
  await assert.rejects(mgr.delete("nope"), /未定義/);
  assert.deepEqual(await mgr.delete("pm1"), { name: "pm1", deleted: true });
  assert.ok(calls.includes("remove:pm1"));
  assert.deepEqual(JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")), []);
  assert.ok((await stat(r.path)).isDirectory());
  assert.deepEqual(mgr.list().map((s) => s.name), ["cfg"]);
});

test("list: config と session を source で区別して返す", async () => {
  const { mgr } = setup();
  await mgr.create({ name: "pm1" });
  assert.deepEqual(mgr.list().map((s) => [s.name, s.source]), [["cfg", "config"], ["pm1", "session"]]);
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("restore: 保存済みを add して resume 付きで start。壊れた項目は飛ばす", async () => {
  const { mgr, calls, store } = setup();
  await store.save([
    { name: "pm1", path: join(dir, "ws", "pm1"), permissionMode: "auto", createdAt: "t" },
    { name: "bad name", path: join(dir, "x"), permissionMode: "auto", createdAt: "t" },
    { name: "pm2", path: "relative", permissionMode: "auto", createdAt: "t" },
    { name: "pm3", path: join(dir, "ws", "pm3"), permissionMode: "plan", createdAt: "t" },
  ]);
  await mgr.restore();
  assert.deepEqual(calls, ["add:pm1:auto:wrapper", "start:pm1:resume", "add:pm3:plan:wrapper", "start:pm3:resume"]);
  assert.deepEqual(mgr.list().map((s) => s.name), ["cfg", "pm1", "pm3"]);
  // 復帰した session は delete できる
  await mgr.delete("pm1");
});

test("store: 壊れた JSON・配列でない・無いファイルは空として読む", async () => {
  const { writeFile } = await import("node:fs/promises");
  const logs: string[] = [];
  const s = createJsonListStore<unknown>(join(dir, "s.json"), (m) => logs.push(m));
  assert.deepEqual(await s.load(), []);
  await writeFile(join(dir, "s.json"), "{bad");
  assert.deepEqual(await s.load(), []);
  await writeFile(join(dir, "s.json"), "{}");
  assert.deepEqual(await s.load(), []);
  assert.equal(logs.length, 2);
});

test("create: 起動直後に一度終了した（trust 未承認など）なら待たずに lastError 付きで返す", async () => {
  const { sup } = fakeSupervisor(config.projects);
  const real = sup.start;
  sup.start = async (n, o) => {
    await real(n, o);
    return { ...sup.status(n), state: "starting", sessionUrl: null, lastExit: { code: 1, signal: null, at: "t" }, lastError: "接続前に終了: Error: Workspace not trusted" };
  };
  const orig = sup.status;
  sup.status = (n) => ({ ...orig(n), state: "starting", sessionUrl: null, lastExit: { code: 1, signal: null, at: "t" }, lastError: "接続前に終了: Error: Workspace not trusted" });
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: sup, store, log: () => {}, waitMs: 5000 });
  const t0 = Date.now();
  const r = await mgr.create({ name: "pm1" });
  assert.ok(Date.now() - t0 < 2000);
  assert.match(r.lastError ?? "", /Workspace not trusted/);
});

test("create: 起動の途中で止まった印（startupStall）が付いたら、準備完了を待たずに返す", async () => {
  const { sup } = fakeSupervisor(config.projects);
  const stalled = (st: RcStatus): RcStatus => ({ ...st, state: "starting", sessionUrl: null, startupStall: { at: "t", cause: "screen" } });
  const real = sup.start;
  sup.start = async (n, o) => stalled(await real(n, o));
  const orig = sup.status;
  sup.status = (n) => stalled(orig(n));
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: sup, store, log: () => {}, waitMs: 5000 });
  const t0 = Date.now();
  const r = await mgr.create({ name: "pm1" });
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(r.startupStalled, true);
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("events: create / delete / restore で通知する。失敗した create や拒否された delete は通知しない", async () => {
  const { mgr, store, seen } = setup();
  await mgr.create({ name: "pm1" });
  await assert.rejects(mgr.create({ name: "pm1", path: join(dir, "o") }));
  await assert.rejects(mgr.delete("cfg"));
  await mgr.delete("pm1");
  assert.deepEqual(seen, [{ reason: "created", name: "pm1" }, { reason: "deleted", name: "pm1" }]);
  await store.save([
    { name: "pm4", path: join(dir, "ws", "pm4"), permissionMode: "auto", createdAt: "t" },
    { name: "bad name", path: join(dir, "x"), permissionMode: "auto", createdAt: "t" },
  ]);
  await mgr.restore();
  assert.deepEqual(seen.slice(2), [{ reason: "restored", name: "pm4" }]);
});

test("list: contextUsage は取得元の値、無ければ null", async () => {
  const fs2 = fakeSupervisor(config.projects);
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const usage = { usedTokens: 84_000, windowTokens: 1_000_000, percent: 8.4, updatedAt: "2026-11-03T10:00:00.000Z" };
  const mgr = createSessionManager({ config, supervisor: fs2.sup, store, log: () => {}, waitMs: 0, contextUsage: (n) => (n === "pm1" ? usage : null) });
  await mgr.create({ name: "pm1" });
  const byName = Object.fromEntries(mgr.list().map((s) => [s.name, s.contextUsage]));
  assert.deepEqual(byName, { cfg: null, pm1: usage });
  const plain = setup();
  assert.equal((await plain.mgr.create({ name: "x" })).contextUsage, null);
});

test("list: instructions は supervisor の status の真偽（本文は出さない）", async () => {
  const fs2 = fakeSupervisor(config.projects);
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fs2.sup, store, log: () => {}, waitMs: 0 });
  assert.equal((await mgr.create({ name: "pm1" })).instructions, false);
  assert.ok(mgr.list().every((s) => typeof s.instructions === "boolean"));
  assert.ok(!JSON.stringify(mgr.list()).includes("追加指示"));
});

test("create: settings.instructions は add に渡り、sessions.json の settings に保存される。無し・空は保存しない", async () => {
  const { mgr, opts } = setup();
  await mgr.create({ name: "a", settings: { instructions: "日本語で答える\n二行目" } });
  await mgr.create({ name: "b", settings: { instructions: "" } });
  await mgr.create({ name: "c" });
  assert.equal((opts.add.a as { instructions?: string }).instructions, "日本語で答える\n二行目");
  assert.equal((opts.add.b as { instructions?: string }).instructions, undefined);
  assert.equal((opts.add.c as { instructions?: string }).instructions, undefined);
  const saved = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.deepEqual(saved.find((x) => x.name === "a")?.settings, { instructions: "日本語で答える\n二行目" });
  assert.ok(!("settings" in saved.find((x) => x.name === "b")!));
  assert.ok(!("settings" in saved.find((x) => x.name === "c")!));
});

test("create: 未知の項目も settings に保持する", async () => {
  const { mgr } = setup();
  await mgr.create({ name: "a", settings: { instructions: "x", skills: ["s1"], outputStyle: "terse" } });
  assert.deepEqual(mgr.getSettings("a").settings, { instructions: "x", skills: ["s1"], outputStyle: "terse" });
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("restore: 保存済みの settings.instructions を add に渡す。settings の未知項目は保持", async () => {
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  await store.save([
    { name: "r1", path: join(dir, "r1"), permissionMode: "auto", settings: { instructions: "保存された指示", future: 1 }, createdAt: "2026-01-01T00:00:00Z" },
    { name: "r2", path: join(dir, "r2"), permissionMode: "auto", createdAt: "2026-01-01T00:00:00Z" },
  ]);
  const { mgr, opts, calls } = setup();
  await mgr.restore();
  assert.ok(calls.includes("start:r1:resume"));
  assert.equal((opts.add.r1 as { instructions?: string }).instructions, "保存された指示");
  assert.equal((opts.add.r2 as { instructions?: string }).instructions, undefined);
  assert.deepEqual(mgr.getSettings("r1").settings, { instructions: "保存された指示", future: 1 });
  assert.deepEqual(mgr.getSettings("r2").settings, {});
});

test("getSettings: 未設定と config 由来は {}。未定義は例外", async () => {
  const { mgr } = setup();
  await mgr.create({ name: "pm1" });
  assert.deepEqual(mgr.getSettings("pm1"), { name: "pm1", settings: {} });
  assert.deepEqual(mgr.getSettings("cfg"), { name: "cfg", settings: {} });
  assert.throws(() => mgr.getSettings("nope"), /未定義の session/);
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("updateSettings: 項目ごとのマージ。省略は変えない、null と instructions 空文字は削除、未知項目は保持。保存して supervisor に反映", async () => {
  const { mgr, opts, calls } = setup();
  await mgr.create({ name: "pm1", settings: { instructions: "旧", keep: { a: 1 } } });
  const read = async () => (JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[]).find((x) => x.name === "pm1")!;
  assert.deepEqual(await mgr.updateSettings("pm1", { instructions: "新" }), { name: "pm1", settings: { instructions: "新", keep: { a: 1 } } });
  assert.deepEqual((await read()).settings, { instructions: "新", keep: { a: 1 } });
  assert.deepEqual(await mgr.updateSettings("pm1", { other: 2 }), { name: "pm1", settings: { instructions: "新", keep: { a: 1 }, other: 2 } }); // 省略した instructions は変えない
  assert.deepEqual((await mgr.updateSettings("pm1", { instructions: "" })).settings, { keep: { a: 1 }, other: 2 });
  await mgr.updateSettings("pm1", { instructions: "再設定" });
  assert.deepEqual((await mgr.updateSettings("pm1", { instructions: null, keep: null })).settings, { other: 2 });
  assert.deepEqual((await mgr.updateSettings("pm1", { other: null })).settings, {});
  assert.ok(!("settings" in (await read())));
  assert.deepEqual(opts.setInstr.pm1, "");
  assert.equal(calls.filter((c) => c.startsWith("start:")).length, 1); // 更新で起動し直さない
});

test("updateSettings: supervisor.setInstructions に値を渡す（次の起動から効く）", async () => {
  const { mgr, opts } = setup();
  await mgr.create({ name: "pm1" });
  await mgr.updateSettings("pm1", { instructions: "次から" });
  assert.equal(opts.setInstr.pm1, "次から");
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("outputStyle: session の値があればそれ、無ければ center 共通の値。連結しない。更新は setOutputStyle で次の起動から", async () => {
  const { mgr, opts, calls } = setup();
  await mgr.restore();
  await mgr.updateCenterSettings({ outputStyle: "共通 style" });
  await mgr.create({ name: "a", settings: { outputStyle: "a の style" } });
  await mgr.create({ name: "b" });
  assert.equal((opts.add.a as { outputStyle?: string }).outputStyle, "a の style");
  assert.equal((opts.add.b as { outputStyle?: string }).outputStyle, "共通 style");
  await mgr.updateSettings("a", { outputStyle: null });
  assert.equal(opts.setStyle.a, "共通 style");
  await mgr.updateCenterSettings({ outputStyle: "" });
  assert.equal(opts.setStyle.a, "");
  assert.equal(opts.setStyle.b, "");
  assert.deepEqual(mgr.getCenterSettings(), { settings: {} });
  await mgr.updateSettings("b", { outputStyle: "b だけ" });
  assert.equal(opts.setStyle.b, "b だけ");
  assert.equal(calls.filter((c) => c.startsWith("start:")).length, 2); // 更新で起動し直さない
});

test("updateSettings: config 由来・未定義は拒否。保存に失敗したら記録も戻す", async () => {
  const { mgr } = setup();
  await assert.rejects(mgr.updateSettings("cfg", { instructions: "x" }), /config 由来/);
  await assert.rejects(mgr.updateSettings("nope", { instructions: "x" }), /未定義の session/);
});

test("center 共通の instructions: session の追加指示の前に空行を挟んで付く。共通だけ・session だけ・両方無しも正しい", async () => {
  const { mgr, opts } = setup();
  await mgr.restore();
  assert.deepEqual(mgr.getCenterSettings(), { settings: {} });
  assert.deepEqual(await mgr.updateCenterSettings({ instructions: "共通の指示" }), { settings: { instructions: "共通の指示" } });
  await mgr.create({ name: "a", settings: { instructions: "a の指示" } });
  await mgr.create({ name: "b" });
  assert.equal((opts.add.a as { instructions?: string }).instructions, "共通の指示\n\na の指示");
  assert.equal((opts.add.b as { instructions?: string }).instructions, "共通の指示");
  // session の更新は共通を保ったまま合成する
  await mgr.updateSettings("a", { instructions: "a の新指示" });
  assert.equal(opts.setInstr.a, "共通の指示\n\na の新指示");
  await mgr.updateSettings("a", { instructions: null });
  assert.equal(opts.setInstr.a, "共通の指示");
  // 共通の更新は全 session に反映する（起動し直さない）
  await mgr.updateSettings("a", { instructions: "a の指示" });
  await mgr.updateCenterSettings({ instructions: "新しい共通" });
  assert.deepEqual({ a: opts.setInstr.a, b: opts.setInstr.b }, { a: "新しい共通\n\na の指示", b: "新しい共通" });
  await mgr.updateCenterSettings({ instructions: "" });
  assert.deepEqual(mgr.getCenterSettings(), { settings: {} });
  assert.deepEqual({ a: opts.setInstr.a, b: opts.setInstr.b }, { a: "a の指示", b: "" });
  // sessions.json には共通を混ぜない
  const saved = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.deepEqual(saved.find((x) => x.name === "a")?.settings, { instructions: "a の指示" });
});

test("center 共通の設定は center-settings.json に保存され、restore で読んで add に渡す。未知の項目も保持", async () => {
  const first = setup();
  await first.mgr.restore();
  await first.mgr.updateCenterSettings({ instructions: "共通", future: { x: 1 } });
  assert.deepEqual(JSON.parse(await readFile(join(dir, "center-settings.json"), "utf8")), { instructions: "共通", future: { x: 1 } });
  await first.mgr.create({ name: "r1", settings: { instructions: "r1 の指示" } });
  const second = setup();
  await second.mgr.restore();
  assert.deepEqual(second.mgr.getCenterSettings(), { settings: { instructions: "共通", future: { x: 1 } } });
  assert.equal((second.opts.add.r1 as { instructions?: string }).instructions, "共通\n\nr1 の指示");
});

test("center 共通の設定: 保存先が無い時は保存せず、メモリ上だけで効く。壊れたファイルは無いとして読む", async () => {
  const fs = fakeSupervisor(config.projects);
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fs.sup, store, log: () => {}, waitMs: 0 });
  await mgr.restore();
  await mgr.updateCenterSettings({ instructions: "共通" });
  await mgr.create({ name: "a" });
  assert.equal((fs.opts.add.a as { instructions?: string }).instructions, "共通");
  await assert.rejects(stat(join(dir, "center-settings.json")));
  const broken = createJsonObjectStore<ProjectSettings>(join(dir, "broken.json"), () => {});
  await writeFile(join(dir, "broken.json"), "[1,2]");
  assert.equal(await broken.load(), undefined);
  await writeFile(join(dir, "broken.json"), "{not json");
  assert.equal(await broken.load(), undefined);
});

test("addDirs: 共通と session の参照フォルダを合わせて add / setAddDirs に渡す（共通が先、重複は除く）。保存は別々", async () => {
  const { mgr, opts } = setup();
  await mgr.restore();
  await mgr.updateCenterSettings({ addDirs: ["/shared/docs", "/both"] });
  await mgr.create({ name: "a", settings: { addDirs: ["/a/ref", "/both"] } });
  await mgr.create({ name: "b" });
  assert.deepEqual((opts.add.a as { addDirs?: string[] }).addDirs, ["/shared/docs", "/both", "/a/ref"]);
  assert.deepEqual((opts.add.b as { addDirs?: string[] }).addDirs, ["/shared/docs", "/both"]);
  assert.deepEqual(mgr.getSettings("a").settings, { addDirs: ["/a/ref", "/both"] });
  await mgr.updateSettings("a", { addDirs: ["/a/new"] });
  assert.deepEqual(opts.setDirs.a, ["/shared/docs", "/both", "/a/new"]);
  await mgr.updateCenterSettings({ addDirs: null });
  assert.deepEqual({ a: opts.setDirs.a, b: opts.setDirs.b }, { a: ["/a/new"], b: [] });
  assert.deepEqual(mgr.getCenterSettings(), { settings: {} });
  await mgr.updateSettings("a", { addDirs: [] });
  assert.deepEqual(opts.setDirs.a, []);
  assert.deepEqual(mgr.getSettings("a").settings, {});
  const saved = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.ok(!("settings" in saved.find((x) => x.name === "a")!));
});

// -- update --

const savedOf = async (): Promise<SavedSession[]> => JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("update: 名前だけ変更。止めて新しい名前で resume 起動し、保存・list・event・remotes の付け替えに反映。path は同じ", async () => {
  const renamed: [string, string][] = [];
  const { mgr, calls, seen } = setup({ renameRemoteSession: (o, n) => void renamed.push([o, n]) });
  const created = await mgr.create({ name: "pm1" });
  seen.length = 0;
  calls.length = 0;
  const r = await mgr.update({ name: "pm1", newName: "pm2" });
  assert.deepEqual(calls, ["remove:pm1", "add:pm2:auto:wrapper", "start:pm2:resume"]);
  assert.equal(r.name, "pm2");
  assert.equal(r.path, created.path);
  assert.equal(r.source, "session");
  assert.deepEqual(mgr.list().map((s) => s.name), ["cfg", "pm2"]);
  assert.deepEqual((await savedOf()).map((s) => [s.name, s.path]), [["pm2", created.path]]);
  assert.deepEqual(renamed, [["pm1", "pm2"]]);
  assert.deepEqual(seen, [{ reason: "updated", name: "pm2" }]);
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("update: path だけ変更（move なし）。新しい path を作り、今のフォルダは残す。resume 起動", async () => {
  const { mgr, calls, opts } = setup();
  const created = await mgr.create({ name: "pm1" });
  await writeFile(join(created.path, "keep.txt"), "x");
  calls.length = 0;
  const np = join(dir, "elsewhere", "new");
  const r = await mgr.update({ name: "pm1", path: np });
  assert.equal(r.name, "pm1");
  assert.equal(r.path, np);
  assert.ok((await stat(np)).isDirectory());
  assert.equal((await readFile(join(created.path, "keep.txt"), "utf8")), "x");
  assert.deepEqual(calls, ["remove:pm1", "add:pm1:auto:wrapper", "start:pm1:resume"]);
  assert.deepEqual((opts.start.pm1 as { resume?: boolean }).resume, true);
  assert.equal((await savedOf())[0].path, np);
});

test("update: path + move: true は今のフォルダを新しい path へ rename で移動する（中身ごと）", async () => {
  const { mgr } = setup();
  const created = await mgr.create({ name: "pm1" });
  await writeFile(join(created.path, "keep.txt"), "x");
  const np = join(dir, "moved", "deep", "pm1");
  const r = await mgr.update({ name: "pm1", path: np, move: true });
  assert.equal(r.path, np);
  assert.equal(await readFile(join(np, "keep.txt"), "utf8"), "x");
  await assert.rejects(stat(created.path));
  assert.equal((await savedOf())[0].path, np);
});

test("update: move は path 指定が無ければ無視（名前だけ変わり、フォルダはそのまま）", async () => {
  const { mgr } = setup();
  const created = await mgr.create({ name: "pm1" });
  const r = await mgr.update({ name: "pm1", newName: "pm9", move: true });
  assert.equal(r.path, created.path);
  assert.ok((await stat(created.path)).isDirectory());
});

test("update: 名前と path を同時に変更。settings（instructions / addDirs）は新しい名前へ引き継ぐ。並び順は変わらない", async () => {
  const { mgr, opts } = setup();
  await mgr.create({ name: "a" });
  await mgr.create({ name: "pm1", settings: { instructions: "日本語で", addDirs: ["/ref/x"] } });
  await mgr.create({ name: "z" });
  const np = join(dir, "both");
  const r = await mgr.update({ name: "pm1", newName: "pm2", path: np, move: true });
  assert.equal(r.name, "pm2");
  // 起点は移した先の <path>/repo（#224）
  assert.deepEqual(opts.add.pm2, { wrapper: true, agent: "claude", instructions: "日本語で", addDirs: ["/ref/x"], cwd: join(np, "repo") });
  assert.deepEqual(mgr.getSettings("pm2").settings, { instructions: "日本語で", addDirs: ["/ref/x"] });
  assert.deepEqual((await savedOf()).map((s) => s.name), ["a", "pm2", "z"]);
});

test("update: config 由来・未定義・重複・不正・変更なしを拒否し、何も止めない", async () => {
  const { mgr, calls } = setup();
  await mgr.create({ name: "pm1" });
  await mgr.create({ name: "pm2" });
  calls.length = 0;
  await assert.rejects(mgr.update({ name: "cfg", newName: "x" }), /session_create で作ったものではない（config 由来）: cfg/);
  await assert.rejects(mgr.update({ name: "nope", newName: "x" }), /未定義の session: nope/);
  await assert.rejects(mgr.update({ name: "pm1", newName: "pm2" }), /name が既に使われている: pm2/);
  await assert.rejects(mgr.update({ name: "pm1", newName: "cfg" }), /name が既に使われている: cfg/);
  await assert.rejects(mgr.update({ name: "pm1", newName: "a b" }), /英数字/);
  await assert.rejects(mgr.update({ name: "pm1", path: "rel/x" }), /絶対パス/);
  await assert.rejects(mgr.update({ name: "pm1", path: join(dir, "ws", "pm2") }), /path が既に使われている.*pm2/);
  await assert.rejects(mgr.update({ name: "pm1", path: join(dir, "cfgproj") }), /path が既に使われている.*cfg/);
  await assert.rejects(mgr.update({ name: "pm1" }), /変更が無い/);
  await assert.rejects(mgr.update({ name: "pm1", newName: "pm1", path: join(dir, "ws", "pm1") }), /変更が無い/);
  assert.deepEqual(calls, []);
  assert.deepEqual((await savedOf()).map((s) => s.name), ["pm1", "pm2"]);
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("update: move の rename が失敗（移動先が空でないなど）したら記録・名前・remotes を元に戻し、元の名前で起動し直す", async () => {
  const renamed: [string, string][] = [];
  const { mgr, calls } = setup({ renameRemoteSession: (o, n) => void renamed.push([o, n]) });
  const created = await mgr.create({ name: "pm1" });
  const target = join(dir, "busy");
  await mkdir(target, { recursive: true });
  await writeFile(join(target, "x"), "x"); // 空でない dir への rename は失敗する
  calls.length = 0;
  await assert.rejects(mgr.update({ name: "pm1", newName: "pm2", path: target, move: true }), /元に戻した/);
  assert.deepEqual(calls, ["remove:pm1", "add:pm1:auto:wrapper", "start:pm1:resume"]);
  assert.deepEqual(renamed, []);
  assert.deepEqual((await savedOf()).map((s) => [s.name, s.path]), [["pm1", created.path]]);
  assert.ok((await stat(created.path)).isDirectory());
  assert.deepEqual(mgr.list().map((s) => s.name), ["cfg", "pm1"]);
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("update: 起動(start)が失敗したら、フォルダの移動・remotes の付け替え・記録を戻して元の名前で起動し直す", async () => {
  const renamed: [string, string][] = [];
  const { mgr, calls, failStart } = setup({ renameRemoteSession: (o, n) => void renamed.push([o, n]) });
  const created = await mgr.create({ name: "pm1" });
  await writeFile(join(created.path, "keep.txt"), "x");
  failStart.add("pm2");
  calls.length = 0;
  const np = join(dir, "moved");
  await assert.rejects(mgr.update({ name: "pm1", newName: "pm2", path: np, move: true }), /元に戻した.*start 失敗: pm2/);
  assert.deepEqual(calls, ["remove:pm1", "add:pm2:auto:wrapper", "remove:pm2", "add:pm1:auto:wrapper", "start:pm1:resume"]);
  assert.deepEqual(renamed, [["pm1", "pm2"], ["pm2", "pm1"]]);
  assert.equal(await readFile(join(created.path, "keep.txt"), "utf8"), "x");
  await assert.rejects(stat(np));
  assert.deepEqual((await savedOf()).map((s) => [s.name, s.path]), [["pm1", created.path]]);
  assert.deepEqual(mgr.list().map((s) => s.name), ["cfg", "pm1"]);
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("update: remotes の付け替えが失敗したら全部戻し、updated の event は出さない", async () => {
  const { mgr, seen } = setup({ renameRemoteSession: () => { throw new Error("remotes 壊れ"); } });
  await mgr.create({ name: "pm1" });
  seen.length = 0;
  await assert.rejects(mgr.update({ name: "pm1", newName: "pm2" }), /remotes 壊れ/);
  assert.deepEqual((await savedOf()).map((s) => s.name), ["pm1"]);
  assert.deepEqual(seen, []);
  assert.deepEqual(mgr.list().map((s) => s.name), ["cfg", "pm1"]);
});

test("update: 復元(restore)は更新後の名前・path で行われる", async () => {
  // 新しい path を作るだけの変更は、リポジトリの定義の無い記録でだけ通る（#224）
  await seedLegacy("pm1");
  const a = setup();
  const np = join(dir, "np");
  await a.mgr.update({ name: "pm1", newName: "pm2", path: np });
  const b = setup();
  await b.mgr.restore();
  assert.deepEqual(b.mgr.list().map((s) => [s.name, s.path]), [["cfg", join(dir, "cfgproj")], ["pm2", np]]);
});

test("create / update(newName): remote 記録と衝突する名前は理由付きで拒否し、何も止めない。衝突判定は remotes の判定に従う", async () => {
  const seen: [string, string][] = [];
  const olds: (string | undefined)[] = [];
  const conflicts = new Map<string, string>([["create:old", "cap_id を別の session が持っている"], ["rename:held", "remote 記録が残っている"]]);
  const { mgr, calls } = setup({ remoteNameConflict: (n, m, old) => { seen.push([n, m]); olds.push(old); return conflicts.get(`${m}:${n}`) ?? null; } });
  await assert.rejects(mgr.create({ name: "old" }), /cap_id を別の session が持っている/);
  assert.deepEqual(mgr.list().map((s) => s.name), ["cfg"]);
  await mgr.create({ name: "held" }); // create は rename 用の衝突では拒否されない（同名の作り直しは旧 cap を引き継ぐ）
  await mgr.create({ name: "pm1" });
  calls.length = 0;
  await assert.rejects(mgr.update({ name: "pm1", newName: "held" }), /name が既に使われている/); // 既存 session 名が先
  await mgr.delete("held");
  calls.length = 0;
  await assert.rejects(mgr.update({ name: "pm1", newName: "held" }), /remote 記録が残っている/);
  assert.deepEqual(calls, []);
  assert.deepEqual((await savedOf()).map((s) => s.name), ["pm1"]);
  await mgr.update({ name: "pm1", path: join(dir, "p-only"), move: true }); // path だけの変更では名前の衝突は見ない（リポジトリを持つ session の path は move でだけ変えられる。#224）
  assert.ok(seen.some(([n, m]) => n === "held" && m === "rename"));
  assert.ok(!seen.some(([n, m]) => n === "pm1" && m === "rename"));
  assert.deepEqual(olds.slice(-1), ["pm1"]); // rename の判定には改名元の名前を渡す（create は渡さない）
  assert.equal(olds[0], undefined);
});

test("update: remotes の付け替えが付け替えた後に例外（persist 失敗など）でも、戻す付け替えを呼んで元に戻す", async () => {
  const renamed: [string, string][] = [];
  const { mgr } = setup({ renameRemoteSession: (o, n) => { renamed.push([o, n]); if (o === "pm1") throw new Error("persist 失敗"); } });
  await mgr.create({ name: "pm1" });
  await assert.rejects(mgr.update({ name: "pm1", newName: "pm2" }), /persist 失敗/);
  assert.deepEqual(renamed, [["pm1", "pm2"], ["pm2", "pm1"]]);
  assert.deepEqual((await savedOf()).map((s) => s.name), ["pm1"]);
  assert.deepEqual(mgr.list().map((s) => s.name), ["cfg", "pm1"]);
});

test("update: move: true で今のフォルダの配下へは移動できない。検証で拒否し、何も止めず、dir も作らない（move なしの配下 path は許す）", async () => {
  // move なしの path の変更まで確かめるので、リポジトリの定義の無い記録で行う（#224。リポジトリを持つ session の動きは project-repo-session.test.ts）
  await seedLegacy("pm1");
  const { mgr, calls } = setup();
  await mgr.restore();
  const created = mgr.list().find((s) => s.name === "pm1")!;
  calls.length = 0;
  const inside = join(created.path, "sub", "deeper");
  await assert.rejects(mgr.update({ name: "pm1", path: inside, move: true }), /配下へは移動できない/);
  await assert.rejects(mgr.update({ name: "pm1", newName: "pm2", path: join(created.path, "sub"), move: true }), /配下へは移動できない/);
  assert.deepEqual(calls, []);
  await assert.rejects(stat(join(created.path, "sub")));
  assert.deepEqual((await savedOf()).map((s) => [s.name, s.path]), [["pm1", created.path]]);
  // 名前が前置一致するだけの兄弟 dir は配下ではない
  const sibling = created.path + "-x";
  assert.equal((await mgr.update({ name: "pm1", path: sibling, move: true })).path, sibling);
  // move なしなら配下でも新しい path を作るだけなので許す
  const r = await mgr.update({ name: "pm1", path: join(sibling, "child") });
  assert.equal(r.path, join(sibling, "child"));
});

test("list: activity / activityAt は取得元の値、無ければ unknown / null。取得元には startedAt と running が渡る", async () => {
  const fs2 = fakeSupervisor([project("cfg", "/tmp/cfg")]);
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const asked: [string, string | null, boolean][] = [];
  const mgr = createSessionManager({
    config, supervisor: fs2.sup, store, log: () => {}, waitMs: 0,
    activity: (n, startedAt, running) => (asked.push([n, startedAt, running]), n === "pm1" ? { activity: "needs-input", activityAt: "2026-11-09T00:00:00.000Z", background: { subagents: 0, tasks: 0 } } : { activity: "unknown", activityAt: null, background: { subagents: 0, tasks: 0 } }),
  });
  await mgr.create({ name: "pm1" });
  const by = Object.fromEntries(mgr.list().map((s) => [s.name, [s.activity, s.activityAt]]));
  assert.deepEqual(by, { cfg: ["unknown", null], pm1: ["needs-input", "2026-11-09T00:00:00.000Z"] });
  assert.ok(asked.some(([n, , running]) => n === "pm1" && running), "connected は running");
  assert.ok(asked.some(([n, , running]) => n === "cfg" && !running), "stopped は running でない");
  const plain = setup();
  const r = await plain.mgr.create({ name: "x" });
  assert.equal(r.activity, "unknown");
  assert.equal(r.activityAt, null);
});

test("list: remote は取得元の値、無ければ { running: 0, waitingReply: 0 }", async () => {
  const fs2 = fakeSupervisor([project("cfg", "/tmp/cfg")]);
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const mgr = createSessionManager({
    config, supervisor: fs2.sup, store, log: () => {}, waitMs: 0,
    remote: (n) => (n === "pm1" ? { running: 2, waitingReply: 1 } : { running: 0, waitingReply: 0 }),
  });
  await mgr.create({ name: "pm1" });
  const by = Object.fromEntries(mgr.list().map((s) => [s.name, s.remote]));
  assert.deepEqual(by, { cfg: { running: 0, waitingReply: 0 }, pm1: { running: 2, waitingReply: 1 } });
  const plain = setup();
  assert.deepEqual((await plain.mgr.create({ name: "x" })).remote, { running: 0, waitingReply: 0 });
});

test("list: 認証状態（auth / loginUrl / loginError）を supervisor の値のまま返す", async () => {
  const { mgr, map } = setup();
  await mgr.create({ name: "pm1" });
  const before = mgr.list().find((s) => s.name === "pm1")!;
  assert.deepEqual([before.auth, before.loginUrl, before.loginError], ["ok", null, null]);
  const st = map.get("pm1")!;
  st.auth = "login_required";
  st.loginUrl = "https://claude.com/cai/oauth/authorize?x";
  st.loginError = "Invalid code";
  const after = mgr.list().find((s) => s.name === "pm1")!;
  assert.deepEqual([after.auth, after.loginUrl, after.loginError], ["login_required", "https://claude.com/cai/oauth/authorize?x", "Invalid code"]);
});

test("servers: session の servers だけで決まる（共通設定には無い）。未設定は undefined（全部）。空配列は「使わない」で保存され、null で戻る。旧形式（servers 無し）の settings は壊れない", async () => {
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ name: "old", path: join(dir, "old"), permissionMode: "auto", settings: { instructions: "旧形式" } }]));
  const { mgr } = setup();
  await mgr.restore();
  assert.equal(mgr.serversOf("old"), undefined, "旧形式（servers なし）は全部");
  assert.deepEqual(mgr.getSettings("old").settings, { instructions: "旧形式" });
  await mgr.create({ name: "a" });
  await mgr.create({ name: "b", settings: { servers: ["lenovo", "srv-bbbbbbbbbb", "lenovo"] } });
  assert.equal(mgr.serversOf("a"), undefined);
  assert.deepEqual(mgr.serversOf("b"), ["lenovo", "srv-bbbbbbbbbb"], "重複は除く");
  await mgr.updateSettings("a", { servers: [] });
  assert.deepEqual(mgr.serversOf("a"), [], "空配列 = どの server も使わない");
  assert.deepEqual(mgr.getSettings("a").settings, { servers: [] });
  await mgr.updateSettings("a", { servers: null });
  assert.equal(mgr.serversOf("a"), undefined, "null で session の指定を消すと全部に戻る");
  assert.equal(mgr.serversOf("nope"), undefined);
  const saved = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.deepEqual(saved.find((x) => x.name === "b")!.settings, { servers: ["lenovo", "srv-bbbbbbbbbb"] });
});

test("center 共通の設定は servers を受け付けない: null 以外は error で保存されず、session の servers に影響しない。null は無害。保存済みの servers は読み捨てる", async () => {
  await writeFile(join(dir, "center-settings.json"), JSON.stringify({ instructions: "共通", servers: ["old-host"] }));
  const { mgr } = setup();
  await mgr.restore();
  assert.deepEqual(mgr.getCenterSettings(), { settings: { instructions: "共通" } }, "残っている servers は読み捨てる");
  await mgr.create({ name: "a" });
  await mgr.create({ name: "b", settings: { servers: ["lenovo"] } });
  assert.equal(mgr.serversOf("a"), undefined, "共通の servers は session に効かない");
  assert.deepEqual(mgr.serversOf("b"), ["lenovo"]);
  await assert.rejects(mgr.updateCenterSettings({ servers: ["mac200"] } as never), /session の設定/);
  await assert.rejects(mgr.updateCenterSettings({ instructions: "x", servers: [] } as never), /session の設定/);
  assert.deepEqual(mgr.getCenterSettings(), { settings: { instructions: "共通" } }, "error の時は他の項目も保存しない");
  assert.equal(mgr.serversOf("a"), undefined);
  assert.deepEqual(await mgr.updateCenterSettings({ servers: null } as never), { settings: { instructions: "共通" } }, "null は無害");
  assert.deepEqual(JSON.parse(await readFile(join(dir, "center-settings.json"), "utf8")), { instructions: "共通" }, "保存し直すと servers は消える");
});

const MEM_A = { type: "http", url: "https://own.example/mcp", headers: { Authorization: "Bearer OWN-SECRET" } };
const MEM_C = { type: "http", url: "http://mem.local:3000/mcp", headers: { Authorization: "Bearer COMMON-SECRET", "X-Agent-Id": "shared" } };

test("memory: 設定の更新（create / updateSettings / updateCenterSettings）は memory を普通の MCP の設定の形で保存する（旧形式は読み替える）。session の値があれば共通は使わない。null で消す。不正な形は断り何も変えない", async () => {
  const { mgr } = setup();
  await mgr.restore();
  await mgr.create({ name: "a", settings: { memory: MEM_A } as never });
  await mgr.create({ name: "b" });
  await mgr.updateCenterSettings({ memory: { url: "http://mem.local:3000/mcp", token: "COMMON-SECRET", agentId: "shared" } } as never);
  assert.deepEqual(mgr.memoryOf("a"), MEM_A);
  assert.deepEqual(mgr.memoryOf("b"), MEM_C, "旧形式は普通の MCP の設定の形に読み替えて保存");
  assert.deepEqual(mgr.getSettings("a").settings, { memory: MEM_A });
  assert.deepEqual(mgr.getCenterSettings().settings, { memory: MEM_C });
  assert.deepEqual((await readJson("sessions.json"))[0].settings.memory, MEM_A, "Bearer の値もそのまま保存");
  assert.deepEqual((await readJson("center-settings.json")).memory, MEM_C);
  // stdio の外部記憶も書ける
  const stdio = { command: "npx", args: ["-y", "memory-mcp"], env: { MEM_KEY: "K" } };
  await mgr.updateSettings("b", { memory: stdio } as never);
  assert.deepEqual(mgr.memoryOf("b"), stdio);
  await mgr.updateSettings("b", { memory: null } as never);
  assert.deepEqual(mgr.memoryOf("b"), MEM_C, "session の値を消すと共通に戻る");
  // 不正な形は断る（値は出さない）。他の項目も変えない
  for (const bad of [{ type: "http", headers: { Authorization: "Bearer BAD-SECRET" } }, { args: ["BAD-SECRET"] }, { type: "http", url: "u", headers: { A: 1 } }]) {
    await assert.rejects(mgr.updateSettings("a", { instructions: "x", memory: bad } as never), (e: Error) => /設定が不正: memory:/.test(e.message) && !e.message.includes("BAD-SECRET"));
    await assert.rejects(mgr.updateCenterSettings({ instructions: "x", memory: bad } as never), (e: Error) => /設定が不正: memory:/.test(e.message) && !e.message.includes("BAD-SECRET"));
  }
  assert.deepEqual(mgr.getSettings("a").settings, { memory: MEM_A });
  assert.deepEqual(mgr.getCenterSettings().settings, { memory: MEM_C });
  // 旧設定の項目は誰からも受けない
  for (const k of ["mcp", "mcpConnections", "mcpSecrets", "coordinator"]) {
    await assert.rejects(mgr.updateSettings("a", { [k]: null } as never), /旧設定の項目/, `update ${k}`);
    await assert.rejects(mgr.updateCenterSettings({ [k]: null } as never), /旧設定の項目/, `center ${k}`);
    await assert.rejects(mgr.create({ name: "c", settings: { [k]: null } as never }), /旧設定の項目/, `create ${k}`);
  }
  assert.equal(mgr.list().some((x) => x.name === "c"), false);
});

test("memory: 設定 file の書き換え（CLI・運用者の直接の編集）は次の memoryOf から効く（center を再起動しない）。改名で付け替わり、削除で消える", async () => {
  const { createMcpSource } = await import("../src/mcp-source.js");
  const source = createMcpSource(join(dir, "center-settings.json"), join(dir, "sessions.json"));
  const { mgr } = setup({ mcpSource: source });
  await mgr.restore();
  await mgr.create({ name: "a" });
  assert.equal(mgr.memoryOf("a"), undefined);
  // create の後ろで会話の id の保存（非同期）が走る。それが済む前に直書きすると、その保存に上書きされる（競合）ので、済むまで待つ
  for (let i = 0; i < 200 && !(await readJson("sessions.json"))[0]?.conversationId; i++) await new Promise((r) => setTimeout(r, 10));
  // CLI 相当: sessions.json の settings.memory を書く
  const list = await readJson("sessions.json");
  list[0].settings = { memory: { type: "http", url: "http://one/mcp" } };
  await writeFile(join(dir, "sessions.json"), JSON.stringify(list));
  assert.deepEqual(mgr.memoryOf("a"), { type: "http", url: "http://one/mcp" });
  list[0].settings = { memory: { url: "http://two/mcp", token: "T" } }; // 旧形式でも読める
  await writeFile(join(dir, "sessions.json"), JSON.stringify(list));
  assert.deepEqual(mgr.memoryOf("a"), { type: "http", url: "http://two/mcp", headers: { Authorization: "Bearer T" } });
  await writeFile(join(dir, "center-settings.json"), JSON.stringify({ memory: MEM_C }));
  assert.deepEqual(mgr.memoryOf("zz"), MEM_C, "session の値が無ければ共通");
  // center の保存（他項目の更新）は file の memory を巻き戻さない（旧形式は保存の時に普通の MCP の設定の形になる）
  await mgr.updateSettings("a", { instructions: "i" });
  assert.deepEqual((await readJson("sessions.json"))[0].settings, { memory: { type: "http", url: "http://two/mcp", headers: { Authorization: "Bearer T" } }, instructions: "i" });
  await mgr.update({ name: "a", newName: "a2" });
  assert.equal((await readJson("sessions.json")).find((r: { name: string }) => r.name === "a"), undefined);
  assert.deepEqual(mgr.memoryOf("a2"), { type: "http", url: "http://two/mcp", headers: { Authorization: "Bearer T" } }, "改名で付け替わる");
  assert.deepEqual(mgr.memoryOf("a"), MEM_C, "旧い名前は共通だけ");
  await mgr.delete("a2");
  assert.deepEqual(await readJson("sessions.json"), []);
});

test("memory 移行: memory-settings.json と旧形式の settings.memory は restore で普通の設定の memory（普通の MCP の設定の形）へ移し、file は .migrated に退ける。設定にある物が勝つ。log に値は出ない。冪等", async () => {
  const logs: string[] = [];
  await writeFile(join(dir, "center-settings.json"), JSON.stringify({ instructions: "ic" }));
  await mkdir(join(dir, "pa"), { recursive: true });
  await mkdir(join(dir, "pb"), { recursive: true });
  await mkdir(join(dir, "pc"), { recursive: true });
  await writeFile(
    join(dir, "sessions.json"),
    JSON.stringify([
      { name: "a", path: join(dir, "pa"), permissionMode: "auto", settings: { instructions: "ia" }, createdAt: "2026-01-01T00:00:00Z" },
      // 旧形式の settings.memory（0.1.5x 以前）
      { name: "b", path: join(dir, "pb"), permissionMode: "auto", settings: { memory: { url: "http://old-b/mcp", token: "OLD-B-SECRET", agentId: "bb" } }, createdAt: "2026-01-01T00:00:00Z" },
      // 既に普通の設定にある物が勝つ
      { name: "c", path: join(dir, "pc"), permissionMode: "auto", settings: { memory: MEM_A }, createdAt: "2026-01-01T00:00:00Z" },
    ]),
  );
  const memoryFile = createMemoryFile(dir);
  memoryFile.write({ common: { url: "http://old-common/mcp", token: "OLD-COMMON-SECRET", agentId: "shared" }, sessions: { a: { url: "http://old-a/mcp", token: "OLD-A-SECRET" }, c: { url: "http://lose/mcp" } } });
  const { mgr } = setup({ memoryFile, log: (m: string) => void logs.push(m) });
  await mgr.restore();
  const common = { type: "http", url: "http://old-common/mcp", headers: { Authorization: "Bearer OLD-COMMON-SECRET", "X-Agent-Id": "shared" } };
  assert.deepEqual(mgr.getCenterSettings().settings, { instructions: "ic", memory: common });
  assert.deepEqual(mgr.getSettings("a").settings, { instructions: "ia", memory: { type: "http", url: "http://old-a/mcp", headers: { Authorization: "Bearer OLD-A-SECRET" } } });
  assert.deepEqual(mgr.getSettings("b").settings, { memory: { type: "http", url: "http://old-b/mcp", headers: { Authorization: "Bearer OLD-B-SECRET", "X-Agent-Id": "bb" } } });
  assert.deepEqual(mgr.getSettings("c").settings, { memory: MEM_A }, "設定にある物が勝つ");
  const s = await readJson("sessions.json");
  assert.deepEqual(s[0].settings.memory, { type: "http", url: "http://old-a/mcp", headers: { Authorization: "Bearer OLD-A-SECRET" } }, "disk にも移る");
  assert.deepEqual(s[1].settings.memory.type, "http");
  assert.deepEqual((await readJson("center-settings.json")).memory, common);
  assert.ok(!existsSync(memoryFile.path) && existsSync(`${memoryFile.path}.migrated`), "file は .migrated に退ける");
  for (const l of logs) assert.ok(!/SECRET|old-a|old-common/.test(l), l);
  assert.deepEqual(mgr.memoryOf("a"), { type: "http", url: "http://old-a/mcp", headers: { Authorization: "Bearer OLD-A-SECRET" } });
  assert.deepEqual(mgr.memoryOf("zz"), common);
  // 2 回目の起動: 何も変わらない
  const before = { s: await readFile(join(dir, "sessions.json"), "utf8"), c: await readFile(join(dir, "center-settings.json"), "utf8") };
  const { mgr: mgr2 } = setup({ memoryFile: createMemoryFile(dir), log: () => {} });
  await mgr2.restore();
  assert.equal(await readFile(join(dir, "sessions.json"), "utf8"), before.s);
  assert.equal(await readFile(join(dir, "center-settings.json"), "utf8"), before.c);
  assert.deepEqual(mgr2.memoryOf("a"), mgr.memoryOf("a"));
});

test("memory 移行: config の projects 由来の session の値は center 共通の設定の projectMemory へ移して使い続ける（共通に置き換わらない）。移す先の無い session があれば file を退けず、その値も使い続ける", async () => {
  const logs: string[] = [];
  await writeFile(join(dir, "center-settings.json"), JSON.stringify({ instructions: "ic" }));
  const memoryFile = createMemoryFile(dir);
  memoryFile.write({ common: { url: "http://old-common/mcp", token: "OLD-COMMON-SECRET" }, sessions: { cfg: { url: "http://old-cfg/mcp", token: "OLD-CFG-SECRET", agentId: "cfg_agent" }, gone: { url: "http://gone/mcp", agentId: "g1" } } });
  const { mgr } = setup({ memoryFile, log: (m: string) => void logs.push(m) });
  await mgr.restore();
  const cfgMem = { type: "http", url: "http://old-cfg/mcp", headers: { Authorization: "Bearer OLD-CFG-SECRET", "X-Agent-Id": "cfg_agent" } };
  assert.deepEqual((await readJson("center-settings.json")).projectMemory, { cfg: cfgMem }, "config の projects 由来の session の値は projectMemory へ");
  assert.deepEqual(mgr.memoryOf("cfg"), cfgMem, "共通ではなく自分の値を使う");
  assert.deepEqual(mgr.memoryOf("gone"), { type: "http", url: "http://gone/mcp", headers: { "X-Agent-Id": "g1" } }, "移す先の無い session の値も失わない");
  assert.ok(existsSync(memoryFile.path) && !existsSync(`${memoryFile.path}.migrated`), "移せない物があれば file を退けない");
  assert.deepEqual(JSON.parse(await readFile(memoryFile.path, "utf8")), { sessions: { gone: { url: "http://gone/mcp", agentId: "g1" } } }, "file には移せなかった分だけを残す");
  assert.ok(logs.some((l) => /移す先が無い/.test(l) && /gone/.test(l)), "名前を log に出す");
  for (const l of logs) assert.ok(!/SECRET|old-cfg/.test(l), l);
  // 設定の画面（起動元）からの共通の更新は projectMemory を書けず、読みからも消さない
  await assert.rejects(mgr.updateCenterSettings({ projectMemory: {} } as never), /projectMemory/);
  await mgr.updateCenterSettings({ instructions: "ic2" });
  assert.deepEqual((await readJson("center-settings.json")).projectMemory, { cfg: cfgMem }, "他の項目の保存で消えない");
  // 2 回目の起動: projectMemory は二重に足さず、file は残ったまま同じ値を使う
  const { mgr: mgr2 } = setup({ memoryFile: createMemoryFile(dir), log: () => {} });
  await mgr2.restore();
  assert.deepEqual((await readJson("center-settings.json")).projectMemory, { cfg: cfgMem });
  assert.deepEqual(mgr2.memoryOf("gone"), mgr.memoryOf("gone"));
});

test("memory 移行: 移す先の無い session があっても、移せた分（共通・session・config の projects）を画面から消せば、その起動でも次の起動でも戻らない", async () => {
  await mkdir(join(dir, "pa"), { recursive: true });
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ name: "a", path: join(dir, "pa"), permissionMode: "auto", createdAt: "2026-01-01T00:00:00Z" }]));
  const memoryFile = createMemoryFile(dir);
  memoryFile.write({ common: { url: "http://old-common/mcp", token: "C" }, sessions: { a: { url: "http://old-a/mcp" }, cfg: { url: "http://old-cfg/mcp" }, gone: { url: "http://gone/mcp" } } });
  const { mgr } = setup({ memoryFile, log: () => {} });
  await mgr.restore();
  assert.equal(mgr.memoryOf("a")?.url, "http://old-a/mcp");
  // 画面（起動元）から共通と session の外部記憶を消す
  await mgr.updateCenterSettings({ memory: null });
  await mgr.updateSettings("a", { memory: null });
  assert.equal(mgr.memoryOf("a"), undefined, "その起動の間も古い値を返さない");
  assert.equal(mgr.memoryOf("zz"), undefined, "共通も戻らない");
  assert.equal(mgr.memoryOf("cfg")?.url, "http://old-cfg/mcp");
  assert.equal(mgr.memoryOf("gone")?.url, "http://gone/mcp");
  // 次の起動
  const { mgr: mgr2 } = setup({ memoryFile: createMemoryFile(dir), log: () => {} });
  await mgr2.restore();
  assert.equal(mgr2.memoryOf("a"), undefined, "次の起動で file から移し直さない");
  assert.equal(mgr2.memoryOf("zz"), undefined);
  assert.equal((await readJson("center-settings.json")).memory, undefined);
  assert.equal((await readJson("sessions.json"))[0].settings?.memory, undefined);
  assert.equal(mgr2.memoryOf("gone")?.url, "http://gone/mcp", "移せなかった分は残る");
});

test("memory 移行: 全部移せる時、config の projects 由来の session は projectMemory の自分の値を使う（共通の値ではない）。file は .migrated", async () => {
  const memoryFile = createMemoryFile(dir);
  memoryFile.write({ common: { url: "http://old-common/mcp" }, sessions: { cfg: { url: "http://old-cfg/mcp", token: "CFG" } } });
  const { mgr } = setup({ memoryFile, log: () => {} });
  await mgr.restore();
  assert.ok(!existsSync(memoryFile.path) && existsSync(`${memoryFile.path}.migrated`));
  assert.deepEqual(mgr.memoryOf("cfg"), { type: "http", url: "http://old-cfg/mcp", headers: { Authorization: "Bearer CFG" } });
  assert.deepEqual(mgr.memoryOf("other"), { type: "http", url: "http://old-common/mcp" });
  // 次の起動（file は退けた。設定 file の projectMemory だけから）
  const { mgr: mgr2 } = setup({ memoryFile: createMemoryFile(dir), log: () => {} });
  await mgr2.restore();
  assert.deepEqual(mgr2.memoryOf("cfg"), mgr.memoryOf("cfg"));
});

test("memory 移行の失敗: 設定へ保存できなければ memory-settings.json を残し、この起動は file の値も使う。失敗を log に残し、値は出さない。書ける次の起動で移る", async () => {
  const logs: string[] = [];
  await mkdir(join(dir, "pa"), { recursive: true });
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ name: "a", path: join(dir, "pa"), permissionMode: "auto", settings: { instructions: "ia" }, createdAt: "2026-01-01T00:00:00Z" }]));
  const memoryFile = createMemoryFile(dir);
  memoryFile.write({ common: { url: "http://old-common/mcp", token: "OLD-COMMON-SECRET" }, sessions: { a: { url: "http://old-a/mcp", token: "OLD-A-SECRET" } } });
  const failing = <T extends { save: (...a: never[]) => Promise<void> }>(st: T): T => ({ ...st, save: async () => { throw new Error("EACCES: permission denied"); } });
  const store = failing(createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {}));
  const centerStore = failing(createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), () => {}));
  const { mgr } = setup({ memoryFile, store, centerStore, log: (m: string) => void logs.push(m) });
  await mgr.restore();
  assert.ok(existsSync(memoryFile.path), "file は残す");
  assert.ok(logs.some((l) => /移行失敗/.test(l)), "失敗を log に残す");
  for (const l of logs) assert.ok(!/SECRET/.test(l), l);
  assert.deepEqual(mgr.memoryOf("a"), { type: "http", url: "http://old-a/mcp", headers: { Authorization: "Bearer OLD-A-SECRET" } });
  assert.deepEqual(mgr.memoryOf("other"), { type: "http", url: "http://old-common/mcp", headers: { Authorization: "Bearer OLD-COMMON-SECRET" } }, "この起動は file の値も使う");
  // 書ける次の起動で移る
  const { mgr: mgr2 } = setup({ memoryFile: createMemoryFile(dir), log: () => {} });
  await mgr2.restore();
  assert.ok(!existsSync(memoryFile.path) && existsSync(`${memoryFile.path}.migrated`));
  assert.deepEqual((await readJson("sessions.json"))[0].settings, { instructions: "ia", memory: { type: "http", url: "http://old-a/mcp", headers: { Authorization: "Bearer OLD-A-SECRET" } } });
  assert.deepEqual((await readJson("center-settings.json")).memory, { type: "http", url: "http://old-common/mcp", headers: { Authorization: "Bearer OLD-COMMON-SECRET" } });
});

const COORD = { type: "http", url: "http://127.0.0.1:7911/mcp", headers: { Authorization: "Bearer COORD-KEY-0123456789" } };
const LEGACY_COORD = { transport: "builtin", builtin: "coordinator" };
const legacyMcp = { coordinatorEntry: () => ({ ...COORD, headers: { ...COORD.headers } }), env: () => ({ BANTOU_MCP_KEY_T: "ENV-KEY-VALUE" }) as Record<string, string | undefined> };
const isAssigned = async (mgr: { mcpConnections: () => { data: any } }, session: string): Promise<boolean> => {
  const { buildSessionMcp } = await import("../src/mcp-session.js");
  const { createSecretsStore } = await import("../src/mcp-secrets.js");
  return buildSessionMcp(mgr.mcpConnections().data, createSecretsStore(dir), session, { port: 7911 }).coordinator;
};
const rec = (name: string, settings?: unknown) => ({ name, path: join(dir, `p-${name}`), permissionMode: "auto", ...(settings ? { settings } : {}), createdAt: "2026-01-01T00:00:00Z" });
const readJson = async (f: string): Promise<any> => JSON.parse(await readFile(join(dir, f), "utf8"));

test("coordinator 移行: 旧 center-settings.json の coordinator を、その session の設定の mcpServers（bantou-coordinator）へ移し、旧設定から消す。他の項目は残す。冪等", async () => {
  await writeFile(join(dir, "center-settings.json"), JSON.stringify({ instructions: "共通", coordinator: { session: "main" } }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("main", { instructions: "m" }), rec("other")]));
  const { mgr } = setup({ legacyMcp });
  await mgr.restore();
  const c = await readJson("center-settings.json");
  assert.ok(!("coordinator" in c));
  assert.equal(c.instructions, "共通");
  const s = await readJson("sessions.json");
  assert.deepEqual(s[0].settings, { instructions: "m", mcpServers: { "bantou-coordinator": COORD } });
  assert.equal(s[1].settings, undefined, "他の session には付かない");
  const { data } = mgr.mcpConnections();
  assert.deepEqual(data.sessions.main, { "bantou-coordinator": COORD });
  assert.deepEqual(data.common, {});
  // 2 回目の起動: 旧設定が無いので何も変わらない
  // 会話の id の保存は restore の戻りを待たせない。全部の記録に id が入り、保存が終わるのを待ってから比べる元を読む（待たないと、比べる間に id が増える回がある）
  for (let i = 0; i < 200 && !(await readJson("sessions.json")).every((r: { conversationId?: string }) => r.conversationId); i++) await new Promise((r) => setTimeout(r, 10));
  await mgr.flushPersists!(2000);
  const before = await readFile(join(dir, "sessions.json"), "utf8");
  const { mgr: mgr2 } = setup({ legacyMcp });
  await mgr2.restore();
  assert.equal(await readFile(join(dir, "sessions.json"), "utf8"), before);
  assert.deepEqual(mgr2.mcpConnections().data.sessions.main, { "bantou-coordinator": COORD });
});

test("coordinator 移行: 運用者が外した（null）割り当ては戻さない。既にある接続の設定が勝つ", async () => {
  await writeFile(join(dir, "center-settings.json"), JSON.stringify({ coordinator: { session: "main" } }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("main", { mcpServers: { "bantou-coordinator": null } })]));
  const { mgr } = setup({ legacyMcp });
  await mgr.restore();
  assert.deepEqual(mgr.mcpConnections().data.sessions.main, { "bantou-coordinator": null });
  assert.ok(!("coordinator" in (await readJson("center-settings.json"))), "旧設定は消える");
});

test("coordinator 移行: 旧設定の session が無い・壊れた旧設定。移せない時は旧設定を残して log（error）に出し、壊れた値は捨てる", async () => {
  const logs: string[] = [];
  await writeFile(join(dir, "center-settings.json"), JSON.stringify({ coordinator: { session: "gone" }, instructions: "i" }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("main")]));
  const { mgr } = setup({ legacyMcp, log: (m: string) => void logs.push(m) });
  await mgr.restore();
  assert.deepEqual((await readJson("center-settings.json")).coordinator, { session: "gone" }, "移せなかった旧設定は残る");
  assert.ok(logs.some((l) => /移行失敗/.test(l) && /gone/.test(l)), "失敗を log に出す");
  assert.deepEqual(mgr.mcpConnections().data.sessions, {}, "統括の口は割り当て無し");
  // 他項目の更新の保存でも、旧設定は disk から消えない
  await mgr.updateCenterSettings({ instructions: "i2" });
  assert.deepEqual((await readJson("center-settings.json")).coordinator, { session: "gone" });
  // 壊れた値は捨てる
  await writeFile(join(dir, "center-settings.json"), JSON.stringify({ coordinator: { session: "bad name" }, instructions: "i" }));
  const { mgr: m3 } = setup({ legacyMcp });
  await m3.restore();
  assert.deepEqual(await readJson("center-settings.json"), { instructions: "i" });
});

test("旧設定の移行（起動時）: builtin は統括の MCP の server の 1 項目（type: http・url・headers）へ、auth.env は headers の値へ移る。独自の項目は残らない。移せない物は値を失わず log に名前と理由だけ出る。冪等", async () => {
  const logs: string[] = [];
  const legacyHttp = { transport: "http", url: "https://t.example/mcp", auth: { env: "BANTOU_MCP_KEY_T", header: "X-Api", format: "Key {secret}" }, identity: { header: "X-Who" } };
  const noKey = { transport: "http", url: "https://n.example/mcp", auth: { env: "BANTOU_MCP_KEY_MISSING" } };
  const withPrefix = { transport: "http", url: "https://p.example/mcp", auth: { env: "BANTOU_MCP_KEY_T" }, toolPrefix: "x" };
  await writeFile(join(dir, "center-settings.json"), JSON.stringify({ mcpServers: { "bantou-coordinator": LEGACY_COORD, nokey: noKey, pre: withPrefix } }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("main", { mcpServers: { "bantou-coordinator": LEGACY_COORD, tool1: legacyHttp } }), rec("other")]));
  const { mgr } = setup({ legacyMcp, log: (m: string) => void logs.push(m) });
  await mgr.restore();
  const c = await readJson("center-settings.json");
  assert.deepEqual(c.mcpServers["bantou-coordinator"], COORD);
  assert.deepEqual(c.mcpServers.nokey, noKey, "移せない物は値を失わず残る");
  assert.deepEqual(c.mcpServers.pre, withPrefix);
  const s = await readJson("sessions.json");
  assert.deepEqual(s[0].settings.mcpServers["bantou-coordinator"], COORD);
  assert.deepEqual(s[0].settings.mcpServers.tool1, { type: "http", url: "https://t.example/mcp", headers: { "X-Who": "main", "X-Api": "Key ENV-KEY-VALUE" } });
  assert.ok(!JSON.stringify(s).includes('"builtin"') && !JSON.stringify(c.mcpServers["bantou-coordinator"]).includes("builtin"));
  assert.ok(logs.some((l) => /移行失敗/.test(l) && /nokey/.test(l) && /BANTOU_MCP_KEY_MISSING/.test(l)));
  assert.ok(logs.some((l) => /移行失敗/.test(l) && /pre/.test(l)));
  assert.ok(!logs.join("\n").includes("ENV-KEY-VALUE"), "log に鍵の値を出さない");
  // 冪等
  // 会話の id の保存は restore の戻りを待たせない。全部の記録に id が入り、保存が終わるのを待ってから比べる元を読む（待たないと、比べる間に id が増える回がある）
  for (let i = 0; i < 200 && !(await readJson("sessions.json")).every((r: { conversationId?: string }) => r.conversationId); i++) await new Promise((r) => setTimeout(r, 10));
  await mgr.flushPersists!(2000);
  const before = await readFile(join(dir, "sessions.json"), "utf8");
  const { mgr: mgr2 } = setup({ legacyMcp });
  await mgr2.restore();
  assert.equal(await readFile(join(dir, "sessions.json"), "utf8"), before);
});

test("旧設定の移行（起動時）: 落とした項目（timeoutMs・exposeMemoryWrite・string 以外の header）は名前だけ log に出る（値は出さない）。BANTOU_MCP_KEY_ 接頭でない auth.env は center の環境変数を読まず移さない", async () => {
  const logs: string[] = [];
  const dropping = { transport: "http", url: "https://d.example/mcp", auth: { env: "BANTOU_MCP_KEY_T" }, timeoutMs: 12345, exposeMemoryWrite: true, headers: { "X-Num": 42, "X-Ok": "ok" } };
  const anyEnv = { transport: "http", url: "https://a.example/mcp", auth: { env: "HOME" } };
  const envLegacy = { ...legacyMcp, env: () => ({ BANTOU_MCP_KEY_T: "ENV-KEY-VALUE", HOME: "SECRET-HOME-VALUE" }) as Record<string, string | undefined> };
  await writeFile(join(dir, "center-settings.json"), JSON.stringify({ mcpServers: { drop: dropping, anyenv: anyEnv } }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("main")]));
  const { mgr } = setup({ legacyMcp: envLegacy, log: (m: string) => void logs.push(m) });
  await mgr.restore();
  const c = await readJson("center-settings.json");
  assert.deepEqual(c.mcpServers.drop, { type: "http", url: "https://d.example/mcp", headers: { "X-Ok": "ok", Authorization: "Bearer ENV-KEY-VALUE" } });
  const l = logs.find((m) => /drop/.test(m) && /timeoutMs/.test(m));
  assert.ok(l, "落とした項目を log に出す");
  for (const n of ["timeoutMs", "exposeMemoryWrite", "headers.X-Num"]) assert.ok(l.includes(n), n);
  assert.ok(!l.includes("12345") && !l.includes("42"), "値は出さない");
  assert.deepEqual(c.mcpServers.anyenv, anyEnv, "接頭の無い auth.env は移さず残る");
  assert.ok(logs.some((m) => /移行失敗/.test(m) && /anyenv/.test(m)));
  assert.ok(!logs.join("\n").includes("SECRET-HOME-VALUE") && !JSON.stringify(c).includes("SECRET-HOME-VALUE"), "他の環境変数の値は読まない");
});

test("mcp-connections.json 移行: common は center 共通の設定、session ごとはその session の設定へ移し、file は .migrated に退ける。設定にある物が勝つ。冪等", async () => {
  const logs: string[] = [];
  const fileData = {
    version: 1,
    common: { shared: { transport: "http", url: "https://shared.example/mcp" }, dup: { transport: "http", url: "https://old.example/mcp" } },
    sessions: { main: { extra: { transport: "http", url: "https://extra.example/mcp" }, shared: null } },
  };
  const legacyPath = join(dir, "mcp-connections.json");
  await writeFile(legacyPath, JSON.stringify(fileData));
  await writeFile(join(dir, "center-settings.json"), JSON.stringify({ mcpServers: { dup: { transport: "http", url: "https://new.example/mcp" } } }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("main"), rec("other")]));
  const legacyConnections = {
    load: () => (existsSync(legacyPath) ? { ...parseConnections(JSON.parse(readFileSync(legacyPath, "utf8"))), exists: true } : { data: parseConnections(undefined).data, exists: false }),
    retire: () => renameSync(legacyPath, `${legacyPath}.migrated`),
  };
  const { mgr } = setup({ legacyConnections, log: (m: string) => void logs.push(m) });
  await mgr.restore();
  const { data } = mgr.mcpConnections();
  assert.equal((data.common.shared as { url: string }).url, "https://shared.example/mcp");
  assert.equal((data.common.dup as { url: string }).url, "https://new.example/mcp", "設定にある物が勝つ");
  assert.deepEqual(Object.keys(data.sessions.main ?? {}).sort(), ["extra", "shared"]);
  assert.equal(data.sessions.main?.shared, null);
  assert.equal(data.sessions.other, undefined, "他の session には付かない");
  assert.ok(existsSync(`${legacyPath}.migrated`) && !existsSync(legacyPath), "file は退ける");
  assert.ok((await readJson("center-settings.json")).mcpServers.shared);
  assert.ok((await readJson("sessions.json"))[0].settings.mcpServers.extra);
  // 2 回目: file が無いので何も変わらない
  // 会話の id の保存は restore の戻りを待たせない。全部の記録に id が入り、保存が終わるのを待ってから比べる元を読む（待たないと、比べる間に id が増える回がある）
  for (let i = 0; i < 200 && !(await readJson("sessions.json")).every((r: { conversationId?: string }) => r.conversationId); i++) await new Promise((r) => setTimeout(r, 10));
  await mgr.flushPersists!(2000);
  const before = await readFile(join(dir, "sessions.json"), "utf8");
  const { mgr: m2 } = setup({ legacyConnections });
  await m2.restore();
  assert.equal(await readFile(join(dir, "sessions.json"), "utf8"), before);
  for (const l of logs) assert.ok(!/shared\.example|extra\.example/.test(l), `log に url を出さない: ${l}`);
});

test("mcp-connections.json 移行の失敗: 壊れた file・session が無い・保存できない時は file を残し、log（移行失敗）に出す（握りつぶさない）。設定には何も壊れた物を入れない", async () => {
  const logs: string[] = [];
  const legacyPath = join(dir, "mcp-connections.json");
  await writeFile(legacyPath, "{ broken");
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("main")]));
  const mk = () => ({
    load: () => ({ ...parseConnections((() => { try { return JSON.parse(readFileSync(legacyPath, "utf8")); } catch { return undefined; } })()), exists: existsSync(legacyPath), problem: "壊れている" }),
    retire: () => renameSync(legacyPath, `${legacyPath}.migrated`),
  });
  const { mgr } = setup({ legacyConnections: mk(), log: (m: string) => void logs.push(m) });
  await mgr.restore();
  assert.ok(existsSync(legacyPath));
  assert.ok(logs.some((l) => /移行失敗/.test(l)));
  // session が無い
  await writeFile(legacyPath, JSON.stringify({ version: 1, common: {}, sessions: { gone: { x: { transport: "http", url: "https://x.example/mcp" } } } }));
  const logs2: string[] = [];
  const ok = () => ({ load: () => ({ ...parseConnections(JSON.parse(readFileSync(legacyPath, "utf8"))), exists: true }), retire: () => renameSync(legacyPath, `${legacyPath}.migrated`) });
  const { mgr: m2 } = setup({ legacyConnections: ok(), log: (m: string) => void logs2.push(m) });
  await m2.restore();
  assert.ok(existsSync(legacyPath), "移せなかったので file は残る");
  assert.ok(logs2.some((l) => /移行失敗/.test(l) && /gone/.test(l)));
  // 退けられない
  await writeFile(legacyPath, JSON.stringify({ version: 1, common: { c: { transport: "http", url: "https://c.example/mcp" } }, sessions: {} }));
  const logs3: string[] = [];
  const { mgr: m3 } = setup({ legacyConnections: { ...ok(), retire: () => { throw new Error("EACCES"); } }, log: (m: string) => void logs3.push(m) });
  await m3.restore();
  assert.ok(logs3.some((l) => /移行失敗/.test(l) && /退けられない/.test(l)));
  assert.ok(m3.mcpConnections().data.common.c, "この起動では設定へ移っていて使える");
});

test("mcpServers: 設定の更新（session_create / session の設定 / center 共通の設定）で書ける（起動元の制限は tools の入口）。不正な形・旧設定の項目は断り何も変えない。他項目の更新で既存の mcpServers は消えない", async () => {
  await writeFile(join(dir, "center-settings.json"), JSON.stringify({ mcpServers: { shared: { transport: "http", url: "https://shared.example/mcp" } } }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("main", { mcpServers: { "bantou-coordinator": COORD } })]));
  const { mgr } = setup();
  await mgr.restore();
  for (const bad of [{ coordinator: { session: "main" } }, { mcpConnections: {} }, { mcp: null }, { mcpSecrets: {} }]) {
    await assert.rejects(mgr.updateSettings("main", bad as never), /旧設定の項目/);
    await assert.rejects(mgr.updateCenterSettings(bad as never), /旧設定の項目/);
    await assert.rejects(mgr.create({ name: "n1", settings: bad as never } as never), /旧設定の項目/);
  }
  for (const bad of [{ mcpServers: { x: { args: ["SECRET-ARG"] } } }, { mcpServers: { bantou: { command: "x" } } }, { mcpServers: { x: "SECRET-ARG" } }]) {
    await assert.rejects(mgr.updateSettings("main", bad as never), (e: Error) => /設定が不正: mcpServers\./.test(e.message) && !e.message.includes("SECRET-ARG"));
    await assert.rejects(mgr.updateCenterSettings(bad as never), (e: Error) => /設定が不正: mcpServers\./.test(e.message) && !e.message.includes("SECRET-ARG"));
    await assert.rejects(mgr.create({ name: "n1", settings: bad as never } as never), /設定が不正/);
  }
  await assert.rejects(mgr.updateCenterSettings({ mcpServers: { shared: null } } as never), /null は session の設定でだけ/);
  assert.equal(mgr.list().some((x) => x.name === "n1"), false);
  assert.deepEqual(mgr.mcpConnections().data.sessions.main, { "bantou-coordinator": COORD });
  // 他項目の更新で mcpServers は消えない
  await mgr.updateSettings("main", { instructions: "i" });
  await mgr.updateCenterSettings({ instructions: "c" });
  assert.ok((await readJson("sessions.json"))[0].settings.mcpServers["bantou-coordinator"]);
  assert.ok((await readJson("center-settings.json")).mcpServers.shared);
  assert.deepEqual(Object.keys(mgr.mcpConnections().data.common), ["shared"]);
  // 書ける（普通の MCP の設定）
  const h = { type: "http", url: "https://h.example/mcp", headers: { Authorization: "Bearer HV" } };
  await mgr.updateSettings("main", { mcpServers: { "bantou-coordinator": COORD, h } } as never);
  await mgr.create({ name: "n2", settings: { mcpServers: { s: { command: "npx", args: ["-y", "p"] } } } as never });
  assert.deepEqual((await readJson("sessions.json"))[0].settings.mcpServers, { "bantou-coordinator": COORD, h });
  assert.deepEqual(mgr.getSettings("n2").settings, { mcpServers: { s: { command: "npx", args: ["-y", "p"] } } });
  assert.deepEqual(mgr.mcpConnections().data.sessions.n2, { s: { command: "npx", args: ["-y", "p"] } });
});

test("coordinator: center 共通の設定の更新では旧設定の coordinator・mcpConnections を受けない（統括の口は mcpServers の bantou-coordinator で割り当てる）。設定は変わらない", async () => {
  const { mgr } = setup();
  await assert.rejects(mgr.updateCenterSettings({ coordinator: { session: "main" } } as never), /旧設定の項目/);
  await assert.rejects(mgr.updateCenterSettings({ mcpConnections: {} } as never), /旧設定の項目/);
  assert.deepEqual(mgr.getCenterSettings().settings, {});
});

test("mcpSource: 設定 file の mcpServers を呼び出しの度に読む（運用者の書き換えが再起動なしで効く）。読めない時は割り当て無し。center の保存は運用者の書き換えを巻き戻さない", async () => {
  const { createMcpSource } = await import("../src/mcp-source.js");
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("main", { instructions: "m" }), rec("other")]));
  const source = createMcpSource(join(dir, "center-settings.json"), join(dir, "sessions.json"));
  const { mgr } = setup({ mcpSource: source });
  await mgr.restore();
  assert.deepEqual(mgr.mcpConnections().data.sessions, {});
  // restore で起きた会話が id を返すと、center がそれを背景で保存する（非同期）。済む前に直書きすると、その保存に上書きされる（競合）ので、済むまで待つ
  for (let i = 0; i < 200 && !(await readJson("sessions.json")).every((r: any) => r.conversationId); i++) await new Promise((r) => setTimeout(r, 10));
  // 運用者が session の設定に割り当てを書く
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("main", { instructions: "m", mcpServers: { "bantou-coordinator": COORD } }), rec("other")]));
  assert.deepEqual(mgr.mcpConnections().data.sessions.main, { "bantou-coordinator": COORD });
  // center の保存（他項目の更新）が、運用者の書き換えを巻き戻さない
  await mgr.updateSettings("main", { instructions: "m2" });
  const s = await readJson("sessions.json");
  assert.deepEqual(s[0].settings, { instructions: "m2", mcpServers: { "bantou-coordinator": COORD } });
  // 共通の設定
  await writeFile(join(dir, "center-settings.json"), JSON.stringify({ mcpServers: { shared: { transport: "http", url: "https://shared.example/mcp" } } }));
  assert.deepEqual(Object.keys(mgr.mcpConnections().data.common), ["shared"]);
  await mgr.updateCenterSettings({ instructions: "c" });
  assert.ok((await readJson("center-settings.json")).mcpServers.shared, "共通の mcpServers も巻き戻さない");
  // 外す（運用者が消す）と次の判定から外れる
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("main", { instructions: "m2" }), rec("other")]));
  assert.deepEqual(mgr.mcpConnections().data.sessions, {});
  // 壊れた file は割り当て無し（fail closed）
  await writeFile(join(dir, "sessions.json"), "{ broken");
  assert.deepEqual(mgr.mcpConnections().data, { version: 1, common: {}, sessions: {} });
  assert.ok(mgr.mcpConnections().problems.length > 0);
});

test("改名（update）: session の mcpServers（bantou-coordinator の割り当て）は新しい名前に引き継がれ、割り当ては付いたまま。他の session には移らない", async () => {
  const { createMcpSource } = await import("../src/mcp-source.js");
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("a", { instructions: "ia", mcpServers: { "bantou-coordinator": COORD } }), rec("b")]));
  const source = createMcpSource(join(dir, "center-settings.json"), join(dir, "sessions.json"));
  const { mgr } = setup({ mcpSource: source });
  await mgr.restore();
  assert.equal(await isAssigned(mgr, "a"), true);
  await mgr.update({ name: "a", newName: "a2" });
  const s = await readJson("sessions.json");
  const a2 = s.find((r: { name: string }) => r.name === "a2");
  assert.deepEqual(a2.settings, { instructions: "ia", mcpServers: { "bantou-coordinator": COORD } }, "mcpServers が消えない");
  assert.equal(await isAssigned(mgr, "a2"), true);
  assert.equal(await isAssigned(mgr, "a"), false);
  assert.equal(await isAssigned(mgr, "b"), false);
  assert.equal(s.find((r: { name: string }) => r.name === "b").settings, undefined);
  // 改名の後にもう一度保存しても保たれる
  await mgr.updateSettings("a2", { instructions: "ia2" });
  assert.deepEqual((await readJson("sessions.json")).find((r: { name: string }) => r.name === "a2").settings.mcpServers, { "bantou-coordinator": COORD });
});

test("updateSettings: servers の範囲が変わった時だけ master-cap へ知らせる（新旧の範囲を載せる）。他の項目だけの更新・同じ範囲では知らせない。知らせに失敗しても更新は成功", async () => {
  const sent: { name: string; text: string }[] = [];
  const { mgr } = setup({ notifyServersChanged: async (name, text) => (sent.push({ name, text }), { ok: false, reason: "届かない" }) });
  await mgr.create({ name: "pm1" });
  await mgr.updateSettings("pm1", { instructions: "x" });
  assert.equal(sent.length, 0);
  assert.deepEqual((await mgr.updateSettings("pm1", { servers: ["host-a"] })).settings.servers, ["host-a"]);
  await mgr.updateSettings("pm1", { servers: ["host-a"] });
  await mgr.updateSettings("pm1", { servers: null });
  assert.equal(sent.length, 2);
  assert.equal(sent[0]!.name, "pm1");
  assert.match(sent[0]!.text, /指定なし（全部） → host-a/);
  assert.match(sent[1]!.text, /host-a → 指定なし（全部）/);
});

test("guardrailSchemas: updateCenterSettings で足す・変える・消すが center-settings.json に保存され、再起動（restore）後も読める。未知の項目・他の項目は変わらない", async () => {
  const first = setup();
  await first.mgr.restore();
  await first.mgr.updateCenterSettings({ instructions: "共通", future: 1 });
  assert.deepEqual(await first.mgr.updateCenterSettings({ guardrailSchemas: { a: { schema: "A" }, b: { schema: "B", templates: { "x/t.md": "T" } } } }), {
    settings: { instructions: "共通", future: 1, guardrailSchemas: { a: { schema: "A", templates: {} }, b: { schema: "B", templates: { "x/t.md": "T" } } } },
  });
  await first.mgr.updateCenterSettings({ guardrailSchemas: { a: { schema: "A2" }, c: { schema: "C" } } });
  await first.mgr.updateCenterSettings({ guardrailSchemas: { b: null } });
  const onDisk = JSON.parse(await readFile(join(dir, "center-settings.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(onDisk, { instructions: "共通", future: 1, guardrailSchemas: { a: { schema: "A2", templates: {} }, c: { schema: "C", templates: {} } } });
  const second = setup();
  await second.mgr.restore();
  assert.deepEqual(second.mgr.getCenterSettings(), { settings: { instructions: "共通", future: 1, guardrailSchemas: { a: { schema: "A2", templates: {} }, c: { schema: "C", templates: {} } } } });
  await second.mgr.updateCenterSettings({ guardrailSchemas: null });
  assert.deepEqual(JSON.parse(await readFile(join(dir, "center-settings.json"), "utf8")), { instructions: "共通", future: 1 });
});

test("guardrailSchemas: 他の項目の更新は schema 定義を消さない。名前の規則に合わない更新は断る", async () => {
  const { mgr } = setup();
  await mgr.restore();
  await mgr.updateCenterSettings({ guardrailSchemas: { a: { schema: "A" } } });
  await mgr.updateCenterSettings({ instructions: "x" });
  assert.deepEqual(mgr.getCenterSettings().settings.guardrailSchemas, { a: { schema: "A", templates: {} } });
  assert.equal(centerSettingsPatchSchema.safeParse({ guardrailSchemas: { "a b": { schema: "x" } } }).success, false);
});

test("codex の session の mcpServers / memory も設定 file から読み、別の項目の更新で消えない（agent-sessions.json）", async () => {
  const { createMcpSource } = await import("../src/mcp-source.js");
  const source = createMcpSource(join(dir, "center-settings.json"), [join(dir, "sessions.json"), join(dir, "agent-sessions.json")]);
  await mkdir(join(dir, "pcx"), { recursive: true });
  const mcp = { srv: { command: "x" } };
  await writeFile(
    join(dir, "agent-sessions.json"),
    JSON.stringify([{ name: "cx", path: join(dir, "pcx"), permissionMode: "auto", agent: "codex", settings: { mcpServers: mcp, memory: MEM_A }, createdAt: "2026-01-01T00:00:00Z" }]),
  );
  const s = source();
  assert.deepEqual(s?.sessions.get("cx"), mcp);
  assert.deepEqual(s?.sessionMemory.get("cx"), MEM_A);
  await mkdir(join(dir, "bin"), { recursive: true });
  await writeFile(join(dir, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${join(dir, "bin")}:${oldPath}`;
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const { mgr } = setup({ mcpSource: source, agentStore });
  try {
    await mgr.restore();
  } finally {
    process.env.PATH = oldPath;
  }
  await mgr.updateSettings("cx", { instructions: "i" });
  const saved = JSON.parse(await readFile(join(dir, "agent-sessions.json"), "utf8"));
  assert.deepEqual(saved[0].settings, { mcpServers: mcp, memory: MEM_A, instructions: "i" });
});

// ---- 名前つきの agent（W37）----
/** 起動に渡る名前つきの差分（start の直前に引き直す口を呼ぶ）。 */
const namedOf = (o: unknown): unknown => {
  const x = o as { named?: unknown; namedResolve?: () => unknown };
  return x.namedResolve ? x.namedResolve() : x.named;
};
const namedInfo = (id: string) =>
  id === "a-work" ? { kind: "claude", name: "work-claude", isDefault: false } : id === "claude" || id === "codex" ? { kind: id, name: id, isDefault: true } : null;

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("create: agentId 無し（古い画面）は今と同じ記録・同じ add。Session.agentId/agentName は種類", async () => {
  const { mgr, opts } = setup({ namedAgentInfo: namedInfo, namedLaunch: () => ({ executable: "/x", env: { CLAUDE_CONFIG_DIR: "/h" } }) });
  const r = await mgr.create({ name: "pm1" });
  assert.equal(r.agentId, "claude");
  assert.equal(r.agentName, "claude");
  const saved = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.deepEqual(Object.keys(saved[0]).sort(), ["createdAt", "name", "path", "permissionMode"]);
  assert.equal(namedOf(opts.add.pm1), undefined);
});

test("create: claude の行（terminal）も記録に agentId を書く。起動の差分が無ければ今の既定と同じ起動", async () => {
  const { mgr } = setup({ namedAgentInfo: namedInfo, namedLaunch: () => undefined });
  await mgr.create({ name: "pm1", agentId: "claude" });
  const saved = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.equal(saved[0].agentId, "claude");
});

test("create: 名前つきの agent は記録に agentId を書き、起動の差分を add に渡す。名前が Session に出る", async () => {
  const launch = { executable: "/opt/named/claude", env: { CLAUDE_CONFIG_DIR: "/state/agent-homes/a-work" } };
  const { mgr, opts } = setup({ namedAgentInfo: namedInfo, namedLaunch: (id) => (id === "a-work" ? launch : undefined) });
  const r = await mgr.create({ name: "pm1", agentId: "a-work" });
  assert.equal(r.agent, "claude");
  assert.equal(r.agentId, "a-work");
  assert.equal(r.agentName, "work-claude");
  const saved = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.equal(saved[0].agentId, "a-work");
  assert.equal(saved[0].agent, undefined);
  assert.deepEqual(namedOf(opts.add.pm1), launch);
  assert.deepEqual(mgr.sessionsUsingAgent("a-work"), ["pm1"]);
  assert.deepEqual(mgr.sessionsUsingAgent("a-other"), []);
});

test("create: 無い agentId・種類の食い違いは断る（記録も dir も作らない）", async () => {
  const { mgr } = setup({ namedAgentInfo: namedInfo });
  await assert.rejects(mgr.create({ name: "pm1", agentId: "a-none" }), /そのエージェントは無い（外された）/);
  await assert.rejects(mgr.create({ name: "pm2", agentId: "a-work", agent: "codex" }), /種類が食い違う/);
  await assert.rejects(stat(join(dir, "ws", "pm1")));
  assert.deepEqual(mgr.sessionsUsingAgent("a-work"), []);
});

test("古い記録（agentId 無し）と、名前つきの記録を読む: agentId・agentName と使う session", async () => {
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("old"), { ...rec("nm"), agentId: "a-work" }, { ...rec("gone"), agentId: "a-gone" }]));
  const named: string[] = [];
  const { mgr, opts } = setup({ namedAgentInfo: namedInfo, namedLaunch: (id) => { named.push(id); return id === "a-work" ? { executable: "/n" } : undefined; } });
  await mgr.restore();
  const by = Object.fromEntries(mgr.list().map((s) => [s.name, s]));
  assert.equal(by.old.agentId, "claude");
  assert.equal(by.nm.agentId, "a-work");
  assert.equal(by.nm.agentName, "work-claude");
  assert.equal(by.gone.agentName, "a-gone");
  assert.deepEqual(mgr.sessionsUsingAgent("a-work"), ["nm"]);
  assert.equal(namedOf(opts.add.old), undefined);
  assert.deepEqual(namedOf(opts.add.nm), { executable: "/n" });
});

test("store とつないだ形: 使う session が在る agent の削除は断られ、session を外すと外せる。一覧の sessions。起動に path と 0700 の置き場が渡る", async () => {
  let mgrRef: ReturnType<typeof createSessionManager> | undefined;
  const stateDir = join(dir, "state");
  const store = createNamedAgentStore({ dir: stateDir, defaultHomes: { claude: join(stateDir, "fake-home-claude"), codex: join(stateDir, "fake-home-codex") }, newId: () => "a-w1", check: async (k, p) => ({ ok: true, kind: k, resolvedPath: p, version: "2.1.0" }), sessionsUsing: (id) => mgrRef?.sessionsUsingAgent(id) ?? [] });
  await mkdir(join(dir, "bin"), { recursive: true });
  const exePath = join(dir, "bin", "claude");
  await writeFile(exePath, "#!/bin/sh\n", { mode: 0o755 });
  const a = await store.create({ name: "work-claude", kind: "claude", path: exePath });
  const { mgr, opts } = setup({ namedAgentInfo: (id) => store.getSync(id), namedLaunch: (id) => store.launchFor(id) ?? undefined });
  mgrRef = mgr;
  await mgr.create({ name: "pm1", agentId: a.id });
  const home = join(stateDir, "agent-homes", "a-w1");
  assert.deepEqual(namedOf(opts.add.pm1), { kind: "claude", executable: exePath, env: { CLAUDE_CONFIG_DIR: home } });
  assert.equal((await stat(home)).mode & 0o777, 0o700);
  assert.deepEqual(mgr.sessionsUsingAgent("a-w1"), ["pm1"]);
  await assert.rejects(store.remove("a-w1"), /pm1/);
  await mgr.delete("pm1");
  assert.equal(await store.remove("a-w1"), true);
  // 外した agent の置き場は消える。外した後の起動は既定で起こさず理由
  await assert.rejects(stat(home));
  assert.deepEqual(store.launchFor("a-w1"), { error: "そのエージェントは無い（外された）。session の設定でエージェントを選び直す" });
});

// ---- agent の入れ替え（setAgent = setSessionAgent。W44）----
const swInfo = (id: string) =>
  id === "a-work" ? { kind: "claude", name: "work-claude", isDefault: false } : id === "a-work2" ? { kind: "claude", name: "work2", isDefault: false } : id === "a-cx" ? { kind: "codex", name: "work-codex", isDefault: false } : id === "claude" || id === "codex" ? { kind: id, name: id, isDefault: true } : null;
const swLaunch = (id: string) => (id === "a-work" ? { executable: "/opt/w/claude", env: { CLAUDE_CONFIG_DIR: "/state/a-work" } } : id === "a-work2" ? { executable: "/opt/w2/claude", env: { CLAUDE_CONFIG_DIR: "/state/a-work2" } } : undefined);
const ok = (): string | null => null;
const readSaved = async (f = "sessions.json"): Promise<SavedSession[]> => (existsSync(join(dir, f)) ? (JSON.parse(await readFile(join(dir, f), "utf8")) as SavedSession[]) : []);
/** codex を使える形にする（偽の codex を PATH に置いて restore で調べる）。 */
const withCodex = async <T>(fn: () => Promise<T>): Promise<T> => {
  await mkdir(join(dir, "bin"), { recursive: true });
  await writeFile(join(dir, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${join(dir, "bin")}:${oldPath}`;
  try {
    return await fn();
  } finally {
    process.env.PATH = oldPath;
  }
};

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("setAgent: 動いている session で refusal が理由を返すと、何も変えずに断る（記録・登録・起動）", async () => {
  const { mgr, calls } = setup({ namedAgentInfo: swInfo, namedLaunch: swLaunch });
  await mgr.create({ name: "pm1" });
  const before = await readSaved();
  const n = calls.length;
  for (const why of ["作業中は入れ替えられない", "利用者の入力待ち（needs-input）の間はリセッションしない", "リセッション・スリープの途中"]) {
    await assert.rejects(mgr.setAgent("pm1", "a-work", { refusal: () => why }), new RegExp(why.replace(/[()（）]/g, ".")));
  }
  assert.deepEqual(await readSaved(), before);
  assert.equal(calls.length, n);
  assert.equal(mgr.list().find((s) => s.name === "pm1")?.agentId, "claude");
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("setAgent: 同じ種類の別 agent。動いている session は止めて resume で起こし直し、実行 file・env が替わる。会話の id・model は保つ", async () => {
  const { mgr, calls, opts } = setup({ namedAgentInfo: swInfo, namedLaunch: swLaunch });
  await mgr.create({ name: "pm1", agentId: "a-work" });
  await mgr.setModel("pm1", "opus");
  // 記録に会話の id を持たせる
  const recs = await readSaved();
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ ...recs[0], conversationId: "conv-1" }]));
  const { mgr: m2, calls: c2, opts: o2 } = setup({ namedAgentInfo: swInfo, namedLaunch: swLaunch });
  await m2.restore();
  c2.length = 0;
  const seenRefusal: string[] = [];
  const r = await m2.setAgent("pm1", "a-work2", { refusal: (n) => { seenRefusal.push(n); return null; } });
  assert.deepEqual(seenRefusal, ["pm1"]);
  assert.equal(r.restarted, true);
  assert.equal(r.info.agentId, "a-work2");
  assert.equal(r.info.agentName, "work2");
  assert.equal(r.info.model, "opus");
  assert.deepEqual(c2, ["remove:pm1", "add:pm1:auto:wrapper", "start:pm1:resume"]);
  assert.deepEqual(namedOf(o2.add.pm1), swLaunch("a-work2"));
  assert.deepEqual(o2.start.pm1, { resume: true, conversationId: "conv-1" });
  const saved = await readSaved();
  assert.equal(saved[0].agentId, "a-work2");
  assert.equal(saved[0].conversationId, "conv-1");
  assert.deepEqual(saved[0].agentConfig, { model: "opus" });
  // claude の行へ戻しても agentId を書く（行は全部同列）
  const back = await m2.setAgent("pm1", "claude", { refusal: ok });
  assert.equal(back.info.agentId, "claude");
  assert.equal((await readSaved())[0].agentId, "claude");
  void calls; void opts; void mgr;
});

test("setAgent: 今と同じ agent は何もしない。無い session・無い agentId は断る", async () => {
  const { mgr, calls } = setup({ namedAgentInfo: swInfo, namedLaunch: swLaunch });
  await mgr.create({ name: "pm1", agentId: "a-work" });
  const n = calls.length;
  const r = await mgr.setAgent("pm1", "a-work", { refusal: () => "呼ばれない" });
  assert.equal(r.changed, false);
  assert.equal(r.restarted, false);
  assert.equal(calls.length, n);
  await assert.rejects(mgr.setAgent("nope", "a-work", { refusal: ok }), /未定義の session/);
  await assert.rejects(mgr.setAgent("pm1", "a-none", { refusal: ok }), /そのエージェントは無い（外された）/);
});

test("setAgent: 眠っている session は起こさず記録だけ替える（引継ぎの参照は保つ）。止まっている session も起こさない", async () => {
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ ...rec("sl"), sleeping: true, sleepHandoff: { id: "h1", stored: "file" }, conversationId: "c-s" }, rec("st")]));
  const { mgr, calls, opts } = setup({ namedAgentInfo: swInfo, namedLaunch: swLaunch });
  await mgr.restore();
  calls.length = 0;
  const r = await mgr.setAgent("sl", "a-work", { refusal: () => "呼ばれない" });
  assert.equal(r.restarted, false);
  assert.equal(r.info.sleeping, true);
  assert.ok(!calls.some((c) => c.startsWith("start:")));
  assert.deepEqual(namedOf(opts.add.sl), swLaunch("a-work"));
  const s = (await readSaved()).find((x) => x.name === "sl")!;
  assert.equal(s.agentId, "a-work");
  assert.deepEqual(s.sleepHandoff, { id: "h1", stored: "file" });
  assert.equal(s.conversationId, "c-s");
  assert.equal(s.sleeping, true);
});

test("setAgent: エージェントごとの追加指示は、替えた先の agent の文に組み直す（他の agent の文は付けない）。保存した文は今の agent の分だけ反映", async () => {
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ ...rec("sl"), sleeping: true, settings: { instructions: "S", agentInstructions: { claude: "A-claude", "a-work": "A-work" } } }]));
  const { mgr, opts } = setup({ namedAgentInfo: swInfo, namedLaunch: swLaunch });
  await mgr.restore();
  const instr = (): string | undefined => (opts.add.sl as { instructions?: string } | undefined)?.instructions;
  assert.equal(instr(), "S\n\nA-claude");
  await mgr.setAgent("sl", "a-work", { refusal: ok });
  assert.equal(instr(), "S\n\nA-work");
  await mgr.setAgent("sl", "a-work2", { refusal: ok });
  assert.equal(instr(), "S");
  // 今の agent（a-work2）の文を保存すると反映される。他の agent の文を保存しても今の文は変わらない
  await mgr.updateSettings("sl", { agentInstructions: { "a-work2": "A-w2" } } as never);
  assert.equal(opts.setInstr.sl, "S\n\nA-w2");
  await mgr.updateSettings("sl", { agentInstructions: { claude: "A-claude-2" } } as never);
  assert.equal(opts.setInstr.sl, "S\n\nA-w2");
  assert.deepEqual((await readSaved()).find((x) => x.name === "sl")?.settings, { instructions: "S", agentInstructions: { claude: "A-claude-2", "a-work": "A-work", "a-work2": "A-w2" } });
});

test("setAgent: 外された agent を指す眠っている session（W54）は理由つきで起こせず、別の agent を選び直すと次の起動から引ける", async () => {
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ ...rec("gone"), sleeping: true, agentId: "a-gone" }]));
  const launch = (id: string) => swLaunch(id) ?? (id === "a-gone" ? { error: "そのエージェントは無い（外された）。session の設定でエージェントを選び直す" } : undefined);
  const { mgr, calls, opts } = setup({ namedAgentInfo: swInfo, namedLaunch: launch });
  await mgr.restore();
  assert.deepEqual(namedOf(opts.add.gone), { error: "そのエージェントは無い（外された）。session の設定でエージェントを選び直す" });
  assert.equal(mgr.list().find((s) => s.name === "gone")?.agentName, "a-gone");
  calls.length = 0;
  const r = await mgr.setAgent("gone", "a-work", { refusal: ok });
  assert.equal(r.changed, true);
  assert.equal(r.info.agentId, "a-work");
  assert.ok(!calls.some((c) => c.startsWith("start:")));
  assert.deepEqual(namedOf(opts.add.gone), swLaunch("a-work"));
  assert.equal((await readSaved()).find((x) => x.name === "gone")?.agentId, "a-work");
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("setAgent: 種類が替わる時は確認が要る。動いている session は断る。眠っている session は記録を移し、会話の id と model を消す", async () => {
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ ...rec("sl"), sleeping: true, sleepHandoff: { id: "h1", stored: "file" }, conversationId: "c-s", agentConfig: { model: "opus" } }, rec("run")]));
  // codex の記録が在る時だけ restore が codex を確かめる
  await writeFile(join(dir, "agent-sessions.json"), JSON.stringify([{ ...rec("cx"), agent: "codex", sleeping: true }]));
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const sleeps: [string, boolean][] = [];
  const { mgr, calls } = setup({ namedAgentInfo: swInfo, namedLaunch: swLaunch, agentStore, onSleepChange: (n, v) => { sleeps.push([n, v]); } });
  await withCodex(() => mgr.restore());
  // 確認無し
  await assert.rejects(mgr.setAgent("sl", "a-cx", { refusal: ok }), /会話は新しく始まる。確認が要る/);
  // 動いている session の種類の入れ替えは断る（確認つきでも）
  const before = await readSaved();
  await assert.rejects(mgr.setAgent("run", "a-cx", { acknowledgeNewConversation: true, refusal: ok }), /先にスリープさせてから/);
  assert.deepEqual(await readSaved(), before);
  calls.length = 0;
  sleeps.length = 0;
  const r = await mgr.setAgent("sl", "a-cx", { acknowledgeNewConversation: true, refusal: ok });
  assert.equal(r.info.agent, "codex");
  assert.equal(r.info.agentId, "a-cx");
  assert.equal(r.info.model, null);
  assert.ok(!calls.some((c) => c.startsWith("start:")));
  assert.deepEqual(sleeps, [["sl", true]]);
  assert.equal((await readSaved()).find((x) => x.name === "sl"), undefined);
  const moved = (await readSaved("agent-sessions.json")).find((x) => x.name === "sl")!;
  assert.equal(moved.agent, "codex");
  assert.equal(moved.agentId, "a-cx");
  assert.equal(moved.conversationId, undefined);
  assert.equal(moved.agentConfig, undefined);
  assert.deepEqual(moved.sleepHandoff, { id: "h1", stored: "file" });
  // codex の既定へ戻す → claude の既定へ戻す（sessions.json へ戻る）
  await mgr.setAgent("sl", "claude", { acknowledgeNewConversation: true, refusal: ok });
  const back = (await readSaved()).find((x) => x.name === "sl")!;
  assert.equal(back.agent, undefined);
  assert.equal(back.agentId, undefined);
  assert.equal((await readSaved("agent-sessions.json")).find((x) => x.name === "sl"), undefined);
});

test("setAgent: 保存に失敗したら記録を元に戻す（起動の登録も替えない）", async () => {
  const { mgr, store, calls } = setup({ namedAgentInfo: swInfo, namedLaunch: swLaunch });
  await mgr.create({ name: "pm1", start: false });
  const n = calls.length;
  const orig = store.save.bind(store);
  store.save = async () => { throw new Error("disk full"); };
  await assert.rejects(mgr.setAgent("pm1", "a-work", { refusal: ok }), /状態ファイルに保存できない/);
  store.save = orig;
  assert.equal(mgr.list().find((s) => s.name === "pm1")?.agentId, "claude");
  assert.equal(calls.length, n);
  assert.equal((await readSaved())[0].agentId, "claude");
});

test("create: conversationView が true なら claude の新しい session は会話の supervisor（偽の claude）で起き、TUI の start を呼ばない。delete で止めて buffer を捨てる", async () => {
  const FAKE = new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url).pathname;
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const { mgr, calls } = setup({ conversation: { claudePath: process.execPath, prefixArgs: [FAKE] } });
  await mgr.create({ name: "cv1" });
  assert.deepEqual(calls, ["add:cv1:auto:wrapper"]);
  const c = mgr.conversationOf?.("cv1");
  assert.ok(c);
  assert.equal(c.supervisor.state, "ready");
  assert.equal(c.supervisor.sessionId, "s1");
  assert.ok(existsSync(join(dir, "ws", "cv1", "conversation.lock")));
  assert.equal(c.budget.state("cv1"), "running");
  await mgr.delete("cv1");
  assert.equal(mgr.conversationOf?.("cv1"), undefined);
  assert.equal(c.supervisor.state, "stopped");
  assert.equal(c.budget.peek("cv1"), undefined);
  assert.equal(existsSync(join(dir, "ws", "cv1", "conversation.lock")), false);
});

test("create（会話の表示 B11b）: stream の claude は TUI と同じ model・mcp-config・settings（statusLine を除く）・append-system-prompt・plugin-dir・実行 file・CLAUDE_CONFIG_DIR で起きる", async () => {
  const FAKE = new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url).pathname;
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const out = join(dir, "argv.json");
  const settings = { statusLine: { type: "command", command: "sl" }, hooks: { Stop: [{ hooks: [{ type: "command", command: "hk" }] }] }, permissions: { allow: ["mcp__bantou"] } };
  const mcp = JSON.stringify({ mcpServers: { "bantou-messenger": { type: "stdio", command: "m" } } });
  const tuiArgs = buildClaudeArgs({ name: "cv2", permissionMode: "auto", mcpConfig: mcp, settings: JSON.stringify(settings), resume: false, model: "opus-x", appendSystemPrompt: "cap の指示", pluginDirs: ["/p1", "/p2"], prompt: "起動の指示" });
  const { mgr, sup } = setup({ conversation: { prefixArgs: [FAKE], env: { FAKE_ARGV_OUT: out } } });
  const seen: string[] = [];
  (sup as Record<string, unknown>).conversationLaunch = async (name: string) => {
    seen.push(name);
    const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: join(dir, "agent-home"), BANTOU_SESSION_TOKEN: "x" };
    delete env.CLAUDECODE;
    // 会話の道は args を読み直さず、型付きの option を変換する（Issue #126）。args は TUI の物のまま返し、TUI だけの引数が stream へ漏れない事も見る
    const options = { kind: "claude", permissionMode: "auto", model: "opus-x", appendSystemPrompt: "cap の指示", pluginDirs: ["/p1", "/p2"], mcpConfig: JSON.parse(mcp) as Record<string, unknown>, settings };
    return { ok: true, command: process.execPath, args: tuiArgs, options, env, cwd: join(dir, "ws", "cv2") };
  };
  await mgr.create({ name: "cv2" });
  assert.deepEqual(seen, ["cv2"]);
  const got = JSON.parse(await readFile(out, "utf8")) as { argv: string[]; cwd: string; env: Record<string, unknown> };
  const val = (k: string) => got.argv[got.argv.indexOf(k) + 1];
  assert.ok(got.argv.includes("-p") && got.argv.includes("stream-json"));
  assert.equal(val("--permission-mode"), "auto");
  assert.equal(val("--model"), "opus-x");
  assert.equal(val("--append-system-prompt"), "cap の指示");
  assert.equal(val("--mcp-config"), mcp);
  assert.deepEqual(JSON.parse(val("--settings")), { hooks: settings.hooks, permissions: settings.permissions });
  assert.deepEqual(got.argv.flatMap((a, i) => (a === "--plugin-dir" ? [got.argv[i + 1]] : [])), ["/p1", "/p2"]);
  // TUI だけの物は渡さない
  for (const k of ["--remote-control", "--continue", "--", "起動の指示"]) assert.equal(got.argv.includes(k), false, k);
  assert.equal(got.cwd, join(dir, "ws", "cv2"));
  assert.deepEqual(got.env, { CLAUDE_CONFIG_DIR: join(dir, "agent-home"), CLAUDECODE: null, hasLauncherKey: false, hasToken: true });
  await mgr.delete("cv2");
});

test("create（会話の表示 B11b）: supervisor の start が失敗したら、TUI の起動の失敗と同じく記録を残し、state を error・lastError に原因を出して create は成功で返す（supervisor は残さない）", async () => {
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const { mgr, sup } = setup({ conversation: { claudePath: join(dir, "no-such-claude") } });
  (sup as Record<string, unknown>).stop = async (n: string) => sup.status(n);
  const got = await mgr.create({ name: "cv3" });
  assert.equal(got.state, "error");
  assert.match(got.lastError ?? "", /^起動失敗: spawn/);
  assert.equal(mgr.conversationOf?.("cv3")?.supervisor, undefined);
  assert.ok((await readSaved()).some((x) => x.name === "cv3"));
  assert.equal(mgr.list().find((s) => s.name === "cv3")?.state, "error");
  // 止めれば原因は消える
  await mgr.stop("cv3");
  assert.equal(mgr.list().find((s) => s.name === "cv3")?.state, "stopped");
});

test("create（会話の表示 B11b）: 起動の中身を組めない（名前つきの agent を引けない等）なら、TUI と同じく記録を残し state を error にして create は成功で返す", async () => {
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const { mgr, sup } = setup({ conversation: { claudePath: process.execPath } });
  (sup as Record<string, unknown>).conversationLaunch = async () => ({ ok: false, error: "agent が無い" });
  const got = await mgr.create({ name: "cv4" });
  assert.equal(got.state, "error");
  assert.equal(got.lastError, "起動失敗: agent が無い");
  assert.equal(mgr.conversationOf?.("cv4")?.supervisor, undefined);
  assert.ok((await readSaved()).some((x) => x.name === "cv4"));
});

test("create（会話の表示 C2 結線）: 信頼していない dir では関門の ask が出て process は起きず、allow で起きて信頼を記録する。can_use_tool は session の AskBroker に届く", async () => {
  const FAKE = new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url).pathname;
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const home = join(dir, "gate-home");
  await mkdir(home, { recursive: true });
  const askOut = join(dir, "ask.json");
  const trustFile = join(dir, "conversation-trust.json");
  const { mgr } = setup({ conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { CLAUDE_CONFIG_DIR: home, FAKE_ASK_OUT: askOut }, trustFile } });
  await mgr.create({ name: "cv5" });
  const c = mgr.conversationOf?.("cv5");
  assert.ok(c);
  const until = async (f: () => boolean) => {
    const end = Date.now() + 5000;
    while (!f()) {
      if (Date.now() > end) throw new Error("timeout");
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  await until(() => c.askBroker.pending().length === 1);
  const gate = c.askBroker.pending()[0];
  assert.equal(gate.toolName, "center:trust_folder");
  // 答えるまで process は起きない
  assert.equal(c.supervisor.pid, undefined);
  assert.notEqual(c.supervisor.state, "ready");
  assert.deepEqual(c.askBroker.answer(gate.askId, { decision: "allow" }, { kind: "client", id: "k1" }), { ok: true, decision: "allow" });
  await until(() => c.supervisor.state === "ready");
  assert.ok(c.supervisor.pid);
  assert.ok(existsSync(trustFile));
  // can_use_tool は broker に届き、答えが claude に返る
  assert.ok(await c.supervisor.send("ask"));
  await until(() => c.askBroker.pending().length === 1);
  const ask = c.askBroker.pending()[0];
  assert.equal(ask.toolName, "Bash");
  assert.equal(c.askBroker.answer(ask.askId, { decision: "deny", message: "no" }, { kind: "client", id: "k1" }).ok, true);
  await until(() => existsSync(askOut));
  const got = JSON.parse(await readFile(askOut, "utf8")) as { response?: { behavior?: string } };
  assert.equal(got.response?.behavior, "deny");
  await mgr.delete("cv5");
});

test("create（会話の表示 C2 結線）: 関門の待ちの間に止めると待ちは解け、process は起きない", async () => {
  const FAKE = new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url).pathname;
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const home = join(dir, "gate-home2");
  await mkdir(home, { recursive: true });
  const { mgr } = setup({ conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { CLAUDE_CONFIG_DIR: home }, trustFile: join(dir, "trust2.json") } });
  await mgr.create({ name: "cv6" });
  const c = mgr.conversationOf?.("cv6");
  assert.ok(c);
  const end = Date.now() + 5000;
  while (c.askBroker.pending().length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  assert.equal(c.askBroker.pending().length, 1);
  await mgr.delete("cv6");
  assert.equal(c.askBroker.pending().length, 0);
  assert.equal(c.supervisor.pid, undefined);
  assert.equal(c.supervisor.state, "stopped");
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("config: conversationView の既定は true。false にすると create は今の TUI の道", async () => {
  assert.equal(parseConfig({ workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json")).conversationView, true);
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: false }, join(dir, "c.json"));
  assert.equal(config.conversationView, false);
  const { mgr, calls } = setup();
  await mgr.create({ name: "tv1" });
  assert.deepEqual(calls, ["add:tv1:auto:wrapper", "start:tv1"]);
  assert.equal(mgr.conversationOf?.("tv1"), undefined);
});

// H1・M2（R34）: 会話の session（印の在る session）の操作は TUI の supervisor.start を呼ばず、stream の道で止めて起こし直す
const convSetup = (name: string, extra: Partial<Parameters<typeof createSessionManager>[0]> = {}) => {
  const FAKE = new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url).pathname;
  const out = join(dir, `argv-${name}.json`);
  const s = setup({ conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_ARGV_OUT: out } }, ...extra });
  (s.sup as Record<string, unknown>).stop = async (n: string) => {
    s.calls.push(`stop:${n}`);
    return s.sup.status(n);
  };
  const argv = async (): Promise<string[]> => (JSON.parse(await readFile(out, "utf8")) as { argv: string[] }).argv;
  const resumeOf = async (): Promise<string | undefined> => {
    const a = await argv();
    const i = a.indexOf("--resume");
    return i >= 0 ? a[i + 1] : undefined;
  };
  const tuiStarts = () => s.calls.filter((c) => c.startsWith("start:"));
  return { ...s, out, resumeOf, tuiStarts };
};

test("会話の session（R34 H1）: create で印が付き、rename は stream を止めて新しい名前で --resume で起こす（TUI の start を呼ばない）", async () => {
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const { mgr, tuiStarts, resumeOf } = convSetup("rn");
  await mgr.create({ name: "cr1" });
  assert.equal((await readSaved()).find((x) => x.name === "cr1")?.conversation, true);
  const before = mgr.conversationOf?.("cr1")?.supervisor;
  assert.equal(before?.state, "ready");
  await mgr.update({ name: "cr1", newName: "cr2" });
  assert.deepEqual(tuiStarts(), []);
  assert.equal(before?.state, "stopped");
  const after = mgr.conversationOf?.("cr2")?.supervisor;
  assert.equal(after?.state, "ready");
  assert.notEqual(after, before);
  assert.equal(await resumeOf(), "s1");
  const path2 = (await readSaved()).find((x) => x.name === "cr2")?.path;
  assert.ok(path2 && existsSync(join(path2, "conversation.lock")));
  assert.equal(mgr.conversationOf?.("cr1")?.supervisor, undefined);
  await mgr.delete("cr2");
});

test("会話の session（R34 H1）: restartFresh は resume 無しで stream を起こし直し、buffer に divider(resession) を入れる。setModel(restart) は --resume で起こし直す", async () => {
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const { mgr, tuiStarts, resumeOf } = convSetup("rf");
  await mgr.create({ name: "cf1" });
  const first = mgr.conversationOf?.("cf1")?.supervisor;
  await mgr.restartFresh("cf1");
  assert.deepEqual(tuiStarts(), []);
  assert.equal(first?.state, "stopped");
  const c = mgr.conversationOf?.("cf1");
  assert.equal(c?.supervisor?.state, "ready");
  assert.equal(await resumeOf(), undefined);
  assert.ok(c?.hub.page("cf1", { latest: true }, 50).events.some((e) => e.kind === "divider" && e.reason === "resession"));
  const second = c?.supervisor;
  const r = await mgr.setModel("cf1", "haiku", { restart: true });
  assert.deepEqual(tuiStarts(), []);
  assert.equal(r.modelRestarted, true, r.modelRestartReason ?? "");
  assert.equal(second?.state, "stopped");
  assert.equal(mgr.conversationOf?.("cf1")?.supervisor?.state, "ready");
  assert.equal(await resumeOf(), "s1");
  await mgr.delete("cf1");
});

test("会話の session（R34 M2）: stop の後も conversationPage 用に hub・budget を返し（supervisor は無い）、sleep → wake は --resume で stream を起こし divider(wake) を入れる", async () => {
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const { mgr, tuiStarts, resumeOf } = convSetup("sw");
  await mgr.create({ name: "cs1" });
  await mgr.stop("cs1");
  const stopped = mgr.conversationOf?.("cs1");
  assert.ok(stopped);
  assert.equal(stopped.supervisor, undefined);
  assert.equal(stopped.budget.state("cs1"), "stopped");
  assert.ok(stopped.hub.page("cs1", { latest: true }, 50).events.length > 0);
  // D149: 止めた session は wake（眠りの門）では起きない。起こすのは restartSession・明示の start だけ
  await mgr.restartSession("cs1").catch(() => {});
  await mgr.sleep("cs1");
  assert.equal(mgr.conversationOf?.("cs1")?.budget.state("cs1"), "sleeping");
  await mgr.wake("cs1");
  assert.deepEqual(tuiStarts(), []);
  const c = mgr.conversationOf?.("cs1");
  assert.equal(c?.supervisor?.state, "ready");
  assert.equal(await resumeOf(), "s1");
  assert.ok(c?.hub.page("cs1", { latest: true }, 50).events.some((e) => e.kind === "divider" && e.reason === "wake"));
  await mgr.delete("cs1");
});

// E2-3 で消す（端末の道: supervisor.start・add の呼びの assert）。会話の道の同じ性質は conversation-resession-b13・conversation-parity-w137・session-rename-conversation 等が確かめる
test.skip("会話の session（R34 M2）: center の再起動の後の restore は、conversationView が後で false になっても --resume で stream を起こす（TUI の start を呼ばない）。印の無い session は TUI のまま", async () => {
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const a = convSetup("rs");
  await a.mgr.create({ name: "cq1" });
  await a.mgr.stop("cq1");
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: false }, join(dir, "c.json"));
  const b = convSetup("rs");
  await b.mgr.restore();
  await b.mgr.create({ name: "tq1" });
  assert.deepEqual(b.tuiStarts(), ["start:tq1"]);
  assert.equal(b.mgr.conversationOf?.("cq1")?.supervisor?.state, "ready");
  assert.equal(await b.resumeOf(), "s1");
  assert.equal(b.mgr.conversationOf?.("tq1"), undefined);
  await b.mgr.delete("cq1");
  await b.mgr.delete("tq1");
});

test("会話の session の改名（W100 の残り）: buffer・hub の状態が新しい名前へ付いて行き、頁が前の event を返す", async () => {
  const FAKE = new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url).pathname;
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const { mgr } = setup({ conversation: { claudePath: process.execPath, prefixArgs: [FAKE] } });
  await mgr.create({ name: "rn1" });
  const c = mgr.conversationOf?.("rn1");
  assert.ok(c);
  c.hub.push("rn1", { type: "event", event: { kind: "assistant_block", messageId: "m-old", index: 0, block: "text", text: "前の発言", at: 1, sessionId: "s1" } } as never);
  const before = c.hub.page("rn1", { latest: true }, 100).events.map((e) => e.seq);
  assert.ok(before.length > 0);
  await mgr.update({ name: "rn1", newName: "rn2" });
  const c2 = mgr.conversationOf?.("rn2");
  assert.ok(c2?.supervisor);
  const p = c2.hub.page("rn2", { latest: true }, 100);
  assert.ok(p.events.some((e) => e.kind === "assistant_block" && e.text === "前の発言"));
  for (const s of before) assert.ok(p.events.some((e) => e.seq === s));
  assert.equal(c2.budget.peek("rn1"), undefined);
  assert.equal(c2.hub.page("rn1", { latest: true }).events.length, 0);
  await mgr.delete("rn2");
});

test("会話の session の削除（M1）: hub の購読者に resync を送って外し、同じ名前で作り直すと seq は 1 から", async () => {
  const FAKE = new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url).pathname;
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const { mgr } = setup({ conversation: { claudePath: process.execPath, prefixArgs: [FAKE] } });
  await mgr.create({ name: "rm1" });
  const c = mgr.conversationOf?.("rm1");
  assert.ok(c);
  for (let i = 0; i < 5; i++) c.hub.push("rm1", { type: "event", event: { kind: "assistant_block", messageId: `m${i}`, index: 0, block: "text", text: "x", at: 1, sessionId: "s1" } } as never);
  const got: string[] = [];
  c.hub.subscribe("rm1", c.hub.page("rm1", { latest: true }, 1).headSeq, c.hub.epoch, (d) => got.push(d.kind));
  await mgr.delete("rm1");
  assert.deepEqual(got, ["resync"]);
  assert.equal(c.hub.subscribers("rm1"), 0);
  await mgr.create({ name: "rm1" });
  const [e] = c.hub.push("rm1", { type: "event", event: { kind: "assistant_block", messageId: "n", index: 0, block: "text", text: "y", at: 1, sessionId: "s1" } } as never);
  assert.ok(e!.seq < 5, `seq ${e!.seq}`);
  await mgr.delete("rm1");
});

test("会話の session（L1）: 会話の起動で出した token を stop・sleep・delete で revoke する。印の無い session では revoke しない", async () => {
  const FAKE = new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url).pathname;
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const { mgr, sup } = setup({ conversation: { prefixArgs: [FAKE] } });
  const issued: string[] = [];
  const revoked: string[] = [];
  (sup as Record<string, unknown>).conversationLaunch = async (name: string) => {
    issued.push(name);
    const env: NodeJS.ProcessEnv = { ...process.env, BANTOU_SESSION_TOKEN: "x" };
    delete env.CLAUDECODE;
    return { ok: true, command: process.execPath, args: [], env, cwd: join(dir, "ws", name) };
  };
  (sup as Record<string, unknown>).conversationRevoke = (name: string) => revoked.push(name);
  (sup as Record<string, unknown>).stop = async (n: string) => sup.status(n);
  await mgr.create({ name: "tk1" });
  assert.deepEqual([issued, revoked], [["tk1"], []]);
  await mgr.stop("tk1");
  assert.deepEqual(revoked, ["tk1"]);
  // 止まった物を重ねて止めても revoke は 1 回
  await mgr.stop("tk1");
  assert.deepEqual(revoked, ["tk1"]);
  // D149・D151: 止めた session は restartFresh では起きない。起こすのは restartSession・明示の start だけ
  await mgr.restartSession("tk1");
  assert.deepEqual(issued, ["tk1", "tk1"]);
  await mgr.sleep("tk1");
  assert.deepEqual(revoked, ["tk1", "tk1"]);
  await mgr.wake("tk1");
  assert.equal(issued.length, 3);
  await mgr.delete("tk1");
  assert.deepEqual(revoked, ["tk1", "tk1", "tk1"]);
  // 印の無い（TUI の）session の stop・delete では呼ばない
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: false }, join(dir, "c.json"));
  const t = setup();
  const rv: string[] = [];
  (t.sup as Record<string, unknown>).conversationRevoke = (name: string) => rv.push(name);
  (t.sup as Record<string, unknown>).stop = async (n: string) => t.sup.status(n);
  await t.mgr.create({ name: "tui1" });
  await t.mgr.stop("tui1");
  await t.mgr.delete("tui1");
  assert.deepEqual(rv, []);
});

test("会話の session（L2）: resume で起こす時、preflight に resumeSessionId を渡し、持ち主違いの問いが出る", async () => {
  const FAKE = new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url).pathname;
  const { conversationJsonlPath, GATE_OWNER_TOOL } = await import("../src/conversation/launch-gate.js");
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const home = join(dir, "own-home");
  await mkdir(home, { recursive: true });
  const cwd = join(dir, "ws", "ow1", "repo"); // session の起点（#224: <path>/repo）
  await writeFile(join(home, ".claude.json"), JSON.stringify({ projects: { [cwd]: { hasTrustDialogAccepted: true } }, oauthAccount: { accountUuid: "acc-B" } }));
  const jsonl = conversationJsonlPath(home, cwd, "s1");
  await mkdir(join(jsonl, ".."), { recursive: true });
  await writeFile(jsonl, ['{"type":"session-owner","accountUuid":"acc-A","organizationUuid":"o","via":"login"}', ""].join("\n"));
  const { mgr, sup } = setup({ conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { CLAUDE_CONFIG_DIR: home }, trustFile: join(dir, "trust-own.json") } });
  (sup as Record<string, unknown>).stop = async (n: string) => sup.status(n);
  await mgr.create({ name: "ow1" });
  const waitAsk = async (name: string) => {
    const end = Date.now() + 5000;
    for (;;) {
      const p = mgr.conversationOf?.(name)?.askBroker?.pending() ?? [];
      if (p.length > 0 || Date.now() > end) return p;
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  // 新しい会話では持ち主を問わない（cwd は信頼済み）
  const end = Date.now() + 5000;
  while (mgr.conversationOf?.("ow1")?.supervisor?.sessionId !== "s1" && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  assert.equal(mgr.conversationOf?.("ow1")?.askBroker?.pending().length, 0);
  await mgr.sleep("ow1");
  await mgr.wake("ow1");
  const p = await waitAsk("ow1");
  assert.equal(p.length, 1);
  assert.equal(p[0]!.toolName, GATE_OWNER_TOOL);
  assert.deepEqual(p[0]!.input, { sessionId: "s1", agent: "claude" });
  await mgr.delete("ow1");
});

test("R35 L3 会話の session の引継ぎの無い wake が関門で拒まれたら、error で残らず眠りに戻る", async () => {
  const FAKE = new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url).pathname;
  const { conversationJsonlPath, GATE_OWNER_TOOL } = await import("../src/conversation/launch-gate.js");
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const home = join(dir, "own-home-l3");
  await mkdir(home, { recursive: true });
  const cwd = join(dir, "ws", "ow3", "repo"); // session の起点（#224: <path>/repo）
  await writeFile(join(home, ".claude.json"), JSON.stringify({ projects: { [cwd]: { hasTrustDialogAccepted: true } }, oauthAccount: { accountUuid: "acc-B" } }));
  const jsonl = conversationJsonlPath(home, cwd, "s1");
  await mkdir(join(jsonl, ".."), { recursive: true });
  await writeFile(jsonl, ['{"type":"session-owner","accountUuid":"acc-A","organizationUuid":"o","via":"login"}', ""].join("\n"));
  const { mgr, sup } = setup({ conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { CLAUDE_CONFIG_DIR: home }, trustFile: join(dir, "trust-own-l3.json") } });
  (sup as Record<string, unknown>).stop = async (n: string) => sup.status(n);
  await mgr.create({ name: "ow3" });
  const until = async (f: () => boolean) => {
    const end = Date.now() + 5000;
    while (!f()) {
      if (Date.now() > end) throw new Error("timeout");
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  await until(() => mgr.conversationOf?.("ow3")?.supervisor?.sessionId === "s1");
  await mgr.sleep("ow3");
  await mgr.wake("ow3");
  await until(() => (mgr.conversationOf?.("ow3")?.askBroker?.pending().length ?? 0) > 0);
  const p = mgr.conversationOf!("ow3")!.askBroker!.pending();
  assert.equal(p[0]!.toolName, GATE_OWNER_TOOL);
  assert.equal(mgr.conversationOf!("ow3")!.askBroker!.answer(p[0]!.askId, { decision: "deny" }, { kind: "client", id: "k1" }).ok, true);
  await until(() => (mgr.list().find((s) => s.name === "ow3") as { sleeping?: boolean } | undefined)?.sleeping === true);
  const info = mgr.list().find((s) => s.name === "ow3") as { sleeping?: boolean; state?: string; lastError?: string | null };
  assert.notEqual(info.state, "error");
  assert.equal(mgr.conversationOf?.("ow3")?.budget.state("ow3"), "sleeping");
  // 一覧が sleeping になっても、file への保存はまだ終わっていない回がある。file に sleeping が入るのを待ってから確かめる
  const readSaved = async () => JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as { name: string; sleeping?: boolean }[];
  for (let i = 0; i < 200 && (await readSaved()).find((s) => s.name === "ow3")?.sleeping !== true; i++) await new Promise((r) => setTimeout(r, 10));
  const saved = await readSaved();
  assert.equal(saved.find((s) => s.name === "ow3")?.sleeping, true);
  await mgr.delete("ow3");
});

test("E2-3g3 persist: 保存の途中（書く直前）に外から sessions.json の settings.memory が書かれても、その値を取り込んで書く（上書きで消さない）", async () => {
  const { createMcpSource } = await import("../src/mcp-source.js");
  const source = createMcpSource(join(dir, "center-settings.json"), join(dir, "sessions.json"));
  const real = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const MEM = { type: "http", url: "http://gap/mcp" };
  let injectAt = -1;
  let n = 0;
  // 実の store を包み、「保存の始めの取り込み」と「書く直前」の間（関数を呼ぶ前）に外から書かれた事にする
  const store = {
    lazy: true as const,
    load: () => real.load(),
    save: async (items: SavedSession[] | (() => SavedSession[])) => {
      if (typeof items === "function" && n++ === injectAt) {
        const cur = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
        cur[0].settings = { memory: MEM } as never;
        await writeFile(join(dir, "sessions.json"), JSON.stringify(cur));
      }
      return real.save(items as never);
    },
  };
  const { mgr } = setup({ mcpSource: source, store: store as never });
  await mgr.restore();
  await mgr.create({ name: "a" });
  for (let i = 0; i < 200 && !(await readJson("sessions.json"))[0]?.conversationId; i++) await new Promise((r) => setTimeout(r, 10));
  injectAt = n;
  await mgr.create({ name: "b" }); // 保存（persist(adopt)）の始めと書く直前の間に、a の memory が外から書かれる
  // 狙った保存（会話の id の保存）は create の戻りを待たせない。終わりを待ってから読む（待たないと、外からの書き込みより前の file を読む回がある）
  await mgr.flushPersists!(2000);
  const rec = (await readJson("sessions.json")).find((r: { name: string }) => r.name === "a");
  assert.deepEqual(rec.settings?.memory, MEM, "外から書かれた memory が消えない");
});

test("終わる道: flushPersists は、まだ終わっていない会話の id の保存を待つ。待つ間に増えた保存も待ち、遅い保存は上限で諦める", async () => {
  const real = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  let delay = 0;
  const store = { ...real, save: async (items: SavedSession[] | (() => SavedSession[])) => { await new Promise((r) => setTimeout(r, delay)); return real.save(items as never); } };
  const { mgr } = setup({ store: store as never });
  await mgr.restore();
  delay = 300; // 保存を遅くする。会話の id の保存は create の戻りの後で走り、記録に入るまで 300ms かかる
  await mgr.create({ name: "a" });
  await new Promise((r) => setTimeout(r, 30)); // id が出て保存が始まった所
  assert.equal((await readJson("sessions.json"))[0]?.conversationId, undefined, "待つ前は id が記録に無い（保存の途中）");
  await mgr.flushPersists!(2000);
  assert.ok((await readJson("sessions.json"))[0]?.conversationId, "flush の後には会話の id が記録に在る");
  delay = 5000;
  const t = Date.now();
  await mgr.flushPersists!(100);
  assert.ok(Date.now() - t < 1000, "待ち切れない時は上限で戻る");
});

test("C5: 行が 0 件・決まらない時、create は理由つきで断り、記録は作らない。agentId 無しの記録は使う session に数える", async () => {
  const { pickAgentRow, NO_AGENT_REASON, AGENT_UNDECIDED_REASON } = await import("../src/named-agents.js");
  const mk = (rows: { id: string; name: string; kind: "claude" | "codex" }[]) => ({
    namedAgentInfo: (id: string) => rows.find((r) => r.id === id) ?? null,
    pickAgent: (rec: { agentId?: string | undefined; agent?: string | undefined; anyIfSingle?: boolean }) => pickAgentRow(rows.map((r) => ({ ...r, createdAt: "x" })), rec),
  });
  {
    const { mgr } = setup(mk([]));
    await assert.rejects(mgr.create({ name: "z0", agent: "claude" }), new RegExp(NO_AGENT_REASON));
    await assert.rejects(stat(join(dir, "ws", "z0")));
  }
  {
    const { mgr } = setup(mk([{ id: "a-1", name: "a1", kind: "claude" }, { id: "a-2", name: "a2", kind: "claude" }]));
    await assert.rejects(mgr.create({ name: "z1", agent: "claude" }), new RegExp(AGENT_UNDECIDED_REASON));
  }
  {
    // agentId の無い記録: 行（種類 claude が 1 件）を使う session に数える。0 件でも restore は落ちず記録は消えない
    await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("old")]));
    const { mgr } = setup({ ...mk([{ id: "a-1", name: "a1", kind: "claude" }]), namedLaunch: () => undefined });
    await mgr.restore();
    assert.deepEqual(mgr.sessionsUsingAgent("a-1"), ["old"]);
    const { mgr: m0 } = setup(mk([]));
    await m0.restore();
    assert.equal((JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[]).length, 1);
  }
});

test("setAgent: 止まっている session（startConversation が走らない道）の入れ替えでも、使用量の世代を進める（onUsageEpoch）", async () => {
  const epochs: string[] = [];
  const { mgr } = setup({ namedAgentInfo: swInfo, namedLaunch: swLaunch, onUsageEpoch: (n: string) => void epochs.push(n) });
  await mgr.create({ name: "pm1", agentId: "a-work", start: false });
  epochs.length = 0;
  const r = await mgr.setAgent("pm1", "a-work2", { refusal: ok });
  assert.equal(r.changed, true);
  assert.equal(r.restarted, false, "起こさない道");
  assert.deepEqual(epochs, ["pm1"]);
  await mgr.setAgent("pm1", "a-work2", { refusal: ok }); // 変わらない時は進めない
  assert.deepEqual(epochs, ["pm1"]);
});
