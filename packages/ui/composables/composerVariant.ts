// 入力欄の版の判定（この 1 か所だけで決める）。Vue・Nuxt を import しない（test で単独に動かす）。
// - desktop 版: Enter = 送信、Shift+Enter = 改行、送信ボタン無し。
// - web 版: Enter・Shift+Enter とも改行（keyboard からは送らない）、送信は右の釦。
// 今の既定: Tauri の desktop app = desktop 版、PC のブラウザ = desktop 版、スマホ・touch の端末 = web 版。
// PC のブラウザの版は PC_BROWSER_VARIANT の 1 か所で替える。
export type ComposerVariant = "desktop" | "web";

export interface ComposerVariantEnv {
  /** Tauri の desktop app で動いている */
  desktopApp: boolean;
  /** PC のブラウザ（幅 1024px 以上、かつ pointer: fine と hover: hover）。PC_BROWSER_QUERY で測る */
  pcBrowser?: boolean;
  /** test などからの指定（"desktop" | "web"。他は無視） */
  override?: string | null;
}

/** PC のブラウザの扱い（ここ 1 つで選ぶ。"web" か "desktop"）。 */
export const PC_BROWSER_VARIANT: ComposerVariant = "desktop";
/** PC のブラウザの判定（matchMedia）。 */
export const PC_BROWSER_QUERY = "(min-width: 1024px) and (pointer: fine) and (hover: hover)";

export function composerVariantOf(env: ComposerVariantEnv, pcBrowserVariant: ComposerVariant = PC_BROWSER_VARIANT): ComposerVariant {
  if (env.override === "desktop" || env.override === "web") return env.override;
  if (env.desktopApp) return "desktop";
  return env.pcBrowser ? pcBrowserVariant : "web";
}

/** URL の `?composer=desktop|web`（test から版を指定する）。 */
export function composerOverrideOf(search: string): string | null {
  return new URLSearchParams(search).get("composer");
}
