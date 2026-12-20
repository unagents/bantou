/** JAI の契約の plugin。実行子の起こし方（launch）・SDK の置き場（sdk）・model の一覧（catalog）は host から受ける。 */
import { type AgentInstance, type AgentPlugin, type ModelCatalog, type ProbeHost, type ProbeResult, type RunRequest } from "@agent-hand/bantou-agent-runtime";
import { validateCatalog } from "@agent-hand/bantou-agent-runtime/manifest";
import { jaiDefaultDir } from "./named.js";
import { findJaiAddon, type JaiSdkDeps } from "./sdk.js";
import { startInteractive } from "./interactive.js";
import { startWorkerRun } from "./run.js";
import type { JaiRunDeps } from "./common.js";
import type { JaiSessionLaunch } from "./session-launch.js";
import { join } from "node:path";

export const JAI_AGENT_ID = "jai";
/** catalog を読めない時に manifest に載せる 1 件（probe が使えない理由を返すので、選ばれない）。 */
const UNAVAILABLE_CATALOG: ModelCatalog = { schemaVersion: 1, recommendedModelId: "unavailable", models: [{ id: "unavailable", label: "unavailable", value: "unavailable" }] };

/** SDK の置き場の隣の `models.json` を読む。無い・壊れている・形が違う時は null（= 使えない）。path は引数。 */
export function loadJaiCatalog(path: string, readText: (p: string) => string | null): ModelCatalog | null {
  const text = readText(path);
  if (text === null) return null;
  try { return validateCatalog(JSON.parse(text)); } catch { return null; }
}

export type CreateJaiPluginOptions = {
  /** probe が SDK を探す為の物（置き場の決まりは呼ぶ側）。 */
  sdk: JaiSdkDeps;
  launch: JaiSessionLaunch;
  /** null = models.json が無い・壊れている。 */
  catalog: ModelCatalog | null;
  /** test 用の差し替え。 */
  run?: Partial<Pick<JaiRunDeps, "driverFactory" | "readyTimeoutMs" | "turnStartTimeoutMs">>;
};

export function createJaiPlugin(o: CreateJaiPluginOptions): AgentPlugin {
  return {
    manifest: {
      schemaVersion: 1, id: JAI_AGENT_ID, label: "JAI", transport: "native-sdk",
      capabilities: { interactive: true, worker: true, resume: true, interrupt: true, approval: true, usage: false },
      catalog: o.catalog ?? UNAVAILABLE_CATALOG,
    },
    create(deps): AgentInstance {
      const runDeps: JaiRunDeps = { agent: deps, launch: o.launch, ...o.run };
      return {
        async probe(host: ProbeHost): Promise<ProbeResult> {
          const sdk = { ...o.sdk, env: { ...o.sdk.env, ...host.env } };
          if (o.catalog === null) return { available: false, code: "executable_missing", reason: "JAI の model 一覧（models.json）が無い・読めない" };
          if (host.platform !== process.platform) return { available: false, code: "unsupported_platform", reason: `JAI は ${host.platform} では使えない` };
          const r = findJaiAddon(undefined, sdk);
          if (!r.ok) return { available: false, code: r.reason.includes("版") ? "unsupported_platform" : "executable_missing", reason: r.reason };
          // 認証: 環境変数の鍵の組か、jai-tui の設定 file の有無（中身は読まない）
          const e = host.env;
          const hasKeys = !!e.JAI_API_KEY && !!e.JAI_USER_ID;
          if (!hasKeys && !(await deps.fs.exists(join(jaiDefaultDir(e as NodeJS.ProcessEnv), "config.json")))) {
            return { available: false, code: "auth_missing", reason: "JAI の認証情報（jai-tui の設定 file または JAI_API_KEY・JAI_USER_ID）が無い" };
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
