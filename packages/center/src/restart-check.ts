/**
 * app 再起動後の状況確認。設計は docs/design/app-restart-check.md。
 *
 * center が `restore()` で起動し直す session に、起動の指示（claude の引数 `-- <指示文>`）として「app が再起動した事」を知らせて状況の確認を促す。
 * 起動の前に入力を止め（startup-input）、指示が transcript に書かれたら解く。SessionStart の hook は待たない。
 * 1 回だけ: 起動の指示は restore の 1 回の起動にだけ付く（届かなくても再送しない。U8 の A）。リセッション待ちの session には付けない（2.3）。
 */
import type { Logger } from "./log.js";
import type { StartupRun } from "./startup-input.js";

/** 最初の入力の本文（1 行。改行を含めない。2.5）。 */
export const RESTART_CHECK_TEXT =
  "[bantou] app が再起動した（center が起動し直した。会話の続きとは限らない）。状況を一度確かめる。1) system 指示の [始める時] の順に記録を読む。2) remote_list と task_status で remote・task の状態を見る。3) 未読の知らせ（messenger）を読む。止まっている物・届いた結果があれば続きを進める。無ければ短く状態を報告して待つ。";

/**
 * 知らせ（messenger）を center が受けて会話に入れる部品（`capabilities.messenger` が stand-in。codex 等）への本文。
 * その session には未読を読む道具が無いので、3) を「知らせは会話に届く」に替える（それ以外は RESTART_CHECK_TEXT と同じ）。
 */
export const RESTART_CHECK_TEXT_STAND_IN = RESTART_CHECK_TEXT.replace(
  "3) 未読の知らせ（messenger）を読む。",
  "3) 知らせ（messenger）は center が会話に入れる（読みに行く道具は無い）。",
);

export interface RestartChecker {
  /** restore() が起こす直前に呼ぶ: 起動の指示（無ければ undefined = 付けない。リセッション待ちの時）。 */
  prepare(session: string): StartupRun | undefined;
}

export interface RestartCheckDeps {
  /** リセッション待ちか（`resession.pending`）。true なら確認は付けない。 */
  resessionPending: (session: string) => boolean;
  log: Logger;
  /** 指示の後ろに足す文（承認の台帳の知らせ直し。approval-notify.ts）。1 行にして足す。 */
  suffix?: (session: string) => { text: string; sent: () => void } | undefined;
  /** session の部品が messenger の message を受ける所（`AgentCapabilities.messenger`）。stand-in なら RESTART_CHECK_TEXT_STAND_IN。省略・不明 = RESTART_CHECK_TEXT。 */
  messenger?: (session: string) => "in-session" | "stand-in" | undefined;
}

export function createRestartChecker(deps: RestartCheckDeps): RestartChecker {
  const { log } = deps;
  return {
    prepare(session) {
      if (deps.resessionPending(session)) {
        log(`app 再起動の確認を見送り（リセッション待ち）: session=${session}`);
        return undefined;
      }
      const extra = deps.suffix?.(session);
      const base = deps.messenger?.(session) === "stand-in" ? RESTART_CHECK_TEXT_STAND_IN : RESTART_CHECK_TEXT;
      return {
        prompt: extra ? `${base} ${extra.text.replace(/\s*\n\s*/g, " ")}` : base,
        settle: (outcome) => {
          if (outcome === "released") extra?.sent();
          log(`app 再起動の確認の起動の指示: session=${session} ${outcome}`);
        },
      };
    },
  };
}
