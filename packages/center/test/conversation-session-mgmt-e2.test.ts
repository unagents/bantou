/**
 * E2-2g1: 端末の道の test（skip にした物）が持っていた session 管理の性質を、会話の道（本物の supervisor + 偽の stream の claude）で確かめる。
 * 1 create の event の順 2 restore で settings が起動に渡る 3 updateSettings の merge 4 outputStyle の解決
 * 5 update の失敗時の戻し 6 setAgent の断りと種類替えの確認 7 wake の standInTimeoutMs 8 restartFresh の登録消去待ち 9 rename の持ち越し
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { parseConfig } from "../src/config.js";
import { createEventHub, type SessionsEvent } from "../src/events.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { type SavedSession, type SessionManager } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { createCore } from "../src/core.js";
import { createSessionTokens } from "../src/session-auth.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-e2g1-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  rmSync(ROOT, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean | Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error("timeout");
    await sleep(10);
  }
};

let n = 0;
function rig(extra: Record<string, unknown> = {}, preSaved?: unknown[], cfgExtra: Record<string, unknown> = {}) {
  const dir = join(ROOT, `r${++n}`);
  const out = join(dir, "argv.json");
  const failFile = join(dir, "fail");
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs"), ...cfgExtra }, join(dir, "c.json"));
  const logs: string[] = [];
  const log = (m: string) => void logs.push(m);
  const events = createEventHub();
  const seen: SessionsEvent[] = [];
  events.subscribe((e) => seen.push(e));
  const make = () => {
    let mgr!: SessionManager;
    const sup = createRemoteControlSupervisor({
      config, log,
      spawnImpl: () => { throw new Error("端末の道の起動はしない"); },
      memoryOf: (name) => mgr.memoryOf(name),
      wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
    });
    mgr = createSessionManager({
      config, supervisor: sup, events,
      store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log),
      centerStore: createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), log),
      log, waitMs: 0,
      conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_ARGV_OUT: out, FAKE_FAIL_FILE: failFile } },
      ...extra,
    } as Parameters<typeof createSessionManager>[0]);
    cleanups.push(async () => { for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {}); await sup.shutdown(); });
    return mgr;
  };
  return { dir, out, failFile, config, logs, seen, events, make, saved: async (): Promise<SavedSession[]> => JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[], argv: () => JSON.parse(readFileSync(out, "utf8")) as { argv: string[] } };
}
const flag = (argv: string[], f: string): string[] => argv.flatMap((a, i) => (a === f ? [argv[i + 1]!] : []));

test("E2g1-1 create: event は created の 1 件。起動前に一覧へ載り、同名の同時 create は拒否。失敗した create・拒否された delete は通知しない。restore は restored", async () => {
  const r = rig();
  const mgr = r.make();
  const listed: string[][] = [];
  r.events.subscribe((e) => { if (e.reason === "created") listed.push(mgr.list().map((x) => x.name)); });
  const [ok, dup] = await Promise.allSettled([mgr.create({ name: "pm1" }), mgr.create({ name: "pm1" })]);
  assert.equal(ok.status, "fulfilled");
  assert.equal(dup.status, "rejected");
  assert.match(String((dup as PromiseRejectedResult).reason), /name が既に使われている: pm1/);
  assert.deepEqual(listed, [["pm1"]]);
  assert.ok(mgr.conversationOf?.("pm1"), "会話の道で起きる");
  await until(() => existsSync(r.out));
  assert.equal(((await mgr.list().find((s) => s.name === "pm1"))!).path, join(r.dir, "ws", "pm1"));
  assert.ok((await stat(join(r.dir, "ws", "pm1"))).isDirectory());
  await mgr.delete("pm1");
  const ev = () => r.seen.filter((e) => e.reason !== "changed");
  assert.deepEqual(ev(), [{ reason: "created", name: "pm1" }, { reason: "deleted", name: "pm1" }]);
  const store = createJsonListStore<SavedSession>(join(r.dir, "sessions.json"), () => {});
  await store.save([
    { name: "pm4", path: join(r.dir, "ws", "pm4"), permissionMode: "auto", conversation: true, createdAt: "t" },
    { name: "bad name", path: join(r.dir, "x"), permissionMode: "auto", createdAt: "t" },
  ] as SavedSession[]);
  await mgr.restore();
  assert.deepEqual(ev().slice(2), [{ reason: "restored", name: "pm4" }]);
});

test("E2g1-2 restore: 保存済みの settings（model・permission mode・addDirs・instructions）が会話の起動（argv）に渡り、未知項目は保持", async () => {
  const r = rig();
  const dirA = join(r.dir, "ws", "r1");
  await mkdir(dirA, { recursive: true });
  const store = createJsonListStore<SavedSession>(join(r.dir, "sessions.json"), () => {});
  await store.save([{ name: "r1", path: dirA, permissionMode: "plan", conversation: true, conversationId: "conv-9", settings: { instructions: "保存された指示", addDirs: ["/ref/one"], future: 1 }, agentConfig: { model: "opus" }, createdAt: "2026-01-01T00:00:00Z" }] as SavedSession[]);
  const mgr = r.make();
  await mgr.restore();
  await until(() => existsSync(r.out));
  const { argv } = r.argv();
  assert.deepEqual(flag(argv, "--resume"), ["conv-9"]);
  assert.deepEqual(flag(argv, "--permission-mode"), ["plan"]);
  assert.ok(argv.join(" ").includes('"additionalDirectories":["/ref/one"]'), "addDirs は --settings の additionalDirectories");
  assert.deepEqual(flag(argv, "--model"), ["opus"]);
  assert.ok(flag(argv, "--append-system-prompt").some((s) => s.includes("保存された指示")));
  assert.deepEqual(mgr.getSettings("r1").settings, { instructions: "保存された指示", addDirs: ["/ref/one"], future: 1 });
});

test("E2g1-3 updateSettings: 項目ごとのマージ（省略は変えない・null と instructions 空文字は削除・未知項目は保持）。保存し、起動し直さない", async () => {
  const r = rig();
  const mgr = r.make();
  await mgr.create({ name: "pm1", settings: { instructions: "旧", keep: { a: 1 } } as never });
  await until(() => existsSync(r.out));
  const startedAt = mgr.list().find((s) => s.name === "pm1")!;
  const read = async () => (await r.saved()).find((x) => x.name === "pm1")!;
  assert.deepEqual(await mgr.updateSettings("pm1", { instructions: "新" }), { name: "pm1", settings: { instructions: "新", keep: { a: 1 } } });
  assert.deepEqual((await read()).settings, { instructions: "新", keep: { a: 1 } });
  assert.deepEqual(await mgr.updateSettings("pm1", { other: 2 } as never), { name: "pm1", settings: { instructions: "新", keep: { a: 1 }, other: 2 } });
  assert.deepEqual((await mgr.updateSettings("pm1", { instructions: "" })).settings, { keep: { a: 1 }, other: 2 });
  await mgr.updateSettings("pm1", { instructions: "再設定" });
  assert.deepEqual((await mgr.updateSettings("pm1", { instructions: null, keep: null } as never)).settings, { other: 2 });
  assert.deepEqual((await mgr.updateSettings("pm1", { other: null } as never)).settings, {});
  assert.ok(!("settings" in (await read())));
  assert.equal(mgr.list().find((s) => s.name === "pm1")!.pid, startedAt.pid, "更新で起動し直さない");
});

const styleOf = (r: { dir: string }, name: string): string | null => {
  // 書く先は session の起点（#224: <path>/repo）
  const d = join(r.dir, "ws", name, "repo", ".claude", "output-styles");
  if (!existsSync(d)) return null;
  const fs = readdirSync(d);
  return fs.length ? readFileSync(join(d, fs[0]!), "utf8") : null;
};

test("E2g1-4 outputStyle: session の値があればそれ、無ければ center 共通（連結しない）。更新は次の起動から効く", async () => {
  const r = rig();
  const mgr = r.make();
  await mgr.restore();
  await mgr.updateCenterSettings({ outputStyle: "共通 style" });
  await mgr.create({ name: "a", settings: { outputStyle: "a の style" } });
  await mgr.create({ name: "b" });
  const a1 = styleOf(r, "a")!, b1 = styleOf(r, "b")!;
  assert.ok(a1.includes("a の style") && !a1.includes("共通 style"), a1);
  assert.ok(b1.includes("共通 style"), b1);
  await mgr.updateSettings("a", { outputStyle: null });
  assert.ok(styleOf(r, "a")!.includes("a の style"), "更新は次の起動から（起動中は書き直さない）");
  await mgr.restartFresh("a");
  assert.ok(styleOf(r, "a")!.includes("共通 style"));
  await mgr.updateCenterSettings({ outputStyle: "" });
  await mgr.restartFresh("a");
  assert.equal(styleOf(r, "a"), null);
  assert.deepEqual(mgr.getCenterSettings(), { settings: {} });
});

test("E2g1-5a update: 名前変更は新しい名前で resume 起動し、保存・list・event・remotes に反映。拒否は何も変えない", async () => {
  const renamed: [string, string][] = [];
  const r = rig({ renameRemoteSession: (o: string, nn: string) => void renamed.push([o, nn]) });
  const mgr = r.make();
  const created = await mgr.create({ name: "pm1" });
  await until(() => existsSync(r.out));
  r.seen.length = 0;
  const u = await mgr.update({ name: "pm1", newName: "pm2" });
  assert.equal(u.name, "pm2");
  assert.equal(u.path, created.path);
  assert.deepEqual(mgr.list().map((s) => s.name), ["pm2"]);
  assert.deepEqual((await r.saved()).map((s) => [s.name, s.path]), [["pm2", created.path]]);
  assert.deepEqual(renamed, [["pm1", "pm2"]]);
  assert.deepEqual(r.seen.filter((e) => e.reason !== "changed"), [{ reason: "updated", name: "pm2" }]);
  assert.ok(mgr.conversationOf?.("pm2"));
  await assert.rejects(mgr.update({ name: "pm2" }), /変更が無い/);
  await assert.rejects(mgr.update({ name: "pm2", newName: "a b" }), /英数字/);
});

test("E2g1-5b update: move の rename が失敗したら記録・名前・remotes を元に戻し、元の名前で起こし直す", async () => {
  const renamed: [string, string][] = [];
  const r = rig({ renameRemoteSession: (o: string, nn: string) => void renamed.push([o, nn]) });
  const mgr = r.make();
  const created = await mgr.create({ name: "pm1" });
  const target = join(r.dir, "busy");
  await mkdir(target, { recursive: true });
  await writeFile(join(target, "x"), "x");
  await assert.rejects(mgr.update({ name: "pm1", newName: "pm2", path: target, move: true }), /元に戻した/);
  assert.deepEqual(renamed, []);
  assert.deepEqual((await r.saved()).map((s) => [s.name, s.path]), [["pm1", created.path]]);
  assert.deepEqual(mgr.list().map((s) => s.name), ["pm1"]);
  assert.ok((await stat(created.path)).isDirectory());
  assert.ok(mgr.conversationOf?.("pm1"));
});

test("E2g1-5c update: 起動が失敗したら、フォルダの移動・remotes の付け替え・記録を戻して元の名前で起こし直す",  async () => {
  const renamed: [string, string][] = [];
  const r = rig({ renameRemoteSession: (o: string, nn: string) => void renamed.push([o, nn]) });
  const mgr = r.make();
  const created = await mgr.create({ name: "pm1" });
  await writeFile(join(created.path, "keep.txt"), "x");
  await until(() => existsSync(r.out));
  await writeFile(r.failFile, "1"); // 新しい起動は code 3 で終わる（起動の失敗）
  const np = join(r.dir, "moved");
  const err = await mgr.update({ name: "pm1", newName: "pm2", path: np, move: true }).then(() => null, (e: Error) => e);
  await rm(r.failFile, { force: true });
  assert.ok(err, "update は失敗する（起動が失敗）");
  assert.match(err!.message, /元に戻した/);
  assert.deepEqual(renamed, [["pm1", "pm2"], ["pm2", "pm1"]]);
  assert.equal(await readFile(join(created.path, "keep.txt"), "utf8"), "x");
  await assert.rejects(stat(np));
  assert.deepEqual((await r.saved()).map((s) => [s.name, s.path]), [["pm1", created.path]]);
  assert.deepEqual(mgr.list().map((s) => s.name), ["pm1"]);
});

test("E2-2i update: 起動が関門の答え待ち（非同期）なら update は待たずに戻り、後からの起動の失敗は一覧の error と理由で出る（戻しは起きない）", async () => {
  let release: (v: boolean) => void = () => {};
  let hold: Promise<boolean> | null = null;
  const trustStore = { trusts: async () => (hold ? await hold : true), add: async () => {} };
  const renamed: [string, string][] = [];
  const r = rig({ renameRemoteSession: (o: string, nn: string) => void renamed.push([o, nn]), conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_ARGV_OUT: join(ROOT, "gate-argv.json"), FAKE_FAIL_FILE: join(ROOT, "gate-fail") }, trustStore } });
  const mgr = r.make();
  await mgr.create({ name: "pm1" });
  await until(() => mgr.list()[0]!.state === "connected");
  await writeFile(join(ROOT, "gate-fail"), "1");
  hold = new Promise<boolean>((res) => (release = res));
  const u = await mgr.update({ name: "pm1", newName: "pm2" });
  assert.equal(u.name, "pm2", "関門の答えを待たずに update が成功で戻る");
  assert.deepEqual(renamed, [["pm1", "pm2"]], "戻しは起きない");
  assert.deepEqual(mgr.list().map((s) => [s.name, s.state]), [["pm2", "starting"]]);
  release(true);
  await until(() => mgr.list()[0]!.state === "error");
  assert.match(String(mgr.list()[0]!.lastError), /起動失敗/);
  assert.deepEqual((await r.saved()).map((s) => s.name), ["pm2"]);
  await rm(join(ROOT, "gate-fail"), { force: true });
});

test("E2g1-5d update: remotes の付け替えが失敗したら全部戻し、updated の event は出さない", async () => {
  const r = rig({ renameRemoteSession: () => { throw new Error("remotes 壊れ"); } });
  const mgr = r.make();
  await mgr.create({ name: "pm1" });
  r.seen.length = 0;
  await assert.rejects(mgr.update({ name: "pm1", newName: "pm2" }), /remotes 壊れ/);
  assert.deepEqual((await r.saved()).map((s) => s.name), ["pm1"]);
  assert.deepEqual(r.seen.filter((e) => e.reason !== "changed"), []);
  assert.deepEqual(mgr.list().map((s) => s.name), ["pm1"]);
});

const swInfo = (id: string) => (id === "a-work" ? { kind: "claude", name: "work-claude", isDefault: false } : id === "a-cx" ? { kind: "codex", name: "work-codex", isDefault: false } : id === "claude" || id === "codex" ? { kind: id, name: id, isDefault: true } : null);
const swLaunch = (id: string) => (id === "a-work" ? { executable: process.execPath, env: {} } : undefined);

test("E2g1-6a setAgent: refusal が理由を返すと、何も変えずに断る（記録・起動）", async () => {
  const r = rig({ namedAgentInfo: swInfo, namedLaunch: swLaunch });
  const mgr = r.make();
  await mgr.create({ name: "pm1" });
  await until(() => existsSync(r.out));
  await until(() => mgr.list()[0]!.state === "connected");
  // 会話の id の保存は非同期（connected の後）。保存が済むのを条件で待ってから比べる
  await until(async () => (await r.saved()).find((x) => x.name === "pm1")?.conversationId !== undefined);
  const before = await r.saved();
  const pid = mgr.list()[0]!.pid;
  for (const why of ["作業中は入れ替えられない", "リセッション・スリープの途中"]) {
    await assert.rejects(mgr.setAgent("pm1", "a-work", { refusal: () => why }), new RegExp(why.replace(/[()（）]/g, ".")));
  }
  assert.deepEqual(await r.saved(), before);
  assert.equal(mgr.list()[0]!.pid, pid);
  assert.equal(mgr.list()[0]!.agentId, "claude");
});

test("E2g1-6b setAgent: 種類が替わる時は確認が要る。動いている session は断る。眠っている session は記録を移し、会話の id を消す", async () => {
  const extra: Record<string, unknown> = { namedAgentInfo: swInfo, namedLaunch: swLaunch };
  const r = rig(extra);
  extra.agentStore = createJsonListStore<SavedSession>(join(r.dir, "agent-sessions.json"), () => {});
  const rec = (name: string, x: object = {}) => ({ name, path: join(r.dir, "ws", name), permissionMode: "auto", conversation: true, createdAt: "2026-01-01T00:00:00Z", ...x });
  await mkdir(join(r.dir, "ws", "sl"), { recursive: true });
  await mkdir(join(r.dir, "ws", "run"), { recursive: true });
  await writeFile(join(r.dir, "sessions.json"), JSON.stringify([rec("sl", { sleeping: true, conversationId: "c-s", agentConfig: { model: "opus" } }), rec("run")]));
  await writeFile(join(r.dir, "agent-sessions.json"), JSON.stringify([{ ...rec("cx"), agent: "codex", sleeping: true }]));
  await mkdir(join(r.dir, "bin"), { recursive: true });
  await writeFile(join(r.dir, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${join(r.dir, "bin")}:${oldPath}`;
  try {
    const mgr = r.make();
    await mgr.restore();
    await until(() => mgr.list().find((x) => x.name === "run")?.state === "connected");
    await until(async () => (await r.saved()).find((x) => x.name === "run")?.conversationId !== undefined);
    await assert.rejects(mgr.setAgent("sl", "a-cx", { refusal: () => null }), /会話は新しく始まる。確認が要る/);
    const before = await r.saved();
    assert.deepEqual(await r.saved(), before);
    const res = await mgr.setAgent("sl", "a-cx", { acknowledgeNewConversation: true, refusal: () => null });
    assert.equal(res.info.agent, "codex");
    assert.equal(res.info.model, null);
    assert.equal((await r.saved()).find((x) => x.name === "sl"), undefined);
    const moved = (JSON.parse(await readFile(join(r.dir, "agent-sessions.json"), "utf8")) as SavedSession[]).find((x) => x.name === "sl")!;
    assert.equal(moved.agent, "codex");
    assert.equal(moved.conversationId, undefined);
    assert.equal(moved.agentConfig, undefined);
  } finally {
    process.env.PATH = oldPath;
  }
});

test("E2g1-7 wake: 身代わりを外し終えるまで起動せず、待つのは standInTimeoutMs まで（過ぎたら log に残して起動）", async () => {
  const ev: string[] = [];
  const releases: (() => void)[] = [];
  const r = rig({
    standInTimeoutMs: 40,
    onSleepChange: (nm: string, sl: boolean) => {
      ev.push(`${nm}:${sl}`);
      return sl ? Promise.resolve() : new Promise<void>((res) => releases.push(res));
    },
  });
  const mgr = r.make();
  await mgr.create({ name: "pm1" });
  await until(() => existsSync(r.out));
  await mgr.sleep("pm1");
  rmSync(r.out, { force: true });
  const t0 = Date.now();
  const p = mgr.wake("pm1");
  // 身代わりを外す呼び出しが来るまで待つ（固定の 10ms だと、重い時はまだ来ていない）
  for (let i = 0; i < 400 && releases.length < 1; i++) await sleep(5);
  assert.equal(releases.length, 1);
  assert.ok(!existsSync(r.out), "身代わりを外し終えるまで起動しない");
  await p; // releases は呼ばない → 上限で抜ける
  assert.ok(Date.now() - t0 >= 30);
  await until(() => existsSync(r.out));
  assert.ok(r.logs.some((l) => l.includes("身代わりを外し終えるのを待ち切れない")));
  assert.deepEqual(ev, ["pm1:true", "pm1:false"]);
});

test("E2g1-8 restartFresh: 止めた claude の古い登録が消えるのを待ち（上限で抜ける）、その後に身代わりを置き、外してから起動する", async () => {
  const order: string[] = [];
  const ev: string[] = [];
  const releases: (() => void)[] = [];
  const r = rig({
    peerPresent: async () => { order.push("present"); return true; },
    peerGoneTimeoutMs: 50,
    peerGonePollMs: 10,
    onSleepChange: (nm: string, sl: boolean) => { ev.push(`${nm}:${sl}`); return sl ? Promise.resolve() : new Promise<void>((res) => releases.push(res)); },
  });
  const mgr = r.make();
  await mgr.create({ name: "pm1" });
  await until(() => existsSync(r.out));
  rmSync(r.out, { force: true });
  const p = mgr.restartFresh("pm1");
  await until(() => releases.length === 1);
  assert.ok(order.length >= 2, "登録の消去を繰り返し確かめた");
  assert.ok(!existsSync(r.out), "身代わりを外し終えるまで新しい claude を起動しない");
  releases[0]!();
  await p;
  await until(() => existsSync(r.out));
  assert.deepEqual(ev, ["pm1:true", "pm1:false"]);
  assert.ok(r.logs.some((l) => l.includes("古い登録が broker から消えない")));
});

test("E2g1-9 rename: 前の会話の id と agentConfig を新しい名前の起動に持ち越す（起きている session）", async () => {
  const r = rig();
  const ws = join(r.dir, "ws", "a");
  await mkdir(ws, { recursive: true });
  await writeFile(join(r.dir, "sessions.json"), JSON.stringify([{ name: "a", path: ws, permissionMode: "auto", conversation: true, conversationId: "conv-live", agentConfig: { model: "opus" }, createdAt: "2026-01-01T00:00:00Z" }]));
  const mgr = r.make();
  await mgr.restore();
  await until(() => existsSync(r.out));
  rmSync(r.out, { force: true });
  await mgr.update({ name: "a", newName: "b" });
  await until(() => existsSync(r.out));
  const { argv } = r.argv();
  assert.deepEqual(flag(argv, "--resume"), ["conv-live"]);
  assert.deepEqual(flag(argv, "--model"), ["opus"]);
  const sv = (await r.saved())[0]!;
  assert.equal(sv.name, "b");
  assert.deepEqual(sv.agentConfig, { model: "opus" });
  assert.equal(sv.conversationId, "conv-live");
});

test("E2g1-9b path の変更（起きている session）: 会話の id と agentConfig を落とさない", async () => {
  const r = rig();
  const ws = join(r.dir, "ws", "a");
  await mkdir(ws, { recursive: true });
  await writeFile(join(r.dir, "sessions.json"), JSON.stringify([{ name: "a", path: ws, permissionMode: "auto", conversation: true, conversationId: "conv-1", agentConfig: { model: "opus" }, createdAt: "2026-01-01T00:00:00Z" }]));
  const mgr = r.make();
  await mgr.restore();
  await until(() => existsSync(r.out));
  rmSync(r.out, { force: true });
  await mgr.update({ name: "a", path: join(r.dir, "moved") });
  await until(() => existsSync(r.out));
  const { argv } = r.argv();
  assert.deepEqual(flag(argv, "--resume"), ["conv-1"]);
  assert.deepEqual(flag(argv, "--model"), ["opus"]);
});


test("E2g1-6c setAgent: 動いている session の種類の入れ替えは（確認つきでも）断る", async () => {
  const r = rig({ namedAgentInfo: swInfo, namedLaunch: swLaunch });
  const mgr = r.make();
  await mgr.create({ name: "run" });
  await until(() => mgr.list()[0]!.state === "connected");
  await until(async () => (await r.saved()).find((x) => x.name === "run")?.conversationId !== undefined);
  const before = await r.saved();
  await assert.rejects(mgr.setAgent("run", "a-cx", { acknowledgeNewConversation: true, refusal: () => null }), /先にスリープさせてから/);
  assert.deepEqual(await r.saved(), before);
});
