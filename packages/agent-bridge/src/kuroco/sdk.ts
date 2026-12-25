// Kuroco の利用側の入口（SDK。@kuroco/runtime の kuroco）へ渡す設定を、Bantou のホストの方針から作る（#82）。
// ここは設定の値を作るだけ。kuroco.configure・loadAgent・createAgent は呼ばない（呼ぶのは実行の結線の側）。
import { isAbsolute } from "node:path";
import type { SdkConfig, SdkLimits, SourceAccess } from "@kuroco/runtime";
import { isAllowedSourceUrl, type KurocoCredentialResolver, type KurocoHostLogger } from "./host.ts";

/**
 * SDK の limits の Bantou の既定値。Kuroco の既定（アーカイブ 256 MiB・展開後 1024 MiB・20000 件）より狭い。
 * アーカイブ・展開後・件数は host.ts の KUROCO_DEFAULT_LIMITS と同じ値で、根拠もそちらに書いてある。
 * リリース情報 1 MiB は Kuroco の既定と同じ。足りない場合はホストが limits で上書きする。
 */
export const KUROCO_SDK_DEFAULT_LIMITS: Readonly<SdkLimits> = Object.freeze({
  maxReleaseBytes: 1 << 20,
  maxArchiveBytes: 64 << 20,
  maxExtractedBytes: 256 << 20,
  maxEntries: 5000,
});

/**
 * 台帳の source（版が変わっても同じ URL）と、今回の配置で読むリリース記述の URL の対応。
 * 配置の側が配置のたびに pin し、SDK の resolveReleaseUrl が resolve で引く。対応の無い source は投げる（Kuroco の既定の GitHub の latest を見ない）。
 */
export interface KurocoReleasePins {
  pin(source: string, releaseUrl: string): void;
  resolve(source: string): string;
}

export function createKurocoReleasePins(): KurocoReleasePins {
  const pins = new Map<string, string>();
  const key = (s: string): string => new URL(s).href;
  return {
    pin(source, releaseUrl) { pins.set(key(source), new URL(releaseUrl).href); },
    resolve(source) {
      let url: string | undefined;
      try { url = pins.get(key(source)); } catch { url = undefined; }
      if (url === undefined) throw new Error("kuroco sdk: この source の採用版のリリース記述が決まっていない（配置の外からの loadAgent は断る）");
      return url;
    },
  };
}

/** process で 1 つの対応（SDK の kuroco が process で 1 つなのと同じ）。 */
export const kurocoReleasePins: KurocoReleasePins = createKurocoReleasePins();

export interface KurocoSdkPolicy {
  /** 管理用 manifest の置き場（絶対パス）。既定は無い（Kuroco の既定の ~/.kuroco を黙って使わない）。 */
  manifestPath: string;
  /** エージェントの配置先（絶対パス）。既定は無い。 */
  agentsDir: string;
  /** ホストが許した配布元の origin の一覧。ここに無い URL・https 以外・userinfo つきは断る。空なら全て断る。 */
  /** 関数を渡すと、取得の可否を聞かれるたびにその時点の一覧を引く（カタログの現在値など）。関数の時は、誤った項目を捨て、関数の失敗は全て断る。 */
  allowedOrigins: readonly string[] | (() => readonly string[]);
  /** 資格の解決窓口（任意）。許した URL にだけ呼ばれる。 */
  credentials?: KurocoCredentialResolver;
  limits?: Partial<SdkLimits>;
  logger?: KurocoHostLogger;
  /** source → リリース記述の対応（既定は process で 1 つの kurocoReleasePins。テストで差し替える）。 */
  releasePins?: KurocoReleasePins;
}

/** kuroco.configure へ渡す設定を作る。configure は呼ばない（通信も配置先の作成もしない）。 */
export function buildKurocoSdkConfig(policy: KurocoSdkPolicy): SdkConfig {
  if (!isAbsolute(policy.manifestPath)) throw new Error("kuroco sdk: manifestPath は絶対パスで渡す");
  if (!isAbsolute(policy.agentsDir)) throw new Error("kuroco sdk: agentsDir は絶対パスで渡す");
  const originOf = (o: string): string => {
    const u = new URL(o);
    if (u.protocol !== "https:" || u.username !== "" || u.password !== "") throw new Error(`kuroco sdk: 許す配布元は userinfo なしの https の origin: ${o}`);
    return u.origin;
  };
  const source = policy.allowedOrigins;
  // 配列は作る時に検査して固定する（誤りは起動時に知らせる）。関数は聞かれるたびに引く
  const fixed = typeof source === "function" ? undefined : source.map(originOf);
  const currentOrigins = (): readonly string[] => {
    if (fixed !== undefined) return fixed;
    const out: string[] = [];
    for (const o of (source as () => readonly string[])()) {
      try { out.push(originOf(o)); } catch { /* 誤った項目は許さない */ }
    }
    return out;
  };
  // 指定された項目は正の安全な整数だけ許す（既定値で黙って上書きしない。設定の誤りは起動時に知らせる）
  for (const [k, v] of Object.entries(policy.limits ?? {})) {
    if (!Object.hasOwn(KUROCO_SDK_DEFAULT_LIMITS, k)) throw new Error(`kuroco sdk: limits.${k} は未知の項目`);
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) throw new Error(`kuroco sdk: limits.${k} は正の安全な整数で渡す（受け取った値: ${String(v)}）`);
  }
  const limits: SdkLimits = { ...KUROCO_SDK_DEFAULT_LIMITS, ...policy.limits };
  const logger = policy.logger;
  return {
    manifestPath: policy.manifestPath,
    agentsDir: policy.agentsDir,
    limits,
    // アーカイブ名でない source は、配置の側が pin した採用版のリリース記述だけを読む（latest を見ない）
    resolveReleaseUrl: (repoUrl: string): string => (policy.releasePins ?? kurocoReleasePins).resolve(repoUrl),
    async resolveSourceAccess(url: string): Promise<SourceAccess> {
      // リダイレクトの各段でも呼ばれる。許した一覧の外へ出る段はここで断る
      let origins: readonly string[];
      try { origins = currentOrigins(); } catch { return { allowed: false }; }
      if (!isAllowedSourceUrl(url, origins)) return { allowed: false };
      let cred: Awaited<ReturnType<KurocoCredentialResolver>>;
      try {
        cred = await policy.credentials?.(url);
      } catch {
        // 窓口の失敗は取得を断る側に倒す。log に URL の資格の部分（userinfo・query・fragment）を出さない
        let where = "(url 不明)";
        try { const u = new URL(url); where = `${u.origin}${u.pathname}`; } catch { /* 出さない */ }
        logger?.warn?.(`kuroco sdk: 資格の解決窓口が失敗したため取得を断った: ${where}`);
        return { allowed: false };
      }
      return { allowed: true, ...(cred?.headers ? { headers: cred.headers } : {}), ...(cred?.ca ? { ca: cred.ca } : {}) };
    },
  };
}
