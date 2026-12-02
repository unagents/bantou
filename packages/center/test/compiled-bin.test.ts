import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import WebSocket from "ws";
import { workerTokenOf, WORKER_WS_PATH } from "../src/worker-ws.js";

// 固めた実行 file（npm run build:bin の dist-bin/bantou-center、または env BANTOU_CENTER_BIN）の起動と終了。
// 実行 file が無ければ skip（bun と nuxt build が要るので、普通の npm test では作らない）
const centerDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = process.env.BANTOU_CENTER_BIN ? resolve(process.env.BANTOU_CENTER_BIN) : join(centerDir, "dist-bin", "bantou-center");
const skip = existsSync(BIN) ? false : `実行 file が無い（${BIN}。npm run build:bin で作る）`;
const TOKEN = "compiled-bin-test-token-0123456789";
const procs = new Set<ChildProcess>();
let root = "";

after(async () => {
  for (const p of procs) p.kill("SIGKILL");
  if (root) await rm(root, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

function start(args: string[], logs: string[]): ChildProcess {
  // messenger は届かない local の broker を指す（LAN の broker を探さない）
  const c = spawn(BIN, args, { cwd: root, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, AGENT_MESSENGER_DISCOVERY: "off" } });
  procs.add(c);
  c.stderr?.setEncoding("utf8");
  c.stderr?.on("data", (d: string) => logs.push(d));
  return c;
}

const exited = (c: ChildProcess): Promise<number | null> => new Promise((r) => (c.exitCode !== null ? r(c.exitCode) : c.once("exit", (code) => r(code))));

async function until(what: string, ms: number, cond: () => boolean): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`待ち切れない: ${what}`);
}

test("固めた実行 file: http で起き、/graphql の probe（401・www-authenticate: Bearer）・/mcp の 1 往復・/ws/worker に答え、SIGTERM で exit 0", { skip, timeout: 60_000 }, async () => {
  root = await mkdtemp(join(tmpdir(), "compiled-bin-"));
  const cfg = join(root, "center.json");
  await writeFile(cfg, JSON.stringify({ token: TOKEN, logDir: join(root, "logs"), remoteControl: { claude: process.execPath }, brokerUrl: "http://127.0.0.1:9" }));
  const port = await freePort();
  const logs: string[] = [];
  const c = start(["--transport", "http", "--port", String(port), "--config", cfg], logs);
  await until("待受", 30_000, () => logs.join("").includes(`:${port}/mcp`));
  const base = `http://127.0.0.1:${port}`;

  const probe = await fetch(`${base}/graphql`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "{ __typename }" }) });
  assert.equal(probe.status, 401);
  assert.equal(probe.headers.get("www-authenticate"), "Bearer");

  const init = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } }),
  });
  assert.equal(init.status, 200);
  assert.ok(init.headers.get("mcp-session-id"));
  assert.match(await init.text(), /"serverInfo":\{"name":"bantou-center"/);

  const ws = new WebSocket(`ws://127.0.0.1:${port}${WORKER_WS_PATH}?token=${workerTokenOf(TOKEN)}`);
  await new Promise<void>((res, rej) => {
    ws.once("open", () => res());
    ws.once("error", rej);
  });
  ws.close();

  const t0 = Date.now();
  c.kill("SIGTERM");
  assert.equal(await exited(c), 0);
  const ms = Date.now() - t0;
  assert.ok(ms < 5_000, `SIGTERM から終わるまで ${ms} ms`);
  const all = logs.join("");
  assert.match(all, /終了開始: SIGTERM/);
  assert.match(all, /bantou-center: 終了\n/);
});

test("固めた実行 file: --port 無しで設定の port が使用中なら、理由を出して exit 0", { skip, timeout: 60_000 }, async () => {
  root ||= await mkdtemp(join(tmpdir(), "compiled-bin-"));
  // center でない相手（center は相手を確かめに /graphql を叩く。切られた socket の error は捨てる）
  const busy = createServer((s) => {
    s.on("error", () => {});
    s.end();
  });
  await new Promise<void>((r) => busy.listen(0, "127.0.0.1", r));
  const port = (busy.address() as { port: number }).port;
  try {
    const cfg = join(root, "busy.json");
    await writeFile(cfg, JSON.stringify({ port, logDir: join(root, "logs-busy"), remoteControl: { claude: process.execPath }, brokerUrl: "http://127.0.0.1:9" }));
    const logs: string[] = [];
    const c = start(["--transport", "http", "--config", cfg], logs);
    assert.equal(await exited(c), 0);
    assert.match(logs.join(""), new RegExp(`port ${port} は使用中で起動できない`));
  } finally {
    busy.close();
  }
});
