/** JAI の契約の plugin。実行子の起こし方（launch）・SDK の置き場（sdk）・model の一覧（catalog）は host から受ける。 */
import { type AgentInstance, type AgentPlugin, type HostFs, type ModelCatalog, type ProbeHost, type ProbeResult, type RunRequest } from "../../runtime/index.ts";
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

/** Project の鍵の在りか（SDK 0.2.0 の読み順の上から）。 */
export type JaiProjectKeyPlace = "env" | "project_file" | "legacy_profile";

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Project の鍵の在りかの有無。SDK 0.2.0 は Project の鍵だけで話し、個人の認証（credentials.enc・secret.key・JAI_API_KEY・JAI_USER_ID）は使わない。
 * 読み順は SDK と同じ: `JAI_PROJECT_API_KEY` → `<config>/jai-tui/project.json` → 旧 jai-studio の設定の profile `jai`（env が production の時だけ）。
 * 上位が在る時は下位を見ない（SDK は、在るのに空・崩れている上位から下位へ落ちない）。
 * 鍵の値は取り出さない・log に出さない。env は空でないか、project.json は在るかだけを見る。中身・権限の正しさは、起動の時の SDK の error に任せる。
 */
export async function jaiProjectKeyPlace(env: Record<string, string | undefined>, fs: Pick<HostFs, "exists" | "readFile">): Promise<JaiProjectKeyPlace | null> {
  const fromEnv = env.JAI_PROJECT_API_KEY;
  if (fromEnv !== undefined) return fromEnv.trim() !== "" ? "env" : null;
  try {
    if (await fs.exists(join(jaiDefaultDir(env as NodeJS.ProcessEnv), "project.json"))) return "project_file";
    const home = env.HOME || homedir();
    const legacy = join(env.XDG_CONFIG_HOME || join(home, ".config"), "jai-studio", "config.json");
    if (!(await fs.exists(legacy))) return null;
    const v: unknown = JSON.parse(await fs.readFile(legacy));
    const profiles = isRec(v) ? v.profiles : undefined;
    const jai = isRec(profiles) ? profiles.jai : undefined;
    if (!isRec(jai) || jai.env !== "production") return null;
    return typeof jai.apiKey === "string" && jai.apiKey.trim() !== "" ? "legacy_profile" : null;
  } catch { return null; }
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
      const catalog = typeof o.catalog === "function" ? o.catalog() : o.catalog;
      const runDeps: JaiRunDeps = { agent: deps, launch: o.launch, catalog, ...o.run };
      return {
        async probe(host: ProbeHost): Promise<ProbeResult> {
          const sdk = { ...o.sdk, env: { ...o.sdk.env, ...host.env } };
          if (host.platform !== process.platform) return { available: false, code: "unsupported_platform", reason: `JAI は ${host.platform} では使えない` };
          const r = findJaiAddon(undefined, sdk);
          if (!r.ok) return { available: false, code: r.code, reason: r.reason };
          // 認証: SDK 0.2.0 は Project の鍵だけで話す。鍵の在りかの有無だけを見る（値は取り出さない）。個人の認証の file は見ない・要らない。
          // 在りかが在って中身・権限が崩れている時は、ここで決めつけず、起動の時の error（auth_missing と直し方の文）に任せる。
          if (!(await jaiProjectKeyPlace(host.env, deps.fs))) {
            return { available: false, code: "auth_missing", reason: "JAI の Project の鍵が無い（JAI_PROJECT_API_KEY か、jai-tui の project.json）" };
          }
          // SDK を後から置いた時の一覧は manifest（登録の時に固まる）より新しい。probe の度に置き場から読み直して返す。
          const catalog = jaiCatalogNow(o.sdk);
          return { available: true, version: r.version, ...(catalog ? { catalog } : {}) };
        },
        start(request: RunRequest, signal: AbortSignal) {
          if (request.mode === "worker") return startWorkerRun(runDeps, request, signal);
          return startInteractive(runDeps, request, signal);
        },
      };
    },
  };
}
