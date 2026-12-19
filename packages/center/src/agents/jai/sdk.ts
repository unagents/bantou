/**
 * JAI の SDK（@jai-tools/agent-sdk。jai-tui の native addon + ts）が使えるかの確かめ。
 * 橋の実行 file（jai-host）は探さない。hello・frame・版の確かめは SDK の中に在り、center は持たない。
 * ここが見るのは「この platform の addon（.node）が在るか」と「SDK の版」だけ。addon を center の process には読み込まない（読むのは会話の子 process）。
 * addon の場所の順: 設定の path > env（JAI_ADDON_PATH）> center の実行 file の隣の jai-sdk/・app の Resources/jai-sdk/・実行 file の真横（配布物）> SDK の package の native/。
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Logger } from "../../log.js";

export const JAI_SDK_PACKAGE = "@jai-tools/agent-sdk";
/** addon の場所を替える env（SDK が読む）。 */
export const JAI_ADDON_PATH_ENV = "JAI_ADDON_PATH";
/** 単体 binary の配布で、addon の隣に置く SDK の版の file（build が書く。package.json を読めない時に見る）。 */
export const JAI_SDK_VERSION_FILE = "jai-addon.version";
/** この platform の addon の file 名（SDK の query.ts の addonPath と同じ並び）。 */
export const jaiAddonName = (platform: string = process.platform, arch: string = process.arch): string => `jai-addon.${platform}-${arch}.node`;

/** 配布物の中で addon を置く dir の名前（build の stage-jai-addon が作る）。 */
export const JAI_SDK_BUNDLE_DIR = "jai-sdk";
/** 配布物の中の addon の候補（上から順）。実行 file の隣の jai-sdk/、mac の app の Contents/Resources/jai-sdk/、実行 file の真横。 */
export const jaiBundledAddonCandidates = (execPath: string, name: string): string[] => {
  const d = dirname(execPath);
  return [join(d, JAI_SDK_BUNDLE_DIR, name), join(d, "..", "Resources", JAI_SDK_BUNDLE_DIR, name), join(d, name)];
};

export type JaiSource = "config" | "env" | "bundled" | "package";
export type JaiResolve = { ok: true; path: string; source: JaiSource; version: string } | { ok: false; reason: string };

export interface JaiSdkDeps {
  env: NodeJS.ProcessEnv;
  /** center の実行 file。 */
  execPath: string;
  exists(path: string): boolean;
  /** 読めなければ null。 */
  readText(path: string): string | null;
  /** SDK の package の dir（見つからなければ null。単体 binary の中では見つからない）。 */
  packageDir(): string | null;
}

export const defaultJaiSdkDeps = (): JaiSdkDeps => ({
  env: process.env,
  execPath: process.execPath,
  exists: (p) => existsSync(p),
  readText: (p) => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return null;
    }
  },
  packageDir: () => {
    try {
      // exports は "." だけなので、入口（dist/index.js）から package の dir を引く
      return dirname(dirname(createRequire(import.meta.url).resolve(JAI_SDK_PACKAGE)));
    } catch {
      return null;
    }
  },
});

/** SDK の版。package.json > center の実行 file の隣の版の file > addon の隣の版の file。読めなければ null。 */
export function jaiSdkVersion(addonPath: string | undefined, deps: JaiSdkDeps = defaultJaiSdkDeps()): string | null {
  const dir = deps.packageDir();
  const pkg = dir ? deps.readText(join(dir, "package.json")) : null;
  if (pkg) {
    try {
      const v = (JSON.parse(pkg) as { version?: unknown }).version;
      if (typeof v === "string" && v) return v;
    } catch {
      /* 下の file を見る */
    }
  }
  for (const d of [dirname(deps.execPath), ...(addonPath ? [dirname(addonPath)] : [])]) {
    const v = deps.readText(join(d, JAI_SDK_VERSION_FILE))?.trim();
    if (v) return v;
  }
  return null;
}

/** addon を探す（同期。理由に path の値は入れない）。設定の path・env の path が使えない時は、他を探さずに断る。 */
export function findJaiAddon(configured: string | undefined, deps: JaiSdkDeps = defaultJaiSdkDeps()): JaiResolve {
  const name = jaiAddonName();
  let path: string | null = null;
  let source: JaiSource = "package";
  const fromEnv = deps.env[JAI_ADDON_PATH_ENV];
  if (configured !== undefined) {
    if (!deps.exists(configured)) return { ok: false, reason: "設定の JAI の addon の path に file が無い" };
    path = configured;
    source = "config";
  } else if (fromEnv !== undefined && fromEnv !== "") {
    if (!deps.exists(fromEnv)) return { ok: false, reason: `${JAI_ADDON_PATH_ENV} の path に file が無い` };
    path = fromEnv;
    source = "env";
  } else {
    const beside = jaiBundledAddonCandidates(deps.execPath, name).find((p) => deps.exists(p));
    const dir = deps.packageDir();
    const inPackage = dir ? join(dir, "native", name) : null;
    if (beside) {
      path = beside;
      source = "bundled";
    } else if (inPackage && deps.exists(inPackage)) {
      path = inPackage;
      source = "package";
    }
    if (!path) return { ok: false, reason: `JAI の SDK の addon（${name}）が見つからない（${JAI_ADDON_PATH_ENV} も無く、center の実行 file の隣にも ${JAI_SDK_PACKAGE} の native にも無い）` };
  }
  const version = jaiSdkVersion(path, deps);
  if (!version) return { ok: false, reason: `${JAI_SDK_PACKAGE} の版を読めない` };
  return { ok: true, path, source, version };
}

/** 記述表の probe・部品の resolveExecutable から呼ぶ口（path = addon の場所）。 */
export async function resolveJai(configured: string | undefined, log: Logger, deps: JaiSdkDeps = defaultJaiSdkDeps()): Promise<JaiResolve> {
  const r = findJaiAddon(configured, deps);
  if (r.ok) log(`JAI の SDK: addon=${r.path} (source=${r.source} version=${r.version})`);
  return r;
}

/** 名前つきの agent の追加の検査（記述表の version.read）。path = addon の場所。 */
export async function jaiAddonVersion(path: string, deps: JaiSdkDeps = defaultJaiSdkDeps()): Promise<{ ok: true; version: string } | { ok: false; reason: string }> {
  const r = findJaiAddon(path, deps);
  return r.ok ? { ok: true, version: r.version } : { ok: false, reason: r.reason };
}

/** 会話の子 process の env。addon の場所が決まっていなければ、見つけた場所を JAI_ADDON_PATH に入れる（単体 binary の中の SDK は自分の native/ を持たない）。 */
export function jaiChildEnv(env: NodeJS.ProcessEnv, deps: JaiSdkDeps = defaultJaiSdkDeps()): NodeJS.ProcessEnv {
  if (env[JAI_ADDON_PATH_ENV]) return env;
  const r = findJaiAddon(undefined, { ...deps, env });
  return r.ok ? { ...env, [JAI_ADDON_PATH_ENV]: r.path } : env;
}
