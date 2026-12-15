import { toNodeListener } from "h3";
import { defineNitroPlugin, useRuntimeConfig } from "nitropack/runtime";
import { startDaemon, type Daemon } from "../utils/bantou/daemon";
import { fatalLine, log } from "../utils/bantou/log";
import { startMcpListener } from "../utils/bantou/mcp";

/**
 * bantou-server の常駐本体。broker・peer 登録・指示（launch / stop / reply / server-info）の処理を 1 つの plugin で async 直列に起動する。
 * node-listener preset は listen しないので、/mcp 用の listener だけ daemon 経由で自前で立てる。
 * signal と exit はここで握る。
 */
export default defineNitroPlugin((nitro) => {
  const { configPath, protocolDir, serverVersion } = useRuntimeConfig().bantou;
  let daemon: Daemon | undefined;
  let stopping = false;

  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    log(`${signal} 受信、終了処理`);
    const hard = setTimeout(() => {
      log("終了処理タイムアウト");
      process.exit(daemon?.exitCode() ?? 0);
    }, 10_000); // daemon.stop の中の、結果の書き込みを待つ上限（5 秒）の分を足してある
    void (async () => {
      try {
        await daemon?.stop(signal);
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

  void startDaemon(configPath, {
    protocolDir,
    serverVersion: serverVersion || undefined,
    // 自己更新の入れ替え: update.json に restart を書いた後、ここから終了する（exit 0。supervisor が update.json を見て新しい版で起こし直す）
    requestExit: (reason) => shutdown(reason),
    // 起動 option --name-prefix（bin wrapper が launcher から子まで env で渡す）。config の namePrefix より優先
    ...(process.env.BANTOU_NAME_PREFIX ? { namePrefix: process.env.BANTOU_NAME_PREFIX } : {}),
    startMcp: (opts) => startMcpListener(toNodeListener(nitro.h3App), opts),
  })
    .then((d) => {
      daemon = d;
    })
    .catch((e: unknown) => {
      console.error(fatalLine(e instanceof Error ? e.message : String(e)));
      process.exit(1);
    });
});
