/**
 * daemon-smoke の続き: 外部記憶（fake-memory）をつなぎ、偽の claude・偽の codex が session_resession を実際に呼んで、
 * スリープ → 起こす・リセッション・眠ったままの再起動、と、会話の持ち主の確認の画面で止まる場面を本物の center の process で通す。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createServer as createHttp } from "node:http";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { startFakeMemory, type FakeMemory } from "./fake-memory.js";
import { assertNoHostBroker, brokerEnv, cleanEnv, startFakeBroker, type FakeBroker } from "./center-env.js";
import { testTmp } from "./test-tmp.js";
import { noteWait, timeoutError, withDiag } from "./smoke-diag.js";

export interface Running {
  child: ChildProcess;
  logs: string[];
  exit: Promise<{ code: number | null; signal: string | null }>;
  url: string;
}
type Row = { name: string; agent: string; state: string; activity: string; sleeping: boolean; inputLocked: boolean };

export interface SmokeOpts {
  /** false = agents.json を置かない（移行の test が、自分で v1 などを置く）。既定 true */
  agentsFile?: boolean;
  /** false = center の env に CLAUDE_CONFIG_DIR を入れない（端末の既定の置き場の形。移行の test が「渡されない」事を見る） */
  claudeConfigDirEnv?: boolean;
}
export async function createSmoke(prefix: string, smokeOpts: SmokeOpts = {}) {
const centerDir = fileURLToPath(new URL("../..", import.meta.url));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const TOKEN = "smoke-test-token-0123456789";
const work = mkdtempSync(join(testTmp(), `tmp-smoke-${prefix}-`));
const pids = new Set<number>();
const broker = await startFakeBroker();
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** 自分が起こした PID だけを止め、全部終わった事を PID で確かめる。 */
const stopAll = async (): Promise<void> => {
  for (const p of pids) {
    try {
      process.kill(p, "SIGKILL");
    } catch {}
  }
  await until("起こした process が全部終わる", 10_000, () => [...pids].every((p) => !alive(p)));
  assert.deepEqual([...pids].filter(alive), [], "前の test の process が残っている");
};
after(async () => {
  await stopAll();
  console.log(`# 偽の broker への接続: ${broker.connections()}（host の broker へは渡していない）`);
  await broker.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

  async function until<T>(what: string, ms: number, fn: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> {
  noteWait(what);
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw await timeoutError(what);
    await sleep(40);
  }
}
const freePort = (): Promise<number> =>
  new Promise((res, rej) => {
    const s = createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

const bin = join(work, "bin");
mkdirSync(bin);
const fakeClaude = join(work, "fake-claude.mjs");
const fakeCodex = join(work, "fake-codex.mjs");
// 会話の道: 偽の claude は stream-json の偽物、偽の codex は app-server の偽物。center は path を実行するので、node で起こす shim を置く
const fixture = (n: string): string => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url));
writeFileSync(fakeClaude, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixture("fake-claude-supervisor.mjs"))} "$@"\n`);
writeFileSync(fakeCodex, `#!/bin/sh\n[ "$1" = "--version" ] && { echo "codex-cli 0.177.4"; exit 0; }\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixture("fake-codex-conversation.mjs"))} "$@"\n`);
chmodSync(fakeClaude, 0o755);
chmodSync(fakeCodex, 0o755);
copyFileSync(fileURLToPath(new URL("./fake-resession-call.mjs", import.meta.url)), join(work, "fake-resession-call.mjs"));
symlinkSync(fakeCodex, join(bin, "codex"));
const home = join(work, "home");
const stateDir = join(work, "state");
mkdirSync(home, { recursive: true });
mkdirSync(stateDir, { recursive: true });
// 0.1.111: 暗黙の claude・codex は無い。agents.json に 2 つの行（端末と同じログイン）を置く
if (smokeOpts.agentsFile !== false) writeFileSync(join(stateDir, "agents.json"), JSON.stringify({ version: 2, agents: ["claude", "codex"].map((k) => ({ id: k, name: k, kind: k, createdAt: "2026-01-01T00:00:00.000Z", home: "terminal" })) }));
const claudeRec = join(work, "claude-rec.jsonl");
const codexTurns = join(work, "codex-turns.jsonl");
const claudeUserOut = join(work, "claude-user.jsonl");
const claudeStdin = join(work, "claude-stdin.hex.smoke-owner");
const codexRec = join(work, "codex-rec.json");
const gateDir = join(work, "gate");
mkdirSync(gateDir, { recursive: true });
writeFileSync(claudeRec, "");
// macOS の一時チャットの偽の claude は本物の壁（sandbox-exec）の中で動き、記録の file に書けない。ここへ送らせ、起動の記録（claudeRec）だけに足す
const recSrv = createHttp((q, r) => {
  const chunks: Buffer[] = [];
  q.on("data", (d: Buffer) => chunks.push(d));
  q.on("end", () => {
    if (new URL(q.url ?? "/", "http://x").searchParams.get("f") === claudeRec) appendFileSync(claudeRec, Buffer.concat(chunks));
    r.end();
  });
});
await new Promise<void>((r) => recSrv.listen(0, "127.0.0.1", r));
after(() => void recSrv.close());
const recUrl = `http://127.0.0.1:${(recSrv.address() as { port: number }).port}`;


  let lastRunning: Running | undefined;
  /** test の本体を包む。落ちた時だけ、待っていた条件・一覧・log・偽の agent の引数を error に付ける。 */
  const guard = <T>(body: () => Promise<T>): Promise<T> => withDiag(() => ({ c: lastRunning, token: TOKEN, claudeRec, codexRec }), body);
  async function start(port: number, extraEnv: Record<string, string> = {}): Promise<Running> {
  // 会話の道は起動前に作業 dir の信頼を確かめる。test の作業 dir（work）を、claude・codex の信頼の記録に入れておく
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".claude", ".claude.json"), JSON.stringify({ projects: Object.fromEntries([work, ...trustedProj].map((d) => [d, { hasTrustDialogAccepted: true }])), oauthAccount: { accountUuid: "acc-B" } })); // 今の login（持ち主の確かめの test が、別の持ち主の会話の記録と見比べる）
  writeFileSync(join(home, ".codex", "config.toml"), [work, ...trustedProj].map((d) => `[projects."${d}"]\ntrust_level = "trusted"\n`).join(""));
  const cfgPath = join(stateDir, "center.json");
  writeFileSync(
    cfgPath,
    JSON.stringify({
      projects: [],
      remoteControl: { claude: fakeClaude, restartDelayMs: 50, maxRestarts: 3, stopGraceMs: 800 },
      logDir: join(work, "logs"),
      token: TOKEN,
      brokerUrl: broker.url,
    }),
  );
  const logs: string[] = [];
  const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "--config", cfgPath, "--transport", "http", "--port", String(port), "--bind", "127.0.0.1"], {
    cwd: centerDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: cleanEnv({
      ...brokerEnv(broker),
      SMOKE_TRACE: "1",
      HOME: home,
      CODEX_HOME: join(home, ".codex"),
      ...(smokeOpts.claudeConfigDirEnv === false ? {} : { CLAUDE_CONFIG_DIR: join(home, ".claude") }),
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      FAKE_ARGV_LOG: claudeRec,
      FAKE_REC_URL: recUrl,
      FAKE_USER_OUT: claudeUserOut,
      FAKE_CODEX_TURNS: codexTurns,
      FAKE_CODEX_REC: codexRec,
      FAKE_RESESSION: "1",
      ...extraEnv,
      FAKE_CLAUDE_STDIN_LOG: join(work, "claude-stdin.hex"),
      FAKE_CODEX_USAGE: "1",
      FAKE_CODEX_SCENE: "turn",
      FAKE_CODEX_SCENES_DIR: fileURLToPath(new URL("../fixtures/codex/scenes/", import.meta.url)),
      FAKE_CODEX_RECORD: codexRec,
      FAKE_CODEX_FRESH_ID: "1",
      FAKE_CODEX_GATE_DIR: gateDir,
    }),
  });
  if (child.pid) pids.add(child.pid);
  for (const s of [child.stdout, child.stderr]) {
    s?.setEncoding("utf8");
    s?.on("data", (d: string) => logs.push(d));
  }
  const exit = new Promise<{ code: number | null; signal: string | null }>((r) => child.once("exit", (code, signal) => r({ code, signal })));
  const url = `http://127.0.0.1:${port}`;
  await until("center の起動", 25_000, async () => {
    if (child.exitCode !== null) throw new Error(`center が終わった: ${logs.join("").slice(-1500)}`);
    try {
      return (await fetch(`${url}/graphql`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ query: "{sessions{reachable}}" }) })).ok;
    } catch {
      return false;
    }
  });
  lastRunning = { child, logs, exit, url };
  return lastRunning;
}

const BAD = /unhandledRejection|RangeError|uncaught|Maximum call stack/i;
function healthy(c: Running, where: string): void {
  assertNoHostBroker(c.logs.join(""), where);
  assert.equal(c.child.exitCode, null, `${where}: center が終わっている\n${c.logs.join("").slice(-1500)}`);
  assert.equal(c.child.signalCode, null, `${where}: center が signal で終わっている`);
  const bad = c.logs.join("").split("\n").filter((l) => BAD.test(l));
  assert.deepEqual(bad, [], `${where}: log に異常: ${bad.slice(0, 3).join(" | ")}`);
}

  async function gql<T = any>(c: Running, query: string, variables?: unknown): Promise<T> {
  const r = await fetch(`${c.url}/graphql`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ query, variables }) });
  const j = (await r.json()) as { data?: T; errors?: { message: string }[] };
  if (j.errors?.length) throw new Error(`graphql: ${j.errors.map((e) => e.message).join("; ")}\n--- center の log（末尾）---\n${c.logs.join("").slice(-1200)}`);
  return j.data as T;
}
const LIST = "{sessions{reachable sessions{name agent state sleeping contextUsage{usedTokens percent} capabilities{label}}}}";
const listSessions = async (c: Running) => (await gql(c, LIST)).sessions.sessions as { name: string; agent: string; state: string; sleeping: boolean; contextUsage: { usedTokens?: number; percent?: number } | null }[];


const PORT_SESSIONS = { claude: "sl-claude", codex: "sl-codex" } as const;
const claudeHome = join(home, ".claude");
const codexHome = join(home, ".codex");
mkdirSync(claudeHome, { recursive: true });
mkdirSync(codexHome, { recursive: true });
writeFileSync(join(codexHome, "fake-queue-turn.json"), JSON.stringify({ FAKE_CODEX_QUEUE_TURN: "1", FAKE_CODEX_QUEUE_USER_MS: "100", FAKE_CODEX_QUEUE_TURN_MS: "400" }));
let memory: FakeMemory;
const newMemory = async (): Promise<FakeMemory> => (memory = await startFakeMemory(memToken));
const memToken = "FAKE-MEMORY-TOKEN";
const setHandoff = (marker: string): void => {
  writeFileSync(join(claudeHome, "fake-handoff.txt"), marker);
  writeFileSync(join(codexHome, "fake-handoff.txt"), marker);
};
const trustedProj = new Set<string>(); // projDir で作った dir は信頼済みにする（記録から起こす session が確認の画面で止まらない）
const projDir = (n: string): string => {
  const p = join(work, "proj", n);
  trustedProj.add(p);
  mkdirSync(p, { recursive: true });
  return p;
};
/** 偽の codex が受けた発言の本文（最初の入力に引継ぎが入ったかを見る） */
const codexTurnsText = (): string => (existsSync(codexTurns) ? readFileSync(codexTurns, "utf8") : "");
/** 偽の claude が受けた user 行 */
const claudeUserText = (): string => (existsSync(claudeUserOut) ? readFileSync(claudeUserOut, "utf8") : "");
const claudeLaunches = () => readFileSync(claudeRec, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { argv: string[]; cwd: string; pid: number; configDir?: string | null }).filter((r) => !(r.argv[0] === "auth" && r.argv[1] === "status")); // 0.1.111: 起動時のログイン状態の確認（claude auth status）は session の起動ではない
/** 1 行ずつ足された thread/start・thread/resume の記録。codexLaunch は最後の 1 件を、argv（resume なら ["resume", id]、無ければ []）と pid の形で返す */
const codexLaunches = () => (existsSync(codexRec) ? readFileSync(codexRec, "utf8") : "").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { method: string; threadId: string | null; pid: number });
const codexLaunch = () => {
  const r = codexLaunches().at(-1);
  return { argv: r?.method === "thread/resume" ? ["resume", r.threadId ?? ""] : [], pid: r?.pid ?? 0 };
};
const walk = (d: string): string[] => {
  const out: string[] = [];
  try {
    for (const e of readdirSync(d, { withFileTypes: true })) out.push(...(e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  } catch {}
  return out;
};
const rolloutOf = (): string | undefined => walk(join(codexHome, "sessions")).filter((f) => f.endsWith(".jsonl")).sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs).at(-1); // 新しい id の会話ができるので、いちばん新しい記録
const completes = (): number => walk(join(codexHome, "sessions")).reduce((n, f) => n + (readFileSync(f, "utf8").match(/"task_complete"/g)?.length ?? 0), 0);
const rows = async (c: Running): Promise<Row[]> => (await gql(c, "{sessions{sessions{name agent state activity sleeping inputLocked}}}")).sessions.sessions;
const rowOf = async (c: Running, name: string): Promise<Row | undefined> => (await rows(c)).find((r) => r.name === name);
const idle = (r: Row | undefined): boolean => r?.state === "connected" && r.sleeping === false && r.inputLocked === false && /^idle$/i.test(r.activity ?? "");
const sleepOf = (c: Running, name: string) => gql(c, "mutation($n:String!){sleepSession(name:$n){accepted sleeping pending}}", { n: name });
const argText = (argv: string[]): string => argv.join("\u0000");

  async function startWithMemory(port: number, extraEnv: Record<string, string> = {}): Promise<Running> {
  writeFileSync(join(stateDir, "center-settings.json"), JSON.stringify({ memory: { type: "http", url: memory.url, headers: { Authorization: `Bearer ${memToken}` } } }));
  return start(port, extraEnv);
}

/** claude / codex を眠らせる。引継ぎが外部記憶に入り、眠り、process が残らない。 */
  async function sleepAndCheck(c: Running, agent: "claude" | "codex", name: string, marker: string): Promise<void> {
  setHandoff(marker);
  const pid = agent === "claude" ? claudeLaunches().at(-1)!.pid : codexLaunch().pid;
  // 起動の途中（指示を渡している間）は断られる。条件で待って頼み直す
  const r = await until(`${name} のスリープの依頼が通る`, 30_000, async () => {
    try {
      return await sleepOf(c, name);
    } catch (e) {
      if (/起動の途中|作業中|turn/.test(String(e))) return false;
      throw e;
    }
  });
  assert.ok(r.sleepSession.accepted || r.sleepSession.sleeping, JSON.stringify(r));
  await until(`${name} が眠る`, 20_000, async () => {
    const row = await rowOf(c, name);
    return row?.sleeping === true && row.state === "stopped";
  });
  assert.ok(memory.recorded().some((e) => e.kind === "handoff" && String(e.body).includes(marker)), `${name}: 引継ぎが外部記憶に入る`);
  await until(`${name} の process が残らない`, 10_000, () => !alive(pid));
  healthy(c, `sleep ${name}`);
}

/** 起こす → 新しい会話（--continue / resume 無し）で、引継ぎの本文が最初の入力で渡る。 */
  async function wakeAndCheck(c: Running, agent: "claude" | "codex", name: string, marker: string): Promise<void> {
  await gql(c, "mutation($n:String!){wakeSession(name:$n){name}}", { n: name });
  // 会話の道: claude の最初の入力は stream-json の user 行（偽の claude が FAKE_USER_OUT に足す）で渡る。argv には入らない
  if (agent === "claude") {
    await until(`${name} の最初の入力に引継ぎ`, 20_000, () => (existsSync(claudeUserOut) ? readFileSync(claudeUserOut, "utf8") : "").includes(marker));
    assert.ok(!claudeLaunches().at(-1)!.argv.includes("--continue"), "claude は --continue 無し");
    await until(`${name} が起きて接続`, 25_000, async () => {
      const row = await rowOf(c, name);
      return row?.state === "connected" && row.sleeping === false;
    });
    healthy(c, `wake ${name}`);
    return;
  }
  await until(`${name} の最初の入力に引継ぎ`, 20_000, () => (codexTurnsText().includes(marker) ? true : undefined));
  assert.equal(codexLaunch().argv[0] === "resume", false, "codex は resume 無し");
  await until(`${name} が起きて接続`, 25_000, async () => {
    const row = await rowOf(c, name);
    return row?.state === "connected" && row.sleeping === false;
  });
  healthy(c, `wake ${name}`);
}

/** agent が自分で session_resession を呼ぶ（会話の道: sendMessage で依頼の発言を送る。偽の agent は FAKE_RESESSION で道具を呼ぶ）。 */
  async function askResession(c: Running, _agent: "claude" | "codex", name: string): Promise<void> {
  await gql(c, "mutation($n:String!,$t:String!){sendMessage(session:$n,text:$t){result}}", { n: name, t: "[test] 引継ぎを書き、道具 session_resession で渡す" });
}

  return { gateDir, guard, sleep, TOKEN, work, pids, until, freePort, bin, fakeClaude, fakeCodex, home, stateDir, claudeRec, claudeStdin, codexRec, start, BAD, healthy, gql, listSessions, PORT_SESSIONS, claudeHome, codexHome, memToken, setHandoff, projDir, claudeLaunches, codexLaunch, codexLaunches, alive, walk, rolloutOf, completes, rows, rowOf, idle, sleepOf, argText, startWithMemory, sleepAndCheck, wakeAndCheck, askResession, codexTurnsText, claudeUserText, newMemory, centerDir, stopAll, get memory() { return memory; }, get broker() { return broker; } };
}
export type Smoke = Awaited<ReturnType<typeof createSmoke>>;
