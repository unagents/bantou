/**
 * 版別キャッシュ（#82）。<root>/<pluginId>/<version>/<target>/ に検証済みの成果物を置く。
 * - 実行中の版を上書き・自動削除しない（削除の口は無い）。別の版の準備は互いに影響しない。
 * - 準備は root の中の一時 dir に展開 → 検証 → rename で原子的に見せる。既に在る最終 dir は上書きしない。
 * - 同じ（pluginId, version, target）の準備は process 内は 1 つにまとめ、同一 host の別 process とは file lock でまとめる。
 */
import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { mkdir, open, utimes, readFile, rename, rm, writeFile, lstat, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type CatalogPlugin } from "../contract/catalog-v1.ts";
import { DistributionError } from "./errors.ts";
import { type InstallOptions, fetchAndExpand } from "./install.ts";

/** 完了の印の file 名（最終 dir の直下）。 */
export const READY_MARKER_FILE = ".bantou-ready.json";
const TMP_DIR = ".tmp";
const LOCK_DIR = ".locks";
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;

export type ReadyMarker = { schemaVersion: 1; pluginId: string; version: string; target: string; sha256: string; files: string[] };

export type PrepareResult =
  | { status: "ready"; dir: string; pluginId: string; version: string; target: string; sha256: string; /** true: 今回取得した。false: 検証済みの既存を使った。 */ fetched: boolean }
  | { status: "failed"; pluginId: string; version: string; target: string; code: string; reason: string };

export type VersionCacheOptions = {
  /** 取得に使う設定（http・credentials など）。 */
  fetch: InstallOptions;
  /** lock が放置とみなされるまでの時間。既定 10 分。持ち主 process が死んでいれば即回復する。 */
  lockStaleMs?: number;
  /** lock 待ちの polling 間隔。既定 50ms。 */
  lockPollMs?: number;
  /** lock 待ちの上限。既定 5 分。 */
  lockWaitMs?: number;
};

const seg = (what: string, v: string): string => {
  if (!SEGMENT_RE.test(v) || v.includes("..")) throw new DistributionError("source-invalid", `${what} is not a safe path segment`);
  return v;
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return code(e) === "EPERM"; }
}

export class VersionCache {
  private readonly root: string;
  private readonly inflight = new Map<string, Promise<PrepareResult>>();
  constructor(root: string, private readonly o: VersionCacheOptions) {
    this.root = resolve(root);
    this.sweepTmp();
  }

  /** 起動時: 持ち主 process の居ない .tmp の残骸を消す（最終 dir には触らない）。名前は `p<pid>.<rand>-...`。 */
  private sweepTmp(): void {
    const dir = join(this.root, TMP_DIR);
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      const m = /^p(\d+)\./.exec(n);
      const p = join(dir, n);
      try {
        if (m) { if (pidAlive(Number(m[1]))) continue; }
        else if (Date.now() - lstatSync(p).mtimeMs <= (this.o.lockStaleMs ?? 600_000)) continue;
        rmSync(p, { recursive: true, force: true });
      } catch { /* 次の機会 */ }
    }
  }

  private finalDir(pluginId: string, version: string, target: string): string {
    return join(this.root, seg("pluginId", pluginId), seg("version", version), seg("target", target));
  }

  /** その版の検証済みの dir だけを返す。無ければ undefined（別の版に替えない）。 */
  resolve(pluginId: string, version: string, target: string): string | undefined {
    let dir: string;
    try { dir = this.finalDir(pluginId, version, target); } catch { return undefined; }
    return readMarker(dir, pluginId, version, target) ? dir : undefined;
  }

  /** 項目の版・対象の成果物を用意する。例外は投げず、失敗は status: "failed"。 */
  prepare(plugin: CatalogPlugin, target: string): Promise<PrepareResult> {
    const { pluginId, pluginVersion: version } = plugin;
    const fail = (c: string, reason: string): PrepareResult => ({ status: "failed", pluginId, version, target, code: c, reason });
    let key: string;
    try { this.finalDir(pluginId, version, target); key = `${pluginId}\0${version}\0${target}`; }
    catch (e) { return Promise.resolve(fail("source-invalid", (e as Error).message)); }
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.prepareLocked(plugin, target)
      .catch((e): PrepareResult => fail(e instanceof DistributionError ? e.code : "cache-error", e instanceof Error ? e.message : String(e)))
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async prepareLocked(plugin: CatalogPlugin, target: string): Promise<PrepareResult> {
    const { pluginId, pluginVersion: version } = plugin;
    const art = plugin.artifacts.find((a) => a.target === target);
    if (!art) throw new DistributionError("no-artifact", `no artifact for target ${target}`);
    const final = this.finalDir(pluginId, version, target);
    const wantSha = art.sha256.toLowerCase();
    const ok = (m: ReadyMarker, fetched: boolean): PrepareResult => ({ status: "ready", dir: final, pluginId, version, target, sha256: m.sha256, fetched });
    const existing = (): ReadyMarker | undefined => {
      const m = readMarker(final, pluginId, version, target);
      return m && m.sha256 === wantSha ? m : undefined;
    };

    const m0 = existing();
    if (m0) return ok(m0, false);

    await mkdir(join(this.root, LOCK_DIR), { recursive: true });
    const release = await this.lock(`${pluginId}__${version}__${target}`);
    let tmp: string | undefined;
    try {
      // lock を待っている間に他の準備が終わっているかもしれない（取得 1 回）。
      const m1 = existing();
      if (m1) return ok(m1, false);
      if (pathExists(final)) {
        // 最終 dir が在るが、印が無い・合わない。上書きも削除もしない。
        throw new DistributionError("archive-invalid", "the cache directory exists but is not a verified pack for this catalog entry; it is left untouched");
      }
      await mkdir(join(this.root, TMP_DIR), { recursive: true });
      tmp = join(this.root, TMP_DIR, `p${process.pid}.${randomBytes(6).toString("hex")}-${pluginId}-${version}-${target}`);
      const r = await fetchAndExpand(plugin, target, tmp, this.o.fetch);
      if (r.files.includes(READY_MARKER_FILE)) throw new DistributionError("archive-invalid", `the pack contains the reserved file ${READY_MARKER_FILE}`);
      const marker: ReadyMarker = { schemaVersion: 1, pluginId, version, target, sha256: r.sha256, files: r.files };
      await writeFile(join(tmp, READY_MARKER_FILE), JSON.stringify(marker), { flag: "wx", mode: 0o644 });
      await mkdir(join(this.root, pluginId, version), { recursive: true });
      // 最終 dir が在れば（空 dir でも）rename が置き換えうるので、直前にもう一度確かめる。
      if (pathExists(final)) throw new DistributionError("archive-invalid", "the cache directory appeared during preparation; it is left untouched");
      await rename(tmp, final);
      tmp = undefined;
      return ok(marker, true);
    } finally {
      if (tmp) await rm(tmp, { recursive: true, force: true }).catch(() => {});
      await release();
    }
  }

  /** file lock（同一 host の別 process 向け）。持ち主が死んでいる・古い lock は回復する。 */
  private async lock(name: string): Promise<() => Promise<void>> {
    const path = join(this.root, LOCK_DIR, `${name}.lock`);
    const token = `${process.pid}:${Date.now()}:${randomBytes(8).toString("hex")}`;
    const staleMs = this.o.lockStaleMs ?? 600_000;
    const poll = this.o.lockPollMs ?? 50;
    const deadline = Date.now() + (this.o.lockWaitMs ?? 300_000);
    for (;;) {
      try {
        const h = await open(path, "wx", 0o600);
        try { await h.writeFile(token); } finally { await h.close(); }
        // 取得の間は mtime を更新し続け、生きている持ち主の lock を古いとみなされないようにする。
        const beat = setInterval(() => { const t = new Date(); utimes(path, t, t).catch(() => {}); }, Math.max(5, Math.floor(staleMs / 3)));
        beat.unref?.();
        return async () => {
          clearInterval(beat);
          // 自分の lock の時だけ消す（回復で他者の lock に替わっていたら触らない）。
          try { if ((await readFile(path, "utf8")) === token) await unlink(path); } catch { /* 既に無い */ }
        };
      } catch (e) {
        if (code(e) !== "EEXIST") throw new DistributionError("lock-error", `cannot take the cache lock: ${code(e) ?? "error"}`);
      }
      await this.recoverStale(path, staleMs);
      if (Date.now() > deadline) throw new DistributionError("lock-timeout", "timed out waiting for another preparation of the same version");
      await sleep(poll);
    }
  }

  private async recoverStale(path: string, staleMs: number): Promise<void> {
    let body: string, mtime: number;
    try {
      // symlink（dangling 含む）は lock ではない。link 自体を消して取り直す。
      if ((await lstat(path)).isSymbolicLink()) { await unlink(path); return; }
    } catch { return; }
    try { body = await readFile(path, "utf8"); mtime = (await lstat(path)).mtimeMs; } catch { return; }
    const pid = Number(body.split(":")[0]);
    const dead = Number.isInteger(pid) && pid > 0 && !pidAlive(pid);
    const old = Date.now() - mtime > staleMs;
    // 書き込み途中（空）の lock は、古くなるまで待つ。
    if (!(dead || old) || (body === "" && !old)) return;
    // 判断した lock と同じ物の時だけ消す。残る競合は二重取得になるだけで、最終 dir は上書きされない。
    try { if ((await readFile(path, "utf8")) === body) await unlink(path); } catch { /* 他者が先に回復した */ }
  }
}

function pathExists(p: string): boolean {
  try { lstatSync(p); return true; } catch { return false; }
}

/** 印が正しく、印の files が全て通常 file として在る時だけ印を返す。 */
function readMarker(dir: string, pluginId: string, version: string, target: string): ReadyMarker | undefined {
  try {
    if (!lstatSync(dir).isDirectory()) return undefined;
    const mp = join(dir, READY_MARKER_FILE);
    if (!lstatSync(mp).isFile()) return undefined;
    const m = JSON.parse(readFileSync(mp, "utf8")) as Partial<ReadyMarker>;
    if (m.schemaVersion !== 1 || m.pluginId !== pluginId || m.version !== version || m.target !== target) return undefined;
    if (typeof m.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(m.sha256)) return undefined;
    if (!Array.isArray(m.files) || m.files.length === 0) return undefined;
    for (const f of m.files) {
      if (typeof f !== "string" || f.startsWith("/") || f.split("/").includes("..")) return undefined;
      if (!lstatSync(join(dir, f)).isFile()) return undefined;
    }
    return m as ReadyMarker;
  } catch { return undefined; }
}
