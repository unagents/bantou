/** tar(.tgz) の安全な展開。先に全 entry を検証し、通った時だけ書く。 */
import { gunzipSync } from "node:zlib";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { relativePathProblem } from "@agent-hand/bantou-agent-plugin-contract";
import { DistributionError } from "./errors.ts";

export type TarFile = { path: string; data: Uint8Array; executable: boolean };
export type TarLimits = { maxUnpackedBytes: number; maxEntries: number };
export const DEFAULT_TAR_LIMITS: TarLimits = { maxUnpackedBytes: 256 * 1024 * 1024, maxEntries: 20000 };

const bad = (m: string) => new DistributionError("archive-invalid", m);
const FORBIDDEN_NAMES = new Set([".npmrc", ".env", ".netrc"]);

/** 重複判定の key: Unicode 正規化（NFC）+ 小文字（case-insensitive な FS で衝突する名前を同一視）。 */
const pathKey = (p: string): string => p.normalize("NFC").toLowerCase();

function octal(b: Uint8Array, off: number, len: number, what: string): number {
  const s = Buffer.from(b.subarray(off, off + len)).toString("latin1").replace(/[\0 ]+$/g, "").replace(/^ +/, "");
  if (!/^[0-7]+$/.test(s)) throw bad(`malformed header field (${what})`);
  const n = parseInt(s, 8);
  if (!Number.isSafeInteger(n)) throw bad(`malformed header field (${what})`);
  return n;
}
function cstr(b: Uint8Array, off: number, len: number): string {
  const sub = b.subarray(off, off + len);
  const z = sub.indexOf(0);
  if (z >= 0 && sub.subarray(z).some((x) => x !== 0)) throw bad("NUL byte inside a name");
  return Buffer.from(z < 0 ? sub : sub.subarray(0, z)).toString("utf8");
}

/** .tgz を解いて file 一覧にする（symlink・hardlink・device・pax/GNU 拡張・パス逸脱・重複・壊れた header は拒否）。 */
export function parseTgz(tgz: Uint8Array, limits: TarLimits = DEFAULT_TAR_LIMITS): TarFile[] {
  let tar: Buffer;
  try { tar = gunzipSync(tgz, { maxOutputLength: limits.maxUnpackedBytes + 1024 * 1024 }); }
  catch { throw bad("not a valid gzip stream (or exceeds the size limit)"); }
  const raw: { path: string; data: Uint8Array; mode: number; dir: boolean }[] = [];
  let off = 0, total = 0, ended = false;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((x) => x === 0)) { ended = true; break; }
    const sum = octal(h, 148, 8, "checksum");
    let calc = 0;
    for (let i = 0; i < 512; i++) calc += i >= 148 && i < 156 ? 32 : h[i]!;
    if (calc !== sum) throw bad("header checksum mismatch");
    const magic = cstr(h, 257, 6);
    if (magic !== "ustar") throw bad("not a ustar header");
    const type = String.fromCharCode(h[156]!);
    const size = octal(h, 124, 12, "size");
    const mode = octal(h, 100, 8, "mode");
    const name = cstr(h, 0, 100), prefix = cstr(h, 345, 155);
    const full = prefix ? `${prefix}/${name}` : name;
    off += 512;
    if (raw.length >= limits.maxEntries) throw bad("too many entries");
    if (type === "5") {
      if (size !== 0) throw bad("directory with data");
      raw.push({ path: full.replace(/\/$/, ""), data: new Uint8Array(0), mode, dir: true });
      continue;
    }
    if (type !== "0" && type !== "\0") throw bad(`entry type '${type === "\0" ? "NUL" : type}' is not allowed (only regular files and directories): ${JSON.stringify(full).slice(0, 120)}`);
    total += size;
    if (total > limits.maxUnpackedBytes) throw bad("unpacked size limit exceeded");
    if (off + size > tar.length) throw bad("truncated archive");
    raw.push({ path: full, data: tar.subarray(off, off + size), mode, dir: false });
    off += Math.ceil(size / 512) * 512;
  }
  if (!ended) throw bad("archive is truncated or has no end marker");
  if (raw.length === 0) throw bad("archive is empty");
  const isPkg = (e: { path: string; dir: boolean }) => e.path.startsWith("package/") || (e.dir && e.path === "package");
  if (!raw.every(isPkg) && raw.some(isPkg)) throw bad("entries mix package/ and non-package/ prefixes");
  const strip = raw.every((e) => e.path.startsWith("package/") || (e.dir && e.path === "package"));
  const seen = new Set<string>();
  const files: TarFile[] = [];
  const fileKeys = new Set<string>();
  for (const e of raw) {
    const p = strip ? (e.path === "package" ? "" : e.path.slice("package/".length)) : e.path;
    if (!p) continue;
    const prob = relativePathProblem(p);
    if (prob) throw bad(`unsafe path ${JSON.stringify(p).slice(0, 120)}: ${prob}`);
    const key = pathKey(p);
    if (seen.has(key)) throw bad(`duplicate entry ${JSON.stringify(p)}`);
    seen.add(key);
    if (e.dir) continue;
    if (FORBIDDEN_NAMES.has(p.split("/").at(-1)!)) throw bad(`file not allowed in a pack: ${p}`);
    fileKeys.add(key);
    files.push({ path: p, data: e.data, executable: (e.mode & 0o111) !== 0 });
  }
  // ファイルと同名の dir 親（a と a/b）を拒否
  for (const f of files) {
    const segs = f.path.split("/");
    for (let i = 1; i < segs.length; i++) if (fileKeys.has(pathKey(segs.slice(0, i).join("/")))) throw bad(`path conflict at ${f.path}`);
  }
  return files;
}

/** dest（存在しない dir）へ書く。symlink を作らず、既存を上書きしない。 */
export async function writeFiles(dest: string, files: TarFile[], o: { createDest?: boolean } = {}): Promise<void> {
  if (o.createDest !== false) await mkdir(dest, { recursive: false });
  for (const f of files) {
    const target = join(dest, ...f.path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, f.data, { flag: "wx", mode: f.executable ? 0o755 : 0o644 });
  }
}
