// 入力欄の版の判定（この 1 か所だけで決める）。Vue・Nuxt を import しない（test で単独に動かす）。
// - desktop 版: Enter = 送信、Shift+Enter = 改行、送信ボタン無し。
// - web 版: Enter・Shift+Enter とも改行（keyboard からは送らない）、送信は右の釦。
// 今の既定: Tauri の desktop app = desktop 版、ブラウザ = web 版（PC のブラウザも）。
// 「PC 幅・物理 keyboard のブラウザは desktop 版」に替える時は、composerVariantOf の中だけを替える（env.wide / env.hardwareKeyboard を使う）。
export type ComposerVariant = "desktop" | "web";

export interface ComposerVariantEnv {
  /** Tauri の desktop app で動いている */
  desktopApp: boolean;
  /** PC 幅（min-width: 1024px） */
  wide?: boolean;
  /** 物理 keyboard が在る（分かる時だけ） */
  hardwareKeyboard?: boolean;
  /** test などからの指定（"desktop" | "web"。他は無視） */
  override?: string | null;
}

export function composerVariantOf(env: ComposerVariantEnv): ComposerVariant {
  if (env.override === "desktop" || env.override === "web") return env.override;
  return env.desktopApp ? "desktop" : "web";
}

/** URL の `?composer=desktop|web`（test から版を指定する）。 */
export function composerOverrideOf(search: string): string | null {
  return new URLSearchParams(search).get("composer");
}
