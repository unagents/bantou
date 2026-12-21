/**
 * 版別キャッシュ（#82・#80 §1/§3）。<root>/<sha256>/ にアーカイブ 1 つを展開して検証済みで保持する。
 * - 置き場はダイジェスト単位。同じアーカイブを持つ複数の pluginId は同じ dir を共有する（取得・検証・配置は 1 回）。
 * - 上書き・自動削除をしない（削除の口は無い）。別のダイジェストの準備は互いに影響しない。
 * - 準備は root の中の一時 dir に展開 → 検証 → rename で原子的に見せる。既に在る最終 dir は上書きしない。
 * - 同じダイジェストの準備は process 内は 1 つにまとめ、同一 host の別 process とは file lock でまとめる。
 */
import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { mkdir, open, utimes, readFile, rename, rm, writeFile, lstat, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type CatalogPlugin, type PluginManifestV1, validateManifestV1 } from "@agent-hand/bantou-agent-plugin-contract";
import { DistributionError } from "./errors.ts";
import { type InstallOptions, fetchAndExpand } from "./install.ts";

/** 完了の印の file 名（最終 dir の直下）。 */
export const READY_MARKER_FILE = ".bantou-ready.json";
const TMP_DIR = ".tmp";
const LOCK_DIR = ".locks";
const SHA_RE = /^[0-9a-f]{64}$/;

export type ReadyPlugin = { pluginId: string; version: string; manifest: string };
export type ReadyMarker = { schemaVersion: 2; sha256: string; plugins: ReadyPlugin[]; files: string[] };

export type PrepareResult =
  | { status: "ready"; dir: string; pluginId: string; version: string; target: string; sha256: string; manifest: PluginManifestV1; /** true: 今回取得した。false: 検証済みの既存を使った。 */ fetched: boolean }
  | { status: "failed"; pluginId: string; version: string; target: string; code: string; reason: string };

export type Resolved = { dir: string; manifest: PluginManifestV1 };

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

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return code(e) === "EPERM"; }
}

export class VersionCache {
  private readonly root: string;
  private readonly inflight = new Map<string, Promise<{ marker: ReadyMarker; fetched: boolean }>>();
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

  private finalDir(sha256: string): string {
    if (!SHA_RE.test(sha256)) throw new DistributionError("source-invalid", "sha256 must be 64 lowercase hex characters");
    return join(this.root, sha256);
  }

  /** 検証済みの dir と、要求した ID の manifest だけを返す。無ければ undefined（別の版・別の ID に替えない）。 */
  resolve(pluginId: string, version: string, target: string, sha256: string): Resolved | undefined {
    let dir: string;
    const digest = sha256.toLowerCase();
    try { dir = this.finalDir(digest); } catch { return undefined; }
    const m = readMarker(dir, digest);
    const p = m?.plugins.find((x) => x.pluginId === pluginId && x.version === version);
    if (!m || !p) return undefined;
    const manifest = readManifest(dir, p.manifest);
    return manifest && manifest.pluginId === pluginId && manifest.version === version && manifest.targets.includes(target) ? { dir, manifest } : undefined;
  }

  /** 項目の版・対象の成果物を用意する。例外は投げず、失敗は status: "failed"。 */
  async prepare(plugin: CatalogPlugin, target: string): Promise<PrepareResult> {
    const { pluginId, pluginVersion: version } = plugin;
    const fail = (c: string, reason: string): PrepareResult => ({ status: "failed", pluginId, version, target, code: c, reason });
    try {
      if (!plugin.enabled) throw new DistributionError("disabled", `${pluginId} is disabled`);
      const art = plugin.artifacts.find((a) => a.target === target);
      if (!art) throw new DistributionError("no-artifact", `no artifact for target ${target}`);
      const digest = art.sha256.toLowerCase();
      this.finalDir(digest);
      let p = this.inflight.get(digest);
      if (!p) {
        p = this.ensure(plugin.source.url, art.archive, digest).finally(() => this.inflight.delete(digest));
        this.inflight.set(digest, p);
      }
      const { marker, fetched } = await p;
      const dir = this.finalDir(digest);
      const e = marker.plugins.find((x) => x.pluginId === pluginId);
      if (!e) throw new DistributionError("manifest-invalid", `the archive does not contain ${pluginId}`);
      if (e.version !== version) throw new DistributionError("manifest-invalid", `manifest version ${e.version} differs from the catalog (${version})`);
      const manifest = readManifest(dir, e.manifest);
      if (!manifest) throw new DistributionError("manifest-invalid", "manifest cannot be read from the cache");
      if (!manifest.targets.includes(target)) throw new DistributionError("manifest-invalid", `manifest does not support target ${target}`);
      return { status: "ready", dir, pluginId, version, target, sha256: digest, manifest, fetched };
    } catch (e) {
      return fail(e instanceof DistributionError ? e.code : "cache-error", e instanceof Error ? e.message : String(e));
    }
  }

  /** ダイジェストの置き場を用意する（検証済みの既存か、取得して原子的に配置）。 */
  private async ensure(listUrl: string, ref: string, digest: string): Promise<{ marker: ReadyMarker; fetched: boolean }> {
    const final = this.finalDir(digest);
    const existing = (): ReadyMarker | undefined => readMarker(final, digest);

    const m0 = existing();
    if (m0) return { marker: m0, fetched: false };

    await mkdir(join(this.root, LOCK_DIR), { recursive: true });
    const release = await this.lock(digest);
    let tmp: string | undefined;
    try {
      // lock を待っている間に他の準備が終わっているかもしれない（取得 1 回）。
      const m1 = existing();
      if (m1) return { marker: m1, fetched: false };
      if (pathExists(final)) {
        // 最終 dir が在るが、印が無い・合わない。上書きも削除もしない。
        throw new DistributionError("archive-invalid", "the cache directory exists but is not a verified archive; it is left untouched");
      }
      await mkdir(join(this.root, TMP_DIR), { recursive: true });
      tmp = join(this.root, TMP_DIR, `p${process.pid}.${randomBytes(6).toString("hex")}-${digest.slice(0, 12)}`);
      const r = await fetchAndExpand(listUrl, ref, digest, tmp, this.o.fetch);
      if (r.files.includes(READY_MARKER_FILE)) throw new DistributionError("archive-invalid", `the archive contains the reserved file ${READY_MARKER_FILE}`);
      const marker: ReadyMarker = {
        schemaVersion: 2, sha256: r.sha256, files: r.files,
        plugins: r.plugins.map((p) => ({ pluginId: p.pluginId, version: p.manifest.version, manifest: p.manifestPath })),
      };
      await writeFile(join(tmp, READY_MARKER_FILE), JSON.stringify(marker), { flag: "wx", mode: 0o644 });
      // 最終 dir が在れば（空 dir でも）rename が置き換えうるので、直前にもう一度確かめる。
      if (pathExists(final)) throw new DistributionError("archive-invalid", "the cache directory appeared during preparation; it is left untouched");
      await rename(tmp, final);
      tmp = undefined;
      return { marker, fetched: true };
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

function readManifest(dir: string, rel: string): PluginManifestV1 | undefined {
  try {
    const v = validateManifestV1(JSON.parse(readFileSync(join(dir, ...rel.split("/")), "utf8")));
    return v.ok ? v.value : undefined;
  } catch { return undefined; }
}

/** 印が正しく、印の files が全て通常 file として在る時だけ印を返す。 */
function readMarker(dir: string, sha256: string): ReadyMarker | undefined {
  try {
    if (!lstatSync(dir).isDirectory()) return undefined;
    const mp = join(dir, READY_MARKER_FILE);
    if (!lstatSync(mp).isFile()) return undefined;
    const m = JSON.parse(readFileSync(mp, "utf8")) as Partial<ReadyMarker>;
    if (m.schemaVersion !== 2 || m.sha256 !== sha256) return undefined;
    if (!Array.isArray(m.files) || m.files.length === 0 || !Array.isArray(m.plugins) || m.plugins.length === 0) return undefined;
    for (const f of m.files) {
      if (typeof f !== "string" || f.startsWith("/") || f.split("/").includes("..")) return undefined;
      if (!lstatSync(join(dir, f)).isFile()) return undefined;
    }
    for (const p of m.plugins) {
      if (!p || typeof p.pluginId !== "string" || typeof p.version !== "string" || typeof p.manifest !== "string" || !m.files.includes(p.manifest)) return undefined;
    }
    return m as ReadyMarker;
  } catch { return undefined; }
}
