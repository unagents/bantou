/**
 * codex への端末送信（sendText）と、知らせを会話へ入れる口（enqueueNotice）。codex-cli 0.174.0 の実測に基づく。
 *
 * - 許可待ちの画面に文と Enter を送ると、その操作を許可してしまい、文は消える → 許可待ち・質問・状態不明は端末に書かない。
 * - 作業中の Enter は今の turn への割り込み → 作業中も書かない。書くのは待機中だけ。
 * - 送信は bracketed paste（ESC[200~ … ESC[201~）に続けて `\r`。文字と `\r` を 1 回で書くと送信されない。
 * - `!` で始まる文は端末では shell の command になる → 先頭に空白を 1 つ足す（queue は文のまま届く）。
 * - `codex queue --thread <id> --message <文>`（同じ CODEX_HOME。-c と --no-daemon は付けない）。exit 0 は「列に入れた」だけで、届いた印ではない。
 *   届いた事は会話の記録（利用者の発言の行）で確かめる（確かめる部品は deps.confirm で受け取る）。
 */
import type { AgentHome, NoticeResult, NoticeSession, SendDecision, SendPlan } from "../types.js";
import type { SessionActivity } from "../../session-activity.js";

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/** 書きかけが在って中断の後の時、利用者の入力がこれだけ無ければ端末に書かず queue に入れる。 */
export const DRAFT_IDLE_QUEUE_MS = 120_000;

/** paste の後、Enter を書くまでの間（paste の取り込みを待つ）。 */
export const PASTE_ENTER_DELAY_MS = 150;

/**
 * 貼り始めから Enter を書き終えるまで、利用者の打鍵を溜める上限（貼る → 150 ms 待つ → 見直し、に余裕を足す）。
 * 過ぎたら溜めた分を流し、Enter は送らない（今までの取りやめと同じ）。
 */
export const PASTE_HOLD_MAX_MS = 400;

/**
 * 届いたかを待つ上限。待機中の queue は 6〜9 秒で始まる（実測）ので、その 10 倍強の余裕を見て 90 秒。
 * 作業中・許可待ちの時は今の turn の後になり、これを超えうる。超えたら log に 1 行残し、次に待機中になった時に記録をもう一度確かめる（入れ直さない）。
 */
export const NOTICE_DELIVERY_TIMEOUT_MS = 90_000;

/** 端末へ文を送る手順。待機中だけ送る。 */
export function codexSendText(text: string, state: SessionActivity): SendDecision {
  if (state === "needs-input") return { send: false, reason: "awaiting-user" };
  if (state === "unknown") return { send: false, reason: "state-unknown" };
  if (state === "working") return { send: false, reason: "working" };
  const body = (text.startsWith("!") ? ` ${text}` : text).split(PASTE_END).join("");
  const plan: SendPlan = {
    steps: [
      { bytes: Buffer.from(`${PASTE_START}${body}${PASTE_END}`, "utf8"), delayAfterMs: PASTE_ENTER_DELAY_MS },
      { bytes: Buffer.from("\r"), delayAfterMs: 0 },
    ],
  };
  return { send: true, plan };
}

export interface CodexNoticeDeps {
  /** `codex queue` を走らせる（CODEX_HOME は home.env で渡す）。投げたら失敗として扱う。 */
  runQueue(args: string[], env: Record<string, string>): Promise<{ code: number; unknown?: true }>;
  /** この文の利用者の発言が会話の記録に出たら true。timeoutMs までに出なければ false。記録の読み手が実装する。 */
  confirm(input: { conversationId: string; text: string; timeoutMs: number; /** begin が返した印。これより後に出た行だけを見る（同じ文が前にも在る時の取り違えを避ける）。 */ since?: number }): Promise<boolean>;
  /** 入れる前に呼ぶ。記録に今ある同じ文の数を数えて印にする（confirm の since）。記録の読み手が実装する。 */
  begin?(input: { conversationId: string; text: string }): Promise<number> | number;
  log(msg: string): void;
  timeoutMs?: number;
  /** paste と Enter の間の待ち（test 用に差し替える）。 */
  sleep?(ms: number): Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function createCodexEnqueueNotice(deps: CodexNoticeDeps) {
  const timeoutMs = deps.timeoutMs ?? NOTICE_DELIVERY_TIMEOUT_MS;
  return async function enqueueNotice(input: { route?: "queue" | "terminal"; nudge?: boolean; enterOnly?: boolean; conversationId?: string; text: string; home: AgentHome; session: NoticeSession }): Promise<NoticeResult> {
    const { session, text, conversationId } = input;
    const forced = input.route;
    try {
      if (!session.running) return { queued: false, reason: "not-running" };
      // 会話の id が分からないのは、最初の turn の前（id は最初の turn が始まるまで分からない）。端末の道で送り、届いた事は id が分かってから確かめる
      // 最初の turn が始まっているのに id が分からない時は、列に入れられないので center が預かる
      if (conversationId === undefined && session.firstTurnStarted) return { queued: false, reason: "conversation-unknown" };
      if (conversationId === undefined && session.ready && !session.ready()) return { queued: false, reason: "not-ready" };
      // 状態は入れる直前に、読み手を最新にしてから読み直す（端末に出た入力待ちの画面を、記録の読みが追い越す前に見落とさない）
      await session.refresh?.();
      const state = session.state();
      // 最初の turn の前と、中断の後（次の turn が始まるまで）は、queue が使えない・始まらない。端末へ送るのは待機中の時だけ
      const viaTerminal = forced ? forced === "terminal" : !session.firstTurnStarted || session.afterAbort;
      if (forced === "queue" && (conversationId === undefined || !session.firstTurnStarted || session.afterAbort)) return { queued: false, reason: "queue-unavailable" };
      const since = deps.begin && conversationId !== undefined ? await deps.begin({ conversationId, text }) : undefined;
      if (viaTerminal) {
        const d = codexSendText(text, state);
        if (!d.send) return { queued: false, reason: d.reason };
        // turn を始めさせる 1 行は、書きかけの在る入力欄に送らず、queue にも入れない（queue は中断の後は始まらず、利用者の次の発言の後に余計な turn になる）
        if (input.nudge && session.hasDraft?.()) return { queued: false, reason: "user-draft" };
        // nudge の送り直しで、前に貼った 1 行が入力欄に残っているかもしれない時は、貼らずに Enter だけを送る（空の入力欄なら何も起きない）
        if (input.nudge && input.enterOnly) {
          await session.write({ steps: [d.plan.steps[1]] });
          return { queued: true, delivered: Promise.resolve(false), recheck: () => Promise.resolve(false) };
        }
        // 中断の後で書きかけが在り、利用者の入力が 2 分無く待機中が続く時は、端末に書かず queue に入れる（利用者の次の発言で処理される）
        if (session.hasDraft?.() && session.afterAbort && conversationId !== undefined && state === "idle" && (session.draftIdleMs?.() ?? 0) >= DRAFT_IDLE_QUEUE_MS) {
          const r = await deps.runQueue(["queue", "--thread", conversationId, "--message", text], input.home.env);
          if (r.code !== 0) return { queued: false, reason: `queue-exit-${r.code}` };
          if (forced) return { queued: true, delivered: Promise.resolve(false), recheck: () => Promise.resolve(false), viaQueue: true };
          const idq = conversationId;
          const checkQ = async (ms: number): Promise<boolean> => {
            try {
              return await deps.confirm({ conversationId: idq, text, timeoutMs: ms, ...(since !== undefined ? { since } : {}) });
            } catch {
              return false;
            }
          };
          return { queued: true, delivered: checkQ(timeoutMs), recheck: () => checkQ(0), viaQueue: true };
        }
        // 利用者の書きかけに混ぜない: 書きかけが在れば端末に送らず預かる（次の turn が始まれば queue で入れる）
        if (session.hasDraft?.()) return { queued: false, reason: "user-draft" };
        const [paste, enter] = d.plan.steps;
        const body = text.startsWith("!") ? ` ${text}` : text;
        // 貼り始めから Enter を書き終えるまで、利用者の打鍵を溜める（知らせと利用者の文が 1 つの発言に混ざらない）。Enter の後・取りやめの時に必ず流す
        const hold = session.holdInput?.(PASTE_HOLD_MAX_MS) ?? null;
        try {
          await session.write({ steps: [{ ...paste, delayAfterMs: 0 }] });
          await (deps.sleep ?? defaultSleep)(paste.delayAfterMs);
          // paste と Enter の間に、状態と利用者の入力を見直す。変わっていたら Enter は送らない（文は入力欄に残る = 書きかけ）
          await session.refresh?.();
          const now = session.state();
          if (now !== "idle" || session.hasDraft?.() || hold?.expired()) {
            // 取りやめ: 貼った文を消す key は使わない（どの key も、取りやめる場面では安全でない。Ctrl-C は空の入力欄だと codex を終了させる）。
            // 何も書かず、入力欄に残った文として覚える
            session.markDraft?.(body);
            // 許可の画面が出た時は、溜めた打鍵（画面が出る前に打った物）を流さず捨てる。Enter・y・a・n・Esc は画面の選択になり、意図しない許可になりうる。
            // 許可の画面での key は入力欄を変えない（実測）ので、捨てても入力欄に入るはずだった文は無い
            if (now === "needs-input" && hold) {
              const { dropped } = hold.release({ dropAll: true });
              if (dropped > 0) deps.log(`許可の画面が出たので、貼ってから Enter までの間の利用者の入力を流さず捨てた: ${dropped} 件`);
            }
            return { queued: false, reason: "changed-before-enter" };
          }
          await session.write({ steps: [enter] });
          hold?.release({ afterEnter: true });
        } finally {
          hold?.release();
        }
      } else {
        const r = await deps.runQueue(["queue", "--thread", conversationId as string, "--message", text], input.home.env);
        if (r.unknown) return { queued: false, reason: `queue-unknown-${r.code}`, unknown: true };
        if (r.code !== 0) return { queued: false, reason: `queue-exit-${r.code}` };
      }
      const idOf = async (ms: number): Promise<string | undefined> => conversationId ?? (await session.awaitConversationId?.(ms));
      const check = async (ms: number): Promise<boolean> => {
        try {
          const id = await idOf(ms);
          if (id === undefined) return false;
          return await deps.confirm({ conversationId: id, text, timeoutMs: ms, ...(since !== undefined ? { since } : {}) });
        } catch {
          return false;
        }
      };
      // 道を指定された時は、確かめは呼ぶ側（記録の見直し）が行う
      if (forced) return { queued: true, delivered: Promise.resolve(false), recheck: () => Promise.resolve(false) };
      return {
        queued: true,
        delivered: check(timeoutMs),
        recheck: () => check(0),
      };
    } catch (e) {
      return { queued: false, reason: e instanceof Error ? e.message : String(e) };
    }
  };
}
