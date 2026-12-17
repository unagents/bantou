/**
 * daemon の組み立て（daemon.ts）を、本物の center の process として通す短い test。
 * 部品ごとに組み直す test では見つからない「組み立ての時だけ起きる物」（使用量の無限再帰など）を見つける。
 * 偽の claude・偽の codex を実際の pty wrapper の中で動かし、session の作成 → 使用量 → 一覧・MCP・設定 → スリープの依頼 → リセッション → 通常の停止 → 再起動、を通す。
 * この file では、外部記憶の要る引継ぎ（偽の claude は引継ぎを書けない）を飛ばし、スリープは「理由つきの断り」または受理までを確かめる。
 * 外部記憶つきの引継ぎ（スリープ → 起こす・リセッション・眠ったまま再起動・改名）と、会話の持ち主の確認の画面は daemon-smoke-sleep.test.ts が通す。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { assertNoHostBroker, brokerEnv, cleanEnv, startFakeBroker, type FakeBroker } from "./helpers/center-env.js";
import { testTmp } from "./helpers/test-tmp.js";
import { noteWait, timeoutError, withDiag } from "./helpers/smoke-diag.js";

const centerDir = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const TOKEN = "smoke-test-token-0123456789";
const work = mkdtempSync(join(testTmp(), "tmp-smoke-"));
const pids = new Set<number>();
const broker = await startFakeBroker();
after(async () => {
  console.log(`# 偽の broker への接続: ${broker.connections()}（host の broker へは渡していない）`);
  await broker.close();
  for (const p of pids) {
    try {
      process.kill(p, "SIGKILL");
    } catch {}
  }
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
// 会話の道: 偽の claude は stream-json の偽物、偽の codex は app-server の偽物（node で起こす shim）
const fixture = (n: string): string => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));
writeFileSync(fakeClaude, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixture("fake-claude-supervisor.mjs"))} "$@"\n`);
writeFileSync(fakeCodex, `#!/bin/sh\n[ "$1" = "--version" ] && { echo "codex-cli 0.177.4"; exit 0; }\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixture("fake-codex-conversation.mjs"))} "$@"\n`);
chmodSync(fakeClaude, 0o755);
chmodSync(fakeCodex, 0o755);
symlinkSync(fakeCodex, join(bin, "codex"));
const home = join(work, "home");
const stateDir = join(work, "state");
mkdirSync(home, { recursive: true });
mkdirSync(stateDir, { recursive: true });
// 0.1.111: 暗黙の claude・codex は無い。agents.json に 2 つの行（端末と同じログイン）を置く
writeFileSync(join(stateDir, "agents.json"), JSON.stringify({ version: 2, agents: ["claude", "codex"].map((k) => ({ id: k, name: k, kind: k, createdAt: "2026-01-01T00:00:00.000Z", home: "terminal" })) }));
const claudeRec = join(work, "claude-rec.jsonl");
const codexRec = join(work, "codex-rec.json");
writeFileSync(claudeRec, "");

interface Running {
  child: ChildProcess;
  logs: string[];
  exit: Promise<{ code: number | null; signal: string | null }>;
  url: string;
}

let lastRunning: Running | undefined;
async function start(port: number): Promise<Running> {
  // 会話の道は起動前に作業 dir の信頼を確かめる。test の作業 dir（work）を、claude・codex の信頼の記録に入れておく
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".claude", ".claude.json"), JSON.stringify({ projects: { [work]: { hasTrustDialogAccepted: true } } }));
  writeFileSync(join(home, ".codex", "config.toml"), `[projects."${work}"]\ntrust_level = "trusted"\n`);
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
      HOME: home,
      CODEX_HOME: join(home, ".codex"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      FAKE_ARGV_LOG: claudeRec,
      FAKE_CODEX_REC: codexRec,
      FAKE_CODEX_USAGE: "1",
      FAKE_CODEX_SCENE: "turn",
      FAKE_CODEX_SCENES_DIR: fileURLToPath(new URL("./fixtures/codex/scenes/", import.meta.url)),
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

/** SSE を開いたままにして、届いた塊を集める。 */
function openSse(url: string, headers: Record<string, string>, body?: string): { chunks: string[]; close: () => void } {
  const ac = new AbortController();
  const chunks: string[] = [];
  void (async () => {
    try {
      const r = await fetch(url, { ...(body ? { method: "POST", body } : {}), headers, signal: ac.signal });
      const reader = r.body!.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        chunks.push(dec.decode(value));
      }
    } catch {}
  })();
  return { chunks, close: () => ac.abort() };
}

test("center を本物の process として起こし、2 つの agent の通しの流れを通す", { timeout: 60_000 }, (): Promise<void> => withDiag(() => ({ c: lastRunning, token: TOKEN, claudeRec, codexRec }), async () => {
  const port = await freePort();
  let c = await start(port);
  const names = { claude: "smoke-claude", codex: "smoke-codex" };
  const projDir = (n: string): string => {
    const p = join(work, "proj", n);
    mkdirSync(p, { recursive: true });
    return p;
  };
  // a. session を 1 つずつ作る
  for (const [agent, name] of [["claude", names.claude], ["codex", names.codex]] as const) {
    const d = await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name agent}}", { n: name, p: projDir(name), a: agent });
    assert.equal(d.createSession.agent, agent);
  }
  await until("2 つの session が接続", 30_000, async () => {
    const l = await listSessions(c);
    return ["claude", "codex"].every((a) => l.find((s) => s.agent === a)?.state === "connected");
  });
  healthy(c, "a");
  // b. 購読を開いたままにする
  const ev = openSse(`${c.url}/events`, { authorization: `Bearer ${TOKEN}` });
  const sub = openSse(`${c.url}/graphql`, { "content-type": "application/json", accept: "text/event-stream", authorization: `Bearer ${TOKEN}` }, JSON.stringify({ query: "subscription{sessionsChanged{reason name}}" }));
  // c. 1 turn の使用量が一覧に出る（claude: statusLine と会話の記録。codex: 会話の記録）
  // 会話の道: 1 turn は center から発言を送って起こす（端末の入力ではない）
  for (const n of [names.claude, names.codex]) await gql(c, "mutation($s:String!,$t:String!){sendMessage(session:$s,text:$t){result}}", { s: n, t: "hello" }).catch((e: Error) => { throw e; });
  await until("両方の使用量が一覧に出る", 20_000, async () => {
    const l = await listSessions(c);
    return l.length === 2 && l.every((s) => (s.contextUsage?.usedTokens ?? 0) > 0);
  });
  assert.ok(ev.chunks.join("").includes("event: sessions"), "/events に届いている");
  assert.ok(sub.chunks.join("").includes("sessionsChanged"), "sessionsChanged が届いている");
  healthy(c, "c");
  // d. 一覧・session_brief・設定の読み書き
  const mcp = new Client({ name: "smoke", version: "0" });
  // 統括の MCP の server は center の子 process で、port の file は子を起こす前に書かれる。待受の log が出るまで繋がない（遅い host では起動に数秒かかる）
  await until("統括の MCP server が待ち受ける", 30_000, () => c.logs.join("").includes("統括の MCP server 待受"));
  const coord = JSON.parse(readFileSync(join(stateDir, "coordinator-mcp.json"), "utf8")) as { port: number; key: string };
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${coord.port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${coord.key}` } } }));
  const brief = (await mcp.callTool({ name: "session_brief", arguments: {} })) as { isError?: boolean; content: { text: string }[] };
  assert.ok(!brief.isError, brief.content[0]?.text);
  assert.match(brief.content[0]!.text, /smoke-claude/);
  assert.match(brief.content[0]!.text, /smoke-codex/);
  await mcp.close();
  const set = await gql(c, "mutation($n:String!,$s:ProjectSettingsInput!){updateSessionSettings(name:$n,settings:$s){instructions}}", { n: names.claude, s: { instructions: "smoke note" } }).catch((e: Error) => e);
  assert.ok(!(set instanceof Error), String(set));
  assert.equal((set as { updateSessionSettings: { instructions: string } }).updateSessionSettings.instructions, "smoke note");
  await listSessions(c);
  healthy(c, "d");
  // e. スリープの依頼 → リセッション（眠る・起こすは外部記憶の引継ぎが要るので飛ばす）
  for (const name of [names.claude, names.codex]) {
    const r = await gql(c, "mutation($n:String!){sleepSession(name:$n){accepted sleeping pending}}", { n: name }).catch((e: Error) => e);
    // 引継ぎは外部記憶（memory）が要るので、偽の agent では眠りまで進まない（受理か、理由つきの断りで返る事だけを見る）。飛ばした段: 眠る → 起こす
    assert.ok(r instanceof Error || r.sleepSession.accepted || r.sleepSession.sleeping, JSON.stringify(r));
    await gql(c, "mutation($n:String!){restartSession(name:$n)}", { n: name }).catch(() => {});
    await until(`${name} が接続`, 20_000, async () => (await listSessions(c)).find((s) => s.name === name)?.state === "connected");
    healthy(c, `e ${name}`);
  }
  ev.close();
  sub.close();
  // f. 通常の停止 → 同じ state dir で起こし直す
  const t0 = Date.now();
  c.child.kill("SIGTERM");
  const ex = await Promise.race([c.exit, sleep(3000).then(() => null)]);
  assert.ok(ex, `3 秒以内に終わらない\n${c.logs.join("").slice(-1500)}`);
  assert.equal(ex.code, 0, `exit ${ex.code} ${ex.signal}`);
  assert.ok(Date.now() - t0 < 3000);
  assert.deepEqual(c.logs.join("").split("\n").filter((l) => BAD.test(l)), []);
  const before = readFileSync(claudeRec, "utf8").split("\n").filter(Boolean).length;
  c = await start(port);
  await until("2 つが前の会話の続きで起きる", 30_000, async () => {
    const l = await listSessions(c);
    return l.length === 2 && l.every((s) => s.state === "connected");
  });
  const launches = readFileSync(claudeRec, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { argv: string[] });
  assert.ok(launches.length > before && launches.at(-1)!.argv.includes("--resume"), "claude は前の会話を --resume で起きる（会話の道。端末の道の --continue に当たる）");
  const codexLaunches = readFileSync(codexRec, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { method: string });
  assert.equal(codexLaunches.at(-1)!.method, "thread/resume", "codex は thread/resume で起きる");
  await listSessions(c);
  healthy(c, "f");
  c.child.kill("SIGTERM");
  assert.equal((await c.exit).code, 0);
}));
