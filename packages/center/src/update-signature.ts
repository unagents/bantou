// 更新の manifest の署名の検証（docs/ops/update-contract.md 7.1 の (1)）。
// Tauri updater 署名（minisign 形式を base64 で包んだもの）を、公開鍵だけで検証する。
// file も process も触らない。書く側（scripts/verify-updater.mjs）と読む側（更新の transaction）が同じ関数を使う。
import { createHash, createPublicKey, verify } from "node:crypto";

/** 3 つすべてが true の時だけ、署名は有効。 */
export interface UpdaterSignatureCheck {
  keyid_match: boolean; // 公開鍵と署名の key id が同じ
  file_signature_ok: boolean; // data の署名が正しい
  trusted_comment_ok: boolean; // trusted comment の署名が正しい
}
export interface UpdaterSignatureDetail extends UpdaterSignatureCheck {
  pubkey_alg: string;
  sig_alg: string;
  trusted_comment: string;
}

function unwrap(text: string, what: string, min: number): string[] {
  const lines = Buffer.from(text.trim(), "base64").toString("utf8").split("\n");
  if (lines.length < min) throw new Error(`${what}の形が不正（行が足りない）`);
  return lines;
}

/**
 * 署名を調べ、判定と付随する情報を返す。形の崩れた入力は Error を投げる。
 * @param pubkeyText 公開鍵の file の内容
 * @param data 署名の対象の正確な bytes
 * @param signatureText 署名の file（.sig）の内容
 */
export function inspectUpdaterSignature(pubkeyText: string, data: Uint8Array, signatureText: string): UpdaterSignatureDetail {
  const pkRaw = Buffer.from(unwrap(pubkeyText, "公開鍵", 2)[1], "base64");
  const sigLines = unwrap(signatureText, "署名", 4);
  const sRaw = Buffer.from(sigLines[1], "base64");
  const trusted = sigLines[2].replace(/^trusted comment: /, "");
  const globalSig = Buffer.from(sigLines[3], "base64");
  if (pkRaw.length < 42) throw new Error("公開鍵の形が不正（長さが足りない）");
  if (sRaw.length < 74 || globalSig.length < 64) throw new Error("署名の形が不正（長さが足りない）");
  const pubkeyAlg = pkRaw.subarray(0, 2).toString();
  const alg = sRaw.subarray(0, 2).toString();
  // minisign の algorithm: 公開鍵は "Ed"、署名は "Ed"（legacy）か "ED"（prehash）。それ以外は拒む。
  if (pubkeyAlg !== "Ed") throw new Error("公開鍵の algorithm が未対応");
  if (alg !== "Ed" && alg !== "ED") throw new Error("署名の algorithm が未対応");
  const sig = sRaw.subarray(10, 74);
  const key = createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pkRaw.subarray(10, 42)]),
    format: "der",
    type: "spki",
  });
  const msg = alg === "ED" ? createHash("blake2b512").update(data).digest() : data;
  return {
    pubkey_alg: pkRaw.subarray(0, 2).toString(),
    sig_alg: alg,
    keyid_match: pkRaw.subarray(2, 10).equals(sRaw.subarray(2, 10)),
    file_signature_ok: verify(null, msg, key, sig),
    trusted_comment_ok: verify(null, Buffer.concat([sig, Buffer.from(trusted)]), key, globalSig),
    trusted_comment: trusted,
  };
}

/** 署名の判定だけを返す。形の崩れた入力は Error を投げる。 */
export function verifyUpdaterSignature(pubkeyText: string, data: Uint8Array, signatureText: string): UpdaterSignatureCheck {
  const r = inspectUpdaterSignature(pubkeyText, data, signatureText);
  return { keyid_match: r.keyid_match, file_signature_ok: r.file_signature_ok, trusted_comment_ok: r.trusted_comment_ok };
}
