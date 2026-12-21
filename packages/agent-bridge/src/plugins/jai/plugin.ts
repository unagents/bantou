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

/** 認証の保存場所（個人の認証 = `<config>/jai-tui/credentials.enc` と `<data>/jai-tui/secret.key` の組）の有無。中身は読まない。 */
export async function jaiAuthPresent(env: Record<string, string | undefined>, exists: (p: string) => Promise<boolean>): Promise<boolean> {
  if (env.JAI_API_KEY && env.JAI_USER_ID) return true;
  const home = env.HOME || homedir();
  const dataDir = join(env.XDG_DATA_HOME || join(home, ".local", "share"), "jai-tui");
  return (await exists(join(jaiDefaultDir(env as NodeJS.ProcessEnv), "credentials.enc"))) && (await exists(join(dataDir, "secret.key")));
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Studio の project の構成の有無。jai-tui の config.json の `project` が、jai-studio の設定の `profiles` に在る時だけ true。
 * 見るのは名前の有無だけ（鍵などの値は取り出さない・log に出さない）。ファイルが無ければ false、在って形が崩れていれば null（分からない）。
 */
export async function jaiStudioProjectPresent(env: Record<string, string | undefined>, fs: Pick<HostFs, "exists" | "readFile">): Promise<boolean | null> {
  const home = env.HOME || homedir();
  const tui = join(jaiDefaultDir(env as NodeJS.ProcessEnv), "config.json");
  const studio = join(env.XDG_CONFIG_HOME || join(home, ".config"), "jai-studio", "config.json");
  const read = async (p: string): Promise<{ state: "none" } | { state: "bad" } | { state: "ok"; value: Record<string, unknown> }> => {
    try {
      if (!(await fs.exists(p))) return { state: "none" };
      const v: unknown = JSON.parse(await fs.readFile(p));
      return isRec(v) ? { state: "ok", value: v } : { state: "bad" };
    } catch { return { state: "bad" }; }
  };
  const t = await read(tui);
  if (t.state === "none") return false;
  if (t.state === "bad") return null;
  const project = t.value.project;
  if (project === undefined || project === null || project === "") return false;
  if (typeof project !== "string") return null;
  const st = await read(studio);
  if (st.state === "none") return false;
  if (st.state === "bad") return null;
  const profiles = st.value.profiles;
  if (isRec(profiles)) return Object.prototype.hasOwnProperty.call(profiles, project);
  if (Array.isArray(profiles)) return profiles.some((x) => isRec(x) && (x.name === project || x.id === project));
  return profiles === undefined ? false : null;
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
          // 認証: 環境変数の鍵の組か、個人の認証の保存場所（credentials.enc と secret.key）の有無だけを見る（中身は読まない）。
          // SDK は、Studio の project の鍵で話す時も個人の認証の組を要る。project の構成だけの host は使えない（理由だけ変える）。
          // 個人の認証が在って project の構成が崩れている時は、ここで決めつけず、起動の時の error（auth_missing と直し方の文）に任せる。
          if (!(await jaiAuthPresent(host.env, (p) => deps.fs.exists(p)))) {
            const studio = await jaiStudioProjectPresent(host.env, deps.fs);
            const what = "個人の認証（jai-tui の credentials.enc と secret.key、または JAI_API_KEY・JAI_USER_ID）";
            return { available: false, code: "auth_missing", reason: studio ? `Studio の project の構成は在るが、JAI の${what}が無い。project で使う時も要る` : `JAI の${what}が無い` };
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
