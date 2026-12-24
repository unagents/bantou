/**
 * JAI の SDK（@jai-tools/agent-sdk。jai-tui の native addon + ts）が使えるかの確かめと、読み込み。
 * SDK は非公開で、公開の依存にも、公開の成果物（npm の package・dmg・更新用の tar）にも入れない。各 host が、取得済みの SDK を実行の時に読む。
 * 置き場: ${"$"}{XDG_DATA_HOME:-~/.local/share}/bantou/jai-sdk/<版>/（packages/agent-bridge/scripts/jai/sdk.mjs が置く。Center と Server で共通）。開発の repo では .jai-sdk/<版>/ も読む。
 * 版は JAI_SDK_PINNED_VERSION（packages/agent-bridge/scripts/jai/sdk.lock.json と同じ値。test が照らす）だけを使う。違う版しか無い時は、黙って使わず「版が違う」と答える。
 * SDK は実行子（session-child）だけが、渡された dir から動的に読む。親の process には読み込まない。無くても center は動き、JAI だけが理由つきで使えない。
 * 解決の順: SDK dir = env JAI_SDK_DIR > 置き場 > 開発用の repo の .jai-sdk/。addon = 設定の path > env JAI_ADDON_PATH > 選んだ SDK dir の native/。
 * 0.1.121 までの app の Resources/jai-sdk/ の addon は、SDK の code と版が揃わないので見ない。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { JaiSdkModule } from "./sdk-types.js";
import { JAI_SETUP_DOC, JaiStartError } from "./start-failure.ts";

/** ログの口（center の Logger と同じ形）。 */
export type Logger = (msg: string) => void;

export const JAI_SDK_PACKAGE = "@jai-tools/agent-sdk";
/** addon の場所を替える env（SDK が読む）。 */
export const JAI_ADDON_PATH_ENV = "JAI_ADDON_PATH";
/** この platform の addon の file 名（SDK の query.ts の addonPath と同じ並び）。 */
export const jaiAddonName = (platform: string = process.platform, arch: string = process.arch): string => `jai-addon.${platform}-${arch}.node`;

/** 固定した SDK の版（packages/agent-bridge/scripts/jai/sdk.lock.json の version と同じ。test が照らす）。置き場の dir 名と、読む版はこれだけ。 */
export const JAI_SDK_PINNED_VERSION = "0.10.1";
/** 置き場の「完了の印」（最後に書く。SHA-256 の 1 行）。無ければ半端な置き場として、無いのと同じに扱う。 */
export const JAI_SDK_STAMP = ".jai-sdk.sha256";
/** SDK が対応する OS・CPU（addon の file 名の元）。 */
export const JAI_SUPPORTED = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"] as const;
export const jaiPlatformSupported = (platform: string = process.platform, arch: string = process.arch): boolean => (JAI_SUPPORTED as readonly string[]).includes(`${platform}-${arch}`);

/** 置き場の親 dir: ${JAI_SDK_HOME（絶対 path の時）:-${XDG_DATA_HOME:-~/.local/share}/bantou/jai-sdk}。scripts/jai/sdk.mjs の dataRoot と同じ意味・同じ優先順。 */
export const jaiDataRoot = (env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string => env.JAI_SDK_HOME && env.JAI_SDK_HOME.startsWith("/") ? env.JAI_SDK_HOME : join(env.XDG_DATA_HOME && env.XDG_DATA_HOME.startsWith("/") ? env.XDG_DATA_HOME : join(home, ".local", "share"), "bantou", "jai-sdk");

/** SDK の dir を渡す env（実行子が動的に読む場所。親が決めて子へ渡す）。SDK は bundle にも binary にも入れない。 */
export const JAI_SDK_DIR_ENV = "JAI_SDK_DIR";

/** repo root から見た固定 file の場所（repo の中で動いているかの目印でもある）。 */
const LOCK_PATH = ["packages", "agent-bridge", "scripts", "jai", "sdk.lock.json"] as const;
/** package の dir から見た SDK の入口。 */
const ENTRY = join("dist", "index.js");

/** packages/agent-bridge/scripts/jai/sdk.mjs が SDK を置いた dir（repo root の .jai-sdk/<固定した版>/）。固定 file か SDK が無ければ null。 */
export function placedJaiSdkDir(root: string): string | null {
  try {
    const { version } = JSON.parse(readFileSync(join(root, ...LOCK_PATH), "utf8")) as { version?: unknown };
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) return null;
    const dir = join(root, ".jai-sdk", version);
    return existsSync(join(dir, ENTRY)) ? dir : null;
  } catch {
    return null;
  }
}

export type JaiPlaceState = { kind: "ok"; dir: string } | { kind: "missing" } | { kind: "wrong-version"; found: string[] } | { kind: "broken" };

/** 置き場（<root>/<固定した版>/）の状態。完了の印・入口・package.json の版がそろって ok。版違いの dir だけが在れば wrong-version。 */
export function jaiPlaceState(root: string, exists: (p: string) => boolean = existsSync, readText: (p: string) => string | null = (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } }, listDir: (p: string) => string[] = (p) => { try { return readdirSync(p); } catch { return []; } }): JaiPlaceState {
  const dir = join(root, JAI_SDK_PINNED_VERSION);
  if (exists(dir)) {
    const stamp = readText(join(dir, JAI_SDK_STAMP))?.trim();
    let version: unknown;
    try { version = (JSON.parse(readText(join(dir, "package.json")) ?? "") as { version?: unknown }).version; } catch { version = undefined; }
    if (stamp && /^[0-9a-f]{64}$/.test(stamp) && version === JAI_SDK_PINNED_VERSION && exists(join(dir, ENTRY))) return { kind: "ok", dir };
    return { kind: "broken" };
  }
  const others = listDir(root).filter((n) => /^\d+\.\d+\.\d+/.test(n));
  return others.length > 0 ? { kind: "wrong-version", found: others } : { kind: "missing" };
}

/** この file から上へ辿って、packages/agent-bridge/scripts/jai/sdk.lock.json の在る dir（repo root）。単体 binary・bundle の中、または repo の外なら null（深さに頼らない）。 */
export const jaiRepoRoot = (from: string = import.meta.url): string | null => {
  if (from.includes("/$bunfs/")) return null;
  let dir = dirname(from.startsWith("file:") ? fileURLToPath(from) : from);
  for (let i = 0; i < 12; i++) {
    if (existsSync(join(dir, ...LOCK_PATH))) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
};

export type JaiSource = "config" | "env" | "data" | "placed" | "package";
/** 使えない時の code（probe の code と同じ言葉。理由の文からは決めない）。 */
export type JaiUnavailableCode = "executable_missing" | "unsupported_platform";
export type JaiUnavailable = { ok: false; code: JaiUnavailableCode; reason: string };
export type JaiResolve = { ok: true; path: string; source: JaiSource; version: string } | JaiUnavailable;

export interface JaiSdkDeps {
  env: NodeJS.ProcessEnv;
  /** center の実行 file。 */
  execPath: string;
  exists(path: string): boolean;
  /** 読めなければ null。 */
  readText(path: string): string | null;
  /** dir の中の名前（無ければ空）。省くと実 file。 */
  listDir?(path: string): string[];
  /** 置き場（<データ dir>/bantou/jai-sdk）。省くと env から決める。 */
  dataRoot?(): string;
  /** 開発用の repo の置き場の SDK の dir（packages/agent-bridge/scripts/jai/sdk.mjs --repo が置く。無ければ null）。 */
  placedDir?(): string | null;
  /** SDK の package の dir（見つからなければ null。単体 binary の中では見つからない）。 */
  packageDir(): string | null;
  /** 真 = SDK の本体が無ければ addon があっても使えないと答える（既定の deps は真）。省くと確かめない。 */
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

const dataRootOf = (deps: JaiSdkDeps): string => deps.dataRoot?.() ?? jaiDataRoot(deps.env);

/** 置き場の SDK の dir（完了の印が在る時だけ）。 */
export const dataJaiSdkDir = (deps: JaiSdkDeps = defaultJaiSdkDeps()): string | null => {
  const s = jaiPlaceState(dataRootOf(deps), deps.exists, deps.readText, deps.listDir);
  return s.kind === "ok" ? s.dir : null;
};

/** SDK の package の dir（env JAI_SDK_DIR > 置き場 > 開発用の repo の .jai-sdk/ > node_modules の package）。 */
export const jaiSdkDir = (deps: JaiSdkDeps = defaultJaiSdkDeps()): string | null => {
  const fromEnv = deps.env[JAI_SDK_DIR_ENV];
  if (fromEnv && deps.exists(join(fromEnv, ENTRY))) return fromEnv;
  return dataJaiSdkDir(deps) ?? deps.placedDir?.() ?? deps.packageDir();
};

/**
 * SDK が使えない理由（利用者が次に何をすればよいか分かる短い文。path・token は出さない）。
 * 置けば直る物（無い・版違い・壊れ）は、SDK を置く手順（JAI_SETUP_DOC）へ辿れるようにする。無いの文は 0.1.121 までの app から上げた利用者向けに、app の中の SDK を使わない事も書く。
 */
export const JAI_REASONS = {
  missing: `JAI の SDK がこの host に置かれていません。管理者が置き場へ SDK を置くと使えます（packages/agent-bridge/scripts/jai/sdk.mjs。手順は ${JAI_SETUP_DOC}）。0.1.121 までの app に入っていた SDK は使わないので、app を上げた後も置く必要があります。ほかの agent は普通に使えます。`,
  wrongVersion: (need: string, found: string[]) => `置いてある JAI の SDK の版（${found.join("・")}）が、この bantou の求める版（${need}）と違います。管理者が ${need} を置き直すと使えます（手順は ${JAI_SETUP_DOC}）。`,
  unsupported: (platform: string, arch: string) => `この OS・CPU（${platform}/${arch}）では JAI を使えません（対応は macOS・Linux の arm64/x64）。`,
  broken: `置いてある JAI の SDK が壊れているか、置く途中で止まっています。管理者が SDK を置き直すと使えます（手順は ${JAI_SETUP_DOC}）。`,
} as const;

const missing = (reason: string): JaiUnavailable => ({ ok: false, code: "executable_missing", reason });
const unsupported = (reason: string): JaiUnavailable => ({ ok: false, code: "unsupported_platform", reason });

/** SDK の dir が決まらない時の code と理由。 */
export function jaiUnavailable(deps: JaiSdkDeps = defaultJaiSdkDeps()): JaiUnavailable {
  if (!jaiPlatformSupported()) return unsupported(JAI_REASONS.unsupported(process.platform, process.arch));
  const s = jaiPlaceState(dataRootOf(deps), deps.exists, deps.readText, deps.listDir);
  if (s.kind === "wrong-version") return unsupported(JAI_REASONS.wrongVersion(JAI_SDK_PINNED_VERSION, s.found));
  return missing(s.kind === "broken" ? JAI_REASONS.broken : JAI_REASONS.missing);
}

/**
 * 使う SDK の dir（jaiSdkDir。env JAI_SDK_DIR で指した物を含む）の models.json（SDK を置く時に、SDK の model-catalog.json を検証して作った物）の中身。無い・読めなければ null（= JAI のモデルは選べない）。
 * 値の検証は消費側（agent-bridge/runtime の validateCatalog）が行う。公開の成果物には入らない。
 */
export function readJaiModels(deps: JaiSdkDeps = defaultJaiSdkDeps()): unknown {
  const dir = jaiSdkDir(deps);
  const text = dir ? deps.readText(join(dir, "models.json")) : null;
  try {
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

/** SDK を、渡された dir（無ければ jaiSdkDir）から動的に読み込む（実行子だけが呼ぶ）。static import も bundle への取り込みも無い。無ければ投げる。 */
export async function loadJaiSdk(deps: JaiSdkDeps = defaultJaiSdkDeps(), sdkDir?: string): Promise<JaiSdkModule> {
  const dir = sdkDir ?? jaiSdkDir(deps);
  if (dir === null) {
    const u = jaiUnavailable(deps);
    throw new JaiStartError(u.code === "unsupported_platform" ? (jaiPlatformSupported() ? "sdk_version" : "platform") : "sdk_missing", u.reason);
  }
  try {
    return (await import(pathToFileURL(join(dir, ENTRY)).href)) as JaiSdkModule;
  } catch (e) {
    throw new JaiStartError("sdk_broken", e instanceof Error ? e.message : String(e));
  }
}

/** SDK の版（SDK の dir の package.json）。読めなければ null。 */
export function jaiSdkVersion(_addonPath: string | undefined, deps: JaiSdkDeps = defaultJaiSdkDeps()): string | null {
  const dir = jaiSdkDir(deps);
  const pkg = dir ? deps.readText(join(dir, "package.json")) : null;
  if (!pkg) return null;
  try {
    const v = (JSON.parse(pkg) as { version?: unknown }).version;
    return typeof v === "string" && v ? v : null;
  } catch {
    return null;
  }
}

/** addon を探す（同期。理由に path の値は入れない）。設定の path・env の path が使えない時は、他を探さずに断る。 */
export function findJaiAddon(configured: string | undefined, deps: JaiSdkDeps = defaultJaiSdkDeps()): JaiResolve {
  const name = jaiAddonName();
  if (!jaiPlatformSupported()) return unsupported(JAI_REASONS.unsupported(process.platform, process.arch));
  let path: string | null = null;
  let source: JaiSource = "package";
  const fromEnv = deps.env[JAI_ADDON_PATH_ENV];
  if (configured !== undefined) {
    if (!deps.exists(configured)) return missing("設定の JAI の addon の path に file が無い。設定を直すか、空にしてください");
    path = configured;
    source = "config";
  } else if (fromEnv !== undefined && fromEnv !== "") {
    if (!deps.exists(fromEnv)) return missing(`${JAI_ADDON_PATH_ENV} の path に file が無い。env を直すか、外してください`);
    path = fromEnv;
    source = "env";
  } else {
    const fromEnvDir = deps.env[JAI_SDK_DIR_ENV];
    const data = dataJaiSdkDir(deps);
    const candidates: [string | null | undefined, JaiSource][] = [
      [fromEnvDir && deps.exists(join(fromEnvDir, ENTRY)) ? fromEnvDir : null, "env"],
      [data, "data"],
      [deps.placedDir?.(), "placed"],
      [deps.packageDir(), "package"],
    ];
    const dir = candidates.find(([d]) => d)?.[0] ?? null;
    if (!dir) return jaiUnavailable(deps);
    const found = candidates.find(([d]) => d)!;
    path = join(dir, "native", name);
    source = found[1];
    if (!deps.exists(path)) return missing(JAI_REASONS.broken);
  }
  // addon だけが在っても会話は始められない
  if (deps.requireSdk === true && jaiSdkDir(deps) === null) return jaiUnavailable(deps);
  const version = jaiSdkVersion(path, deps);
  if (!version) return missing(JAI_REASONS.broken);
  if (version !== JAI_SDK_PINNED_VERSION) return unsupported(JAI_REASONS.wrongVersion(JAI_SDK_PINNED_VERSION, [version]));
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
