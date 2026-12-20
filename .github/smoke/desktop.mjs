// 署名なしの Desktop（bantou.app）の起動の確かめ（macOS だけ）: node .github/smoke/desktop.mjs <bantou.app> <期待する版>
// 合成の HOME に「この PC の center を使う」設定を置いて起こす。app の起動・画面の読み込み・同梱の center の応答まで見る。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SESSIONS, assert, cleanEnv, fakeBroker, freePort, graphql, main, start } from "./lib.mjs";

const [app, version] = process.argv.slice(2);
if (!app || !version) {
  console.error("usage: node .github/smoke/desktop.mjs <bantou.app> <版>");
  process.exit(2);
}
const ID = "jp.grrow.bantou";
const TOKEN = "synthetic-token-for-smoke";
const home = realpathSync(mkdtempSync(join(tmpdir(), "bantou-desktop-smoke-")));
process.once("exit", () => rmSync(home, { recursive: true, force: true }));

await main(async () => {
  const broker = await fakeBroker();
  const port = await freePort();
  const data = join(home, "Library/Application Support", ID);
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "settings.json"), JSON.stringify({
    center: { enabled: true, port, bind: "127.0.0.1", token: TOKEN, workspace: join(home, "ws"), claudePath: "/usr/bin/false" },
  }));
  const run = start("desktop", join(resolve(app), "Contents/MacOS/bantou"), [], {
    cwd: home,
    // BANTOU_RELAUNCHED: 直に起こした app が LaunchServices 経由で起こし直すのを止める（launch.rs。起こし直すと合成の HOME が外れる）
    env: cleanEnv(home, broker.port, { BANTOU_RELAUNCHED: "1" }),
  });
  const logFile = join(home, "Library/Logs", ID, "bantou.log");
  const log = () => (existsSync(logFile) ? readFileSync(logFile, "utf8") : "");
  run.extra = log;
  await run.until(`app の起動（版 ${version}）`, 60_000, () => log().includes(`bantou ${version} started`));
  await run.until("同梱の center の待受（鍵なしの /graphql は 401）", 90_000, async () => (await graphql(port, "{ __typename }").catch(() => null))?.status === 401);
  const { status, body } = await graphql(port, SESSIONS, TOKEN);
  assert(status === 200 && !body.errors && body.data.sessions.sessions.length === 0, "同梱の center が、設定の token で空の session の一覧を返す");
  // 画面は読み込みの後に更新の確かめをして、結果（失敗も）を [webview] の行に書く
  await run.until("画面の読み込み（webview の log）", 60_000, () => /\[webview\] update check/.test(log()));
  assert(!/\[webview\] (uncaught error|unhandled rejection|vue error)/.test(log()), "画面の error は無い");
  assert(run.done === null, "app は動き続けている");
});
