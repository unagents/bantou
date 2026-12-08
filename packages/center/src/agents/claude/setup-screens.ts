/**
 * claude が入力欄を出す前に、利用者の返事を待って止まる画面の文（照合は字抜けを許す。remote-control.ts の fuzzyIndexOf。drops は文言の長さの 2 割程度）。
 * どちらも、起動の指示は返事の後に送られる。信頼するかは利用者の判断で、center は答えない。
 * - 作業フォルダの信頼の確認（`Accessing workspace:`）。
 * - 続きの会話の持ち主が今の login と違う時の確認（`This session belongs to another account|organization`）。
 * - `--add-dir` で渡したフォルダの確認（`Adding a new directory:`）。信頼していないフォルダごとに、起動のたびに出る。
 *   既定の選択は、起動の指示が在ると「No, exit」（Enter だけで claude が終わる）。
 *   center は参照フォルダを `--add-dir` では渡さない（`--settings` の permissions.additionalDirectories と `--plugin-dir`。reference-plugins.ts）ので、
 *   今の渡し方では出ない見込み。出た時（利用者が自分で `--add-dir` を使う設定・claude の変更）のために検知を残している。
 */
export const TRUST_PROMPT_TEXT = "Yes, I trust this folder";
export const TRUST_PROMPT_DROPS = 4;

/** 題の文に続けて、この順に出る文（画面に固有の選択肢と、末尾の操作の案内）。本文に題と同じ文が在るだけでは当てない。 */
export interface SetupScreen {
  text: string;
  drops: number;
  follow?: readonly { text: string; drops: number }[];
  /** 当たった後、続きの描画がこの時間（ms）来なかった時だけ確定する。続きが来たら、末尾で判定し直す。 */
  settleMs?: number;
  /** 最後の follow の後ろに許す文字数（空白を除く。`· Esc to exit` など）。これより多く続くなら、会話の引用など別の物。 */
  maxTrail?: number;
}

export const SETUP_SCREENS: readonly SetupScreen[] = [
  { text: TRUST_PROMPT_TEXT, drops: TRUST_PROMPT_DROPS },
  { text: "Is this a directory you created or one you trust?", drops: 8 },
  // 続きの会話の持ち主の確認（2.1.339〜。account / organization の両方。題は `This session belongs to another account|organization`）。add-startup-waiting-status
  // 実物の画面は、題の後に `Started as` `Logged in as` の行、選択肢（先頭に ❯）、末尾に `Enter to confirm · Esc to exit` で、その後に何も描かれない。
  // 会話の本文にこの題と同じ文が在る事が在る（描き直しで誤って「返事待ち」になる）ので、題 → Started as → Exit Claude Code → Enter to confirm が順に出て、
  // その後に続きの描画が 300 ms 無い時だけ当てる（引用は、描き直しの後に入力欄と status の行が続く）
  {
    text: "This session belongs to another",
    drops: 5,
    follow: [{ text: "Started as", drops: 2 }, { text: "Exit Claude Code", drops: 3 }, { text: "Enter to confirm", drops: 3 }],
    settleMs: 300,
    maxTrail: 24,
  },
];
