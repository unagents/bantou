import { hostname } from "node:os";
import { toNodeListener } from "h3";
import { defineNitroPlugin, useRuntimeConfig } from "nitropack/runtime";
import { createMessengerClient, type MessengerClient } from "@unagents/messenger-client";
import { startOwnBroker, type OwnBroker } from "../utils/bantou/broker";
import { loadConfig } from "../utils/bantou/config";
import { startDaemon, type Daemon } from "../utils/bantou/daemon";
import { fatalLine, log } from "../utils/bantou/log";
import { startMcpListener } from "../utils/bantou/mcp";
import { clientPort } from "../utils/bantou/messenger";
import { resolveServerName } from "../utils/bantou/name";

/**
 * bantou-server の常駐本体。broker・peer 登録・指示（launch / stop / reply / server-info）の処理を 1 つの plugin で async 直列に起動する。
 * node-listener preset は listen しないので、/mcp 用の listener だけ daemon 経由で自前で立てる。
 * signal と exit はここで握る。終了は daemon.stop（受信を外す）→ client の close（登録の解除）→ broker の停止 の順。
 */
export default defineNitroPlugin((nitro) => {
  const { configPath, protocolDir, serverVersion } = useRuntimeConfig().bantou;
  let daemon: Daemon | undefined;
  let client: MessengerClient | undefined;
  let broker: OwnBroker | undefined;
  let stopping = false;

  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    log(`${signal} 受信、終了処理`);
    const hard = setTimeout(() => {
      log("終了処理タイムアウト");
      process.exit(daemon?.exitCode() ?? 0);
    }, 5000);
    void (async () => {
      try {
        await daemon?.stop();
        await client?.close();
        await broker?.close();
        if (broker) log("broker 停止");
        await nitro.hooks.callHook("close");
      } catch (e) {
        log(`終了処理エラー: ${e instanceof Error ? e.message : String(e)}`);
      }
      clearTimeout(hard);
      const code = daemon?.exitCode() ?? 0;
      log(code === 0 ? "終了" : `終了 (exit ${code})`);
      process.exit(code);
    })();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  void (async () => {
    const config = await loadConfig(configPath);
    // 名前: 機械の ID が読めなければ起動しない。起動 option --name-prefix（bin wrapper が launcher から子まで env で渡す）が config の namePrefix より優先
    const name = resolveServerName({ optionPrefix: process.env.BANTOU_NAME_PREFIX || undefined, configPrefix: config.namePrefix });
    broker = await startOwnBroker(config, log);
    // 接続先は agent-messenger の通常の解決（env → config → UDP 発見 → ローカル fallback）に任せる
    const c = createMessengerClient({
      name,
      summary: `${hostname()} ${config.workspace}`,
      autoStartBroker: false,
      log: (m) => log(`messenger: ${m}`),
    });
    client = c;
    const port = clientPort(c, name, c.connect());
    daemon = await startDaemon(configPath, {
      messenger: port,
      protocolDir,
      serverVersion: serverVersion || undefined,
      // 自己更新の入れ替え: update.json に restart を書いた後、ここから終了する（exit 0。supervisor が update.json を見て新しい版で起こし直す）
      requestExit: (reason) => shutdown(reason),
      startMcp: (opts) => startMcpListener(toNodeListener(nitro.h3App), opts),
    });
  })().catch(async (e: unknown) => {
    console.error(fatalLine(e instanceof Error ? e.message : String(e)));
    await client?.close().catch(() => {});
    await broker?.close().catch(() => {});
    process.exit(1);
  });
});
