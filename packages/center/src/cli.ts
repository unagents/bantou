#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { DEFAULT_CONFIG, parseArgs, USAGE, type CliArgs } from "./args.js";
import { fatalLine } from "./log.js";
// 静的 import にする（動的 import にしない）。daemon.ts / sessions.ts が静的に import している module を
// ここで動的 import すると、bun build --compile がその依存（zod）を遅延初期化に包み、MCP SDK の
// top-level が zod の初期化前に走って起動時に落ちる（0.1.54: TypeError: undefined is not a constructor）。
import { runMemoryCli } from "./memory-settings.js";
import { runCoordinatorMcp } from "./coordinator-mcp.js";
import { watchParent } from "./parent-watch.js";
import { dirname } from "node:path";
import { resolvePairServerVersion } from "./pair.js";
import { nitroSide } from "./center-bridge.js";
import { serveCenterHttp, type CenterHttp, type NodeListener } from "./http-serve.js";
import { createShutdown } from "./shutdown.js";

if (process.argv[2] === "status-line") {
  // claude の statusLine から呼ばれるサブコマンド（stdin の JSON を center に POST する）。daemon は読み込まない
  const { runStatusLine } = await import("./status-line.js");
  process.exit(await runStatusLine(process.argv.slice(3)));
}

if (process.argv[2] === "hook") {
  // claude の hooks から呼ばれるサブコマンド（stdin の JSON を center に POST する）。daemon は読み込まない
  const { runHook } = await import("./status-line.js");
  process.exit(await runHook(process.argv.slice(3)));
}

if (process.argv[2] === "memory") {
  // 外部記憶の設定（center の側だけで扱う。MCP からは変えられない）。daemon は読み込まない
  process.exit(
    runMemoryCli(process.argv.slice(3), DEFAULT_CONFIG, {
      readStdin: () => readFileSync(0, "utf8"),
      readFile: (p) => readFileSync(p, "utf8"),
      out: (l) => console.log(l),
      err: (l) => console.error(l),
    }),
  );
}

if (process.argv[2] === "coordinator-mcp") {
  // 統括の道具を出す独立した MCP の server（http）。center が子として起動する。daemon は読み込まない
  const r = await runCoordinatorMcp(process.argv.slice(3), dirname(DEFAULT_CONFIG), { out: (l) => console.log(l), err: (l) => console.error(l) });
  if (r !== "serving") process.exit(r);
  // 親の center が消えたら自分も止まる
  watchParent({ onOrphan: () => process.exit(0) });
  process.once("SIGTERM", () => process.exit(0));
  process.once("SIGINT", () => process.exit(0));
  await new Promise<never>(() => {});
}

if (process.argv[2] === "stand-in") {
  // スリープ中の session の身代わりの messenger peer（center が子として起動する。1 session = 1 process）。daemon は読み込まない
  const { runStandIn } = await import("./stand-in.js");
  const r = await runStandIn(process.argv.slice(3), { out: (l) => console.log(l), err: (l) => console.error(l) });
  if (r !== "serving") process.exit(r);
  watchParent({ onOrphan: () => process.exit(0) });
  await new Promise<never>(() => {});
}

if (process.argv[2] === "mcp") {
  // MCP の接続の設定・鍵・試す（center の側だけで扱う。MCP からは変えられない）。daemon は読み込まない
  const { runMcpCli } = await import("./mcp-cli.js");
  const { readFileSync } = await import("node:fs");
  const { DEFAULT_CONFIG } = await import("./args.js");
  process.exit(
    await runMcpCli(process.argv.slice(3), DEFAULT_CONFIG, {
      readStdin: () => readFileSync(0, "utf8"),
      readFile: (p) => readFileSync(p, "utf8"),
      out: (l) => console.log(l),
      err: (l) => console.error(l),
    }),
  );
}

let args: CliArgs;
try {
  args = parseArgs(process.argv.slice(2));
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  console.error(USAGE);
  process.exit(2);
}

// ここから daemon。Nitro（.output。nuxt build が作る）を読むのは daemon の時だけ（上の sub command は読まない）。
// .output は入口と別に bundle された module の塊で、入口が静的に import する module と file を共有しない（上の静的 import の注意に当たらない）
let nitroListener: NodeListener;
try {
  // @ts-ignore -- nuxt build の生成物（型は無い）。bun build --compile が固められる様に、path は文字列のまま書く
  nitroListener = ((await import("../.output/server/index.mjs")) as { listener: NodeListener }).listener;
} catch (e) {
  console.error(fatalLine(`Nitro の出力（.output）を読めない。nuxt build が要る: ${e instanceof Error ? e.message : String(e)}`));
  process.exit(1);
}
const nitro = nitroSide();
if (!nitro) {
  console.error(fatalLine("Nitro の出力（.output）に center の plugin が無い"));
  process.exit(1);
}

// 入口が node:http の server を持つ（http の時だけ）。終了は daemon の後始末 → server → Nitro の close の順（shutdown.ts）
let http: CenterHttp | null = null;
const shutdown = createShutdown({
  closeServer: async () => {
    await http?.closeServer();
  },
  closeNitro: () => nitro.close(),
  exit: (code) => process.exit(code),
});

// ready の前の想定外の例外は起動失敗として exit 1（Nitro の runtime も handler を付けて握りつぶすので、ここで終わらせる）。ready で外し、終了の handler に替える
const startupFailure = (kind: string) => (e: unknown): void => {
  console.error(fatalLine(`${kind}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`));
  process.exit(1);
};
const onStartupException = startupFailure("uncaughtException");
const onStartupRejection = startupFailure("unhandledRejection");
process.on("uncaughtException", onStartupException);
process.on("unhandledRejection", onStartupRejection);

nitro
  .start({
    args,
    pairServerVersion: (warn) => resolvePairServerVersion({ warn }),
    listen: async (opts) => {
      http = await serveCenterHttp(nitroListener, opts);
      return { port: http.port, close: () => http!.closeContext() };
    },
    ready: (c) => {
      process.off("uncaughtException", onStartupException);
      process.off("unhandledRejection", onStartupRejection);
      shutdown.arm(c);
      process.once("SIGTERM", () => void shutdown.run("SIGTERM"));
      process.once("SIGINT", () => void shutdown.run("SIGINT"));
      process.once("SIGHUP", () => void shutdown.run("SIGHUP"));
      // 例外で落ちる場合も子を残さない
      process.on("uncaughtException", (e) => {
        c.log(`uncaughtException: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
        void shutdown.run("uncaughtException");
      });
      process.on("unhandledRejection", (e) => {
        c.log(`unhandledRejection: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
        void shutdown.run("unhandledRejection");
      });
      // どの経路で exit しても、残っている子には SIGKILL を送る（最後の砦。SIGKILL された時は走らない）
      process.on("exit", () => c.killAllSync("SIGKILL"));
      // 読み手の消えた pipe への書込（EPIPE）で落ちない
      process.stderr.on("error", () => {});
      process.stdout.on("error", () => {});
    },
    requestShutdown: (reason) => void shutdown.run(reason),
  })
  .catch((e: unknown) => {
    // port が設定から決まる起動（`--port` 無し。bantou-center の本番）が使用中で終わる時は、正常終了にする（launchd が再起動し続けない。設計書 #16・#32）
    // PortInUseError は .output の側の写しなので instanceof でなく name で見分ける
    if ((e as Error | undefined)?.name === "PortInUseError" && args.port === undefined) {
      console.error(fatalLine((e as Error).message));
      process.exit(0);
    }
    console.error(fatalLine(e instanceof Error ? e.message : String(e)));
    process.exit(1);
  });
