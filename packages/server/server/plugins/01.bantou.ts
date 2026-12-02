import { toNodeListener } from "h3";
import { defineNitroPlugin, useRuntimeConfig } from "nitropack/runtime";
import { BROKER_HANDLE, type OwnBroker } from "../../bin/broker.mjs";
import { startDaemon, type Daemon } from "../utils/bantou/daemon";
import { fatalLine, log } from "../utils/bantou/log";
import { startMcpListener } from "../utils/bantou/mcp";
import { nitroPort } from "../utils/bantou/messenger";
import { stopInOrder } from "../utils/bantou/shutdown";
// @unagents/messenger-nuxt が server の auto-import に足す物（Nitro の #imports から明示して読む）
import { useMessenger } from "#imports";

/**
 * bantou-server の常駐本体。指示（launch / stop / reply / server-info）の処理を起こす。
 * - 内蔵 broker は bin（--serve の経路、bin/broker.mjs）が Nitro を import する前に立てる（module の client が接続を始める前に在る）。
 * - agent-messenger の client（broker の解決と接続・名前の登録・close の hook での解除）は @unagents/messenger-nuxt が持つ。
 *   名前は bin が決めて NUXT_MESSENGER_NAME で渡す。daemon は口（nitroPort: useMessenger と hook `messenger:message`）だけを使う。
 * node-listener preset は listen しないので、/mcp 用の listener だけ daemon 経由で自前で立てる。
 * signal と exit はここで握る。終了は daemon.stop（受信を外す）→ close の hook（module が登録を解除）→ broker の停止 の順。
 */
export default defineNitroPlugin((nitro) => {
  const rc = useRuntimeConfig();
  const { configPath, protocolDir, serverVersion } = rc.bantou;
  const { name } = rc.messenger;
  const broker = (globalThis as Record<symbol, OwnBroker | undefined>)[BROKER_HANDLE];
  let daemon: Daemon | undefined;
  let stopping = false;

  /** 終了の段（順は stopInOrder: daemon.stop → close の hook（module が登録を解除）→ broker の停止）。 */
  const steps = {
    callClose: async (): Promise<void> => {
      await nitro.hooks.callHook("close");
    },
    ...(broker
      ? {
          closeBroker: async (): Promise<void> => {
            await broker.close();
            log("broker 停止");
          },
        }
      : {}),
  };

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
        const d = daemon;
        await stopInOrder({ ...steps, ...(d ? { stopDaemon: () => d.stop() } : {}) });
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
    if (!name) throw new Error("agent-messenger の名前が無い（bin が NUXT_MESSENGER_NAME を渡していない）");
    if (!broker) throw new Error("内蔵 broker が無い（bin の --serve の経路を通さずに起動した）");
    daemon = await startDaemon(configPath, {
      messenger: nitroPort({
        name,
        api: () => useMessenger(),
        listen: (handler) => nitro.hooks.hook("messenger:message", handler),
        log: (m) => log(`messenger: ${m}`),
      }),
      protocolDir,
      serverVersion: serverVersion || undefined,
      // 自己更新の入れ替え: update.json に restart を書いた後、ここから終了する（exit 0。supervisor が update.json を見て新しい版で起こし直す）
      requestExit: (reason) => shutdown(reason),
      startMcp: (opts) => startMcpListener(toNodeListener(nitro.h3App), opts),
    });
  })().catch(async (e: unknown) => {
    console.error(fatalLine(e instanceof Error ? e.message : String(e)));
    await stopInOrder(steps).catch(() => {});
    process.exit(1);
  });
});
