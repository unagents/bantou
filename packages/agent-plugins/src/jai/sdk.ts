/**
 * JAI の SDK（@jai-tools/agent-sdk。jai-tui の native addon + ts）が使えるかの確かめと、読み込み。
 * SDK は非公開で、公開の依存（package.json・bun.lock）に書かない。repo から動かす時は scripts/jai-sdk.mjs が置いた物（repo root の .jai-sdk/<版>/）を読む。
 * SDK は bundle にも binary にも入れない。実行子（session-child）が、渡された dir（env JAI_SDK_DIR・repo の置き場・実行 file の隣の jai-sdk/）から動的に読む。無くても center は動き、JAI だけが理由つきで使えない。
 * 橋の実行 file（jai-host）は探さない。hello・frame・版の確かめは SDK の中に在り、center は持たない。
 * ここが見るのは「この platform の addon（.node）が在るか」と「SDK の版」だけ。addon を center の process には読み込まない（読むのは会話の子 process）。
 * addon の場所の順: 設定の path > env（JAI_ADDON_PATH）> repo の置き場の native/ > center の実行 file の隣の jai-sdk/・app の Resources/jai-sdk/・実行 file の真横（配布物）> SDK の package の native/。
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { JaiSdkModule } from "./sdk-types.js";

/** ログの口（center の Logger と同じ形）。 */
export type Logger = (msg: string) => void;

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

/** SDK の dir を渡す env（実行子が動的に読む場所。親が決めて子へ渡す）。SDK は bundle にも binary にも入れない。 */
export const JAI_SDK_DIR_ENV = "JAI_SDK_DIR";

/** package の dir から見た SDK の入口。 */
const ENTRY = join("dist", "index.js");

/** scripts/jai-sdk.mjs が SDK を置いた dir（repo root の .jai-sdk/<固定した版>/）。固定 file か SDK が無ければ null。 */
export function placedJaiSdkDir(root: string): string | null {
  try {
    const { version } = JSON.parse(readFileSync(join(root, "scripts", "jai-sdk.lock.json"), "utf8")) as { version?: unknown };
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) return null;
    const dir = join(root, ".jai-sdk", version);
    return existsSync(join(dir, ENTRY)) ? dir : null;
  } catch {
    return null;
  }
}

/** この file から上へ辿って、scripts/jai-sdk.lock.json の在る dir（repo root）。単体 binary・bundle の中、または repo の外なら null（深さに頼らない）。 */
export const jaiRepoRoot = (from: string = import.meta.url): string | null => {
  if (from.includes("/$bunfs/")) return null;
  let dir = dirname(from.startsWith("file:") ? fileURLToPath(from) : from);
  for (let i = 0; i < 12; i++) {
    if (existsSync(join(dir, "scripts", "jai-sdk.lock.json"))) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
};

export type JaiSource = "config" | "env" | "placed" | "bundled" | "package";
export type JaiResolve = { ok: true; path: string; source: JaiSource; version: string } | { ok: false; reason: string };

export interface JaiSdkDeps {
  env: NodeJS.ProcessEnv;
  /** center の実行 file。 */
  execPath: string;
  exists(path: string): boolean;
  /** 読めなければ null。 */
  readText(path: string): string | null;
  /** repo の置き場の SDK の dir（scripts/jai-sdk.mjs が置く。無ければ null）。 */
  placedDir?(): string | null;
  /** SDK の package の dir（見つからなければ null。単体 binary の中では見つからない）。 */
  packageDir(): string | null;
  /** 真 = SDK の本体が無ければ addon があっても使えないと答える（既定の deps は真。SDK は binary に入らないので）。省くと確かめない。 */
  requireSdk?: boolean;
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
  placedDir: () => {
    const root = jaiRepoRoot();
    return root === null ? null : placedJaiSdkDir(root);
  },
  requireSdk: true,
  packageDir: () => {
    try {
      // exports は "." だけなので、入口（dist/index.js）から package の dir を引く
      return dirname(dirname(createRequire(import.meta.url).resolve(JAI_SDK_PACKAGE)));
    } catch {
      return null;
    }
  },
});

/** SDK の package の dir（env JAI_SDK_DIR > repo の置き場 > 実行 file の隣の jai-sdk/ > node_modules の package）。 */
export const jaiSdkDir = (deps: JaiSdkDeps = defaultJaiSdkDeps()): string | null => {
  const fromEnv = deps.env[JAI_SDK_DIR_ENV];
  if (fromEnv && deps.exists(join(fromEnv, ENTRY))) return fromEnv;
  const beside = join(dirname(deps.execPath), JAI_SDK_BUNDLE_DIR);
  return deps.placedDir?.() ?? (deps.exists(join(beside, ENTRY)) ? beside : null) ?? deps.packageDir();
};

const NO_SDK = `JAI の SDK（${JAI_SDK_PACKAGE}）の本体が無い（repo の .jai-sdk/・実行 file の隣の jai-sdk/・JAI_SDK_DIR のどれにも無い）`;

/** SDK を、渡された dir（無ければ jaiSdkDir）から動的に読み込む（実行子だけが呼ぶ）。static import も bundle への取り込みも無い。無ければ投げる。 */
export async function loadJaiSdk(deps: JaiSdkDeps = defaultJaiSdkDeps(), sdkDir?: string): Promise<JaiSdkModule> {
  const dir = sdkDir ?? jaiSdkDir(deps);
  if (dir === null) throw new Error(NO_SDK);
  return (await import(pathToFileURL(join(dir, ENTRY)).href)) as JaiSdkModule;
}

/** SDK の版。package.json > center の実行 file の隣の版の file > addon の隣の版の file。読めなければ null。 */
export function jaiSdkVersion(addonPath: string | undefined, deps: JaiSdkDeps = defaultJaiSdkDeps()): string | null {
  const dir = jaiSdkDir(deps);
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
    const inDir = (dir: string | null | undefined): string | null => (dir ? join(dir, "native", name) : null);
    const placed = inDir(deps.placedDir?.());
    const beside = jaiBundledAddonCandidates(deps.execPath, name).find((p) => deps.exists(p));
    const inPackage = inDir(deps.packageDir());
    if (placed && deps.exists(placed)) {
      path = placed;
      source = "placed";
    } else if (beside) {
      path = beside;
      source = "bundled";
    } else if (inPackage && deps.exists(inPackage)) {
      path = inPackage;
      source = "package";
    }
    if (!path) return { ok: false, reason: `JAI の SDK の addon（${name}）が見つからない（${JAI_ADDON_PATH_ENV} も無く、repo の .jai-sdk/ にも、center の実行 file の隣にも、${JAI_SDK_PACKAGE} の native にも無い）` };
  }
  // addon だけが在っても会話は始められない（SDK の無い host で作った binary の隣に、前の build の addon が残った時など）
  if (deps.requireSdk === true && jaiSdkDir(deps) === null) return { ok: false, reason: NO_SDK };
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
  let out = env;
  const sdkDir = jaiSdkDir({ ...deps, env });
  if (sdkDir !== null && !env[JAI_SDK_DIR_ENV]) out = { ...out, [JAI_SDK_DIR_ENV]: sdkDir };
  if (out[JAI_ADDON_PATH_ENV]) return out;
  const r = findJaiAddon(undefined, { ...deps, env: out });
  return r.ok ? { ...out, [JAI_ADDON_PATH_ENV]: r.path } : out;
}
