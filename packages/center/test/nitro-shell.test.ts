import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import WebSocket from "ws";
import type { DaemonControls } from "../src/center-bridge.js";
import { closeDaemonParts, createShutdown, HARD_EXIT_MARGIN_MS } from "../src/shutdown.js";
import { createWorkerTracker, workerTokenOf, WORKER_WS_PATH } from "../src/worker-ws.js";
import { startHttpServer } from "./helpers/nitro-http.js";

// center の殻（入口 src/cli.ts が node:http の server を持ち、Nitro の listener を載せる形）の決まり
const centerDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = "nitro-shell-test-token-0123456789";
let root = "";

after(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

test("終了の順（daemon）: remotes.close → coordChild.stop → contextUsage.stop → memoryEvents.close → supervisor・http・link・sleepGate を並べて待つ。失敗は全部待ってから投げる", async () => {
  const seen: string[] = [];
  let releaseSupervisor!: () => void;
  const p = closeDaemonParts({
    remotes: { close: () => void seen.push("remotes.close") },
    coordChild: { stop: () => void seen.push("coordChild.stop") },
    contextUsage: { stop: () => void seen.push("contextUsage.stop") },
    memoryEvents: { close: () => void seen.push("memoryEvents.close") },
    supervisor: {
      shutdown: () => {
        seen.push("supervisor.shutdown");
        return new Promise<void>((r) => (releaseSupervisor = r));
      },
    },
    http: {
      close: async () => {
        seen.push("http.close");
        throw new Error("http の後始末の失敗");
      },
    },
    link: { close: async () => void seen.push("link.close") },
    sleepGate: { close: async () => void seen.push("sleepGate.close") },
  });
  // supervisor の停止を待っている間に、http・link・sleepGate も始まっている（並べて待つ）
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seen, ["remotes.close", "coordChild.stop", "contextUsage.stop", "memoryEvents.close", "supervisor.shutdown", "http.close", "link.close", "sleepGate.close"]);
  releaseSupervisor();
  await assert.rejects(p, /http の後始末の失敗/);

  // stdio（http も統括の子も無い）でも同じ順
  const seen2: string[] = [];
  await closeDaemonParts({
    remotes: { close: () => void seen2.push("remotes") },
    coordChild: null,
    contextUsage: { stop: () => void seen2.push("contextUsage") },
    memoryEvents: { close: () => void seen2.push("memoryEvents") },
    supervisor: { shutdown: async () => void seen2.push("supervisor") },
    http: null,
    link: { close: async () => void seen2.push("link") },
    sleepGate: { close: async () => void seen2.push("sleepGate") },
  });
  assert.deepEqual(seen2, ["remotes", "contextUsage", "memoryEvents", "supervisor", "link", "sleepGate"]);
});

const fakeControls = (seen: string[], close: () => Promise<void>): DaemonControls => ({
  log: (m) => void seen.push(`log:${m}`),
  stopGraceMs: 1000,
  killAllSync: (sig) => void seen.push(`killAllSync:${sig}`),
  close,
});

test("終了の順（入口）: daemon の後始末 → node:http の server → Nitro の close → exit 0。2 度目は何もしない。ready の前は何もしない", async () => {
  const seen: string[] = [];
  const timers: number[] = [];
  const sd = createShutdown({
    closeServer: async () => void seen.push("closeServer"),
    closeNitro: async () => void seen.push("closeNitro"),
    exit: (code) => void seen.push(`exit:${code}`),
    setTimer: (_fn, ms) => {
      timers.push(ms);
      return { unref: () => undefined };
    },
  });
  await sd.run("SIGTERM");
  assert.deepEqual(seen, [], "ready（arm）の前は動かない");
  sd.arm(fakeControls(seen, async () => void seen.push("daemon.close")));
  await sd.run("SIGTERM");
  await sd.run("SIGINT");
  assert.deepEqual(seen, ["log:終了開始: SIGTERM", "closeServer", "daemon.close", "closeNitro", "log:終了", "exit:0"]);
  assert.deepEqual(timers, [1000 + HARD_EXIT_MARGIN_MS], "強制終了の timer は stopGraceMs + 5 秒");
});

test("終了（入口）: daemon の後始末が失敗しても server と Nitro を閉じて exit 0。間に合わなければ子に SIGKILL を送って exit 1", async () => {
  const seen: string[] = [];
  let fire: (() => void) | undefined;
  const sd = createShutdown({
    closeServer: async () => void seen.push("closeServer"),
    closeNitro: async () => void seen.push("closeNitro"),
    exit: (code) => void seen.push(`exit:${code}`),
    setTimer: (fn) => {
      fire = fn;
      return { unref: () => undefined };
    },
  });
  sd.arm(fakeControls(seen, async () => {
    throw new Error("子が止まらない");
  }));
  await sd.run("SIGHUP");
  assert.deepEqual(seen, ["log:終了開始: SIGHUP", "closeServer", "log:終了処理エラー: 子が止まらない", "closeNitro", "log:終了", "exit:0"]);

  seen.length = 0;
  const hung = createShutdown({
    closeServer: async () => void seen.push("closeServer"),
    closeNitro: async () => void seen.push("closeNitro"),
    exit: (code) => void seen.push(`exit:${code}`),
    setTimer: (fn) => {
      fire = fn;
      return { unref: () => undefined };
    },
  });
  hung.arm(fakeControls(seen, () => new Promise<void>(() => {})));
  void hung.run("SIGTERM");
  await new Promise((r) => setImmediate(r));
  fire!();
  assert.deepEqual(seen, ["log:終了開始: SIGTERM", "closeServer", "log:終了処理が間に合わず強制終了", "killAllSync:SIGKILL", "exit:1"]);
});

test("終了（入口）: 終了の途中でも既存の接続は閉じ、新しい接続は受けない。Nitro の close は daemon の後始末と server の両方を待ってから", async () => {
  const { request } = await import("node:http");
  const { connect } = await import("node:net");
  const { serveCenterHttp } = await import("../src/http-serve.js");
  const h = await serveCenterHttp((_req, res) => void res.writeHead(200).write("x"), {
    port: 0,
    bind: "127.0.0.1",
    token: TOKEN,
    log: () => {},
  } as never);
  const seen: string[] = [];
  let releaseDaemon!: () => void;
  let exited!: () => void;
  const done = new Promise<void>((r) => (exited = r));
  const sd = createShutdown({
    closeServer: () => h.closeServer(),
    closeNitro: async () => void seen.push("closeNitro"),
    exit: (code) => {
      seen.push(`exit:${code}`);
      exited();
    },
    setTimer: () => ({ unref: () => undefined }),
  });
  sd.arm(fakeControls(seen, () => new Promise<void>((r) => (releaseDaemon = r))));
  // 応答が終わらない既存の接続
  const open = await new Promise<import("node:http").IncomingMessage>((resolve) => request({ host: "127.0.0.1", port: h.port }, resolve).end());
  const closedConn = new Promise<void>((resolve) => {
    open.on("close", () => resolve());
    open.on("error", () => resolve());
    open.resume();
  });
  void sd.run("SIGTERM");
  await closedConn; // daemon の後始末は終わっていないのに、既存の接続は閉じる
  assert.deepEqual(seen.filter((m) => m !== "log:終了開始: SIGTERM"), [], "daemon の後始末の途中で Nitro は閉じない");
  const refused = await new Promise<boolean>((resolve) => {
    const s = connect(h.port, "127.0.0.1");
    s.once("connect", () => {
      s.destroy();
      resolve(false);
    });
    s.once("error", () => resolve(true));
  });
  assert.equal(refused, true, "終了の途中で新しい接続は受けない");
  releaseDaemon();
  await done;
  assert.deepEqual(seen.slice(-3), ["closeNitro", "log:終了", "exit:0"]);
  await h.closeContext();
});

test("入口の server: Nitro の listener を載せ、/ws/worker は入口が付けた口で受ける（派生 token で繋がり、書き込みを記録する）。知らない path は Nitro の 404 でなく前の形", async () => {
  const tracker = createWorkerTracker();
  const http = await startHttpServer({ createServer: () => assert.fail("呼ばれない"), workerTracker: tracker, port: 0, bind: "127.0.0.1", token: TOKEN, log: () => {} });
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${http.port}${WORKER_WS_PATH}?token=${workerTokenOf(TOKEN)}`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const noted = new Promise<string>((resolve) => tracker.onChange((id) => resolve(id)));
    ws.send(`${JSON.stringify({ "parent-id": "cap-a", at: new Date().toISOString() })}\n`);
    assert.equal(await noted, "cap-a");
    assert.equal(tracker.stateOf("cap-a"), "running");
    ws.close();

    const r = await fetch(`http://127.0.0.1:${http.port}/_nuxt/x.js`);
    assert.equal(r.status, 404);
    assert.equal(r.headers.get("content-type"), "application/json");
    assert.deepEqual(await r.json(), { error: "not found" });
    const ws404 = await fetch(`http://127.0.0.1:${http.port}${WORKER_WS_PATH}`);
    assert.equal(ws404.status, 404, "upgrade でない /ws/worker は今までどおり 404");
  } finally {
    await http.close();
  }
});

/** cli.ts を起こし、終わるまで待つ。stderr の最後の NITRO_LOADED= の値を返す。 */
function runCli(args: string[], env: NodeJS.ProcessEnv = {}): Promise<{ code: number | null; nitro: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ["--import", "tsx", "--import", "./test/helpers/nitro-probe.mjs", "src/cli.ts", ...args], {
      cwd: centerDir,
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, AGENT_MESSENGER_DISCOVERY: "off", ...env },
    });
    let stderr = "";
    c.stderr.setEncoding("utf8");
    c.stderr.on("data", (d: string) => (stderr += d));
    const t = setTimeout(() => {
      c.kill("SIGKILL");
      reject(new Error(`終わらない: ${args.join(" ")}\n${stderr}`));
    }, 30_000);
    c.once("exit", (code) => {
      clearTimeout(t);
      resolve({ code, nitro: /NITRO_LOADED=(yes|no)\s*$/.exec(stderr)?.[1] ?? "?", stderr });
    });
  });
}

test("入口: sub command（status-line・hook・memory・coordinator-mcp・stand-in・mcp）は Nitro を読まない。daemon（stdio）は読む", { timeout: 120_000 }, async () => {
  for (const sub of ["status-line", "hook", "memory", "coordinator-mcp", "stand-in", "mcp"]) {
    const r = await runCli([sub]);
    assert.equal(r.nitro, "no", `${sub} が Nitro を読んだ（exit ${r.code}）`);
  }
  // 引数の誤りは daemon を起こす前に終わる（Nitro を読まない）
  const bad = await runCli(["--transport", "tcp"]);
  assert.equal(bad.code, 2);
  assert.equal(bad.nitro, "no");

  // 対照: daemon（stdio）は Nitro を読み、stdin の EOF で終わる（exit 0）
  root = await mkdtemp(join(tmpdir(), "nitro-shell-"));
  const cfg = join(root, "center.json");
  await writeFile(cfg, JSON.stringify({ logDir: join(root, "logs"), remoteControl: { claude: process.execPath }, brokerUrl: "http://127.0.0.1:9" }));
  const d = await runCli(["--config", cfg]);
  assert.equal(d.nitro, "yes");
  assert.equal(d.code, 0, d.stderr);
  assert.match(d.stderr, /終了開始: stdin EOF/);
});
