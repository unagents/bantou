// 更新の検証（docs/ops/update-contract.md 7.1）。center を止める前に、この順で全部行う:
//   (1) 持っている公開鍵で manifest の正確な bytes の署名（manifest.json.sig）を検証する
//   (2) その同じ bytes を parseUpdateManifest に渡し、自分の os・arch の file を選び、版が今より新しい事を見る
//   (3) 実物の artifact の byte 数と sha256 を manifest の記載と突き合わせる
// 署名の判定の実装は 1 つだけ: packages/center/src/update-signature.ts（#202）。ここには複製を置かず、その関数を呼ぶ。
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { verifyUpdaterSignature } from "./update-signature.js";
import { checkArtifact, parseUpdateManifest, selectUpdateFile, UpdateManifestError, type UpdateManifest, type UpdateManifestFile } from "./update-manifest.js";

function fail(message: string): never {
  throw new UpdateManifestError(message);
}

/**
 * manifest の正確な bytes の署名を、公開鍵だけで検証する。通らなければ UpdateManifestError。
 * 見るもの: 鍵の id の一致、file の署名、trusted comment の署名（verifyUpdaterSignature が返す 3 つ）。
 */
export function verifyManifestSignature(pubkey: string, manifest: Uint8Array, signature: string): void {
  let r: { keyid_match: boolean; file_signature_ok: boolean; trusted_comment_ok: boolean };
  try {
    r = verifyUpdaterSignature(pubkey, manifest, signature);
  } catch {
    fail("署名を検証できない（公開鍵か署名の形が違う）");
  }
  if (r.keyid_match !== true) fail("署名の鍵が、持っている公開鍵と違う");
  if (r.file_signature_ok !== true) fail("manifest の署名が合わない");
  if (r.trusted_comment_ok !== true) fail("署名の trusted comment が合わない");
}

function versionOf(v: string): number[] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export interface SignedManifestInput {
  /** 既に持っている trusted な公開鍵（.pub の中身）。manifest と一緒に取った物を渡さない。 */
  pubkey: string;
  /** 取った manifest.json の正確な bytes。 */
  manifest: Uint8Array;
  /** manifest.json.sig の中身。 */
  signature: string;
  os: string;
  arch: string;
  /** 今の版（X.Y.Z）。読めない・無い時は、版の新旧を見ない。 */
  currentVersion?: string | null;
}
export interface VerifiedUpdate {
  manifest: UpdateManifest;
  file: UpdateManifestFile;
}

/** 7.1 の (1)(2)。署名 → 同じ bytes の parse → os・arch の file → 版が今より新しい。通らなければ UpdateManifestError。 */
export function verifySignedManifest(input: SignedManifestInput): VerifiedUpdate {
  verifyManifestSignature(input.pubkey, input.manifest, input.signature);
  const manifest = parseUpdateManifest(input.manifest);
  const file = selectUpdateFile(manifest, input.os, input.arch);
  const cur = input.currentVersion ? versionOf(input.currentVersion) : null;
  const next = versionOf(manifest.version);
  if (cur && next) {
    let newer = false;
    for (let i = 0; i < 3; i++) {
      if (next[i] !== cur[i]) {
        newer = (next[i] as number) > (cur[i] as number);
        break;
      }
    }
    if (!newer) fail(`manifest の版（${manifest.version}）は今の版（${input.currentVersion}）より新しくない`);
  }
  return { manifest, file };
}

/** file の byte 数と sha256（小文字の hex）。 */
export function hashFile(path: string): Promise<{ size: number; sha256: string }> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    let size = 0;
    const s = createReadStream(path);
    s.on("data", (chunk) => {
      size += chunk.length;
      hash.update(chunk);
    });
    s.on("error", reject);
    s.on("end", () => resolve({ size, sha256: hash.digest("hex") }));
  });
}

/** 7.1 の (3)。実物の artifact が manifest の記載と一致するか。一致すれば、入れ替え役へ渡す sha256 を返す。 */
export async function verifyArtifactFile(file: UpdateManifestFile, path: string): Promise<string> {
  let actual: { size: number; sha256: string };
  try {
    actual = await hashFile(path);
  } catch {
    fail(`${file.filename} を読めない`);
  }
  checkArtifact(file, actual);
  return actual.sha256;
}
