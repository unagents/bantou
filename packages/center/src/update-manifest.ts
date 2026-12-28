// 更新の manifest の共通契約（docs/ops/update-contract.md 7.1・7.2・7.6）。
// 書く側（scripts/build-linux.ts）と読む側（更新の transaction）が、同じ型と同じ検証を使う。
// 検証の順序は 7.1 のまま: (1) manifest の bytes の署名（manifest.json.sig）を呼び出し側が検証する
// → (2) その同じ bytes を parseUpdateManifest に渡す → (3) selectUpdateFile で選んだ file を checkArtifact で確かめる。
// この file は署名の検証も hash の計算もしない（node の module に依存しない）。

/** manifest の file 名。 */
export const MANIFEST_NAME = "manifest.json";
/** manifest の署名の file 名（署名の対象は manifest の正確な bytes）。 */
export const MANIFEST_SIGNATURE_NAME = "manifest.json.sig";

export interface UpdateManifestFile {
  os: string; // "linux"
  arch: string; // "x64" | "arm64"
  filename: string; // directory を含まない名前
  sha256: string; // 小文字の hex 64 桁
  size: number; // byte 数
}
export interface UpdateManifest {
  version: string; // app の版（X.Y.Z、または X.Y.Z-接尾辞）
  commit: string; // build 元の commit（小文字の hex 40 桁）
  files: UpdateManifestFile[];
}

/** manifest か artifact が契約に合わない。 */
export class UpdateManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpdateManifestError";
  }
}

// app の版の形。center に版を埋め込む側（packages/desktop/scripts/build-sidecar.ts の versionOf）と同じ形にする。
// 比較（center-update.ts の isNewer）は X.Y.Z の数だけを見て、接尾辞は見ない。
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const TOKEN = /^[a-z0-9_]+$/;
const FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/; // 区切り文字と先頭の "." を通さない
const FILENAME_MAX = 255;

function fail(message: string): never {
  throw new UpdateManifestError(message);
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function text(v: unknown, where: string, pattern: RegExp): string {
  if (typeof v !== "string" || !pattern.test(v)) fail(`manifest の ${where} が契約の形でない`);
  return v as string;
}

function parseFile(v: unknown, i: number): UpdateManifestFile {
  const at = `files[${i}]`;
  if (!isRecord(v)) fail(`manifest の ${at} が object でない`);
  const r = v as Record<string, unknown>;
  const filename = text(r.filename, `${at}.filename`, FILENAME);
  if (filename.length > FILENAME_MAX) fail(`manifest の ${at}.filename が長すぎる`);
  const size = r.size;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) fail(`manifest の ${at}.size が正の整数でない`);
  return {
    os: text(r.os, `${at}.os`, TOKEN),
    arch: text(r.arch, `${at}.arch`, TOKEN),
    filename,
    sha256: text(r.sha256, `${at}.sha256`, SHA256),
    size: size as number,
  };
}

/**
 * manifest の bytes（署名を検証し終えた、その同じ bytes）を読み、契約の形か確かめる。
 * 契約に無い項目は捨てる。os と arch の組、filename の重複は拒む（7.3: 名前の衝突を起こさない）。
 */
export function parseUpdateManifest(input: string | Uint8Array): UpdateManifest {
  let source: string;
  if (typeof input === "string") source = input;
  else {
    try {
      source = new TextDecoder("utf-8", { fatal: true }).decode(input);
    } catch {
      fail("manifest が UTF-8 でない");
    }
  }
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    fail("manifest が JSON でない");
  }
  if (!isRecord(raw)) fail("manifest が object でない");
  const r = raw as Record<string, unknown>;
  const version = text(r.version, "version", VERSION);
  const commit = text(r.commit, "commit", COMMIT);
  if (!Array.isArray(r.files) || r.files.length === 0) fail("manifest の files が空でない配列でない");
  const files = (r.files as unknown[]).map(parseFile);
  const targets = new Set<string>();
  const names = new Set<string>();
  for (const f of files) {
    const target = `${f.os}/${f.arch}`;
    if (targets.has(target)) fail(`manifest に ${target} の file が複数ある`);
    if (names.has(f.filename)) fail(`manifest に同じ filename（${f.filename}）が複数ある`);
    targets.add(target);
    names.add(f.filename);
  }
  return { version, commit, files };
}

/** os と arch に合う file。無ければ拒む。 */
export function selectUpdateFile(manifest: UpdateManifest, os: string, arch: string): UpdateManifestFile {
  const found = manifest.files.find((f) => f.os === os && f.arch === arch);
  if (!found) fail(`manifest に ${os}/${arch} の file が無い`);
  return found as UpdateManifestFile;
}

/** 実物の artifact の byte 数と sha256（hex）が、manifest の記載と一致するか確かめる。 */
export function checkArtifact(file: UpdateManifestFile, actual: { size: number; sha256: string }): void {
  if (actual.size !== file.size) fail(`${file.filename} の byte 数が manifest と違う（${actual.size}、manifest は ${file.size}）`);
  if (actual.sha256.toLowerCase() !== file.sha256) fail(`${file.filename} の sha256 が manifest と違う`);
}
