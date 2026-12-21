/** 外部プラグイン契約の共通部品。browser でも読める（node の module を import しない）。 */

export type Problems = string[];
export type Validated<T> = { ok: true; value: T } | { ok: false; problems: Problems };

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function done<T>(value: T, problems: Problems): Validated<T> {
  return problems.length ? { ok: false, problems } : { ok: true, value };
}

/** 未知のフィールドを problems に積む。 */
export function rejectUnknown(o: Record<string, unknown>, allowed: readonly string[], path: string, p: Problems): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) p.push(`${path}${path ? "." : ""}${k}: unknown field`);
}

export function obj(v: unknown, path: string, p: Problems): Record<string, unknown> | null {
  if (isObj(v)) return v;
  p.push(`${path || "(root)"}: must be an object`);
  return null;
}

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export type SemVer = { major: number; minor: number; patch: number; prerelease: string | null };

export function parseSemVer(v: unknown): SemVer | null {
  if (typeof v !== "string") return null;
  const m = SEMVER_RE.exec(v);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease: m[4] ?? null };
}

export function semver(v: unknown, path: string, p: Problems): string | null {
  if (parseSemVer(v) === null) {
    p.push(`${path}: not a valid SemVer`);
    return null;
  }
  return v as string;
}

/** 安定版 = SemVer の prerelease 無し。 */
export const isStableVersion = (v: string): boolean => {
  const s = parseSemVer(v);
  return s !== null && s.prerelease === null;
};

/** Bantou が対応する contractVersion（major が一致すれば互換）。 */
export const SUPPORTED_CONTRACT_VERSION = "1.0.0";

export function isCompatibleContract(contractVersion: string, supported: string = SUPPORTED_CONTRACT_VERSION): boolean {
  const a = parseSemVer(contractVersion);
  const b = parseSemVer(supported);
  return a !== null && b !== null && a.major === b.major;
}

export const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;

export function pluginId(v: unknown, path: string, p: Problems): string | null {
  if (typeof v !== "string" || !PLUGIN_ID_RE.test(v)) {
    p.push(`${path}: pluginId must match ${PLUGIN_ID_RE}`);
    return null;
  }
  return v;
}

export const PLATFORMS = ["aix", "android", "darwin", "freebsd", "linux", "openbsd", "sunos", "win32"] as const;
/** 実行設定・設定名に使えない名前（小文字にし _ - . 空白を除いた完全一致。protocol の FORBIDDEN_ENTRY_KEYS と同じ。protocol 側は branch feat/protocol-2.6 の packages/protocol/src/guards.ts）。 */
export const FORBIDDEN_ENTRY_KEYS: readonly string[] = ["env", "shell", "command", "executablepath", "path", "auth", "ref"];
export const isForbiddenEntryKey = (k: string): boolean => FORBIDDEN_ENTRY_KEYS.includes(k.toLowerCase().replace(/[_\-.\s]/g, ""));
export const ARCHS = ["arm", "arm64", "ia32", "loong64", "mips", "mipsel", "ppc64", "riscv64", "s390x", "x64"] as const;
export const LIBCS = ["gnu", "musl"] as const;

/** 対象 ID = `<platform>-<arch>`、linux は `-gnu` / `-musl` を足す。 */
export function isTargetId(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const parts = v.split("-");
  const [platform, arch, libc] = parts;
  if (!(PLATFORMS as readonly string[]).includes(platform ?? "") || !(ARCHS as readonly string[]).includes(arch ?? "")) return false;
  if (platform === "linux") return parts.length === 3 && (LIBCS as readonly string[]).includes(libc ?? "");
  return parts.length === 2;
}

export function targetId(platform: string, arch: string, libc?: string): string {
  return platform === "linux" ? `${platform}-${arch}-${libc}` : `${platform}-${arch}`;
}

export function targetIdField(v: unknown, path: string, p: Problems): string | null {
  if (isTargetId(v)) return v;
  p.push(`${path}: not a valid target id (<platform>-<arch>, linux adds -gnu|-musl)`);
  return null;
}

export const bool = (v: unknown, path: string, p: Problems): boolean => {
  if (typeof v === "boolean") return v;
  p.push(`${path}: must be a boolean`);
  return false;
};

export function str(v: unknown, path: string, p: Problems, max = 200): string {
  if (typeof v !== "string" || !v.trim() || v !== v.trim() || v.length > max) {
    p.push(`${path}: must be a non-empty trimmed string (<=${max})`);
    return "";
  }
  return v;
}

const SECRET_WORDS = new Set(["secret", "secrets", "password", "passwords", "passwd", "passphrase", "passphrases", "credential", "credentials", "auth", "authorization", "apikey", "apikeys", "privatekey", "privatekeys", "accesskey", "accesskeys"]);
/** token が数・上限の意味になる直前の語。 */
const COUNT_WORDS = new Set(["max", "min", "num", "count", "limit", "budget", "input", "output", "context", "reserved"]);
/** 秘密らしい名前か。camelCase・snake_case・kebab-case の語に分けて語単位で見る（部分一致にしない）。 */
export function isSecretKey(key: string): boolean {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (SECRET_WORDS.has(w)) return true;
    if ((w === "api" || w === "private" || w === "access") && (words[i + 1] === "key" || words[i + 1] === "keys")) return true;
    if ((w === "token" || w === "tokens") && i === words.length - 1 && !COUNT_WORDS.has(words[i - 1] ?? "")) return true;
  }
  return false;
}
/** 秘密らしい値（代表的な token の形）。前後は英数字でない境界。 */
export const SECRET_VALUE_RE = /(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|npm_[A-Za-z0-9]{36}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.)(?![A-Za-z0-9])|-----BEGIN [A-Z ]*PRIVATE KEY-----/;

/** 決定的な JSON（キー順を固定）。内容の同一判定に使う。 */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}
