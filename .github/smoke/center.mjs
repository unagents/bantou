// 署名なしの Center の binary の起動の確かめ（macOS だけ。center は state の排他の為、Linux では起動を断る）: node .github/smoke/center.mjs <binary>
// 空の state の dir・空いた port・合成の設定で起こす。broker は偽物（loopback）、claude は使わない。/health は無いので /graphql の認証と答えを見る。
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SESSIONS, assert, cleanEnv, fakeBroker, freePort, graphql, main, start } from "./lib.mjs";

if (!process.argv[2]) {
  console.error("usage: node .github/smoke/center.mjs <binary>");
  process.exit(2);
}
const bin = resolve(process.argv[2]);
const home = realpathSync(mkdtempSync(join(tmpdir(), "bantou-center-smoke-")));
process.once("exit", () => rmSync(home, { recursive: true, force: true }));

await main(async () => {
  const broker = await fakeBroker();
  const port = await freePort();
  const config = join(home, "center.json");
  writeFileSync(config, JSON.stringify({
    port,
    keyRanges: ["127.0.0.0/8"],
    logDir: join(home, "logs"),
    brokerUrl: `http://127.0.0.1:${broker.port}`,
    remoteControl: { claude: "/usr/bin/false" },
  }));
  const center = start("center", bin, ["--config", config, "--transport", "http", "--bind", "127.0.0.1"], { cwd: home, env: cleanEnv(home, broker.port) });
  await center.until("待受", 60_000, (out) => out.includes(`:${port}/mcp`));
  assert((await graphql(port, "{ __typename }")).status === 401, "鍵なしの /graphql は 401");
  const { key } = await (await fetch(`http://127.0.0.1:${port}/auth/key`, { method: "POST" })).json();
  const { status, body } = await graphql(port, SESSIONS, key);
  assert(status === 200 && !body.errors && body.data.sessions.sessions.length === 0, "鍵つきの /graphql は 200 で、空の session の一覧を返す");
  center.child.kill("SIGTERM");
  assert((await center.exited(30_000)).code === 0, "SIGTERM で 0 で終わる");
});
