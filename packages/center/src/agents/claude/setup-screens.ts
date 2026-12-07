/**
 * claude が入力欄を出す前に、利用者の返事を待って止まる画面の文（照合は字抜けを許す。remote-control.ts の fuzzyIndexOf。drops は文言の長さの 2 割程度）。
 * どちらも、起動の指示は返事の後に送られる。信頼するかは利用者の判断で、center は答えない。
 * - 作業フォルダの信頼の確認（`Accessing workspace:`）。
 * - 参照フォルダ（`--add-dir`）の確認（`Adding a new directory:`）。信頼していないフォルダごとに、起動のたびに出る。
 *   既定の選択は、起動の指示が在ると「No, exit」（Enter だけで claude が終わる）。
 */
export const TRUST_PROMPT_TEXT = "Yes, I trust this folder";
export const TRUST_PROMPT_DROPS = 4;

export const SETUP_SCREENS: readonly { text: string; drops: number }[] = [
  { text: TRUST_PROMPT_TEXT, drops: TRUST_PROMPT_DROPS },
  { text: "Is this a directory you created or one you trust?", drops: 8 },
];
