#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDefaultConfig } from "./default-config.mjs";
import { NAME_PREFIX_PATTERN } from "./name.mjs";

// --config 省略時: $BANTOU_HOME（無ければ $HOME）の config.json。無ければ旧既定 ~/.config/bantou/config.json（default-config.mjs）
const DEFAULT_CONFIG = resolveDefaultConfig();
/** 退役の印（<workspace>/server.retired。supervisor.mjs の RETIRED_FILE と同じ名前）。v2 の server はこの印を書かない（印が在る workspace の起動拒否だけ残す）。 */
const RETIRED_FILE = "server.retired";
/** 退役済みの起動拒否の exit code。host lock の競合（EXIT_CONFLICT）と同じ 75 を使う: これまでに配った unit も RestartPreventExitStatus=75 を持つので、unit を更新していなくても再起動ループにならない。 */
const EXIT_RETIRED_START = 75;
const binDir = dirname(fileURLToPath(import.meta.url));
const selfBin = fileURLToPath(import.meta.url);

/** この package の npm 版（package.json は npm tarball に必ず入る）。 */
function packageVersion() {
  return JSON.parse(readFileSync(join(binDir, "..", "package.json"), "utf8")).version;
}

/** 引数を解釈する。不正な引数は null を返す。 */
function parseArgs(argv) {
  let config = DEFAULT_CONFIG;
  let serve = false;
  let supervise = false;
  let version = false;
  let handoffProtocol = false;
  let namePrefix;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--config" && i + 1 < argv.length) {
      config = argv[++i];
    } else if (argv[i] === "--name-prefix" && i + 1 < argv.length) {
      namePrefix = argv[++i];
    } else if (argv[i] === "--serve") {
      serve = true;
    } else if (argv[i] === "--supervise") {
      supervise = true;
    } else if (argv[i] === "--version") {
      version = true;
    } else if (argv[i] === "--handoff-protocol") {
      handoffProtocol = true;
    } else {
      return null;
    }
  }
  if (serve && supervise) return null;
  return { config, serve, supervise, version, handoffProtocol, namePrefix };
}

const args = parseArgs(process.argv.slice(2));
if (!args) {
  console.error("usage: bantou [--config <path>] [--name-prefix <a-z0-9 1-16 chars>] | bantou --version");
  process.exit(2);
}

if (args.namePrefix !== undefined) {
  if (!NAME_PREFIX_PATTERN.test(args.namePrefix)) {
    console.error("--name-prefix は英小文字・数字 1〜16 文字");
    process.exit(2);
  }
  // launcher → supervisor → 常駐本体は env を引き継ぐ。常駐本体（plugin）が読む。config の namePrefix より優先
  process.env.BANTOU_NAME_PREFIX = args.namePrefix;
}

if (args.version) {
  console.log(packageVersion());
  process.exit(0);
}

if (args.handoffProtocol) {
  // 引き継ぎに対応した版が自分の対応版を返す（旧 supervisor が引き継ぎ前に確かめる。未対応の版はこの引数で exit 2）
  console.log("1");
  process.exit(0);
}

const configPath = resolve(args.config);

if (!args.serve && !args.supervise) {
  // 既定: launcher。起動時に全コードを読み込み、supervisor（--supervise）を起動して見張る。以後 supervisor が入れ替わっても残る
  const launcher = await import("./launcher.mjs");
  // 退役済み（旧版の退役の指示が <workspace>/server.retired を書いた）なら起動しない。exit 75 は systemd unit の RestartPreventExitStatus（旧 unit も 75 は持つ）で再起動ループにならない
  try {
    const ws = launcher.workspaceOf(configPath);
    if (existsSync(join(ws, RETIRED_FILE))) {
      console.error(
        `${new Date().toISOString()} bantou: この server は退役済み（${join(ws, RETIRED_FILE)}）。起動しない。` +
          `再び使うなら、その file を消してから起動する。host から外すなら unit・user・workspace を消す（docs/ops/server-install.md「退役」）`,
      );
      process.exit(EXIT_RETIRED_START);
    }
  } catch {
    // workspace を読めない時は従来どおり launcher がエラーにする
  }
  // host 単位の多重起動 guard（1 host に bantou-server は 1 つ。競合なら message を出して exit 1。解放は process 終了時）
  const { guardHostLock } = await import("./host-lock.mjs");
  const releaseHostLock = guardHostLock({ info: { workspace: (() => { try { return launcher.workspaceOf(configPath); } catch { return undefined; } })(), version: packageVersion() } });
  let code;
  try {
    code = await launcher.runLauncher({ configPath, selfBin });
  } catch (e) {
    console.error(`${new Date().toISOString()} bantou: ${e instanceof Error ? e.message : String(e)}`);
    releaseHostLock();
    process.exit(1);
  }
  releaseHostLock();
  process.exit(code);
}

const supervisor = await import("./supervisor.mjs");

if (args.supervise) {
  // supervisor。常駐本体は子（--serve）で動かす。更新時は新版の supervisor に引き継ぐ
  let code;
  try {
    code = await supervisor.runSupervisor({ configPath, selfBin, version: packageVersion() });
  } catch (e) {
    console.error(`${new Date().toISOString()} bantou: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  process.exit(code);
} else {
  // 子（常駐本体）。supervisor 経由でない手起動による二重起動を防ぐ
  let workspace;
  try {
    workspace = supervisor.readWorkspace(configPath);
    supervisor.assertServeAllowed(workspace);
  } catch (e) {
    console.error(`${new Date().toISOString()} bantou: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  // agent-messenger に登録する名前（bin/name.mjs）。Nitro を起こす前に決め、runtimeConfig の messenger.name / summary へ env で渡す。
  // 機械の ID が読めない・prefix が不正なら起動しない。--name-prefix（launcher から子まで BANTOU_NAME_PREFIX で渡る）が config の namePrefix より優先
  const { prepareServe, messengerEnv, startBrokerThenNitro } = await import("./serve.mjs");
  let prep;
  try {
    prep = prepareServe({ configPath, workspace, optionPrefix: process.env.BANTOU_NAME_PREFIX || undefined });
  } catch (e) {
    console.error(`${new Date().toISOString()} bantou: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  Object.assign(process.env, messengerEnv(prep));
  // 内蔵 broker を、Nitro（@unagents/messenger-nuxt の client は plugin の起動の瞬間に接続を始める）を import する前に立てる（startBrokerThenNitro が順を縛る）。
  // broker の解決の仕方は変えない（自分の broker を指名しない。自分の broker を優先する段も無いので、config.json の brokers 等が先に選ばれる事がある）
  const brokerLib = await import("./broker.mjs");
  const blog = (m) => console.log(`${new Date().toISOString()} bantou: ${m.replace(/[\r\n]+/g, " ")}`);
  await startBrokerThenNitro({
    startBroker: async () => {
      try {
        return await brokerLib.startOwnBroker({
          startBroker: (await brokerLib.loadBrokerModule(join(binDir, "..", ".output", "server"))).startBroker,
          broker: brokerLib.readBrokerConfig(configPath),
          workspace,
          log: blog,
        });
      } catch (e) {
        console.error(`${new Date().toISOString()} bantou: ${e instanceof Error ? e.message : String(e)}`);
        process.exit(1);
      }
    },
    // 止めるのは plugin（登録の解除 = close の hook の後）
    publish: (broker) => {
      globalThis[brokerLib.BROKER_HANDLE] = broker;
    },
    importNitro: async () => {
      // config の中身（token 等）は env に載せない。パスだけを Nitro の runtimeConfig へ渡す
      process.env.NUXT_BANTOU_CONFIG_PATH = configPath;
      // 常駐本体へ自分の npm 版を渡す（status の server-info の答えの version）
      process.env.NUXT_BANTOU_SERVER_VERSION = packageVersion();
      // npm package に同梱した protocol 定義（packages/server/protocol/、scripts/copy-protocol.mjs が作る）
      process.env.NUXT_BANTOU_PROTOCOL_DIR = join(binDir, "..", "protocol");
      await import(join(binDir, "..", ".output", "server", "index.mjs"));
    },
  });
}
