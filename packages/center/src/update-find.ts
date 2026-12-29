// Linux の更新の候補を、手元の dir から読んで検証する（docs/ops/update-contract.md 7.1）。
// 順序は 7.1 のまま: (1) manifest の署名 → (2) manifest の中身・自分の os と arch の file・版 → (3) artifact の byte 数と sha256。
// どれか 1 つでも通らなければ投げる（update-linux.ts の check が failed を返し、start は始まらない）。
// dir へ manifest・署名・artifact を置く手段（取得元）は、契約で定まっていないのでここには無い。
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { isVersion, type LinuxUpdateCandidate } from "./update-linux.js";
import { MANIFEST_NAME, MANIFEST_SIGNATURE_NAME, UpdateManifestError } from "./update-manifest.js";
import { verifyArtifactFile, verifySignedManifest } from "./update-verify.js";

export interface FindUpdateOptions {
  /** 既に持っている trusted な公開鍵（.pub の中身）。dir の中の物を渡さない。 */
  pubkey: string;
  /** manifest.json・manifest.json.sig・artifact が在る dir（絶対 path）。 */
  dir: string;
  /** 自分の os（"linux"）。 */
  os: string;
  /** 自分の arch（"x64" | "arm64"）。 */
  arch: string;
  /** 動いている center の版（X.Y.Z）。 */
  currentVersion: string;
}

function fail(message: string): never {
  throw new UpdateManifestError(message);
}

/** createLinuxUpdateControl の findUpdate に渡す関数を作る。呼ぶ度に dir を読み直して全部検証する。 */
export function createFindUpdate(opts: FindUpdateOptions): () => Promise<LinuxUpdateCandidate> {
  return async () => {
    if (!isAbsolute(opts.dir)) fail("更新の dir が絶対 path でない");
    // 今の版を読めない時は、版の新旧を確かめられないので進めない。
    if (!isVersion(opts.currentVersion)) fail(`今の版（${opts.currentVersion}）を読めない`);
    let manifest: Buffer;
    let signature: string;
    try {
      manifest = readFileSync(join(opts.dir, MANIFEST_NAME));
      signature = readFileSync(join(opts.dir, MANIFEST_SIGNATURE_NAME), "utf8");
    } catch {
      fail("manifest か署名を読めない");
    }
    // (1)(2) 署名 → 同じ bytes の parse → os・arch の file → 版が今より新しい。
    const verified = verifySignedManifest({
      pubkey: opts.pubkey,
      manifest,
      signature,
      os: opts.os,
      arch: opts.arch,
      currentVersion: opts.currentVersion,
    });
    // (3) filename は parseUpdateManifest が区切り文字と先頭の "." を拒んでいるので、dir の外へ出ない。
    const binary = join(opts.dir, verified.file.filename);
    let regular = false;
    try {
      regular = lstatSync(binary).isFile();
    } catch {
      fail(`${verified.file.filename} が無い`);
    }
    if (!regular) fail(`${verified.file.filename} が通常の file でない`);
    const sha256 = await verifyArtifactFile(verified.file, binary);
    return { version: verified.manifest.version, binary, sha256 };
  };
}
