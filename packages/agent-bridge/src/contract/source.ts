/**
 * 配布元（source）。公開・非公開とも同じ「HTTPS の版一覧 URL」ただ 1 形（external-plugin-catalog §3）。
 * 秘密値を載せない: userinfo・query・fragment は不可。取得と検証はフレームワーク（Kuroco）が行う。browser でも読める。
 */
import { type Problems, type Validated, done, obj, rejectUnknown } from "./common.ts";

export type PluginSource = { type: "https"; url: string };

/** 検証と正規化を同時に行う（冪等）。scheme・host は小文字、既定 port と末尾の空 fragment は落とす。 */
export function normalizeSource(input: unknown): Validated<PluginSource> {
  const p: Problems = [];
  const o = obj(input, "source", p);
  if (!o) return done(null as never, p);
  rejectUnknown(o, ["type", "url"], "source", p);
  if (o.type !== "https") p.push("source.type: must be https (the HTTPS version-list URL)");
  let out: PluginSource | null = null;
  if (typeof o.url !== "string" || !o.url.trim()) p.push("source.url: must be a non-empty string");
  else {
    let u: URL | null = null;
    try { u = new URL(o.url.trim()); } catch { p.push("source.url: not a valid URL"); }
    if (u) {
      if (u.protocol !== "https:") p.push("source.url: must be https");
      if (u.username || u.password) p.push("source.url: must not contain credentials");
      if (u.search || o.url.includes("?")) p.push("source.url: must not contain a query (no secrets in the URL)");
      if (u.hash || o.url.includes("#")) p.push("source.url: must not contain a fragment");
      if (!u.hostname) p.push("source.url: host is required");
      if (!p.length) out = { type: "https", url: u.toString() };
    }
  }
  return done(out as PluginSource, p);
}

/** 同一の配布元か（正規化済み同士）。 */
export const sourcesEqual = (a: PluginSource, b: PluginSource): boolean => a.url === b.url;

/**
 * 取得してよい URL か（Bantou のカタログ共通。Center の配置と Server の準備が同じ判定を使う）。
 * https・userinfo なし・許した origin（allowed の各 URL の origin）だけ。allowed に不正な URL があれば、その項目は無視する。
 */
export function isAllowedSourceUrl(url: string, allowed: readonly string[]): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "") return false;
  // 文字列としての userinfo（空の "https://@host/" も含む）を断る
  if (/^https:\/\/[^/?#]*@/i.test(url)) return false;
  return allowed.some((o) => { try { const a = new URL(o); return a.protocol === "https:" && a.origin === u.origin; } catch { return false; } });
}
