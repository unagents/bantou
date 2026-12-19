/**
 * 一時チャット（sub）を、本物の center の process（source から起こす）で通しで確かめる。
 * 偽の claude は 1 つの wrapper の後ろ: --disallowedTools が在れば temp 用（fake-claude-temp.mjs）、無ければ main 用（fake-claude-supervisor.mjs）。
 * 1 通し（open → 発言 → 答え → hook の関門 → close）、2 漏れ、3 main を止める・SIGTERM・SIGKILL、5 main の起こし直し。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { assertNoHostBroker, brokerEnv, cleanEnv, startFakeBroker } from "./helpers/center-env.js";
import { testTmp } from "./helpers/test-tmp.js";

const centerDir = fileURLToPath(new URL("..", import.meta.url));
const fixture = (n: string): string => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const TOKEN = "temp-daemon-token-0123456789";
const SECRET = "SECRET-TEMP-SAY-7f3a";
const work = mkdtempSync(join(testTmp(), "tmp-tempd-"));
const pids = new Set<number>();
const broker = await startFakeBroker();
after(async () => {
  await broker.close();
  for (const p of pids) {
    try {
      process.kill(p, "SIGKILL");
    } catch {}
  }
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const until = async <T>(what: string, ms: number, fn: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(40);
  }
};
const freePort = (): Promise<number> =>
  new Promise((res, rej) => {
    const s = createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const home = join(work, "home");
const stateDir = join(work, "state");
const logDir = join(work, "logs");
mkdirSync(home, { recursive: true });
mkdirSync(stateDir, { recursive: true });
// 0.1.111: 暗黙の claude は無い。agents.json に claude の行（端末と同じログイン）を置く
writeFileSync(join(stateDir, "agents.json"), JSON.stringify({ version: 2, agents: [{ id: "claude", name: "claude", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z", home: "terminal" }] }));
const rec = join(work, "rec.jsonl"); // 偽の claude の起動（main・temp 共通）
const tempOut = join(work, "temp-out.jsonl");
const tokDir = join(work, "tok");
mkdirSync(tokDir);
writeFileSync(rec, "");
// macOS では一時チャットの claude が本物の壁（sandbox-exec）の中で動き、記録の file に書けない。代わりにここへ送らせる（書くのは work の下だけ）
const recSrv = createHttp((q, r) => {
  const u = new URL(q.url ?? "/", "http://x");
  const f = u.searchParams.get("f") ?? "";
  const chunks: Buffer[] = [];
  q.on("data", (d: Buffer) => chunks.push(d));
  q.on("end", () => {
    if (f.startsWith(work + "/") && !f.includes("..")) (u.searchParams.has("w") ? writeFileSync : appendFileSync)(f, Buffer.concat(chunks));
    r.end();
  });
});
await new Promise<void>((r) => recSrv.listen(0, "127.0.0.1", r));
after(() => void recSrv.close());
const recEnv: Record<string, string> = process.platform === "darwin" ? { FAKE_REC_URL: `http://127.0.0.1:${(recSrv.address() as { port: number }).port}` } : {};
const wrapper = join(work, "fake-claude.sh");
writeFileSync(
  wrapper,
  `#!/bin/sh
case " $* " in " --version ") echo "2.1.347 (Claude Code)"; exit 0;; esac
case " $* " in *" --disallowedTools "*) role=temp; fx=${JSON.stringify(fixture("fake-claude-temp.mjs"))};; *) role=main; fx=${JSON.stringify(fixture("fake-claude-supervisor.mjs"))};; esac
if [ "$role" = temp ] && [ -n "$FAKE_REC_URL" ]; then printf '%s' "$BANTOU_SESSION_TOKEN" | curl -s --data-binary @- "$FAKE_REC_URL/?w=1&f="${JSON.stringify(tokDir)}/temp; elif [ -n "$BANTOU_SESSION_TOKEN" ]; then printf '%s' "$BANTOU_SESSION_TOKEN" > ${JSON.stringify(tokDir)}/$role; fi
# token を持たない呼び出し（auth status --json など）では書かない。空で上書きすると main の token が消える
exec ${JSON.stringify(process.execPath)} "$fx" "$@"
`,
);
chmodSync(wrapper, 0o755);
const projDir = join(work, "proj", "tp");
mkdirSync(projDir, { recursive: true });

interface Running {
  child: ChildProcess;
  logs: string[];
  exit: Promise<{ code: number | null; signal: string | null }>;
  url: string;
}
async function start(port: number, extraEnv: Record<string, string> = {}): Promise<Running> {
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude", ".claude.json"), JSON.stringify({ projects: { [work]: { hasTrustDialogAccepted: true }, [projDir]: { hasTrustDialogAccepted: true } } }));
  const cfgPath = join(stateDir, "center.json");
  writeFileSync(cfgPath, JSON.stringify({ projects: [], remoteControl: { claude: wrapper, restartDelayMs: 50, maxRestarts: 3, stopGraceMs: 800 }, logDir, token: TOKEN, brokerUrl: broker.url }));
  const logs: string[] = [];
  const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "--config", cfgPath, "--transport", "http", "--port", String(port), "--bind", "127.0.0.1"], {
    cwd: centerDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: cleanEnv({ ...brokerEnv(broker), HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), FAKE_ARGV_LOG: rec, FAKE_TEMP_OUT: tempOut, ...recEnv, ...extraEnv }),
  });
  if (child.pid) pids.add(child.pid);
  for (const s of [child.stdout, child.stderr]) {
    s?.setEncoding("utf8");
    s?.on("data", (d: string) => logs.push(d));
  }
  const exit = new Promise<{ code: number | null; signal: string | null }>((r) => child.once("exit", (code, signal) => r({ code, signal })));
  const url = `http://127.0.0.1:${port}`;
  const c = { child, logs, exit, url };
  await until("center の起動", 25_000, async () => {
    if (child.exitCode !== null) throw new Error(`center が終わった: ${logs.join("").slice(-1500)}`);
    try {
      return (await fetch(`${url}/graphql`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ query: "{sessions{reachable}}" }) })).ok;
    } catch {
      return false;
    }
  });
  assertNoHostBroker(logs.join(""), "start");
  return c;
}
async function gql<T = any>(c: Running, query: string, variables?: unknown): Promise<T> {
  const r = await fetch(`${c.url}/graphql`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ query, variables }) });
  const j = (await r.json()) as { data?: T; errors?: { message: string }[] };
  if (j.errors?.length) throw new Error(`graphql: ${j.errors.map((e) => e.message).join("; ")}\n${c.logs.join("").slice(-1000)}`);
  return j.data as T;
}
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
const launches = (): { argv: string[]; pid: number }[] => readFileSync(rec, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const tempLaunches = () => launches().filter((l) => l.argv.includes("--disallowedTools"));
const mainLaunches = () => launches().filter((l) => !l.argv.includes("--disallowedTools"));
const outLines = (): any[] => (existsSync(tempOut) ? readFileSync(tempOut, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const OPEN = "mutation($s:String!){openTempChat(session:$s){key state claudeSessionId}}";
const CLOSE = "mutation($s:String!){closeTempChat(session:$s)}";
const SEND = "mutation($s:String!,$t:String!){sendMessage(session:$s,text:$t){result}}";
const PAGE = "query($s:String!){conversationPage(session:$s){events{kind seq data} headSeq}}";
const SUB = "subscription($s:String!){conversation(session:$s,after:0){kind seq data}}";
const gate = (c: Running, token: string | null, key: string, tool: string, input: unknown) =>
  fetch(`${c.url}/temp-gate`, { method: "POST", headers: { "content-type": "application/json", "x-bantou-session": key, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ tool_name: tool, tool_input: input }) });

/** state dir・log dir の全 file を読み、needle を含む file の名前を返す。 */
function grepDir(dir: string, needle: string, skip: string[] = []): string[] {
  const hits: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p);
      else if (st.size < 20_000_000 && !skip.includes(e)) {
        try {
          if (readFileSync(p).includes(needle)) hits.push(p);
        } catch {}
      }
    }
  };
  walk(dir);
  return hits;
}

const port = await freePort();
let c: Running;
const S = "tp";

test("1+2: 本物の center で open → 発言 → 答え（購読）→ 関門 → close、#temp は漏れない", { timeout: 80_000 }, async () => {
  c = await start(port, { FAKE_TEMP_IMMORTAL: "1" });
  await gql(c, "mutation($n:String!,$p:String){createSession(name:$n,path:$p,agent:\"claude\"){name}}", { n: S, p: projDir });
  await until("main が接続", 30_000, async () => (await gql(c, "{sessions{sessions{name state}}}")).sessions.sessions.find((x: any) => x.name === S)?.state === "connected");
  const ev = openSse(`${c.url}/events`, { authorization: `Bearer ${TOKEN}` });
  const sc = openSse(`${c.url}/graphql`, { "content-type": "application/json", accept: "text/event-stream", authorization: `Bearer ${TOKEN}` }, JSON.stringify({ query: "subscription{sessionsChanged{reason name}}" }));
  const o = (await gql(c, OPEN, { s: S })).openTempChat;
  assert.equal(o.key, `${S}#temp`);
  assert.equal(o.state, "active");
  await until("temp の claude が起きる", 10_000, () => tempLaunches().length === 1);
  const tpid = tempLaunches()[0]!.pid;
  assert.ok(alive(tpid));
  // 購読（#temp）を開き、発言する
  const tsub = openSse(`${c.url}/graphql`, { "content-type": "application/json", accept: "text/event-stream", authorization: `Bearer ${TOKEN}` }, JSON.stringify({ query: SUB, variables: { s: `${S}#temp` } }));
  await sleep(300);
  assert.equal((await gql(c, SEND, { s: `${S}#temp`, t: `${SECRET} hello` })).sendMessage.result, "ok");
  await until("答えが購読に届く", 10_000, () => tsub.chunks.join("").includes(`temp-reply:${SECRET} hello`));
  // 偽の claude が hook を実際に起こす: ls は通り、rm x は exit 2
  await gql(c, SEND, { s: `${S}#temp`, t: 'hook Bash {"command":"ls"}' });
  await until("hook ls の結果", 15_000, () => outLines().some((l) => l.hook));
  await gql(c, SEND, { s: `${S}#temp`, t: 'hook Bash {"command":"rm x"}' });
  await until("hook の結果が 2 つ", 15_000, () => outLines().filter((l) => l.hook).length >= 2);
  const hooks = outLines().filter((l) => l.hook).map((l) => l.hook);
  assert.equal(hooks[0].exit, 0, JSON.stringify(hooks[0]));
  assert.equal(hooks[1].exit, 0, JSON.stringify(hooks[1])); // deny は JSON の permissionDecision で返し exit 0
  // /temp-gate: sub の token だけ 200
  // token の file は偽の claude の起動のたびに書き直される。書いている途中（空）を読まないよう、中身が入るまで待つ
  const readTok = (role: string) => (existsSync(join(tokDir, role)) ? readFileSync(join(tokDir, role), "utf8") : "");
  const subTok = await until("temp の token が書かれる", 5000, () => readTok("temp"));
  const mainTok = await until("main の token が書かれる", 5000, () => readTok("main"));
  assert.ok(subTok && mainTok && subTok !== mainTok);
  assert.equal((await gate(c, subTok, `${S}#temp`, "Bash", { command: "ls" })).status, 200);
  assert.equal((await gate(c, mainTok, `${S}#temp`, "Bash", { command: "ls" })).status, 401);
  assert.equal((await gate(c, null, `${S}#temp`, "Bash", { command: "ls" })).status, 401);
  // 2: 漏れ
  await sleep(500);
  const list = JSON.stringify(await gql(c, "{sessions{sessions{name state activity{state} summary}}}").catch(async () => gql(c, "{sessions{sessions{name state}}}")));
  assert.ok(!list.includes("#temp") && !list.includes(SECRET), "一覧");
  const flow = ev.chunks.join("") + sc.chunks.join("");
  assert.ok(!flow.includes("#temp") && !flow.includes(SECRET), `/events と sessionsChanged: ${flow.slice(0, 300)}`);
  assert.ok(!JSON.stringify(await gql(c, PAGE, { s: S })).includes(SECRET), "main の会話");
  assert.ok(!(await fetch(`${c.url}/graphql`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ query: "{sessions{sessions{name}}}" }) }).then((r) => r.text())).includes("#temp"));
  // close: process が無い。temp-procs.json は空
  tsub.close();
  assert.equal((await gql(c, CLOSE, { s: S })).closeTempChat, true);
  await until("temp の process が無い", 10_000, () => !alive(tpid));
  await sleep(300);
  const hitsT = grepDir(stateDir, "#temp", ["temp-procs.json"]);
  const hitsS = grepDir(stateDir, SECRET, ["temp-procs.json"]);
  assert.deepEqual(hitsT, [], "state dir に #temp");
  assert.deepEqual(hitsS, [], "state dir に発言");
  const procs = existsSync(join(stateDir, "temp-procs.json")) ? readFileSync(join(stateDir, "temp-procs.json"), "utf8") : "";
  assert.ok(!procs.includes("#temp") && !procs.includes(SECRET), `temp-procs.json は閉じた後は空: ${procs}`);
  const bad = c.logs.join("").split("\n").filter((l) => l.includes(SECRET));
  assert.deepEqual(bad, [], "center の log に発言");
  ev.close();
  sc.close();
});

test("3a: restartSession で main を止めると temp も止まる", { timeout: 40_000 }, async () => {
  const n = tempLaunches().length;
  await gql(c, OPEN, { s: S });
  await until("temp が起きる", 10_000, () => tempLaunches().length === n + 1);
  const tpid = tempLaunches().at(-1)!.pid;
  await gql(c, "mutation($n:String!){restartSession(name:$n)}", { n: S });
  await until("temp の process が無い", 10_000, () => !alive(tpid)).catch((e) => { throw new Error(`${e.message}\n${c.logs.join("").split("\n").slice(-12).join("\n")}`); });
  assert.equal((await gql(c, "query($s:String!){tempChat(session:$s){key}}", { s: S })).tempChat, null);
});

test("3b+5: SIGTERM で temp も残らない。SIGKILL の後の起動で temp だけ止まり、main は temp の会話を掴まない", { timeout: 80_000 }, async () => {
  // SIGTERM
  c.child.kill("SIGTERM");
  assert.equal((await c.exit).code, 0);
  c = await start(port, { FAKE_TEMP_IMMORTAL: "1" });
  await until("main が接続", 30_000, async () => (await gql(c, "{sessions{sessions{name state}}}")).sessions.sessions.find((x: any) => x.name === S)?.state === "connected");
  const n0 = tempLaunches().length;
  await gql(c, OPEN, { s: S });
  await until("temp が起きる", 10_000, () => tempLaunches().length === n0 + 1);
  const t1 = tempLaunches().at(-1)!.pid;
  await gql(c, SEND, { s: `${S}#temp`, t: `${SECRET} again` });
  c.child.kill("SIGTERM");
  assert.equal((await c.exit).code, 0);
  await until("SIGTERM の後に temp が残らない", 5_000, () => !alive(t1));
  // SIGKILL
  c = await start(port, { FAKE_TEMP_IMMORTAL: "1" });
  await until("main が接続", 30_000, async () => (await gql(c, "{sessions{sessions{name state}}}")).sessions.sessions.find((x: any) => x.name === S)?.state === "connected");
  const n1 = tempLaunches().length;
  await gql(c, OPEN, { s: S });
  await until("temp が起きる", 10_000, () => tempLaunches().length === n1 + 1);
  const t2 = tempLaunches().at(-1)!.pid;
  // ほかの偽の claude（center と無関係。stdin が閉じても生きる）
  const other = spawn(process.execPath, [fixture("fake-claude-temp.mjs")], { stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, FAKE_TEMP_IMMORTAL: "1" } });
  pids.add(other.pid!);
  other.stdin!.end();
  await sleep(300);
  assert.ok(alive(other.pid!));
  const mainPidBefore = mainLaunches().at(-1)!.pid;
  c.child.kill("SIGKILL");
  await c.exit;
  await sleep(300);
  assert.ok(alive(t2), "SIGKILL の後、孤児の temp が残っている（前提）");
  const nm = mainLaunches().length;
  c = await start(port, { FAKE_TEMP_IMMORTAL: "1" });
  await until("孤児の temp が止まる", 15_000, () => !alive(t2));
  assert.ok(alive(other.pid!), "ほかの偽の claude は止まらない");
  other.kill("SIGKILL");
  void mainPidBefore;
  // 5: main が起き直す。temp の会話を掴まない
  await until("main が起き直す", 30_000, async () => (await gql(c, "{sessions{sessions{name state}}}")).sessions.sessions.find((x: any) => x.name === S)?.state === "connected");
  await until("main の起動が増える", 10_000, () => mainLaunches().length > nm);
  const ml = mainLaunches().at(-1)!.argv;
  const ri = ml.indexOf("--resume");
  assert.ok(ri < 0 || ml[ri + 1] !== "temp-sid", `main が temp の会話を resume している: ${ml.join(" ")}`);
  assert.ok(!JSON.stringify(await gql(c, PAGE, { s: S })).includes(SECRET), "main の会話に temp の発言");
  assert.ok(!JSON.stringify(await gql(c, "{sessions{sessions{name}}}")).includes("#temp"));
  c.child.kill("SIGTERM");
  await c.exit;
  assert.deepEqual(grepDir(stateDir, SECRET, ["temp-procs.json"]), []);
});
