#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { DEFAULT_CONFIG, parseArgs, USAGE, type CliArgs } from "./args.js";
import { runDaemon } from "./daemon.js";
import { fatalLine } from "./log.js";
// 静的 import にする（動的 import にしない）。daemon.ts / sessions.ts が静的に import している module を
// ここで動的 import すると、bun build --compile がその依存（zod）を遅延初期化に包み、MCP SDK の
// top-level が zod の初期化前に走って起動時に落ちる（0.1.54: TypeError: undefined is not a constructor）。
import { runMemoryCli } from "./memory-settings.js";
import { runCoordinatorMcp } from "./coordinator-mcp.js";
import { watchParent } from "./parent-watch.js";
import { dirname } from "node:path";
import { assertServiceInvocation, startupFailureExitCode } from "./service-mode.js";
import { processStopSignals, spawnServiceChild, superviseService } from "./service-supervisor.js";
import { selfCommand } from "./status-line.js";

// launchd 向け内部入口。再試行は OS が担当し、恒久エラーは正常終了へ変換する。
// service の他の操作（status / stop 等）はまだ実装していない。
if (process.argv[2] === "service" && process.argv[3] === "supervise") {
  const childArgs = process.argv.slice(4);
  try {
    const serviceArgs = parseArgs(childArgs);
    if (serviceArgs.service !== true) throw new Error("service supervise は --service の明示が必要");
    assertServiceInvocation(serviceArgs, { uid: process.getuid?.(), euid: process.geteuid?.(), home: process.env.HOME, path: process.env.PATH });
  } catch (e) {
    console.error(fatalLine(e instanceof Error ? e.message : String(e)));
    process.exit(0);
  }
  const [command, ...prefix] = selfCommand();
  process.exit(await superviseService({
    start: () => spawnServiceChild(command!, [...prefix, ...childArgs], { cwd: process.cwd(), env: { ...process.env } }),
    onSignal: processStopSignals,
    log: (line) => console.error(line),
  }));
}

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

if (process.argv[2] === "temp-gate-hook") {
  // 一時チャットの PreToolUse hook（center の関門へ問う。fail closed = exit 2）。daemon は読み込まない
  const { runTempGateHook } = await import("./temp/gate-hook.js");
  process.exit(await runTempGateHook({ env: process.env, stdin: process.stdin, out: (s) => void process.stdout.write(s), err: (s) => void process.stderr.write(s) }));
}

if (process.argv[2] === "jai-session") {
  // JAI の会話 1 件の子 process（jai-tui の SDK をこの中で動かす。center が子として起動する）。daemon は読み込まない
  const { runJaiSessionChild } = await import("./agents/jai/session-child.js");
  process.exit(await runJaiSessionChild());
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
  const { runStandIn, stopStandIn } = await import("./stand-in.js");
  const r = await runStandIn(process.argv.slice(3), { out: (l) => console.log(l), err: (l) => console.error(l) });
  if (r !== "serving") process.exit(r);
  // 親が死んだ: すぐ exit せず、受け取り切って登録を外してから終わる（stdin の終わりと同じ道）
  watchParent({ onOrphan: () => stopStandIn("parent-gone") });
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

runDaemon(args).catch((e: unknown) => {
  console.error(fatalLine(e instanceof Error ? e.message : String(e)));
  // 従来の sidecar の port 競合時の挙動を維持し、サービスでは恒久エラーを区別する。
  process.exit(startupFailureExitCode(e, args));
});
