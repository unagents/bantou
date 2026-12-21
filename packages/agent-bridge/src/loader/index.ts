/**
 * 共通 ESM ローダー（Issue #80 §5）。検証済みパックの入口を実ファイルの file: URL にし、起動が必要になった時だけ import() する。
 * 先取り・追加・配置（distribution）は import しない（コードを実行しない道と分ける）。spawn・pipe は使わない。
 */
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { AgentRuntimeError, validateManifest, createRegistry, type AgentDeps, type AgentInstance, type AgentPlugin } from "../runtime/index.ts";

export type LoaderErrorCode = "invalid-input" | "entry-missing" | "entry-escape" | "load-failed" | "contract-mismatch";

/** 報告できるロード／起動の失敗。同一プロセスのネイティブクラッシュの隔離はしない。 */
export class LoaderError extends Error {
  readonly code: LoaderErrorCode;
  readonly pluginId: string;
  constructor(code: LoaderErrorCode, message: string, pluginId: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "LoaderError";
    this.code = code;
    this.pluginId = pluginId;
  }
}

/** 検証済みのパック。manifest は呼び手が検証済み（ここでは契約の export 側だけを再確認する）。取得用の資格を持つ欄は無い。 */
export type VerifiedPack = {
  /** 検証済みの pack の dir */
  dir: string;
  pluginId: string;
  version: string;
  /** 成果物のダイジェスト */
  digest: string;
  /** pack の dir からの入口の相対 path */
  entry: string;
};

const CREDENTIAL_KEY = /token|credential|authori[sz]ation|secret|password|apikey|api_key/i;

export type ResolvedEntry = { path: string; url: string };

/** 入口を解決する。pack の dir の中の通常 file だけ（realpath で外・symlink の逸脱を断る）。 */
export async function resolveEntry(pack: Pick<VerifiedPack, "dir" | "entry" | "pluginId">): Promise<ResolvedEntry> {
  const { dir, entry, pluginId } = pack;
  if (typeof dir !== "string" || !dir || typeof entry !== "string" || !entry || entry.includes("\0")) throw new LoaderError("invalid-input", "dir and entry are required", pluginId);
  if (isAbsolute(entry) || entry.split(/[\\/]/).includes("..")) throw new LoaderError("entry-escape", `entry must be a relative path inside the pack: ${entry}`, pluginId);
  let root: string;
  try { root = await realpath(dir); } catch (e) { throw new LoaderError("entry-missing", `pack dir is missing: ${dir}`, pluginId, e); }
  let real: string;
  try { real = await realpath(root + sep + entry); } catch (e) { throw new LoaderError("entry-missing", `entry is missing: ${entry}`, pluginId, e); }
  if (real !== root && !real.startsWith(root.endsWith(sep) ? root : root + sep)) throw new LoaderError("entry-escape", `entry resolves outside the pack: ${entry}`, pluginId);
  const st = await stat(real).catch((e: unknown) => { throw new LoaderError("entry-missing", `entry is missing: ${entry}`, pluginId, e); });
  if (!st.isFile()) throw new LoaderError("entry-missing", `entry is not a regular file: ${entry}`, pluginId);
  return { path: real, url: pathToFileURL(real).href };
}

export type PluginLoaderOptions = {
  /** import() の差し替え口（test 用）。既定は動的 import。 */
  importModule?: (url: string) => Promise<unknown>;
};

export type PluginLoader = {
  /** 版・ダイジェストごとに最初の要求の時だけ import する。同時の要求は 1 つにまとめ、成功した物は上書き・アンロードしない。 */
  load(pack: VerifiedPack): Promise<AgentPlugin>;
  /** load → registry → create。run ごとに新しい guarded instance（probe/start → handle）が返る。 */
  createAgent(pack: VerifiedPack, deps: AgentDeps): Promise<AgentInstance>;
  /** cache にある（成功済みの）鍵の数。 */
  size(): number;
};

export const loaderKey = (p: Pick<VerifiedPack, "pluginId" | "version" | "digest">): string => JSON.stringify([p.pluginId, p.version, p.digest]);

function checkInput(p: VerifiedPack): void {
  const id = typeof p?.pluginId === "string" ? p.pluginId : "?";
  if (typeof p !== "object" || p === null) throw new LoaderError("invalid-input", "pack must be an object", id);
  for (const k of ["dir", "pluginId", "version", "digest", "entry"] as const) if (typeof p[k] !== "string" || !p[k]) throw new LoaderError("invalid-input", `${k} is required`, id);
  const extra = Object.keys(p).find((k) => CREDENTIAL_KEY.test(k));
  if (extra) throw new LoaderError("invalid-input", `credentials do not belong to the loader input: ${extra}`, id);
}

function pickPlugin(mod: unknown, pluginId: string): AgentPlugin {
  const m = mod as Record<string, unknown> | null;
  const cand = m && typeof m === "object" ? (Object.hasOwn(m, "plugin") ? m.plugin : m.default) : undefined;
  if (typeof cand !== "object" || cand === null) throw new LoaderError("contract-mismatch", "module must export `plugin` (or default) as an AgentPlugin", pluginId);
  const c = cand as { manifest?: unknown; create?: unknown };
  if (typeof c.create !== "function") throw new LoaderError("contract-mismatch", "plugin.create must be a function", pluginId);
  let manifest;
  try { manifest = validateManifest(c.manifest); } catch (e) { throw new LoaderError("contract-mismatch", `plugin.manifest is invalid: ${(e as Error).message}`, pluginId, e); }
  if (manifest.id !== pluginId) throw new LoaderError("contract-mismatch", `plugin id ${manifest.id} differs from the pack's ${pluginId}`, pluginId);
  return cand as AgentPlugin;
}

export function createPluginLoader(opts: PluginLoaderOptions = {}): PluginLoader {
  const doImport = opts.importModule ?? ((url: string) => import(url));
  const done = new Map<string, { plugin: AgentPlugin; create: (deps: AgentDeps) => AgentInstance }>();
  const inflight = new Map<string, Promise<AgentPlugin>>();

  const loadOne = async (pack: VerifiedPack, key: string): Promise<AgentPlugin> => {
    const { url } = await resolveEntry(pack);
    let mod: unknown;
    try { mod = await doImport(url); } catch (e) { throw new LoaderError("load-failed", `failed to import the entry: ${(e as Error)?.message ?? String(e)}`, pack.pluginId, e); }
    const plugin = pickPlugin(mod, pack.pluginId);
    const reg = createRegistry([plugin]);
    done.set(key, { plugin, create: (deps) => reg.create(pack.pluginId, deps) });
    return plugin;
  };

  const load = (pack: VerifiedPack): Promise<AgentPlugin> => {
    try { checkInput(pack); } catch (e) { return Promise.reject(e); }
    const key = loaderKey(pack);
    const hit = done.get(key);
    if (hit) return Promise.resolve(hit.plugin);
    let p = inflight.get(key);
    if (!p) {
      p = loadOne(pack, key).finally(() => inflight.delete(key)); // 失敗は残さない（次の要求でやり直せる）
      inflight.set(key, p);
    }
    return p;
  };

  return {
    load,
    async createAgent(pack, deps) {
      await load(pack);
      try { return done.get(loaderKey(pack))!.create(deps); } catch (e) {
        if (e instanceof AgentRuntimeError) throw new LoaderError("contract-mismatch", `create failed: ${e.message}`, pack.pluginId, e);
        throw new LoaderError("load-failed", `create failed: ${(e as Error)?.message ?? String(e)}`, pack.pluginId, e);
      }
    },
    size: () => done.size,
  };
}
