/**
 * starting → connected になった時、一覧を取り直す知らせ（onStateChange。daemon は sessionsChanged の reason changed へ流す）が 1 回出る。
 * claude（偽の子）と codex（偽の codex を実際の pty wrapper に通す）の両方で、作成・起こし直し・スリープからの復帰・リセッション・
 * center の再起動（新しい supervisor で続きの起動）・異常終了の後の自動の起こし直しを見る。呼び手が自分で知らせる starting・stopped では出さない。
 */
import { ensureWrapperBinary } from "./helpers/wrapper-binary.js";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodexAdapter } from "../src/agents/codex/adapter.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createInputLock } from "../src/input-lock.js";
import { createRemoteControlSupervisor, type ChildLike, type RcStatus, type RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";
import { testTmp } from "./helpers/test-tmp.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`until: タイムアウト（${what}）`);
    await sleep(20);
  }
}

const work = mkdtempSync(join(testTmp(), "tmp-connected-notify-"));
test.after(() => rmSync(work, { recursive: true, force: true }));

/** 知らせの控え（state だけ）。 */
type Notes = string[];
const noteOf = (notes: Notes) => (_n: string, st: RcStatus) => void notes.push(st.state);
const count = (notes: Notes, state: string): number => notes.filter((s) => s === state).length;

/** 起動を 1 回して connected を待ち、connected の知らせがちょうど 1 回増え、呼び手の starting は知らせない事を確かめる。 */
async function expectOneConnected(sup: RemoteControlSupervisor, name: string, notes: Notes, what: string, go: () => Promise<unknown>, ready?: () => void): Promise<void> {
  const before = count(notes, "connected");
  const startingBefore = count(notes, "starting");
  await go();
  ready?.();
  await until(() => sup.status(name).state === "connected", `${what}: connected`);
  await sleep(150);
  assert.equal(count(notes, "connected") - before, 1, `${what}: connected の知らせは 1 回（${notes.join(",")}）`);
  assert.equal(count(notes, "starting") - startingBefore, 0, `${what}: 呼び手が始めた starting は知らせない（${notes.join(",")}）`);
}

// ---- claude（偽の子。Connected の行で準備完了） ----

class FakeChild extends EventEmitter implements ChildLike {
  pid: number | undefined = 3000 + Math.floor(Math.random() * 1000);
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin: Writable = new Writable({ write: (_c, _e, cb) => cb() });
  kill(sig: NodeJS.Signals | number = "SIGTERM"): boolean {
    setImmediate(() => this.exitNow(null, sig));
    return true;
  }
  exitNow(code: number | null, sig: NodeJS.Signals | number | null): void {
    this.emit("exit", code, sig);
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit("close", code, sig));
  }
}

test("claude: 作成・起こし直し・スリープからの復帰・リセッション・center の再起動・異常終了の後に、connected の知らせが 1 回ずつ出る", async () => {
  const dir = mkdtempSync(join(work, "claude-"));
  const cfg = parseConfig({ projects: [{ name: "c1", path: dir }], remoteControl: { claude: "fake-claude", restartDelayMs: 30, maxRestarts: 3, stopGraceMs: 80 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const children: FakeChild[] = [];
  const spawnImpl = (): FakeChild => {
    const c = new FakeChild();
    children.push(c);
    return c;
  };
  const connect = (): void => void children.at(-1)!.stdout.write("Remote Control: Connected\n");
  const notes: Notes = [];
  const make = () => createRemoteControlSupervisor({ config: cfg, log: () => {}, spawnImpl, onStateChange: noteOf(notes) });
  let sup = make();
  try {
    await expectOneConnected(sup, "c1", notes, "作成", () => sup.start("c1", { prompt: "はじめ" }), connect);
    // 起こし直し（restartSession）: 止めて続きで起動
    await sup.stop("c1");
    assert.equal(count(notes, "stopped"), 0, "呼び手が止めた stopped は知らせない");
    await expectOneConnected(sup, "c1", notes, "起こし直し", () => sup.start("c1", { resume: true }), connect);
    // スリープからの復帰: 止めて、続きで指示を付けて起動
    await sup.stop("c1");
    await expectOneConnected(sup, "c1", notes, "スリープからの復帰", () => sup.start("c1", { resume: true, prompt: "起きた" }), connect);
    // リセッション: 止めて、新しい会話で指示を付けて起動
    await sup.stop("c1");
    await expectOneConnected(sup, "c1", notes, "リセッション", () => sup.start("c1", { prompt: "引継ぎ" }), connect);
    // center の再起動: 新しい supervisor で続きの起動
    await sup.shutdown();
    sup = make();
    await expectOneConnected(sup, "c1", notes, "center の再起動", () => sup.start("c1", { resume: true }), connect);
    // 異常終了: 起こし直しの予約（connected → starting）を 1 回、次の connected を 1 回知らせる
    const startingBefore = count(notes, "starting");
    const connectedBefore = count(notes, "connected");
    const n = children.length;
    children.at(-1)!.exitNow(1, null);
    await until(() => children.length > n, "自動の起こし直し");
    connect();
    await until(() => sup.status("c1").state === "connected", "自動の起こし直しで connected");
    await sleep(150);
    assert.equal(count(notes, "starting") - startingBefore, 1, `異常終了の starting は 1 回（${notes.join(",")}）`);
    assert.equal(count(notes, "connected") - connectedBefore, 1, `異常終了の後の connected は 1 回（${notes.join(",")}）`);
    // 同じ値では何度も出さない（Connected の行が重ねて来ても増えない）
    const total = notes.length;
    connect();
    await sleep(100);
    assert.equal(notes.length, total, "値が変わらなければ知らせない");
  } finally {
    await sup.shutdown();
  }
});

// ---- codex（偽の codex を実際の pty wrapper に通す） ----

const fake = join(work, "fake-codex.mjs");
copyFileSync(fileURLToPath(new URL("./helpers/fake-codex.mjs", import.meta.url)), fake);
chmodSync(fake, 0o755);
const SCENE_ID = "019b7ca9-91ad-7001-8000-000010000000";

test("codex: 作成・起こし直し・スリープからの復帰・リセッション・center の再起動の後に、connected の知らせが 1 回ずつ出る", async () => {
  const wrapperPath = ensureWrapperBinary();
  const dir = mkdtempSync(join(work, "codex-"));
  const proj = join(dir, "proj");
  mkdirSync(proj, { recursive: true });
  const saved = { ...process.env };
  Object.assign(process.env, { CODEX_HOME: join(dir, "home"), FAKE_CODEX_SCENE: "turn", FAKE_CODEX_SCENES_DIR: fileURLToPath(new URL("./fixtures/codex/scenes/", import.meta.url)), FAKE_CODEX_RECORD: join(dir, "rec.json"), FAKE_CODEX_BG: join(dir, "bg.pid"), FAKE_CODEX_LOG: join(dir, "fake.log") });
  const cfg = parseConfig({ remoteControl: { restartDelayMs: 50, maxRestarts: 3, stopGraceMs: 400 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const notes: Notes = [];
  const make = (): RemoteControlSupervisor => {
    const lock = createInputLock({ log: () => {} });
    const core = createCore({ inputLocked: lock.isLocked });
    const sup = createRemoteControlSupervisor({
      config: cfg,
      log: () => {},
      adapters: { codex: createCodexAdapter({ intervalMs: 40, log: () => {} }) },
      executables: { codex: { path: fake, source: "test" } },
      wrapper: { core, tokens: createSessionTokens(), path: wrapperPath, mcpUrl: () => null },
      inputLock: lock,
      onStateChange: noteOf(notes),
    });
    sup.add({ name: "x1", path: proj, spawn: "same-dir", permissionMode: "default", autostart: false }, { wrapper: true, agent: "codex" });
    return sup;
  };
  let sup = make();
  try {
    await expectOneConnected(sup, "x1", notes, "作成", () => sup.start("x1", { prompt: "はじめ" }));
    await sup.stop("x1");
    assert.equal(count(notes, "stopped"), 0, "呼び手が止めた stopped は知らせない");
    process.env.FAKE_CODEX_SCENE = "resume";
    await expectOneConnected(sup, "x1", notes, "起こし直し", () => sup.start("x1", { resume: true, conversationId: SCENE_ID }));
    await sup.stop("x1");
    await expectOneConnected(sup, "x1", notes, "スリープからの復帰", () => sup.start("x1", { resume: true, conversationId: SCENE_ID, prompt: "起きた" }));
    await sup.stop("x1");
    process.env.FAKE_CODEX_SCENE = "turn";
    await expectOneConnected(sup, "x1", notes, "リセッション", () => sup.start("x1", { prompt: "引継ぎ" }));
    await sup.shutdown();
    sup = make();
    process.env.FAKE_CODEX_SCENE = "resume";
    await expectOneConnected(sup, "x1", notes, "center の再起動", () => sup.start("x1", { resume: true, conversationId: SCENE_ID }));
  } finally {
    await sup.shutdown();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

// ---- center の内側で起きる起動（fallback・異常終了の後の起こし直し）の知らせ ----

/** 知らせの控え（state・sessionUrl・lastError）。 */
type Shown = { state: string; sessionUrl: string | null; lastError: string | null };
function claudeSup(name: string): { sup: RemoteControlSupervisor; children: FakeChild[]; shown: Shown[] } {
  const dir = mkdtempSync(join(work, `${name}-`));
  const cfg = parseConfig({ projects: [{ name, path: dir }], remoteControl: { claude: "fake-claude", restartDelayMs: 30, maxRestarts: 3, stopGraceMs: 80 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const children: FakeChild[] = [];
  const shown: Shown[] = [];
  const sup = createRemoteControlSupervisor({
    config: cfg,
    log: () => {},
    spawnImpl: () => {
      const c = new FakeChild();
      children.push(c);
      return c;
    },
    onStateChange: (_n, st) => void shown.push({ state: st.state, sessionUrl: st.sessionUrl ?? null, lastError: st.lastError ?? null }),
  });
  return { sup, children, shown };
}

test("claude: --continue の失敗で素の起動へ切り替える時、消えた URL・終了の理由を 1 回知らせる", async () => {
  const { sup, children, shown } = claudeSup("fb1");
  try {
    await sup.start("fb1", { resume: true });
    children[0]!.stdout.write("https://claude.ai/code/session_abc123\n");
    await until(() => sup.status("fb1").sessionUrl !== null, "URL");
    await sleep(50);
    const before = shown.length;
    children[0]!.stdout.write("No conversation found\n");
    await sleep(50);
    children[0]!.exitNow(1, null);
    await until(() => children.length === 2, "素の起動へ fallback");
    await sleep(150);
    const after = shown.slice(before);
    assert.equal(after.length, 1, `fallback の知らせは 1 回（${JSON.stringify(after)}）`);
    assert.deepEqual(after[0], { state: "starting", sessionUrl: null, lastError: null });
    assert.deepEqual(shown.at(-1), { state: sup.status("fb1").state, sessionUrl: sup.status("fb1").sessionUrl, lastError: sup.status("fb1").lastError ?? null }, "最後の知らせが今の値");
  } finally {
    await sup.shutdown();
  }
});

test("claude: 異常終了の後の起こし直しで消えた lastError を 1 回知らせる（同じ値では重ねない）", async () => {
  const { sup, children, shown } = claudeSup("rs1");
  try {
    await sup.start("rs1");
    children[0]!.stdout.write("boom\n");
    await sleep(50);
    children[0]!.exitNow(1, null);
    await until(() => children.length === 2, "自動の起こし直し");
    await sleep(150);
    assert.equal(sup.status("rs1").lastError, undefined, "起動で lastError は消える");
    assert.deepEqual(
      shown,
      [
        { state: "starting", sessionUrl: null, lastError: "接続前に終了: boom" },
        { state: "starting", sessionUrl: null, lastError: null },
      ],
      `予約と起動の知らせが 1 回ずつ（${JSON.stringify(shown)}）`,
    );
    children[1]!.stdout.write("Remote Control: Connected\n");
    await until(() => sup.status("rs1").state === "connected", "connected");
    await sleep(100);
    assert.deepEqual(shown.at(-1), { state: "connected", sessionUrl: null, lastError: null });
    assert.equal(shown.length, 3);
  } finally {
    await sup.shutdown();
  }
});

test("claude: 異常終了の後の起こし直しが早い段階で失敗した時（wrapper の設定が無い）、error を 1 回知らせる", async () => {
  const dir = mkdtempSync(join(work, "ew1-"));
  const proj = join(dir, "proj");
  mkdirSync(proj, { recursive: true });
  const cfg = parseConfig({ remoteControl: { claude: "fake-claude", restartDelayMs: 30, maxRestarts: 3, stopGraceMs: 80 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const children: FakeChild[] = [];
  const shown: Shown[] = [];
  const lock = createInputLock({ log: () => {} });
  const core = createCore({ inputLocked: lock.isLocked });
  const supOpts: Parameters<typeof createRemoteControlSupervisor>[0] = {
    config: cfg,
    log: () => {},
    spawnImpl: () => {
      const c = new FakeChild();
      children.push(c);
      return c;
    },
    wrapper: { core, tokens: createSessionTokens(), path: join(dir, "fake-wrapper"), mcpUrl: () => null },
    inputLock: lock,
    onStateChange: (_n, st) => void shown.push({ state: st.state, sessionUrl: st.sessionUrl ?? null, lastError: st.lastError ?? null }),
  };
  const sup = createRemoteControlSupervisor(supOpts);
  sup.add({ name: "ew1", path: proj, spawn: "same-dir", permissionMode: "default", autostart: false }, { wrapper: true });
  try {
    await sup.start("ew1");
    await until(() => children.length === 1, "最初の起動");
    assert.equal(shown.length, 0, "呼び手が始めた起動は知らせない");
    // 起こし直しの時には wrapper の設定が無い
    delete supOpts.wrapper;
    children[0]!.exitNow(1, null);
    await until(() => sup.status("ew1").state === "error", "起こし直しの失敗");
    await sleep(150);
    assert.equal(children.length, 1, "子は起動されない");
    const last = shown.at(-1);
    assert.deepEqual(last, { state: "error", sessionUrl: null, lastError: "起動失敗: wrapper の設定が無い" }, `error を知らせる（${JSON.stringify(shown)}）`);
    assert.equal(shown.filter((s) => s.state === "error").length, 1, `error の知らせは 1 回（${JSON.stringify(shown)}）`);
  } finally {
    await sup.shutdown();
  }
});
