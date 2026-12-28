import { join } from "node:path";
import { startBroker } from "@unagents/messenger-broker";
import type { Config } from "../../shared/types/config";

/** 内蔵の messenger broker を起こす。止めるのは返した物の close（呼び出し側が順序を決める）。 */
export async function startServerBroker(config: Config["broker"], workspace: string, log: (msg: string) => void): Promise<Awaited<ReturnType<typeof startBroker>>> {
  const { port: wantPort, bind, discovery, token } = config;
  const broker = await startBroker({
    port: wantPort,
    bind,
    token,
    discovery: discovery === "on",
    stateFile: join(workspace, "broker.json"),
  });
  log(`broker 起動: port=${broker.port} bind=${bind} discovery=${discovery} token=${token ? "有" : "無"} id=${broker.id}`);
  if (!["127.0.0.1", "::1", "localhost"].includes(bind) && token === "") {
    log(`警告: token 無しで ${bind} に bind。LAN から誰でも指示を送れる`);
  }
  return broker;
}
