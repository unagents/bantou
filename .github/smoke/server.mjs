// 別の dir に install した npm package `bantou` の起動の確かめ: node .github/smoke/server.mjs <install した dir> <期待する版>
// 設定・HOME は合成。broker はこの script の中の偽物（loopback）。claude も外の broker も使わず、探しにも行かせない（discovery は off）。
//   1. broker に届かない時: server は起動失敗にする作り（daemon.ts の connect の例外）。server.ready を書かず、0 以外で終わる事
//   2. 届く時: 偽の broker に名前と protocol を登録し、server.ready の版と pid が合い、SIGTERM で登録を外して 0 で終わる事
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, cleanEnv, fakeBroker, freePort, main, start } from "./lib.mjs";

const [dir, version] = process.argv.slice(2);
if (!dir || !version) {
  console.error("usage: node .github/smoke/server.mjs <install した dir> <版>");
  process.exit(2);
}
const bin = join(dir, "node_modules/.bin/bantou");
const pkg = join(dir, "node_modules/bantou");
const root = mkdtempSync(join(tmpdir(), "bantou-server-smoke-"));
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

/** 合成の設定で起こす。messengerPort = server の messenger client が向かう broker の port（内蔵の broker は別の空いた port で立つ）。 */
async function launch(label, messengerPort) {
  const brokerPort = await freePort();
  const ws = join(root, label);
  mkdirSync(ws);
  const config = join(ws, "config.json");
  writeFileSync(config, JSON.stringify({
    broker: { port: brokerPort, bind: "127.0.0.1", discovery: "off" },
    mcp: { port: 0, bind: "127.0.0.1" },
    session: { claude: "/usr/bin/false" },
    update: { checkIntervalMs: 86_400_000 }, // 確かめの間に npm の版を見に行かせない
  }));
  const run = start(label, bin, ["--config", config], {
    cwd: ws,
    env: cleanEnv(ws, messengerPort, { BANTOU_SERVER_HOST_LOCK: join(ws, "host.lock") }),
  });
  return { run, brokerPort, ready: join(ws, "server.ready") };
}
const health = (port) => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false);

await main(async () => {
  const top = readdirSync(pkg).sort();
  const allowed = new Set(["bin", ".output", "protocol", "package.json", "README.md", "LICENSE"]);
  assert(top.every((n) => allowed.has(n)) && ["bin", ".output", "protocol"].every((n) => top.includes(n)), `package の中身は配る物だけ（${top.join(" ")}）`);
  const v = start("--version", bin, ["--version"], { cwd: root, env: cleanEnv(root, 1) });
  assert((await v.exited(30_000)).code === 0 && v.output().trim() === version, `--version が ${version} を返す`);

  const dead = await launch("broker に届かない", await freePort());
  const r = await dead.run.exited(90_000);
  assert(r.code !== null && r.code !== 0, `broker に届かない: 0 以外で終わる（code=${r.code}）`);
  assert(/is not reachable/.test(dead.run.output()), "broker に届かない: 理由が log に出る");
  assert(!existsSync(dead.ready), "broker に届かない: server.ready を書かない");

  const broker = await fakeBroker();
  const live = await launch("起動", broker.port);
  await live.run.until("常駐開始", 90_000, (out) => out.includes("常駐開始: "));
  const ready = JSON.parse(readFileSync(live.ready, "utf8"));
  process.kill(ready.pid, 0); // 居なければ投げる
  assert(ready.version === version, `server.ready の版が ${version}、pid が生きている`);
  const protocol = JSON.parse(readFileSync(join(pkg, "protocol/protocol.json"), "utf8"));
  const declared = broker.find("/set-protocol");
  assert(broker.find("/register")?.name?.startsWith("bantou-server"), "偽の broker に bantou-server の名前で登録した");
  assert(declared?.name === protocol.name && declared?.version === protocol.version, `同梱の protocol（${protocol.name} ${protocol.version}）を登録した`);
  assert(await health(live.brokerPort), "内蔵の broker の /health が答える");
  const mcp = /mcp 起動: url=(\S+)/.exec(live.run.output())?.[1];
  assert((await fetch(mcp, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status < 500, "/mcp が答える");
  live.run.child.kill("SIGTERM");
  assert((await live.run.exited(30_000)).code === 0, "SIGTERM で 0 で終わる");
  assert(broker.find("/unregister") !== undefined, "終わる時に登録を外した");
  assert(!existsSync(live.ready) && !(await health(live.brokerPort)), "server.ready と port が残らない");
});
