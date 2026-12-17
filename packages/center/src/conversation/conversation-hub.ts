/**
 * 会話の hub: 頁と購読（docs/design/conversation-view.md 3.2・3.4.1〜3.4.4）。計画の単位 B6。
 *
 * - 入れる口 `push(session, output)`: normalize（B4）の出力を受け、確定した event は buffer の集まり（B20）に append して
 *   購読者に配る。進行中の block（partial）は buffer に入れず、今の姿を hub が覚えて配る（latest の頁に付ける）。
 * - 頁 `page(session, { latest } | { before: seq }, limit)`: 新しい方から limit 件を、古い → 新しいの順で返す。
 *   頭からの再生はしない。道具の呼び出しと結果・問いと確定・subagent の親子の対を境で切らない（足りない側を取り足す。
 *   上限 limit + 50 件。越えたら切って hasOlder = true）。頁の JSON が 1 MiB を越えたら古い方から切り詰める。
 * - 購読 `subscribe(session, after, epoch, listener)`: after より後の live だけを配る。after〜headSeq の差分が buffer に在れば
 *   先に流す。無い（捨てられた）・大きすぎる・epoch が違う時は `resync` を送り、以降は live だけを配る。
 *   center は client ごとの状態を持たない（3.4.4）。複数の購読者が同じ live を受ける。
 * - memory の中だけ。disk・log に本文を出さない。
 */
import type { BufferBudget } from "./buffer-budget.js";
import type { NormalizedOutput } from "./normalize.js";
import type { ConversationEpoch, ConversationEvent, ConversationPage, PartialEvent } from "./types.js";

/** 頁の既定の件数（設計 3.4.2） */
export const PAGE_DEFAULT_LIMIT = 40;
/** 対を切らない為に limit を越えてよい件数（設計 3.4.2） */
export const PAGE_PAIR_SLACK = 50;
/** 1 頁の JSON の上限（設計 3.4.2） */
export const PAGE_MAX_BYTES = 1024 * 1024;
/** 購読の始めに流す差分の上限（越えたら resync） */
export const SUBSCRIBE_MAX_BACKLOG_EVENTS = 500;
export const SUBSCRIBE_MAX_BACKLOG_BYTES = 1024 * 1024;

export type PageCursor = { latest: true } | { before: number };

/** 購読者が受ける物: 確定した event（resync を含む）か、進行中の block の差分 */
export type HubDelivery = ConversationEvent | PartialEvent;
export type HubListener = (item: HubDelivery) => void;

export type ConversationHubOptions = {
  budget: BufferBudget;
  now?: () => number;
  maxPageBytes?: number;
  pairSlack?: number;
  maxBacklogEvents?: number;
  maxBacklogBytes?: number;
  /** 入れた event を見る（C2: login の失敗の印）。例外は無視する。 */
  observe?: (session: string, e: ConversationEvent) => void;
};

export type ConversationHub = {
  readonly epoch: ConversationEpoch;
  /** normalize の出力を入れる。確定した event は buffer に入れて配り、入れた物を返す */
  push(session: string, output: NormalizedOutput | NormalizedOutput[]): ConversationEvent[];
  page(session: string, cursor: PageCursor, limit?: number): ConversationPage;
  /** 購読。解除の関数を返す */
  subscribe(session: string, after: number, epoch: ConversationEpoch, listener: HubListener): () => void;
  /** 今の進行中の block */
  partials(session: string): PartialEvent[];
  /** 購読者の数（test・debug 用） */
  subscribers(session: string): number;
  /**
   * 改名: index・partials・購読者を新しい名前へ移す（buffer は budget.rename で移す）。購読者には resync を 1 つ送る。
   * 新しい名前に前の状態が在れば捨てる。
   */
  rename(oldName: string, newName: string): void;
  /** 消す: index・partials を捨て、購読者に resync を送ってから外す（同じ名前で作り直した時に古い物が残らない）。 */
  remove(session: string): void;
};

const jsonBytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), "utf8");

/** 対になる相手（より古い側）を引く鍵。tool_result → tool_call、ask_resolved → ask、子 → 親の tool_call */
function partnerKeys(e: ConversationEvent): string[] {
  const keys: string[] = [];
  if (e.kind === "tool_result") keys.push(`tool:${e.toolUseId}`);
  if (e.kind === "ask_resolved") keys.push(`ask:${e.askId}`);
  if ("parentToolUseId" in e && typeof e.parentToolUseId === "string") keys.push(`tool:${e.parentToolUseId}`);
  return keys;
}

/** この event が対の古い側として持つ鍵 */
function ownKey(e: ConversationEvent): string | undefined {
  if (e.kind === "tool_call") return `tool:${e.toolUseId}`;
  if (e.kind === "ask") return `ask:${e.askId}`;
  return undefined;
}

type SessionState = {
  /** 対の古い側の鍵 → seq（buffer から捨てられた物は seq < oldestSeq で見分ける） */
  index: Map<string, number>;
  partials: Map<string, PartialEvent>;
  listeners: Set<HubListener>;
};

export function createConversationHub(opts: ConversationHubOptions): ConversationHub {
  const { budget } = opts;
  const now = opts.now ?? Date.now;
  const maxPageBytes = opts.maxPageBytes ?? PAGE_MAX_BYTES;
  const pairSlack = opts.pairSlack ?? PAGE_PAIR_SLACK;
  const maxBacklogEvents = opts.maxBacklogEvents ?? SUBSCRIBE_MAX_BACKLOG_EVENTS;
  const maxBacklogBytes = opts.maxBacklogBytes ?? SUBSCRIBE_MAX_BACKLOG_BYTES;
  const sessions = new Map<string, SessionState>();

  const state = (session: string): SessionState => {
    let s = sessions.get(session);
    if (!s) {
      s = { index: new Map(), partials: new Map(), listeners: new Set() };
      sessions.set(session, s);
    }
    return s;
  };

  const deliver = (s: SessionState, item: HubDelivery) => {
    for (const l of [...s.listeners]) {
      try {
        l(item);
      } catch {
        // 1 つの購読者の失敗で他に配らなくならない様にする
      }
    }
  };

  /** 捨てられた鍵を掃除する（index が buffer より大きく育たない様に） */
  const prune = (s: SessionState, session: string) => {
    const log = budget.peek(session);
    const oldest = log?.oldestSeq() ?? Infinity;
    if (s.index.size <= 2 * (log?.size() ?? 0) + 64) return;
    for (const [k, seq] of s.index) if (seq < oldest) s.index.delete(k);
  };

  const resyncEvent = (session: string, headSeq: number, sessionId: string): ConversationEvent => ({
    kind: "resync",
    epoch: budget.epoch,
    seq: headSeq,
    at: now(),
    sessionId,
  });

  return {
    epoch: budget.epoch,

    push(session, output) {
      const s = state(session);
      const items = Array.isArray(output) ? output : [output];
      const appended: ConversationEvent[] = [];
      for (const item of items) {
        if (item.type === "partial") {
          const p = item.partial;
          const key = `${p.messageId}:${p.index}`;
          const cur = s.partials.get(key);
          if (cur) cur.textDelta += p.textDelta;
          else s.partials.set(key, { ...p });
          deliver(s, { ...p });
          continue;
        }
        const e = budget.append(session, item.event);
        if (e.kind === "assistant_block") s.partials.delete(`${e.messageId}:${e.index}`);
        if (e.kind === "turn_end" || e.kind === "divider") s.partials.clear();
        const k = ownKey(e);
        if (k !== undefined) s.index.set(k, e.seq);
        prune(s, session);
        appended.push(e);
        try { opts.observe?.(session, e); } catch { /* 観測の失敗で配りを止めない */ }
        deliver(s, e);
      }
      return appended;
    },

    page(session, cursor, limit = PAGE_DEFAULT_LIMIT) {
      const log = budget.peek(session);
      const s = sessions.get(session);
      const headSeq = log?.headSeq() ?? 0;
      const isLatest = "latest" in cursor;
      const partial = isLatest && s ? [...s.partials.values()].map((p) => ({ ...p })) : [];
      const n = Math.max(0, Math.floor(limit));
      if (!log) {
        return { events: [], oldestSeq: null, headSeq, epoch: budget.epoch, hasOlder: false, truncatedBefore: false, partial };
      }
      const end = isLatest ? headSeq + 1 : cursor.before;
      // 対の分まで取れる窓（limit + slack）を 1 回で取り、その中で頁の始まりを決める
      const window = log.before(end, n + pairSlack);
      let startIdx = Math.max(0, window.length - n);
      if (n > 0 && s) {
        const bufOldest = log.oldestSeq() ?? Infinity;
        let scanned = window.length; // window[startIdx..scanned) の相手を見た所まで（新しい側から）
        let cut = false;
        while (scanned > startIdx) {
          let need = startIdx;
          for (let i = startIdx; i < scanned; i++) {
            for (const k of partnerKeys(window[i]!)) {
              const ps = s.index.get(k);
              if (ps === undefined || ps < bufOldest || ps >= window[startIdx]!.seq) continue;
              const idx = window.findIndex((w) => w.seq === ps);
              if (idx < 0) cut = true; // 窓より古い = limit + slack を越える
              else if (idx < need) need = idx;
            }
          }
          scanned = startIdx;
          if (cut) {
            startIdx = 0;
            break;
          }
          startIdx = need;
        }
      }
      let events = window.slice(startIdx);
      // 1 MiB の切り詰め（古い方から落とす。最新の 1 件は残す）
      let bytes = 0;
      for (const e of events) bytes += jsonBytes(e) + 1;
      while (events.length > 1 && bytes > maxPageBytes) {
        bytes -= jsonBytes(events[0]!) + 1;
        events = events.slice(1);
      }
      const bufOldest = log.oldestSeq();
      const oldestSeq = events.length > 0 ? events[0]!.seq : null;
      const reach = oldestSeq ?? end; // この頁が届いた所（空なら問い合わせの境）
      const hasOlder = bufOldest !== null && bufOldest < reach;
      const truncatedBefore = !hasOlder && log.droppedBefore() !== null;
      return { events, oldestSeq, headSeq, epoch: budget.epoch, hasOlder, truncatedBefore, partial };
    },

    subscribe(session, after, epoch, listener) {
      const s = state(session);
      const log = budget.peek(session);
      const headSeq = log?.headSeq() ?? 0;
      const sessionId = log?.latest(1)[0]?.sessionId ?? session;
      let backlog: ConversationEvent[] | undefined;
      if (epoch === budget.epoch && after <= headSeq && after >= 0) {
        if (after === headSeq) backlog = [];
        else if (log && headSeq - after <= maxBacklogEvents) {
          const oldest = log.oldestSeq();
          // after + 1 が buffer に残っている（捨てられていない）時だけ差分を流せる
          if (oldest !== null && oldest <= after + 1) {
            const diff = log.after(after);
            let b = 0;
            for (const e of diff) b += jsonBytes(e);
            if (b <= maxBacklogBytes) backlog = diff;
          }
        }
      }
      if (backlog === undefined) listener(resyncEvent(session, headSeq, sessionId));
      else for (const e of backlog) listener(e);
      // 差分を流してから live に移る（同期なので間に event は入らない）
      s.listeners.add(listener);
      return () => {
        s.listeners.delete(listener);
      };
    },

    partials(session) {
      const s = sessions.get(session);
      return s ? [...s.partials.values()].map((p) => ({ ...p })) : [];
    },

    subscribers: (session) => sessions.get(session)?.listeners.size ?? 0,

    rename(oldName, newName) {
      if (oldName === newName) return;
      const s = sessions.get(oldName);
      sessions.delete(newName);
      if (!s) return;
      sessions.delete(oldName);
      sessions.set(newName, s);
      const log = budget.peek(newName);
      deliver(s, resyncEvent(newName, log?.headSeq() ?? 0, log?.latest(1)[0]?.sessionId ?? newName));
    },

    remove(session) {
      const s = sessions.get(session);
      if (!s) return;
      sessions.delete(session);
      s.index.clear();
      s.partials.clear();
      const log = budget.peek(session);
      deliver(s, resyncEvent(session, log?.headSeq() ?? 0, log?.latest(1)[0]?.sessionId ?? session));
      s.listeners.clear();
    },
  };
}
