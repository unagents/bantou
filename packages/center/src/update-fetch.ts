// Linux の更新を release から取って、手元の dir へ置く（docs/ops/update-contract.md 8.9 の選び方 1〜6）。
// 取った後の検証は update-find.ts（7.1 の順）にもう 1 度させる。ここで通っても、置いた物を読み直して全部確かめる。
// どれか 1 つでも満たされなければ投げる（fail closed。update-linux.ts の check が failed を返し、start は始まらない）。
// 公開鍵はここでは取らない。呼び出し側が、既に持っている trusted な値を渡す（8.9: 実行の時に Desktop の file を読まない）。
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { createFindUpdate } from "./update-find.js";
import { isVersion, newerThan, type LinuxUpdateCandidate } from "./update-linux.js";
import { MANIFEST_NAME, MANIFEST_SIGNATURE_NAME, UpdateManifestError } from "./update-manifest.js";
import { verifySignedManifest } from "./update-verify.js";

// GitHub の Latest は Mac の公開先を指すので使わない。同じ repo の release の一覧から、Linux の manifest を持つ最新の版を選ぶ（8.8 の #276 の改訂）。
// 一覧は新しい順の 100 件まで見る。DOWNLOAD_PREFIX は packages/center-app/src-tauri/src/update_release.rs と同じ値。
export const LINUX_RELEASES_URL = "https://api.github.com/repos/unagents/bantou/releases?per_page=100";
export const LINUX_DOWNLOAD_PREFIX = "https://github.com/unagents/bantou/releases/download/";

const RELEASE_MAX = 4 * 1024 * 1024; // update_release.rs の --max-filesize と同じ
const MANIFEST_MAX = 1024 * 1024;
const SIGNATURE_MAX = 64 * 1024;

export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; redirect: "manual"; signal: AbortSignal },
) => Promise<Response>;

export interface FetchUpdateOptions {
  /** 既に持っている trusted な公開鍵（.pub の中身）。release から取った物を渡さない。 */
  pubkey: string;
  /** manifest・署名・artifact を置く dir（絶対 path）。無ければ作る。 */
  dir: string;
  /** 自分の os（"linux"）。 */
  os: string;
  /** 自分の arch（"x64" | "arm64"）。 */
  arch: string;
  /** 動いている center の版（X.Y.Z）。 */
  currentVersion: string;
  /** 既定は LINUX_RELEASES_URL。test は fixture の URL を渡す。 */
  releasesUrl?: string;
  /** 既定は LINUX_DOWNLOAD_PREFIX。test は fixture の URL を渡す。 */
  downloadPrefix?: string;
  /** 既定は globalThis.fetch。 */
  fetch?: FetchLike;
  /** release の答え・manifest・署名の 1 件ごとの制限時間（既定 20 秒）。 */
  timeoutMs?: number;
  /** artifact の制限時間（既定 10 分）。 */
  artifactTimeoutMs?: number;
}

function fail(message: string): never {
  throw new UpdateManifestError(message);
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * release の一覧から、Linux の manifest を持つ公開済みの版（tag が vX.Y.Z）のうち、版が最も新しい 1 件を選ぶ。
 * Mac だけの release・draft・prerelease・版でない tag は候補にしない。選んだ物の検証が落ちても、古い版へは戻らない。
 */
function newestLinuxRelease(list: unknown[]): { version: string; assets: unknown[] } {
  let best: { version: string; assets: unknown[] } | null = null;
  for (const r of list) {
    if (!isRecord(r) || r.draft === true || r.prerelease === true || typeof r.tag_name !== "string" || !Array.isArray(r.assets)) continue;
    const version = r.tag_name.slice(1);
    if (!r.tag_name.startsWith("v") || !isVersion(version)) continue;
    if (!r.assets.some((a) => isRecord(a) && a.name === MANIFEST_NAME)) continue;
    if (!best || newerThan(version, best.version)) best = { version, assets: r.assets };
  }
  return best ?? fail(`Linux の ${MANIFEST_NAME} を持つ公開済みの版が無い`);
}

/** createLinuxUpdateControl の findUpdate に渡す関数を作る。呼ぶ度に release を取り直して全部検証する。 */
export function createFetchUpdate(opts: FetchUpdateOptions): () => Promise<LinuxUpdateCandidate> {
  const releasesUrl = opts.releasesUrl ?? LINUX_RELEASES_URL;
  const prefix = opts.downloadPrefix ?? LINUX_DOWNLOAD_PREFIX;
  const doFetch: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const artifactTimeoutMs = opts.artifactTimeoutMs ?? 600_000;

  /**
   * 200 の答えを開く。https 以外・200 以外・通信の失敗は投げる。
   * redirect は 1 hop ずつ自分で追う（GitHub の release asset は別 host へ redirect される）。
   * redirect 先は https だけを許し（host は制限しない）、5 回を超えたら投げる。
   * 中身は取得先に依らず、manifest の署名と、検証済み manifest の byte 数・sha256 で確かめる。
   */
  async function open(url: string, accept: string, limitMs: number): Promise<Response> {
    if (!url.startsWith("https://")) fail("取得先が https でない");
    const signal = AbortSignal.timeout(limitMs);
    let at = url;
    for (let hop = 0; ; hop++) {
      let res: Response;
      try {
        res = await doFetch(at, { headers: { "User-Agent": "bantou-center", Accept: accept }, redirect: "manual", signal });
      } catch {
        fail("更新の取得先に通信できない");
      }
      if (res.status === 200) return res;
      // 使わない答えの body は読まずに捨てる。
      await res.body?.cancel().catch(() => {});
      const to = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get("location") : null;
      if (!to) fail(`更新の取得先の答えが HTTP ${res.status}`);
      if (hop >= 5) fail("更新の取得先の redirect が多すぎる");
      let next: URL;
      try {
        next = new URL(to, at);
      } catch {
        fail("更新の取得先の redirect 先が読めない");
      }
      if (next.protocol !== "https:") fail("更新の取得先の redirect 先が https でない");
      at = next.href;
    }
  }

  /** 答えの body を chunk ごとに渡す。max を超えたら投げる。 */
  async function drain(res: Response, max: number, what: string, each: (chunk: Uint8Array) => void): Promise<number> {
    const reader = res.body?.getReader();
    if (!reader) return 0;
    let total = 0;
    try {
      for (;;) {
        let r: { done: boolean; value?: Uint8Array };
        try {
          r = await reader.read();
        } catch {
          fail(`${what} の取得が途中で切れた`);
        }
        if (r.done) break;
        const chunk = r.value as Uint8Array;
        total += chunk.length;
        if (total > max) fail(`${what} が大きすぎる`);
        each(chunk);
      }
    } finally {
      reader.cancel().catch(() => {});
    }
    return total;
  }

  async function bytes(url: string, accept: string, max: number, what: string): Promise<Buffer> {
    const res = await open(url, accept, timeoutMs);
    const parts: Uint8Array[] = [];
    await drain(res, max, what, (c) => parts.push(c));
    return Buffer.concat(parts);
  }

  /** 8.9 の 1・4・5: assets[] から名前が同じ 1 件を選び、URL が prefix で始まり、名前で終わる事を確かめる。 */
  function assetUrl(assets: unknown[], name: string): string {
    const found = assets.filter((a) => isRecord(a) && a.name === name) as Record<string, unknown>[];
    if (found.length === 0) fail(`release に ${name} が無い`);
    if (found.length > 1) fail(`release に ${name} が複数ある`);
    const url = (found[0] as Record<string, unknown>).browser_download_url;
    if (typeof url !== "string" || !url.startsWith(prefix) || !url.endsWith(`/${name}`)) fail(`${name} の URL が想定と違う`);
    return url as string;
  }

  /** 新しい通常の file として書く（既に在る物は消す。symlink の先へは書かない）。 */
  function writeNew(path: string, data: Uint8Array, mode: number): void {
    rmSync(path, { force: true });
    const fd = openSync(path, "wx", mode);
    try {
      for (let off = 0; off < data.length; ) off += writeSync(fd, data, off);
    } finally {
      closeSync(fd);
    }
  }

  /** artifact を part へ流し込み、byte 数と sha256 が manifest と同じ時だけ本来の名前へ移す。 */
  async function download(url: string, path: string, size: number, sha256: string, what: string): Promise<void> {
    const part = `${path}.part`;
    rmSync(part, { force: true });
    rmSync(path, { force: true });
    const res = await open(url, "application/octet-stream", artifactTimeoutMs);
    const hash = createHash("sha256");
    const fd = openSync(part, "wx", 0o700);
    let ok = false;
    try {
      const total = await drain(res, size, what, (c) => {
        hash.update(c);
        for (let off = 0; off < c.length; ) off += writeSync(fd, c, off);
      });
      if (total !== size) fail(`${what} の byte 数が manifest と違う（${total}、manifest は ${size}）`);
      if (hash.digest("hex") !== sha256) fail(`${what} の sha256 が manifest と違う`);
      ok = true;
    } finally {
      closeSync(fd);
      if (!ok) rmSync(part, { force: true });
    }
    renameSync(part, path);
  }

  return async () => {
    if (!isAbsolute(opts.dir)) fail("更新の dir が絶対 path でない");
    if (!isVersion(opts.currentVersion)) fail(`今の版（${opts.currentVersion}）を読めない`);

    // release の一覧: 版は tag_name（先頭の v は外す）。
    let list: unknown;
    try {
      list = JSON.parse((await bytes(releasesUrl, "application/vnd.github+json", RELEASE_MAX, "release の答え")).toString("utf8"));
    } catch (e) {
      if (e instanceof UpdateManifestError) throw e;
      fail("release の答えを読めない（JSON でない）");
    }
    if (!Array.isArray(list)) fail("release の答えを読めない（一覧でない）");
    const { version: tagVersion, assets } = newestLinuxRelease(list as unknown[]);

    // 1. manifest と署名。5. URL の確認は assetUrl の中。
    const manifestUrl = assetUrl(assets, MANIFEST_NAME);
    const signatureUrl = assetUrl(assets, MANIFEST_SIGNATURE_NAME);
    const manifest = await bytes(manifestUrl, "application/octet-stream", MANIFEST_MAX, MANIFEST_NAME);
    const signature = (await bytes(signatureUrl, "application/octet-stream", SIGNATURE_MAX, MANIFEST_SIGNATURE_NAME)).toString("utf8");

    // 7.1 の (1)(2): 署名 → 同じ bytes の parse → os・arch の file → 版が今より新しい。artifact を取る前に済ませる。
    const verified = verifySignedManifest({ pubkey: opts.pubkey, manifest, signature, os: opts.os, arch: opts.arch, currentVersion: opts.currentVersion });
    // 2. manifest の版が release の tag の版と同じ。
    if (verified.manifest.version !== tagVersion) fail(`manifest の版（${verified.manifest.version}）が release の版（${tagVersion}）と違う`);
    // 3. filename が #202 の正式な名前。
    const expected = `bantou-center-${tagVersion}-${opts.os}-${opts.arch}`;
    if (verified.file.filename !== expected) fail(`manifest の filename（${verified.file.filename}）が ${expected} でない`);
    // 4. 同名の asset。
    const artifactUrl = assetUrl(assets, expected);

    mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
    await download(artifactUrl, join(opts.dir, expected), verified.file.size, verified.file.sha256, expected);
    writeNew(join(opts.dir, MANIFEST_NAME), manifest, 0o600);
    writeNew(join(opts.dir, MANIFEST_SIGNATURE_NAME), Buffer.from(signature, "utf8"), 0o600);

    // 置いた物を読み直して、7.1 の (1)〜(3) を全部確かめる。
    return await createFindUpdate({ pubkey: opts.pubkey, dir: opts.dir, os: opts.os, arch: opts.arch, currentVersion: opts.currentVersion })();
  };
}
