// 内蔵 broker（@unagents/messenger-broker）。bin の --serve の経路で、Nitro（と @unagents/messenger-nuxt の client）を import する前に立てる。
// node の組み込みだけを使う（npm に出す bin は依存を持たない。broker の本体は nuxt build が .output/server/node_modules に置いた物を読む）。
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** broker の設定の既定。 */
export const DEFAULT_BROKER = Object.freeze({
  port: 7901,
  bind: "127.0.0.1",
  discovery: "on",
  token: "",
});

/** 立てた broker を Nitro の plugin（終了の順: 登録の解除 → broker の停止）へ渡す置き場（globalThis の鍵）。 */
export const BROKER_HANDLE = Symbol.for("bantou-server/broker");

function isRecord(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** config の broker の項目を検証する（server/utils/bantou/config.ts の loadConfig も同じ物を使う）。 */
export function parseBrokerConfig(v, path) {
  if (v === undefined) return { ...DEFAULT_BROKER };
  if (!isRecord(v)) throw new Error(`config の broker はオブジェクト: ${path}`);
  const port = v.port ?? DEFAULT_BROKER.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`config の broker.port は 0..65535 の整数: ${path}`);
  }
  const bind = v.bind ?? DEFAULT_BROKER.bind;
  if (typeof bind !== "string" || bind.length === 0) {
    throw new Error(`config の broker.bind は空でない文字列: ${path}`);
  }
  const discovery = v.discovery ?? DEFAULT_BROKER.discovery;
  if (discovery !== "on" && discovery !== "off") {
    throw new Error(`config の broker.discovery は "on" か "off": ${path}`);
  }
  const token = v.token ?? DEFAULT_BROKER.token;
  if (typeof token !== "string") {
    throw new Error(`config の broker.token は文字列: ${path}`);
  }
  return { port, bind, discovery, token };
}

/** config file の broker の項目を読む。 */
export function readBrokerConfig(configPath) {
  let data;
  try {
    data = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (e) {
    throw new Error(`config を読めない: ${configPath} (${e instanceof Error ? e.message : String(e)})`);
  }
  return parseBrokerConfig(isRecord(data) ? data.broker : undefined, configPath);
}

/** nuxt build が .output/server/node_modules に置いた @unagents/messenger-broker を読む（exports の "." の import）。 */
export async function loadBrokerModule(serverDir) {
  const pkgDir = join(serverDir, "node_modules", "@unagents", "messenger-broker");
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  } catch (e) {
    throw new Error(`内蔵 broker を読めない（${pkgDir}。nuxt build の出力に無い）: ${e instanceof Error ? e.message : String(e)}`);
  }
  const dot = pkg.exports?.["."];
  const rel = typeof dot === "string" ? dot : (dot?.import ?? dot?.default);
  if (typeof rel !== "string") throw new Error(`内蔵 broker の入口が分からない: ${join(pkgDir, "package.json")}`);
  const mod = await import(pathToFileURL(join(pkgDir, rel)).href);
  if (typeof mod.startBroker !== "function") throw new Error(`内蔵 broker に startBroker が無い: ${pkgDir}`);
  return mod;
}

/** 内蔵 broker を立てる（状態は <workspace>/broker.json）。close は登録の解除（client の close）の後に呼ぶ。 */
export async function startOwnBroker({ startBroker, broker, workspace, log }) {
  const { port: wantPort, bind, discovery, token } = broker;
  await mkdir(workspace, { recursive: true });
  const b = await startBroker({
    port: wantPort,
    bind,
    token,
    discovery: discovery === "on",
    stateFile: join(workspace, "broker.json"),
  });
  log(`broker 起動: port=${b.port} bind=${bind} discovery=${discovery} token=${token ? "有" : "無"} id=${b.id}`);
  if (!["127.0.0.1", "::1", "localhost"].includes(bind) && token === "") {
    log(`警告: token 無しで ${bind} に bind。LAN から誰でも指示を送れる`);
  }
  return { port: b.port, id: b.id, close: () => b.close() };
}
