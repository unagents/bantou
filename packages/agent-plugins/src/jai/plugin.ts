/** JAI の契約の plugin。実行子の起こし方（launch）・SDK の置き場（sdk）・model の一覧（catalog）は host から受ける。 */
import { type AgentInstance, type AgentPlugin, type ModelCatalog, type ProbeHost, type ProbeResult, type RunRequest } from "@agent-hand/bantou-agent-runtime";
import { jaiCatalogFrom } from "./catalog.js";
import { jaiDefaultDir } from "./named.js";
import { findJaiAddon, readJaiModels, type JaiSdkDeps } from "./sdk.js";
import { startInteractive } from "./interactive.js";
import { startWorkerRun } from "./run.js";
import type { JaiRunDeps } from "./common.js";
import type { JaiSessionLaunch } from "./session-launch.js";
import { homedir } from "node:os";
import { join } from "node:path";

export const JAI_AGENT_ID = "jai";
/**
 * 置き場の models.json（SDK を置く時に作る）から今の catalog を読む。無い・壊れている・形が違う時は null（= 選べない）。
 * 呼ぶ度に読み直すので、SDK を置いた後に process を起こし直さなくても、次に plugin を作る時（probe の周期）に一覧が出る。
 */
export function jaiCatalogNow(deps?: JaiSdkDeps): ModelCatalog | null {
  try { return jaiCatalogFrom(readJaiModels(deps)); } catch { return null; }
}

/** 認証の保存場所（個人の認証 = `<config>/jai-tui/credentials.enc` と `<data>/jai-tui/secret.key` の組）の有無。中身は読まない。 */
export async function jaiAuthPresent(env: Record<string, string | undefined>, exists: (p: string) => Promise<boolean>): Promise<boolean> {
  if (env.JAI_API_KEY && env.JAI_USER_ID) return true;
  const home = env.HOME || homedir();
  const dataDir = join(env.XDG_DATA_HOME || join(home, ".local", "share"), "jai-tui");
  return (await exists(join(jaiDefaultDir(env as NodeJS.ProcessEnv), "credentials.enc"))) && (await exists(join(dataDir, "secret.key")));
}

export type CreateJaiPluginOptions = {
  /** probe が SDK を探す為の物（置き場の決まりは呼ぶ側）。 */
  sdk: JaiSdkDeps;
  launch: JaiSessionLaunch;
  /** null = 一覧が無い（選べない。probe の使える・使えないには関わらない）。関数なら plugin を作る時に呼ぶ（`() => jaiCatalogNow(sdk)`）。 */
  catalog: ModelCatalog | null | (() => ModelCatalog | null);
  /** test 用の差し替え。 */
  run?: Partial<Pick<JaiRunDeps, "driverFactory" | "readyTimeoutMs" | "turnStartTimeoutMs">>;
};

export function createJaiPlugin(o: CreateJaiPluginOptions): AgentPlugin {
  return {
    manifest: {
      schemaVersion: 1, id: JAI_AGENT_ID, label: "JAI", transport: "native-sdk",
      capabilities: { interactive: true, worker: true, resume: true, interrupt: true, approval: true, usage: false },
      catalog: typeof o.catalog === "function" ? o.catalog() : o.catalog,
    },
    create(deps): AgentInstance {
      const runDeps: JaiRunDeps = { agent: deps, launch: o.launch, ...o.run };
      return {
        async probe(host: ProbeHost): Promise<ProbeResult> {
          const sdk = { ...o.sdk, env: { ...o.sdk.env, ...host.env } };
          if (host.platform !== process.platform) return { available: false, code: "unsupported_platform", reason: `JAI は ${host.platform} では使えない` };
          const r = findJaiAddon(undefined, sdk);
          if (!r.ok) return { available: false, code: r.reason.includes("版") ? "unsupported_platform" : "executable_missing", reason: r.reason };
          // 認証: 環境変数の鍵の組か、個人の認証の保存場所（credentials.enc と secret.key）の有無だけを見る（中身は読まない）。
          // config.json は設定（project の名前など）で認証ではない。Studio の project の保存場所は確かめられていないので見ない。
          if (!(await jaiAuthPresent(host.env, (p) => deps.fs.exists(p)))) {
            return { available: false, code: "auth_missing", reason: "JAI の認証情報（jai-tui の credentials.enc と secret.key、または JAI_API_KEY・JAI_USER_ID）が無い" };
          }
          return { available: true, version: r.version };
        },
        start(request: RunRequest, signal: AbortSignal) {
          if (request.mode === "worker") return startWorkerRun(runDeps, request, signal);
          return startInteractive(runDeps, request, signal);
        },
      };
    },
  };
}
