/**
 * send_to_main（一時チャット → main の cap への送信）の「送る前の確認」の待ち。
 * 道具は呼ばれてもすぐには送らず、全文を持つ確認（ask の流れに乗る。type = "send_to_main"）を作り、
 * 利用者が画面で「送る」を 1 回押した時だけ main の会話へ入れる（`deliver`。結線は作業 D）。
 * 取りやめ・sub が閉じた・期限切れでは送らない。同じ確認を 2 回押しても 1 回だけ。
 */
import type { ClientRef } from "../conversation/types.js";
import type { SendToMainResult } from "./types.js";

export const SEND_TO_MAIN_MAX_CHARS = 8000;
export const SEND_TO_MAIN_TIMEOUT_MS = 5 * 60_000;
export const SEND_TO_MAIN_PREFIX = "[一時チャットより]";
/** 制御文字（改行と tab 以外）・bidi・zero-width・行区切りを取り除く。 */
const CTRL_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]/g;
/** card に出す文と main に入れる文の元になる、唯一の整形。行の頭の偽の `[一時チャットより]` は `\` を付けて無害にする。 */
export function sanitizeSendText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(CTRL_RE, "").replace(/^([ \t]*)([[［]\s*一時チャットより\s*[\]］])/gm, "$1\\$2");
}
export const TEMP_CHAT_FROM: ClientRef = { kind: "temp-chat", label: "一時チャット" };

/** 画面（確認の card）が受ける event の本文。hub の `ask` と同じ流れで、type と toolName が `send_to_main`。 */
export interface SendToMainAskEvent {
  kind: "ask";
  askId: string;
  type: "send_to_main";
  toolName: "send_to_main";
  /** main の session 名 */
  session: string;
  /** 本文の全文（`[一時チャットより]` は含まない。main へ入る時に付く） */
  input: { text: string };
  description: string;
  /** 期限（epoch ms） */
  expiresAt: number;
}

export type SendToMainResolution = "sent" | "declined" | "cancelled" | "expired" | "closed" | "failed";
export interface SendToMainResolvedEvent {
  kind: "ask_resolved";
  askId: string;
  type: "send_to_main";
  resolution: SendToMainResolution;
  /** 送れた時、main が仕事中で順番待ちに入ったか（足しただけの項目。古い画面は無視する） */
  queued?: boolean;
  by: ClientRef;
}

export type SendToMainAnswer =
  | { ok: true; resolution: SendToMainResolution; result?: SendToMainResult }
  | { ok: false; reason: "already_resolved"; resolution: SendToMainResolution }
  | { ok: false; reason: "unknown" };

/** 道具の答え（モデルに返す）。 */
export type SendToMainOutcome =
  | { status: "sent"; queued: boolean; message: string }
  | { status: "declined"; message: string }
  | { status: "no_main"; message: string }
  | { status: "expired" | "closed" | "rejected"; message: string };

export interface SendToMain {
  /** 確認を作り、確定まで待つ。入れる本文は確認の全文。 */
  request(input: { session: string; key: string; text: string }): Promise<SendToMainOutcome>;
  /** 画面の答え（decision = "send" | "cancel"）。最初の 1 回だけ効く。 */
  answer(askId: string, decision: "send" | "cancel", by: ClientRef): Promise<SendToMainAnswer>;
  /** 一時チャットが閉じた時（その key の待ちを closed で解く）。 */
  closeKey(key: string): void;
  /** 今の待ち（新しく開いた画面に出す用）。 */
  pending(key: string): SendToMainAskEvent[];
}

export interface SendToMainOptions {
  /** main の会話へ入れる（結線は作業 D。sub の発言の記録 sent-messages.jsonl の送り手にも `from` が残る形で入れる）。text は `[一時チャットより]` 付き。 */
  deliver(session: string, text: string, from: ClientRef): Promise<SendToMainResult> | SendToMainResult;
  /** 画面への配り（key = 一時チャットの鍵。hub の push に繋ぐ）。 */
  publish(key: string, ev: SendToMainAskEvent | SendToMainResolvedEvent): void;
  timeoutMs?: number;
  now?: () => number;
  newId?: () => string;
}

type Waiting = { ask: SendToMainAskEvent; key: string; settle: (r: SendToMainResolution, by: ClientRef, result?: SendToMainResult) => void; timer: ReturnType<typeof setTimeout> };

const CENTER: ClientRef = { kind: "center" };

export function createSendToMain(o: SendToMainOptions): SendToMain {
  const now = o.now ?? Date.now;
  const timeoutMs = o.timeoutMs ?? SEND_TO_MAIN_TIMEOUT_MS;
  let seq = 0;
  const newId = o.newId ?? (() => `stm-${now().toString(36)}-${(seq++).toString(36)}`);
  const waiting = new Map<string, Waiting>();
  const resolved = new Map<string, SendToMainResolution>();
  const delivering = new Set<string>(); // 送っている途中の key（終わるまで次の確認を断る）

  const outcomeOf = (r: SendToMainResolution, result?: SendToMainResult): SendToMainOutcome => {
    if (r === "sent") return { status: "sent", queued: result?.ok === true && result.queued, message: "main の cap へ送った" };
    if (r === "failed") return { status: "no_main", message: `main が居ない（${result && !result.ok ? result.reason : "理由不明"}）` };
    if (r === "expired") return { status: "expired", message: "利用者が 5 分以内に答えなかったので送らなかった" };
    if (r === "closed") return { status: "closed", message: "一時チャットが閉じたので送らなかった" };
    return { status: "declined", message: "利用者が送らなかった" };
  };

  return {
    request({ session, key, text: rawText }) {
      const text = sanitizeSendText(rawText);
      if (text.trim() === "") return Promise.resolve({ status: "rejected", message: "本文が空" });
      if (text.length > SEND_TO_MAIN_MAX_CHARS) return Promise.resolve({ status: "rejected", message: `本文が長すぎる（最大 ${SEND_TO_MAIN_MAX_CHARS} 文字）` });
      if (delivering.has(key)) return Promise.resolve({ status: "rejected", message: "前の確認の送信の途中。終わるまで次は送れない" });
      for (const w of waiting.values()) if (w.key === key) return Promise.resolve({ status: "rejected", message: "前の送る前の確認が利用者の答え待ち。1 つずつしか送れない" });
      const askId = newId();
      const ask: SendToMainAskEvent = { kind: "ask", askId, type: "send_to_main", toolName: "send_to_main", session, input: { text }, description: "main の cap へ送る前の確認", expiresAt: now() + timeoutMs };
      return new Promise<SendToMainOutcome>((resolve) => {
        const settle: Waiting["settle"] = (r, by, result) => {
          const w = waiting.get(askId);
          if (!w) return;
          waiting.delete(askId);
          clearTimeout(w.timer);
          resolved.set(askId, r);
          while (resolved.size > 200) resolved.delete(resolved.keys().next().value as string);
          try {
            o.publish(key, { kind: "ask_resolved", askId, type: "send_to_main", resolution: r, ...(result?.ok === true ? { queued: result.queued } : {}), by });
          } catch {
            /* 配りの失敗で道具の答えは止めない */
          }
          resolve(outcomeOf(r, result));
        };
        const timer = setTimeout(() => settle("expired", CENTER), timeoutMs);
        waiting.set(askId, { ask, key, settle, timer });
        try {
          o.publish(key, ask);
        } catch {
          settle("failed", CENTER, { ok: false, reason: "画面へ確認を出せなかった" });
        }
      });
    },
    async answer(askId, decision, by) {
      const w = waiting.get(askId);
      if (!w) {
        const r = resolved.get(askId);
        return r ? { ok: false, reason: "already_resolved", resolution: r } : { ok: false, reason: "unknown" };
      }
      if (decision === "cancel") {
        w.settle("cancelled", by);
        return { ok: true, resolution: "cancelled" };
      }
      // 送ると決めた時点で待ちから外す（2 回目の押しは already_resolved。deliver は 1 回だけ）
      const { ask } = w;
      let result: SendToMainResult;
      waiting.delete(askId);
      clearTimeout(w.timer);
      resolved.set(askId, "sent");
      delivering.add(w.key);
      try {
        result = await o.deliver(ask.session, `${SEND_TO_MAIN_PREFIX}\n${ask.input.text}`, TEMP_CHAT_FROM);
      } catch (e) {
        result = { ok: false, reason: e instanceof Error ? e.message : String(e) };
      }
      finally {
        delivering.delete(w.key);
      }
      const resolution: SendToMainResolution = result.ok ? "sent" : "failed";
      resolved.set(askId, resolution);
      waiting.set(askId, w);
      w.settle(resolution, by, result);
      return { ok: true, resolution, result };
    },
    closeKey(key) {
      for (const w of [...waiting.values()]) if (w.key === key) w.settle("closed", CENTER);
    },
    pending: (key) => [...waiting.values()].filter((w) => w.key === key).map((w) => w.ask),
  };
}
