/**
 * 受け口の無いエージェント（capabilities.messenger = "stand-in"）の session 宛ての messenger の message を、会話へ入れる。
 * center が message を預かり（pending）、adapter.enqueueNotice で 1 回に 1 件ずつ入れる。入れられない時（眠っている・許可待ち・状態不明など）は預かったまま、
 * 状態が変わった時（poke）に呼び直す。入れた物は二度と入れ直さない: 届かなければ log に 1 行（本文は出さない）残し、次の poke で記録を確かめ直すだけ。
 */
import type { NoticeResult } from "./agents/types.js";

/** 1 つの notice の本文の上限（文字）。超える message は複数の notice に割る（捨てない）。 */
export const NOTICE_MAX_CHARS = 6000;
/** 続けて来た message を 1 つの notice にまとめる上限（文字）。 */
export const NOTICE_BATCH_CHARS = 6000;
/** 確かめて届いていなかった回数がこれに達したら、確かめるのをやめる（二重に入れない。log に 1 行）。 */
export const MAX_RECHECKS = 3;

export interface InboundNotice {
  from: string;
  text: string;
}

/** 会話に入る形。claude の session で見える形（誰から・本文）に合わせる。 */
export function formatNotice(m: InboundNotice, part?: { n: number; of: number }): string {
  return `[messenger message from ${m.from}${part ? ` (${part.n}/${part.of})` : ""}]\n${m.text}`;
}

/** 1 件を上限で割る。 */
export function splitMessage(m: InboundNotice, max = NOTICE_MAX_CHARS): string[] {
  const chars = [...m.text];
  if (chars.length <= max) return [formatNotice(m)];
  const of = Math.ceil(chars.length / max);
  return Array.from({ length: of }, (_, i) => formatNotice({ from: m.from, text: chars.slice(i * max, (i + 1) * max).join("") }, { n: i + 1, of }));
}

interface Slot {
  /** まだ入れていない notice の本文。 */
  pending: string[];
  /** 入れて、届きの確認を待っている物。 */
  inFlight: boolean;
  /** 届きを確かめられなかった物（recheck と回数）。 */
  unverified: { recheck: () => Promise<boolean>; tries: number } | null;
}

export interface NoticeDelivery {
  /** message を預かり、入れられるなら入れる。 */
  submit(session: string, m: InboundNotice): void;
  /** 状態が変わった（待機中になった・起きた等）。入れられなかった物の再試行と、届きの確かめ直し。 */
  poke(session: string): Promise<void>;
  /** 預かっている件数（入れていない notice）。 */
  pendingCount(session: string): number;
  forget(session: string): void;
}

export function createNoticeDelivery(opts: { enqueue: (session: string, text: string) => Promise<NoticeResult>; log: (msg: string) => void }): NoticeDelivery {
  const slots = new Map<string, Slot>();
  const slotOf = (s: string): Slot => {
    let v = slots.get(s);
    if (!v) slots.set(s, (v = { pending: [], inFlight: false, unverified: null }));
    return v;
  };
  const pump = async (session: string): Promise<void> => {
    const slot = slotOf(session);
    if (slot.inFlight || slot.unverified || slot.pending.length === 0) return;
    slot.inFlight = true;
    // 続けて来た短い message は 1 つにまとめる（1 件ごとに turn が増えるのを避ける）。長い物は単独
    const batch: string[] = [];
    let size = 0;
    while (slot.pending.length > 0) {
      const next = slot.pending[0];
      if (batch.length > 0 && size + next.length + 2 > NOTICE_BATCH_CHARS) break;
      batch.push(slot.pending.shift()!);
      size += next.length + 2;
    }
    const text = batch.join("\n\n");
    let r: NoticeResult;
    try {
      r = await opts.enqueue(session, text);
    } catch (e) {
      r = { queued: false, reason: e instanceof Error ? e.message : String(e) };
    }
    if (!r.queued) {
      slot.pending.unshift(...batch);
      slot.inFlight = false;
      opts.log(`会話へ入れられない（預かる）: session=${session} reason=${r.reason}`);
      return;
    }
    const ok = await r.delivered.catch(() => false);
    slot.inFlight = false;
    if (ok) return pump(session);
    opts.log(`会話に届いた印が出ない（次に待機中になった時に記録を確かめ直す。入れ直さない）: session=${session} chars=${text.length}`);
    slot.unverified = { recheck: r.recheck, tries: 0 };
  };
  return {
    submit(session, m) {
      slotOf(session).pending.push(...splitMessage(m));
      void pump(session);
    },
    async poke(session) {
      const slot = slots.get(session);
      if (!slot) return;
      if (slot.unverified && !slot.inFlight) {
        const u = slot.unverified;
        const ok = await u.recheck().catch(() => false);
        if (ok) slot.unverified = null;
        else if (++u.tries >= MAX_RECHECKS) {
          opts.log(`届いた印が最後まで出ない。確かめるのをやめる（入れ直さない）: session=${session}`);
          slot.unverified = null;
        }
      }
      await pump(session);
    },
    pendingCount: (s) => slots.get(s)?.pending.length ?? 0,
    forget: (s) => void slots.delete(s),
  };
}
