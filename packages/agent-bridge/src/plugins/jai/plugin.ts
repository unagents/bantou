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
 * 鍵の値は取り出さない・log に出さない。使えない形（env の空・空白や制御文字、project.json の権限）は null にする。理由は jaiProjectKeyState が答える。
 */
export async function jaiProjectKeyPlace(env: Record<string, string | undefined>, fs: Pick<HostFs, "exists" | "readFile" | "mode">): Promise<JaiProjectKeyPlace | null> {
  const s = await jaiProjectKeyState(env, fs);
  return s === "env" || s === "project_file" || s === "legacy_profile" ? s : null;
}

/** 在りかは在るが、SDK が起動で必ず断る形（上流 v0.2.0 の project_key.rs の resolve と同じ規則）。 */
export type JaiProjectKeyProblem = "env_empty" | "env_chars" | "file_perm";

// Rust の str::trim・char::is_whitespace（White_Space）・char::is_control（Cc）と同じ集合（rustc 1.98.1 と node 24 で全 code point を測って一致）。
// JS の trim() は集合が違う（U+0085 を除かず、U+FEFF を除く）ので使わない。
const EDGE_WS = /^\p{White_Space}+|\p{White_Space}+$/gu;
const BAD_CHAR = /[\p{White_Space}\p{Cc}]/u;

const KEY_PROBLEM: Record<JaiProjectKeyProblem, string> = {
  env_empty: "JAI_PROJECT_API_KEY が空または空白だけ（SDK は下位の project.json を見ない）",
  env_chars: "JAI_PROJECT_API_KEY に空白または制御文字が入っている",
  file_perm: "jai-tui の project.json が所有者以外に開いている（`chmod 600` で所有者だけが読み書きできる権限にする。既定 ~/.config/jai-tui/project.json）",
};

/**
 * 在りかに加えて、値を取り出さずに分かる「使えない形」を答える。
 * env は前後の空白を除いて空か、空白・制御文字が残るか。project.json は中身を読まず、unix で group/other に開いているか（host が mode を持つ時だけ）。
 * project.json の中身（JSON の形・apiKey）は見ない。そこは起動の時の SDK の error に任せる。
 */
export async function jaiProjectKeyState(env: Record<string, string | undefined>, fs: Pick<HostFs, "exists" | "readFile" | "mode">): Promise<JaiProjectKeyPlace | JaiProjectKeyProblem | null> {
  const fromEnv = env.JAI_PROJECT_API_KEY;
  if (fromEnv !== undefined) {
    const key = fromEnv.replace(EDGE_WS, "");
    if (key === "") return "env_empty";
    return BAD_CHAR.test(key) ? "env_chars" : "env";
  }
  try {
    const pj = join(jaiDefaultDir(env as NodeJS.ProcessEnv), "project.json");
    if (await fs.exists(pj)) {
      // win32 かどうかは、この process の OS で見る（probe は先に host.platform と process.platform が同じ事を確かめている）
      const mode = process.platform === "win32" || !fs.mode ? null : await fs.mode(pj);
      return mode !== null && (mode & 0o077) !== 0 ? "file_perm" : "project_file";
    }
    const home = env.HOME || homedir();
    const legacy = join(env.XDG_CONFIG_HOME || join(home, ".config"), "jai-studio", "config.json");
    if (!(await fs.exists(legacy))) return null;
    const v: unknown = JSON.parse(await fs.readFile(legacy));
    const profiles = isRec(v) ? v.profiles : undefined;
    if (!isRec(profiles)) return null;
    // 上流（legacy_profile.rs）は profiles の全部を { env: 文字列, apiKey: 文字列 } として読む（serde。default が無い）。
    // 別の profile でも形が 1 つ違えば file 全体を読めず、鍵は無い扱いになる。余分な field は上流も通す
    for (const p of Object.values(profiles)) if (!isRec(p) || typeof p.env !== "string" || typeof p.apiKey !== "string") return null;
    const jai = profiles.jai;
    if (!isRec(jai) || jai.env !== "production") return null;
    return typeof jai.apiKey === "string" && jai.apiKey.replace(EDGE_WS, "") !== "" ? "legacy_profile" : null;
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
          // project.json の中身（JSON の形・apiKey）が崩れている時は、ここで決めつけず、起動の時の error（auth_missing と直し方の文）に任せる。
          // env の鍵の文字と project.json の権限は、値を取り出さずに分かるので、ここで「使えない」と答える（SDK は起動で必ず断る）。
          const key = await jaiProjectKeyState(host.env, deps.fs);
          if (key === "env_empty" || key === "env_chars" || key === "file_perm") return { available: false, code: "auth_missing", reason: KEY_PROBLEM[key] };
          if (!key) {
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
