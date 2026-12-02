import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { startBroker } from "@unagents/messenger-broker";
import type { Config } from "./config";

/** 立てた内蔵 broker。close は登録の解除（client の close）の後に呼ぶ。 */
export interface OwnBroker {
  port: number;
  close(): Promise<void>;
}

/** 内蔵 broker を立てる（状態は <workspace>/broker.json）。 */
export async function startOwnBroker(config: Pick<Config, "broker" | "workspace">, log: (m: string) => void): Promise<OwnBroker> {
  const { port: wantPort, bind, discovery, token } = config.broker;
  await mkdir(config.workspace, { recursive: true });
  const broker = await startBroker({
    port: wantPort,
    bind,
    token,
    discovery: discovery === "on",
    stateFile: join(config.workspace, "broker.json"),
  });
  log(`broker 起動: port=${broker.port} bind=${bind} discovery=${discovery} token=${token ? "有" : "無"} id=${broker.id}`);
  if (!["127.0.0.1", "::1", "localhost"].includes(bind) && token === "") {
    log(`警告: token 無しで ${bind} に bind。LAN から誰でも指示を送れる`);
  }
  return { port: broker.port, close: () => broker.close() };
}
