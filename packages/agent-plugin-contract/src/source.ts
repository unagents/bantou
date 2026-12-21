/** 配布元（source）。HTTPS の版一覧 URL だけ。browser でも読める。 */
import { type Problems, type Validated, done, obj, rejectUnknown } from "./common.ts";

export type PluginSource = { type: "versions-list"; url: string };

/** https だけ、資格（user:pass@）なし、fragment なし。正規化は冪等。問題があれば文字列、無ければ null。 */
export function httpsUrlProblem(v: unknown): string | null {
  if (typeof v !== "string" || !v || v !== v.trim() || v.length > 2000) return "must be a non-empty trimmed URL string";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(v)) return "has control characters or backslash";
  let u: URL;
  try { u = new URL(v); } catch { return "not a valid URL"; }
  if (u.protocol !== "https:") return "must be https";
  if (u.username || u.password) return "must not contain credentials (user:pass@)";
  if (!u.hostname) return "host is required";
  if (u.hash) return "must not have a fragment";
  return null;
}

/** URL の正規形（WHATWG URL の href）。検証済みの入力に使う。 */
export const normalizeHttpsUrl = (v: string): string => new URL(v).href;

/** 検証と正規化を同時に行う（冪等: normalize(normalize(x)) == normalize(x)）。 */
export function normalizeSource(input: unknown): Validated<PluginSource> {
  const p: Problems = [];
  const o = obj(input, "source", p);
  if (!o) return done(null as never, p);
  rejectUnknown(o, ["type", "url"], "source", p);
  if (o.type !== "versions-list") p.push('source.type: must be "versions-list"');
  const pr = httpsUrlProblem(o.url);
  if (pr) p.push(`source.url: ${pr}`);
  return done({ type: "versions-list", url: pr ? "" : normalizeHttpsUrl(o.url as string) } as PluginSource, p);
}

/** 同一の配布元か（正規化済み同士）。 */
export const sourcesEqual = (a: PluginSource, b: PluginSource): boolean => a.url === b.url;
