// 配布候補の起動の確かめの共通の部品（説明は docs/ops/ci-package-smoke.md）。node の標準の module だけで動く。
import { spawn } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";

export const ok = (what) => console.log(`ok  ${what}`);
export function assert(cond, what) {
  if (!cond) throw new Error(what);
  ok(what);
}

/** つなぐ先の守り: 台の broker（この Server が自分の設定で立てる loopback の port）でなければ投げる。呼ぶ側は、Server を起こす前に呼ぶ。 */
export function checkTarget(env) {
  const bad = [];
  const port = env.AGENT_MESSENGER_PORT;
  if (!port) bad.push("port の指定が無い");
  else if (port === "7901") bad.push("既定の port（7901）");
  if (env.AGENT_MESSENGER_HOST !== "127.0.0.1") bad.push("loopback でない");
  if (env.AGENT_MESSENGER_DISCOVERY !== "off") bad.push("discovery が切れていない");
  if (bad.length) throw new Error(`つなぐ先が台の broker でない（${bad.join("・")}）。起こさない`);
}

export async function freePort() {
  const s = createServer();
  await new Promise((resolve, reject) => s.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = s.address();
  await new Promise((resolve) => s.close(resolve));
  return port;
}

/**
 * loopback の偽の broker。messenger の client（@unagents/messenger-client 0.10.0）が起動と停止で呼ぶ口にだけ答え、受けた中身を calls に残す。
 * 知らない口は 404（client は失敗として扱う）。
 */
export async function fakeBroker() {
  const answers = {
    "/health": { status: "ok", peers: 0 },
    "/register": { id: "smoke-peer" },
    "/unregister": { ok: true },
    "/heartbeat": { ok: true },
    "/poll-messages": { messages: [] },
    "/get-buffered-messages": { messages: [] },
    "/list-peers": [],
    "/set-protocol": { ok: true },
    "/unset-protocol": { ok: true },
  };
  const calls = [];
  const server = createHttpServer((req, res) => {
    let body = "";
    req.setEncoding("utf8").on("data", (d) => (body += d));
    req.on("end", () => {
      calls.push({ path: req.url, body: body ? JSON.parse(body) : {} });
      const answer = answers[req.url];
      res.writeHead(answer ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(answer ?? { error: "unknown route" }));
    });
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return { port: server.address().port, close: () => new Promise((r) => (server.closeAllConnections?.(), server.close(r))), find: (path) => calls.find((c) => c.path === path)?.body };
}

export const SESSIONS = "{ sessions { reachable sessions { name } } }";
/** center の /graphql を 1 回呼ぶ。 */
export async function graphql(port, query, key) {
  const res = await fetch(`http://127.0.0.1:${port}/graphql`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({ query }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** 起こした process に渡す env。runner の env は PATH のほか渡さない（HOME は合成の置き場、messenger は手元の指定の port だけを見る）。 */
export const cleanEnv = (home, brokerPort, extra = {}) => ({
  PATH: process.env.PATH,
  LANG: "en_US.UTF-8",
  HOME: home,
  TMPDIR: home,
  AGENT_MESSENGER_HOST: "127.0.0.1",
  AGENT_MESSENGER_PORT: String(brokerPort),
  AGENT_MESSENGER_DISCOVERY: "off",
  ...extra,
});

const started = [];

/** process を起こす。出力は貯めて、失敗した時だけ末尾を出す。 */
export function start(label, cmd, args, options) {
  const child = spawn(cmd, args, { ...options, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let out = "";
  const watchers = new Set();
  const changed = () => watchers.forEach((w) => w());
  const run = {
    label,
    child,
    done: null,
    output: () => out,
    /** 出力のほかに、失敗した時に見せる物（app の log の file など）。 */
    extra: () => "",
    tail: () => `${out}\n${run.extra()}`.split("\n").slice(-60).join("\n"),
    /** cond が真になるのを待つ。process が先に終わる・時間切れは失敗。cond は出力が来るたびと 200ms ごとに見る。 */
    async until(what, ms, cond) {
      const limit = Date.now() + ms;
      for (;;) {
        if (await cond(out)) return ok(`${label}: ${what}`);
        if (run.done) throw new Error(`${label}: ${what} の前に終わった（code=${run.done.code} signal=${run.done.signal}）`);
        if (Date.now() > limit) throw new Error(`${label}: ${what} を ${ms}ms 待ったが来ない`);
        await new Promise((resolve) => {
          const wake = () => (clearTimeout(poll), watchers.delete(wake), resolve());
          const poll = setTimeout(wake, 200);
          watchers.add(wake);
        });
      }
    },
    /** 終わりを待つ。時間切れは失敗。 */
    async exited(ms) {
      let timer;
      const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${label}: ${ms}ms 待ったが終わらない`)), ms)));
      try {
        return await Promise.race([run.exit, late]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
  for (const s of [child.stdout, child.stderr]) s.setEncoding("utf8").on("data", (d) => ((out += d), changed()));
  run.exit = new Promise((resolve) => {
    const end = (r) => ((run.done ??= r), changed(), resolve(run.done));
    child.once("error", (e) => ((out += `${e.message}\n`), end({ code: 127, signal: null })));
    child.once("exit", (code, signal) => end({ code, signal }));
  });
  started.push(run);
  return run;
}

/** 確かめの本体を流す。失敗した時は起こした process の出力の末尾を出し、1 で終わる。残った process は group ごと止める。 */
export async function main(body) {
  let code = 0;
  try {
    await body();
  } catch (e) {
    code = 1;
    console.error(`NG  ${e instanceof Error ? e.message : String(e)}`);
    for (const r of started) console.error(`--- ${r.label} の出力の末尾 ---\n${r.tail()}`);
  }
  for (const r of started) {
    try {
      process.kill(-r.child.pid, "SIGKILL");
    } catch {
      /* もう居ない */
    }
  }
  process.exit(code);
}
