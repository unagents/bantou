/**
 * daemon-smoke の続き: 外部記憶（fake-memory）をつなぎ、偽の claude・偽の codex が session_resession を実際に呼んで、
 * スリープ → 起こす・リセッション・眠ったままの再起動、と、会話の持ち主の確認の画面で止まる場面を本物の center の process で通す。
 */
import { ensureWrapperBinary } from "./helpers/wrapper-binary.js";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { startFakeMemory, type FakeMemory } from "./helpers/fake-memory.js";
import { testTmp } from "./helpers/test-tmp.js";

const centerDir = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const TOKEN = "smoke-test-token-0123456789";
const work = mkdtempSync(join(testTmp(), "tmp-smoke-sleep-"));
const pids = new Set<number>();
after(() => {
  for (const p of pids) {
    try {
      process.kill(p, "SIGKILL");
    } catch {}
  }
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function until<T>(what: string, ms: number, fn: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`タイムアウト: ${what}`);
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
copyFileSync(fileURLToPath(new URL("./helpers/fake-claude.mjs", import.meta.url)), fakeClaude);
copyFileSync(fileURLToPath(new URL("./helpers/fake-codex.mjs", import.meta.url)), fakeCodex);
chmodSync(fakeClaude, 0o755);
chmodSync(fakeCodex, 0o755);
copyFileSync(fileURLToPath(new URL("./helpers/fake-resession-call.mjs", import.meta.url)), join(work, "fake-resession-call.mjs"));
symlinkSync(fakeCodex, join(bin, "codex"));
const home = join(work, "home");
const stateDir = join(work, "state");
mkdirSync(home, { recursive: true });
mkdirSync(stateDir, { recursive: true });
const claudeRec = join(work, "claude-rec.jsonl");
const claudeStdin = join(work, "claude-stdin.hex.smoke-owner");
const codexRec = join(work, "codex-rec.json");
writeFileSync(claudeRec, "");
const wrapper = ensureWrapperBinary();

interface Running {
  child: ChildProcess;
  logs: string[];
  exit: Promise<{ code: number | null; signal: string | null }>;
  url: string;
}

async function start(port: number): Promise<Running> {
  const cfgPath = join(stateDir, "center.json");
  writeFileSync(
    cfgPath,
    JSON.stringify({
      projects: [],
      remoteControl: { claude: fakeClaude, restartDelayMs: 50, maxRestarts: 3, stopGraceMs: 800 },
      logDir: join(work, "logs"),
      token: TOKEN,
    }),
  );
  const logs: string[] = [];
  const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "--config", cfgPath, "--transport", "http", "--port", String(port), "--bind", "127.0.0.1"], {
    cwd: centerDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      HOME: home,
      CODEX_HOME: join(home, ".codex"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      PATH: `${bin}:${process.env.PATH}`,
      BANTOU_PTY_WRAPPER: wrapper,
      FAKE_CLAUDE_RECORD: claudeRec,
      FAKE_CLAUDE_LIVE: "1",
      FAKE_CLAUDE_STDIN_LOG: join(work, "claude-stdin.hex"),
      FAKE_CODEX_SCENE: "turn",
      FAKE_CODEX_SCENES_DIR: fileURLToPath(new URL("./fixtures/codex/scenes/", import.meta.url)),
      FAKE_CODEX_RECORD: codexRec,
      FAKE_CODEX_FRESH_ID: "1",
    },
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
  return { child, logs, exit, url };
}

const BAD = /unhandledRejection|RangeError|uncaught|Maximum call stack/i;
function healthy(c: Running, where: string): void {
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
const memToken = "FAKE-MEMORY-TOKEN";
const setHandoff = (marker: string): void => {
  writeFileSync(join(claudeHome, "fake-handoff.txt"), marker);
  writeFileSync(join(codexHome, "fake-handoff.txt"), marker);
};
const projDir = (n: string): string => {
  const p = join(work, "proj", n);
  mkdirSync(p, { recursive: true });
  return p;
};
const claudeLaunches = () => readFileSync(claudeRec, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { argv: string[]; cwd: string; pid: number });
const codexLaunch = () => JSON.parse(readFileSync(codexRec, "utf8")) as { argv: string[]; pid: number };
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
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
type Row = { name: string; agent: string; state: string; activity: string; sleeping: boolean; inputLocked: boolean };
const rows = async (c: Running): Promise<Row[]> => (await gql(c, "{sessions{sessions{name agent state activity sleeping inputLocked}}}")).sessions.sessions;
const rowOf = async (c: Running, name: string): Promise<Row | undefined> => (await rows(c)).find((r) => r.name === name);
const idle = (r: Row | undefined): boolean => r?.state === "connected" && r.sleeping === false && /^idle$/i.test(r.activity ?? "");
const sleepOf = (c: Running, name: string) => gql(c, "mutation($n:String!){sleepSession(name:$n){accepted sleeping pending}}", { n: name });
const argText = (argv: string[]): string => argv.join("\u0000");

async function startWithMemory(port: number): Promise<Running> {
  writeFileSync(join(stateDir, "center-settings.json"), JSON.stringify({ memory: { type: "http", url: memory.url, headers: { Authorization: `Bearer ${memToken}` } } }));
  return start(port);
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
  const argv = await until(`${name} の起動の引数`, 20_000, () => {
    const a = agent === "claude" ? claudeLaunches().at(-1)?.argv : (codexLaunch().argv as string[] | undefined);
    return a && argText(a).includes(marker) ? a : undefined;
  });
  if (agent === "claude") assert.ok(!argv.includes("--continue"), "claude は --continue 無し");
  else assert.notEqual(argv[0], "resume", "codex は resume 無し");
  await until(`${name} が起きて接続`, 25_000, async () => {
    const row = await rowOf(c, name);
    return row?.state === "connected" && row.sleeping === false;
  });
  healthy(c, `wake ${name}`);
}

/** agent が自分で session_resession を呼ぶ（claude は端末の入力、codex は codex queue）。 */
async function askResession(c: Running, agent: "claude" | "codex", name: string): Promise<void> {
  const text = "[test] 引継ぎを書き、道具 session_resession で渡す";
  if (agent === "claude") {
    await gql(c, "mutation($n:String!,$d:String!){terminalInput(session:$n,dataB64:$d)}", { n: name, d: Buffer.from(`\x1b[200~${text}\x1b[201~\r`).toString("base64") });
  } else {
    const f = rolloutOf()!;
    const thread = /([0-9a-f-]{36})\.jsonl$/.exec(f)![1]!;
    const q = spawn(fakeCodex, ["queue", "--thread", thread, "--message", text], { env: { PATH: process.env.PATH!, HOME: home, CODEX_HOME: codexHome }, stdio: "ignore" });
    await new Promise((r) => q.once("exit", r));
  }
}

test("スリープ → 起こす・リセッション・眠ったまま再起動（claude と codex。外部記憶の引継ぎ）", { timeout: 85_000 }, async () => {
  memory = await startFakeMemory(memToken);
  const port = await freePort();
  let c = await startWithMemory(port);
  try {
    for (const [agent, name] of Object.entries(PORT_SESSIONS)) {
      await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: name, p: projDir(name), a: agent });
    }
    await until("2 つが接続して待機", 40_000, async () => {
      const l = await rows(c);
      return idle(l.find((r) => r.name === PORT_SESSIONS.claude)) && idle(l.find((r) => r.name === PORT_SESSIONS.codex)) && completes() >= 2;
    });
    healthy(c, "起動");
    // 1. スリープ → 起こす
    for (const agent of ["claude", "codex"] as const) {
      const name = PORT_SESSIONS[agent];
      const marker = `HANDOFF-SLEEP-${agent}-1`;
      await sleepAndCheck(c, agent, name, marker);
      await wakeAndCheck(c, agent, name, marker);
    }
    await until("起こした 2 つが待機", 30_000, async () => (await rows(c)).filter((r) => idle(r)).length === 2);
    // 2. リセッション
    for (const agent of ["claude", "codex"] as const) {
      const name = PORT_SESSIONS[agent];
      const marker = `HANDOFF-RESESSION-${agent}-2`;
      setHandoff(marker);
      const before = agent === "claude" ? claudeLaunches().length : codexLaunch().pid;
      await askResession(c, agent, name);
      await until(`${name} が新しい会話で起き直す`, 30_000, () => {
        const a = agent === "claude" ? (claudeLaunches().length > (before as number) ? claudeLaunches().at(-1)!.argv : undefined) : codexLaunch().pid !== before ? codexLaunch().argv : undefined;
        return a && argText(a).includes(marker) ? a : undefined;
      }).then((a) => {
        if (agent === "claude") assert.ok(!a.includes("--continue"));
        else assert.notEqual(a[0], "resume");
      });
      assert.ok(memory.recorded().some((e) => e.kind === "handoff" && String(e.body).includes(marker)), `${name}: リセッションの引継ぎが外部記憶に入る`);
      healthy(c, `resession ${name}`);
    }
    await until("リセッションの後に 2 つが待機", 40_000, async () => (await rows(c)).filter((r) => idle(r)).length === 2);
    // 3. 眠ったまま center を止めて起こし直す
    for (const agent of ["claude", "codex"] as const) await sleepAndCheck(c, agent, PORT_SESSIONS[agent], `HANDOFF-RESTART-${agent}-3`);
    const launchesBefore = claudeLaunches().length;
    const codexPid = codexLaunch().pid;
    c.child.kill("SIGTERM");
    assert.equal((await c.exit).code, 0);
    assert.deepEqual(c.logs.join("").split("\n").filter((l) => BAD.test(l)), []);
    c = await startWithMemory(port);
    const after = await until("再起動の後、2 つの session が一覧に出る", 30_000, async () => {
      const l = await rows(c);
      return l.length === 2 ? l : undefined;
    });
    for (const name of Object.values(PORT_SESSIONS)) assert.equal(after.find((r) => r.name === name)?.sleeping, true, `${name}: 眠ったまま`);
    assert.equal(claudeLaunches().length, launchesBefore, "眠ったまま = claude は起動しない");
    assert.equal(codexLaunch().pid, codexPid, "眠ったまま = codex は起動しない");
    for (const agent of ["claude", "codex"] as const) await wakeAndCheck(c, agent, PORT_SESSIONS[agent], `HANDOFF-RESTART-${agent}-3`);
    healthy(c, "3");
  } finally {
    c.child.kill("SIGTERM");
    await Promise.race([c.exit, sleep(4000)]);
    await memory.close();
  }
});

const renameOf = (c: Running, name: string, newName: string) => gql(c, "mutation($n:String!,$m:String!){updateSession(name:$n,newName:$m){name sleeping}}", { n: name, m: newName });
const threadOf = (f: string | undefined): string => /([0-9a-f-]{36})\.jsonl$/.exec(f ?? "")![1]!;

test("改名: 起きている codex と claude は前の会話の続き、眠っている codex は眠ったまま（center を起こし直しても）起こすと引継ぎを受け取る", { timeout: 120_000 }, async () => {
  memory = await startFakeMemory(memToken);
  const port = await freePort();
  let c = await startWithMemory(port);
  try {
    for (const [n, a] of [["rn-claude", "claude"], ["rn-codex", "codex"]] as const) {
      await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n, p: projDir(n), a });
    }
    await until("起きている 2 つが待機", 40_000, async () => {
      const l = await rows(c);
      return idle(l.find((r) => r.name === "rn-claude")) && idle(l.find((r) => r.name === "rn-codex")) && completes() >= 2;
    });
    // 起きている codex: 新しい名前でも、前の会話の id で resume する（空の新しい会話にならない）
    const thread = threadOf(rolloutOf());
    const claudeBefore = claudeLaunches().length;
    await renameOf(c, "rn-codex", "rn-codex2");
    const a = await until("改名した codex が前の会話で起きる", 20_000, () => (codexLaunch().argv[0] === "resume" ? (codexLaunch().argv as string[]) : undefined));
    assert.equal(a[1], thread, "codex: 前の会話の id");
    // 起きている claude: 前の会話の続き（--continue）
    await renameOf(c, "rn-claude", "rn-claude2");
    const ca = await until("改名した claude が --continue で起きる", 20_000, () => (claudeLaunches().length > claudeBefore ? claudeLaunches().at(-1)!.argv : undefined));
    assert.ok(ca.includes("--continue"), "claude: --continue");
    await until("改名した 2 つが待機", 40_000, async () => {
      const l = await rows(c);
      return idle(l.find((r) => r.name === "rn-claude2")) && idle(l.find((r) => r.name === "rn-codex2"));
    });
    healthy(c, "改名（起きている）");
    // 眠っている codex: 眠ったまま改名（起こさない）。center を起こし直しても眠ったまま
    const base = completes();
    await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: "rn-sleep", p: projDir("rn-sleep"), a: "codex" });
    await until("rn-sleep が待機", 40_000, async () => idle(await rowOf(c, "rn-sleep")) && completes() >= base + 2);
    await sleepAndCheck(c, "codex", "rn-sleep", "HANDOFF-RENAME-codex-4");
    const pid = codexLaunch().pid;
    const r = await renameOf(c, "rn-sleep", "rn-sleep2");
    assert.equal(r.updateSession.sleeping, true);
    assert.equal(codexLaunch().pid, pid, "眠ったまま = 起動しない");
    c.child.kill("SIGTERM");
    assert.equal((await c.exit).code, 0);
    c = await startWithMemory(port);
    const row = await until("再起動の後、改名した眠りの session が出る", 30_000, async () => rowOf(c, "rn-sleep2"));
    assert.equal(row.sleeping, true);
    assert.equal(await rowOf(c, "rn-sleep"), undefined);
    await wakeAndCheck(c, "codex", "rn-sleep2", "HANDOFF-RENAME-codex-4");
    healthy(c, "改名（眠っている）");
  } finally {
    c.child.kill("SIGTERM");
    await Promise.race([c.exit, sleep(4000)]);
    await memory.close();
  }
});

test("会話の持ち主の確認の画面で止まる: needs-input・スリープは断られ入力は 0 byte・続けると起動中から抜ける", { timeout: 60_000 }, async () => {
  memory = await startFakeMemory(memToken);
  const c = await startWithMemory(await freePort());
  try {
    await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: "smoke-owner", p: projDir("smoke-owner"), a: "claude" });
    const stalled = await until("画面で止まる（needs-input）", 30_000, async () => {
      const r = await rowOf(c, "smoke-owner");
      return r && /needs.?input/i.test(r.activity ?? "") ? r : undefined;
    });
    assert.equal(stalled.state, "starting", "起動中のまま");
    const r = await sleepOf(c, "smoke-owner").catch((e: Error) => e);
    assert.ok(r instanceof Error || r.sleepSession.accepted !== true, `スリープは断られる: ${JSON.stringify(r)}`);
    await sleep(300);
    assert.equal(existsSync(claudeStdin) ? readFileSync(claudeStdin, "utf8") : "", "", "偽の claude が受け取った byte は 0");
    // 続ける方（3 つ目: 下へ 2 回 + Enter）
    await gql(c, "mutation($n:String!,$d:String!){terminalInput(session:$n,dataB64:$d)}", { n: "smoke-owner", d: Buffer.from("\x1b[B\x1b[B\r").toString("base64") });
    await until("起動中から抜ける", 25_000, async () => (await rowOf(c, "smoke-owner"))?.state === "connected");
    assert.ok(readFileSync(claudeStdin, "utf8").length > 0, "続ける入力は届く");
    healthy(c, "4");
  } finally {
    c.child.kill("SIGTERM");
    await Promise.race([c.exit, sleep(4000)]);
    await memory.close();
  }
});
