/**
 * 会話の event の buffer（docs/design/conversation-view.md 3.4.5・3.4.6・7.2 の決め 2）。計画の単位 B5。
 *
 * - session ごとに 1 つ。確定した event を `seq` の昇順の配列で **memory の中だけ**に持つ。disk・log に本文を出さない
 *   （log に出してよいのは捨てた件数と境の seq だけ。`onDrop` に渡す）。
 * - `append` が seq を振る（1 から単調増加）。上限（既定 2 MiB / 2000 件の先に当たった方。大きさは JSON の UTF-8 の byte）を
 *   越えたら古い方から捨て、`droppedBefore`（残っている一番古い seq。捨てた事が無ければ null）を覚える。
 * - 64 KiB 超の `tool_result.content` / `tool_call.input` は先頭 16 KiB と `truncated`・`originalBytes` だけで持つ
 *   （normalize で切られていても念のためもう一度見る）。
 * - 読む口は `latest(n)`・`before(seq, n)`・`after(seq)`（二分探索）。返す配列は古い → 新しいの順。
 *   頁の組み立て（対を切らない・`hasOlder` 等）は hub（B6）、epoch・全体の上限・resume は B20（`buffer-budget.ts`）が受け持つ。
 */
import type { ConversationEvent } from "./types.js";
import { truncateLarge, type UnsequencedEvent } from "./normalize.js";

/** session ごとの上限（設計 3.4.5、仮） */
export const EVENT_LOG_MAX_BYTES = 2 * 1024 * 1024;
export const EVENT_LOG_MAX_EVENTS = 2000;

export type EventLogOptions = {
  maxBytes?: number;
  maxEvents?: number;
  /** 捨てた時に呼ぶ（debug の log 用）。本文は渡さない: 捨てた件数と、残っている一番古い seq だけ */
  onDrop?: (info: { dropped: number; droppedBefore: number }) => void;
};

export type EventLog = {
  /** seq を振って入れ、入れた event（切り詰め済み）を返す */
  append(event: UnsequencedEvent): ConversationEvent;
  /** 新しい方から n 件（古い → 新しいの順）。n <= 0 なら空 */
  latest(n: number): ConversationEvent[];
  /** seq より前の、新しい方から n 件（古い → 新しいの順） */
  before(seq: number, n: number): ConversationEvent[];
  /** seq より後の全部（古い → 新しいの順） */
  after(seq: number): ConversationEvent[];
  /** 最後に振った seq。まだ無ければ 0 */
  headSeq(): number;
  /** 残っている一番古い seq。空なら null */
  oldestSeq(): number | null;
  /** 捨てた境（残っている一番古い seq）。捨てた事が無ければ null */
  droppedBefore(): number | null;
  /** 今の件数 */
  size(): number;
  /** 今の大きさ（JSON の byte の和） */
  bytes(): number;
  /** 全部捨てる（session を消した時。seq は戻さない） */
  clear(): void;
  /**
   * 古い方から 1 件捨て、捨てた byte を返す（全体の上限 = B20 の集まりが使う）。残りが keep 件以下なら捨てずに 0。
   * 捨てた境は `droppedBefore` に覚える（空になったら次に振る seq）。
   */
  dropOldest(keep?: number): number;
};

const jsonBytes = (e: ConversationEvent): number => Buffer.byteLength(JSON.stringify(e), "utf8");

/** 大きい tool_call.input / tool_result.content を切り詰める。切らなくてよければ元の物を返す。 */
function shrink(event: UnsequencedEvent): UnsequencedEvent {
  if (event.kind === "tool_call") {
    if (event.truncated) return event;
    const t = truncateLarge(event.input);
    return t.truncated ? { ...event, input: t.value, truncated: true, originalBytes: t.originalBytes } : event;
  }
  if (event.kind === "tool_result") {
    if (event.truncated) return event;
    const t = truncateLarge(event.content);
    return t.truncated ? { ...event, content: t.value, truncated: true, originalBytes: t.originalBytes } : event;
  }
  return event;
}

export function createEventLog(opts: EventLogOptions = {}): EventLog {
  const maxBytes = opts.maxBytes ?? EVENT_LOG_MAX_BYTES;
  const maxEvents = opts.maxEvents ?? EVENT_LOG_MAX_EVENTS;
  // 先頭を捨てる度に配列を詰めない様に、start から先を生きている分として持つ（溜まったら詰める）
  let events: ConversationEvent[] = [];
  let sizes: number[] = [];
  let start = 0;
  let total = 0;
  let seq = 0;
  let dropped: number | null = null;

  const live = () => events.length - start;

  /** seq 以上の最初の位置（events の添字。start〜events.length） */
  const lowerBound = (s: number): number => {
    let lo = start;
    let hi = events.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (events[mid]!.seq < s) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const compact = () => {
    if (start > 1024 && start * 2 > events.length) {
      events = events.slice(start);
      sizes = sizes.slice(start);
      start = 0;
    }
  };

  const evict = () => {
    let n = 0;
    // 最後の 1 件は残す（1 件で上限を越えても、切り詰め済みなので持つ）
    while (live() > 1 && (live() > maxEvents || total > maxBytes)) {
      total -= sizes[start]!;
      start++;
      n++;
    }
    if (n > 0) {
      dropped = events[start]!.seq;
      compact();
      opts.onDrop?.({ dropped: n, droppedBefore: dropped });
    }
  };

  return {
    append(input) {
      const e = { ...shrink(input), seq: ++seq } as ConversationEvent;
      events.push(e);
      const b = jsonBytes(e);
      sizes.push(b);
      total += b;
      evict();
      return e;
    },
    latest(n) {
      if (n <= 0) return [];
      return events.slice(Math.max(start, events.length - n));
    },
    before(s, n) {
      if (n <= 0) return [];
      const end = lowerBound(s);
      return events.slice(Math.max(start, end - n), end);
    },
    after(s) {
      return events.slice(lowerBound(s + 1));
    },
    headSeq: () => seq,
    oldestSeq: () => (live() > 0 ? events[start]!.seq : null),
    droppedBefore: () => dropped,
    size: live,
    bytes: () => total,
    dropOldest(keep = 0) {
      if (live() <= Math.max(0, keep)) return 0;
      const b = sizes[start]!;
      total -= b;
      start++;
      dropped = live() > 0 ? events[start]!.seq : seq + 1;
      compact();
      if (live() === 0) {
        events = [];
        sizes = [];
        start = 0;
      }
      opts.onDrop?.({ dropped: 1, droppedBefore: dropped });
      return b;
    },
    clear() {
      if (live() > 0) dropped = seq + 1;
      events = [];
      sizes = [];
      start = 0;
      total = 0;
    },
  };
}
