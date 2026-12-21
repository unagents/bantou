// Kuroco（独立フレームワーク）のホスト接続: Bantou のホストの方針から createKuroco の設定を作る（#82）。
// Bantou は取得・展開・manifest の解析・import をしない（すべて @kuroco/runtime）。ここは方針を渡すだけ。
import { isAbsolute } from "node:path";
import type { LogEntry } from "@kuroco/contract";
import type { KurocoOptions, SourceAccess, StoreLimits } from "@kuroco/runtime";

/**
 * store.limits の Bantou の既定値（4 項目とも Kuroco では必須）。ホストは上書きできる。
 * 根拠: 公式 Claude/Codex の配布物は CLI を同梱しない（#80「CLIの同梱・自動ログインを前提としない」）ので小さい。
 *  JAI のパックは SDK と native addon（1 つ 11〜16MB、4 対象）を含む。既定の上限で足りない場合はホストが limits で上書きする。
 *  - 版一覧 1 MiB: 版×対象の行（1 行 約 300 B）で数千行まで入る。それ以上は取り違えか悪意とみなす。
 *  - 圧縮アーカイブ 64 MiB: 依存を束ねた JS パックでも十分余る大きさで、ホスト 1 台の回線・disk に過大でない。
 *  - 展開後 256 MiB: 圧縮の 4 倍。gzip 爆弾（小さな圧縮が巨大に展開）を止める上限として別に持つ。
 *  - 件数 5000: 束ねた依存の file 数として十分で、tar の entry 爆弾を止める。
 */
export const KUROCO_DEFAULT_LIMITS: Readonly<StoreLimits> = Object.freeze({
  maxVersionListBytes: 1 << 20,
  maxArchiveBytes: 64 << 20,
  maxExtractedBytes: 256 << 20,
  maxEntries: 5000,
});

/** 資格の解決窓口。ホストが渡す。許した配布元の URL にだけ呼ばれる。資格は URL に入れず、ここから headers で渡す。 */
export type KurocoCredentialResolver = (url: string) => Pick<Extract<SourceAccess, { allowed: true }>, "headers" | "ca"> | undefined | Promise<Pick<Extract<SourceAccess, { allowed: true }>, "headers" | "ca"> | undefined>;

/** Bantou の logger（debug・info・warn・error のうち持つ物だけ）。 */
export interface KurocoHostLogger {
  debug?(message: string): void;
  info?(message: string): void;
  warn?(message: string): void;
  error?(message: string): void;
}

export interface KurocoHostPolicy {
  /** ホストごとの版別ストアの置き場（絶対パス）。既定は無い（/tmp を既定にしない）。 */
  storeDir: string;
  /** ホストが許した配布元の origin の一覧（例 "https://dist.example.com"）。ここに無い URL・https 以外・userinfo つきは断る。 */
  allowedOrigins: readonly string[];
  /** 資格の解決窓口（任意）。 */
  credentials?: KurocoCredentialResolver;
  limits?: Partial<StoreLimits>;
  logger?: KurocoHostLogger;
}

/** URL を許すか。https・userinfo なし・許した origin だけ。 */
export function isAllowedSourceUrl(url: string, allowedOrigins: readonly string[]): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "") return false;
  // 文字列としての userinfo（空の "https://@host/" も含む）を断る
  if (/^https:\/\/[^/?#]*@/i.test(url)) return false;
  return allowedOrigins.some((o) => { try { return new URL(o).origin === u.origin; } catch { return false; } });
}

/** createKuroco の設定を作る。createKuroco は呼ばない（呼んだだけでは通信しない）。 */
export function buildKurocoOptions(policy: KurocoHostPolicy): KurocoOptions {
  if (!isAbsolute(policy.storeDir)) throw new Error("kuroco host: storeDir は絶対パスで渡す");
  const origins = policy.allowedOrigins.map((o) => {
    const u = new URL(o);
    if (u.protocol !== "https:" || u.username !== "" || u.password !== "") throw new Error(`kuroco host: 許す配布元は userinfo なしの https の origin: ${o}`);
    return u.origin;
  });
  // 指定された項目は正の安全な整数だけ許す（既定値で黙って上書きしない。設定の誤りは起動時に知らせる）
  for (const [k, v] of Object.entries(policy.limits ?? {})) {
    if (!Object.hasOwn(KUROCO_DEFAULT_LIMITS, k)) throw new Error(`kuroco host: limits.${k} は未知の項目`);
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) throw new Error(`kuroco host: limits.${k} は正の安全な整数で渡す（受け取った値: ${String(v)}）`);
  }
  const limits: StoreLimits = { ...KUROCO_DEFAULT_LIMITS, ...policy.limits };
  const logger = policy.logger;
  return {
    store: { dir: policy.storeDir, limits },
    async resolveSourceAccess(url: string): Promise<SourceAccess> {
      // リダイレクトの各段でも呼ばれる。許した一覧の外へ出る段はここで断る
      if (!isAllowedSourceUrl(url, origins)) return { allowed: false };
      let cred: Awaited<ReturnType<KurocoCredentialResolver>>;
      try {
        cred = await policy.credentials?.(url);
      } catch {
        // 窓口の失敗は取得を断る側に倒す。例外は Kuroco に流さず、log に URL の資格の部分（userinfo・query・fragment）を出さない
        let where = "(url 不明)";
        try { const u = new URL(url); where = `${u.origin}${u.pathname}`; } catch { /* 出さない */ }
        logger?.warn?.(`kuroco host: 資格の解決窓口が失敗したため取得を断った: ${where}`);
        return { allowed: false };
      }
      return { allowed: true, ...(cred?.headers ? { headers: cred.headers } : {}), ...(cred?.ca ? { ca: cred.ca } : {}) };
    },
    log(entry: LogEntry): void { logger?.[entry.level]?.(entry.message); },
  };
}
