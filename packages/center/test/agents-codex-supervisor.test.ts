/**
 * 偽の codex（test/helpers/fake-codex.mjs。実物から取った場面を再生する）を、実際の pty wrapper と本体（remote-control.ts）に通す。
 * 起動 → 準備完了 → 指示が届く（入力の停止が解ける）→ 作業中 → 許可待ち → 待機中 → 停止（裏の command が残らない）→ 会話の id を指定した再開 → 自動の再起動。
 */
import { ensureWrapperBinary } from "./helpers/wrapper-binary.js";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { reduceActivity, viewOf, type ActivityState } from "../src/agents/activity.js";
import { createCodexAdapter } from "../src/agents/codex/adapter.js";
import { codexSendText } from "../src/agents/codex/notice.js";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import type { AgentEvent } from "../src/agents/types.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createInputLock } from "../src/input-lock.js";
import { createRemoteControlSupervisor, type RemoteControlSupervisor } from "../src/remote-control.js";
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

const work = mkdtempSync(join(testTmp(), "tmp-sup-"));
test.after(() => process.env.SUP_DEBUG || rmSync(work, { recursive: true, force: true }));
const fake = join(work, "fake-codex.mjs");
copyFileSync(fileURLToPath(new URL("./helpers/fake-codex.mjs", import.meta.url)), fake);
chmodSync(fake, 0o755);
const wrapperPath = ensureWrapperBinary();
const SCENE_ID = "019b7ca9-91ad-7001-8000-000010000000"; // turn の会話
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

interface Rig {
  sup: RemoteControlSupervisor;
  lock: ReturnType<typeof createInputLock>;
  acts: string[];
  events: AgentEvent[];
  outcomes: string[];
  logs: string[];
  /** 起動ごとの引数（fake の記録）。 */
  record: () => { argv: string[]; env: Record<string, string>; pid: number };
  bgPid: () => number;
  fakeLog: () => string;
  close: () => Promise<void>;
}

function rig(name: string, scene: string, extra: Partial<Parameters<typeof createRemoteControlSupervisor>[0]> = {}, mcpUrl: string | null = null): Rig {
  const dir = mkdtempSync(join(work, `${name}-`));
  const home = join(dir, "home");
  const proj = join(dir, "proj");
  mkdirSync(proj, { recursive: true });
  const saved = { ...process.env };
  Object.assign(process.env, { CODEX_HOME: home, FAKE_CODEX_SCENE: scene, FAKE_CODEX_SCENES_DIR: fileURLToPath(new URL("./fixtures/codex/scenes/", import.meta.url)), FAKE_CODEX_RECORD: join(dir, "rec.json"), FAKE_CODEX_BG: join(dir, "bg.pid"), FAKE_CODEX_LOG: join(dir, "fake.log") });
  const logs: string[] = [];
  const cfg = parseConfig({ conversationView: false, remoteControl: { restartDelayMs: 50, maxRestarts: 3, stopGraceMs: 400 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const lock = createInputLock({ log: (m) => logs.push(m) });
  const core = createCore({ inputLocked: lock.isLocked });
  const hub = createAgentEventHub();
  const acts: string[] = [];
  const events: AgentEvent[] = [];
  const outcomes: string[] = [];
  let state: ActivityState | null = null;
  hub.subscribe((_n, es) => {
    events.push(...es);
    state = reduceActivity(state, es, Date.now()).state;
    const a = viewOf(state).activity;
    if (acts.at(-1) !== a) acts.push(a);
  });
  const sup = createRemoteControlSupervisor({
    config: cfg,
    log: (m) => logs.push(m),
    adapters: { codex: createCodexAdapter({ intervalMs: 40, log: (m) => logs.push(m) }) },
    executables: { codex: { path: fake, source: "test" } },
    wrapper: { core, tokens: createSessionTokens(), path: wrapperPath, mcpUrl: () => mcpUrl },
    inputLock: lock,
    onAgentEvents: (n, es) => hub.publish(n, es),
    onPromptOutcome: (_n, o) => outcomes.push(o),
    ...extra,
  });
  sup.add({ name, path: proj, spawn: "same-dir", permissionMode: "default", autostart: false }, { wrapper: true, agent: "codex" });
  return {
    sup,
    lock,
    acts,
    events,
    outcomes,
    logs,
    record: () => JSON.parse(readFileSync(join(dir, "rec.json"), "utf8")),
    bgPid: () => Number(readFileSync(join(dir, "bg.pid"), "utf8")),
    fakeLog: () => (existsSync(join(dir, "fake.log")) ? readFileSync(join(dir, "fake.log"), "utf8") : ""),
    close: async () => {
      if (process.env.SUP_DEBUG) writeFileSync(join(dir, "debug.txt"), `${logs.join("\n")}\nACTS ${acts.join(">")} ${events.map((e) => e.type).join(",")}`);
      await sup.shutdown();
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    },
  };
}

test("codex: 起動 → 準備完了 → 指示が届く（入力の停止が解ける）→ 作業中 → 待機中 → 停止（裏の command が残らない）", async () => {
  const r = rig("s1", "turn");
  try {
    r.lock.lock("s1");
    const st = await r.sup.start("s1", { prompt: "P1 最初の指示" });
    assert.ok(["starting", "connected"].includes(st.state));
    assert.ok(r.lock.isLocked("s1"), "指示が記録に書かれるまでは入力を止める");
    await until(() => r.sup.status("s1").state === "connected" && r.sup.status("s1").ready === true, "準備完了");
    await until(() => r.outcomes.includes("released"), "指示が記録に書かれた");
    assert.equal(r.lock.isLocked("s1"), false, "指示が書かれたので入力の停止が解ける");
    assert.deepEqual(r.outcomes, ["released"]);
    await until(() => r.acts.join(">").includes("working>idle"), "作業中 → 待機中");
    assert.ok(r.events.some((e) => e.type === "conversation" && e.conversationId === SCENE_ID), "会話の id（題名から）");
    assert.ok(r.events.some((e) => e.type === "user-message"), "利用者の発言は user-message で届く");
    // 引数: 指示は `--` の後。本文は status・log に出ない
    const rec = r.record();
    assert.equal(rec.argv.at(-1), "P1 最初の指示");
    assert.equal(rec.argv.at(-2), "--");
    assert.ok(!JSON.stringify(r.sup.status("s1").args).includes("P1 最初の指示"));
    assert.ok(!r.logs.join("\n").includes("P1 最初の指示"));
    // 止める: pty を閉じて止める。裏の command は残らない
    const bg = r.bgPid();
    assert.ok(alive(bg));
    const stopped = await r.sup.stop("s1");
    assert.equal(stopped.state, "stopped");
    await until(() => !alive(bg), "裏の command が止まる", 5000);
    const fl = r.fakeLog();
    assert.ok(/EOF|EIO/.test(fl), fl);
    assert.ok(!/SIGTERM|SIGINT/.test(fl), `signal を送らない: ${fl}`);
  } finally {
    await r.close();
  }
});

test("codex: 作業中 → 許可待ち（送れない）→ 待機中", async () => {
  const r = rig("s2", "permission-allow");
  try {
    await r.sup.start("s2", { prompt: "P2 許可が要る指示" });
    await until(() => r.acts.includes("needs-input"), "許可待ち");
    assert.equal(codexSendText("x", "needs-input").send, false, "許可待ちには送らない");
    await until(() => r.acts.at(-1) === "idle" && r.acts.includes("needs-input"), "許可の後に待機中");
    assert.ok(r.acts.indexOf("working") < r.acts.indexOf("needs-input"));
  } finally {
    await r.close();
  }
});

test("codex: 会話の id を指定した再開（記録が在れば resume <id>、無ければ新しい会話）", async () => {
  const r = rig("s3", "turn");
  try {
    await r.sup.start("s3", { prompt: "P3 はじめ" });
    await until(() => r.events.some((e) => e.type === "conversation"), "会話の id");
    await until(() => r.acts.join(">").includes("working>idle"), "待機中");
    await r.sup.stop("s3");
    // 同じ会話を、id を指定して続ける（場面は resume。記録の file の id は指定した id に入れ替わる）
    process.env.FAKE_CODEX_SCENE = "resume";
    await r.sup.start("s3", { resume: true, conversationId: SCENE_ID });
    await until(() => r.sup.status("s3").state === "connected", "再開で接続");
    const rec = r.record();
    assert.deepEqual(rec.argv.slice(0, 2), ["resume", SCENE_ID]);
    assert.ok(!rec.argv.includes("--last"));
    await r.sup.stop("s3");
    // 記録の無い id は、起動を失敗にせず新しい会話にする
    await r.sup.start("s3", { resume: true, conversationId: "019b7ca9-ffff-7001-8000-0000deadbeef" });
    await until(() => r.sup.status("s3").state === "connected", "新しい会話で接続");
    assert.notEqual(r.record().argv[0], "resume");
    assert.ok(r.logs.some((l) => l.includes("新しい会話で起動")));
  } finally {
    await r.close();
  }
});

test("codex: 子が落ちたら自動で再起動し、いまの会話の id を指定して続ける", async () => {
  const r = rig("s4", "turn");
  try {
    await r.sup.start("s4", { prompt: "P4 はじめ" });
    await until(() => r.events.some((e) => e.type === "conversation" && e.conversationId === SCENE_ID), "会話の id");
    await until(() => r.acts.join(">").includes("working>idle"), "待機中");
    const pid = r.record().pid;
    process.env.FAKE_CODEX_SCENE = "resume";
    process.kill(pid, "SIGKILL");
    await until(() => r.sup.status("s4").restarts >= 1 && r.sup.status("s4").state === "connected" && r.record().pid !== pid, "自動の再起動");
    assert.deepEqual(r.record().argv.slice(0, 2), ["resume", SCENE_ID]);
  } finally {
    await r.close();
  }
});

test("codex: MCP と system 指示を codex の形で渡す。鍵は環境変数だけで渡り、引数・log・status に出ない。bantou-messenger は付けない", async () => {
  const seen: { url: string; headers: IncomingHttpHeaders }[] = [];
  const srv = createServer((req, res) => {
    seen.push({ url: req.url ?? "", headers: req.headers });
    req.resume();
    res.end("{}");
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const USER_KEY = "user-key-5f3a91";
  const MEM_KEY = "mem-key-77c2d0";
  const r = rig(
    "s5",
    "turn",
    {
      mcpOf: () => ({
        servers: {
          "user-x": { type: "http", url: `${base}/user`, headers: { "X-Key": "${BANTOU_MCP_SECRET_0}" } },
          "bantou-messenger": { type: "stdio", command: "npx", args: ["messenger"] },
        },
        env: { BANTOU_MCP_SECRET_0: USER_KEY },
        allow: [],
        deny: [],
        coordinator: false,
        attached: [],
        skipped: [],
      }),
      memoryOf: () => ({ type: "http", url: `${base}/memory`, headers: { Authorization: `Bearer ${MEM_KEY}` } }),
      systemInstructions: { build: (c) => `SYSTEM-TEXT for ${c.session} memory=${c.memory} resession=${c.resession}`, labels: [] },
    },
    `${base}/mcp/session`,
  );
  try {
    await r.sup.start("s5", { prompt: "P5" });
    await until(() => seen.length >= 3, "MCP への接続");
    const rec = r.record();
    const token = rec.env.BANTOU_SESSION_TOKEN;
    assert.ok(token && token.length > 8);
    const by = (u: string) => seen.find((x) => x.url === u)?.headers;
    assert.equal(by("/mcp/session")?.authorization, `Bearer ${token}`);
    assert.equal(by("/mcp/session")?.["x-bantou-session"], "s5");
    assert.equal(by("/memory")?.authorization, `Bearer ${MEM_KEY}`);
    assert.equal(by("/memory")?.["x-agent-id"], "s5");
    assert.equal(by("/user")?.["x-key"], USER_KEY);
    const argv = rec.argv.join("\n");
    for (const secret of [token, USER_KEY, MEM_KEY]) {
      assert.ok(!argv.includes(secret), "引数に鍵が出ない");
      assert.ok(!JSON.stringify(r.sup.status("s5")).includes(secret), "status に鍵が出ない");
      assert.ok(!r.logs.join("\n").includes(secret), "log に鍵が出ない");
    }
    assert.ok(!/mcp_servers\.bantou[-_]messenger/.test(argv), "bantou-messenger は付けない");
    for (const n of ["bantou", "memory", "user-x"]) assert.ok(argv.includes(`mcp_servers.${n}=`), n);
    // system 指示は会話を作る時に、developer_instructions として渡す。status には本文を出さない
    assert.ok(argv.includes("SYSTEM-TEXT for s5 memory=true resession=true"));
    assert.ok(!JSON.stringify(r.sup.status("s5").args).includes("SYSTEM-TEXT"));
  } finally {
    await r.close();
    srv.close();
  }
});

test("codex: 会話の id が分からない続きの起動は resume --last にせず、新しい会話で起こして log と状態に残す", async () => {
  const r = rig("s4", "turn");
  try {
    await r.sup.start("s4", { resume: true });
    await until(() => r.sup.status("s4").state === "connected", "新しい会話で接続");
    const argv = r.record().argv;
    assert.notEqual(argv[0], "resume");
    assert.ok(!argv.includes("--last"));
    assert.ok(r.logs.some((l) => l.includes("復帰できず") && l.includes("素の起動へ fallback")));
    assert.match(r.sup.status("s4").lastError ?? "", /復帰できなかった/);
  } finally {
    await r.close();
  }
});
