// 会話の表示の画面の側の store の芯（設計 3.4.3・3.4.4・6、計画 UI1）。Vue・Nuxt を import しない（test で単独に動かす）。
// 包み（Vue の反応・本物の api）は useConversationStore.ts。

import type { ConversationApi } from "../api/conversation";
import type { AnswerAskResult, AskReply, ClientRef, ConversationEvent, ConversationLiveItem, ConversationPage, PartialEvent } from "../types/conversation";

/** pendingAsks から作った ask（seq は 0。event の ask が来たらそちらを描く）。 */
export type PendingAskEvent = Extract<ConversationEvent, { kind: "ask" }>;
/** 自分の答えが already_resolved だった時の、先に答えた方。 */
export interface AskConflict {
  by: ClientRef;
  decision: "allow" | "deny" | "answered" | "cancelled";
}

/** memory の上限（全 session の合計。設計 3.4.3）。 */
export const CONVERSATION_MAX_EVENTS = 3000;
export const CONVERSATION_MAX_BYTES = 4 * 1024 * 1024;

/** 進行中の block（messageId:index ごとに文を足した物）。 */
export interface PartialText {
  messageId: string;
  index: number;
  text: string;
  /** 思考の途中（文は空。「考え中」を出す）。 */
  thinking?: boolean;
}

/** 1 session の手元の分。 */
export interface ConversationSessionState {
  session: string;
  /** 古い → 新しい（seq の昇順、重なり無し） */
  events: ConversationEvent[];
  /** 取った範囲の一番古い seq（空なら null） */
  oldestSeq: number | null;
  /** 取った範囲の一番新しい seq（つなぎ直しの after） */
  headSeq: number;
  epoch: string | null;
  hasOlder: boolean;
  truncatedBefore: boolean;
  /** key = `${messageId}:${index}` */
  partials: Map<string, PartialText>;
  /** 手元の大きさの見積もり（events の JSON の UTF-8 の byte） */
  bytes: number;
  /** 最後に表示した時の番号（捨てる順に使う） */
  lastUsed: number;
  /** 開いた時に pendingAsks で引いた待ちの問い（event の ask と重なる物は rowsOf で除く） */
  pendingAsks: PendingAskEvent[];
  /** askId → 先に答えた方（自分の答えが already_resolved だった時） */
  askConflicts: Map<string, AskConflict>;
}

export interface ConversationStoreOptions {
  maxEvents?: number;
  maxBytes?: number;
  /** 初めの頁・上に足す頁の件数（既定は center の 40） */
  pageLimit?: number;
}

const encoder = new TextEncoder();
const sizeOf = (e: ConversationEvent) => encoder.encode(JSON.stringify(e)).length;
const partialKey = (messageId: string, index: number) => `${messageId}:${index}`;

export function createConversationStore(api: ConversationApi, opts: ConversationStoreOptions = {}) {
  const maxEvents = opts.maxEvents ?? CONVERSATION_MAX_EVENTS;
  const maxBytes = opts.maxBytes ?? CONVERSATION_MAX_BYTES;
  const sessions = new Map<string, ConversationSessionState>();
  /** 表示している session と、その購読を止める関数 */
  const shown = new Map<string, () => void>();
  /** 最後に見た center の epoch（頁・resync から） */
  let centerEpoch: string | null = null;
  let clock = 0;
  const listeners = new Set<(session: string) => void>();
  const changed = (session: string) => listeners.forEach((f) => f(session));

  function fresh(session: string): ConversationSessionState {
    return { session, events: [], oldestSeq: null, headSeq: 0, epoch: null, hasOlder: false, truncatedBefore: false, partials: new Map(), bytes: 0, lastUsed: ++clock, pendingAsks: [], askConflicts: new Map() };
  }

  function addPartial(s: ConversationSessionState, p: PartialEvent) {
    const key = partialKey(p.messageId, p.index);
    const cur = s.partials.get(key);
    if (cur) {
      cur.text += p.textDelta;
      if (p.thinking) cur.thinking = true;
    } else s.partials.set(key, { messageId: p.messageId, index: p.index, text: p.textDelta, ...(p.thinking ? { thinking: true } : {}) });
  }

  function applyLatestPage(session: string, page: ConversationPage): ConversationSessionState {
    const s = fresh(session);
    s.events = [...page.events];
    s.bytes = s.events.reduce((n, e) => n + sizeOf(e), 0);
    s.oldestSeq = page.oldestSeq ?? s.events[0]?.seq ?? null;
    s.headSeq = page.headSeq;
    s.epoch = page.epoch;
    s.hasOlder = page.hasOlder;
    s.truncatedBefore = page.truncatedBefore;
    for (const p of page.partial) addPartial(s, p);
    centerEpoch = page.epoch;
    sessions.set(session, s);
    return s;
  }

  /** 手元を捨てて latest の頁から取り直す。 */
  async function loadLatest(session: string): Promise<ConversationSessionState> {
    sessions.delete(session);
    const page = await api.page(session, null, opts.pageLimit);
    const s = applyLatestPage(session, page);
    enforceLimits();
    changed(session);
    return s;
  }

  function startLive(session: string) {
    shown.get(session)?.();
    const stop = api.subscribe(session, () => {
      const s = sessions.get(session);
      return { after: s?.headSeq ?? 0, epoch: s?.epoch ?? null };
    }, { onItem: (item) => onItem(session, item) });
    shown.set(session, stop);
  }

  /** open / close ごとに進める世代。頁の取得の間に close（や次の open）が走ったら、古い open は購読を始めない。 */
  const openGen = new Map<string, number>();
  const bumpGen = (session: string) => {
    const g = (openGen.get(session) ?? 0) + 1;
    openGen.set(session, g);
    return g;
  };

  const resyncing = new Map<string, Promise<void>>();
  /** 取り直しの途中でもう一度 resync が来た session（今の取り直しが終わったら、もう一度だけ取り直す） */
  const resyncAgain = new Map<string, string | null>();
  function resync(session: string, epoch: string | null): Promise<void> {
    const running = resyncing.get(session);
    if (running) {
      resyncAgain.set(session, epoch);
      return running;
    }
    if (epoch) centerEpoch = epoch;
    let job!: Promise<void>;
    job = (async () => {
      const wasShown = shown.has(session);
      const gen = bumpGen(session);
      shown.get(session)?.();
      shown.delete(session);
      sessions.delete(session);
      changed(session);
      let asks: Promise<void> | null = null;
      try {
        await loadLatest(session);
        // 取得の間に close / open / reset が走ったら、購読を始めない
        if (wasShown && openGen.get(session) === gen && sessions.has(session)) {
          startLive(session);
          // 頁を取り終えた。印を外し、待つ間に届く event を捨てない（購読の after は頁の最後の番号）
          if (resyncing.get(session) === job) resyncing.delete(session);
          asks = loadPendingAsks(session);
        }
      } finally {
        if (resyncing.get(session) === job) resyncing.delete(session);
      }
      if (resyncAgain.has(session)) {
        const e = resyncAgain.get(session) ?? null;
        resyncAgain.delete(session);
        void resync(session, e);
        return;
      }
      await asks;
    })();
    resyncing.set(session, job);
    return job;
  }

  function onItem(session: string, item: ConversationLiveItem) {
    if (item.kind === "resync") {
      void resync(session, item.epoch);
      return;
    }
    const s = sessions.get(session);
    if (!s) return;
    if (item.kind === "partial") {
      addPartial(s, item);
      changed(session);
      return;
    }
    // 既に持つ seq（つなぎ直しの重なり）は捨てる
    if (item.seq <= s.headSeq) return;
    s.events.push(item);
    s.bytes += sizeOf(item);
    s.headSeq = item.seq;
    if (s.oldestSeq === null) s.oldestSeq = item.seq;
    if (item.kind === "assistant_block") s.partials.delete(partialKey(item.messageId, item.index));
    else if (item.kind === "turn_end") s.partials.clear();
    enforceLimits();
    changed(session);
  }

  /** 待ちの問いを引いて手元に合わせる（失敗しても表示は続ける）。 */
  async function loadPendingAsks(session: string) {
    const s = sessions.get(session);
    if (!s) return;
    let list;
    try {
      list = await api.pendingAsks(session);
    } catch {
      return;
    }
    if (sessions.get(session) !== s) return;
    s.pendingAsks = list.map((p) => ({ ...p, kind: "ask" as const, seq: 0, at: p.at ?? 0, sessionId: session }));
    changed(session);
  }

  /** 上限を超えたら、表示していない session を古く使った順に丸ごと捨てる。表示中だけで超える時は、表示中の古い event から捨てる。 */
  function enforceLimits() {
    const total = () => {
      let n = 0;
      let b = 0;
      for (const s of sessions.values()) {
        n += s.events.length;
        b += s.bytes;
      }
      return { n, b };
    };
    const over = () => {
      const t = total();
      return t.n > maxEvents || t.b > maxBytes;
    };
    if (!over()) return;
    const hidden = [...sessions.values()].filter((s) => !shown.has(s.session)).sort((a, b) => a.lastUsed - b.lastUsed);
    for (const s of hidden) {
      if (!over()) return;
      sessions.delete(s.session);
      changed(s.session);
    }
    const visible = [...sessions.values()].sort((a, b) => a.lastUsed - b.lastUsed);
    for (const s of visible) {
      while (over() && s.events.length > 1) {
        const e = s.events.shift()!;
        s.bytes -= sizeOf(e);
        s.oldestSeq = s.events[0]?.seq ?? null;
        s.hasOlder = true;
      }
    }
  }

  return {
    /** 表示を始める。覚えている分が在り epoch が今の center と同じなら、頁を問い合わせず差分（after = headSeq）だけ受ける。 */
    async open(session: string): Promise<void> {
      const gen = bumpGen(session);
      const held = sessions.get(session);
      if (held && held.epoch !== null && held.epoch === centerEpoch) {
        held.lastUsed = ++clock;
        startLive(session);
        changed(session);
        await loadPendingAsks(session);
        return;
      }
      const s = await loadLatest(session);
      s.lastUsed = ++clock;
      if (openGen.get(session) !== gen) return;
      startLive(session);
      await loadPendingAsks(session);
    },
    /** 表示をやめる（購読を止める。手元は上限まで覚えておく）。 */
    close(session: string) {
      bumpGen(session);
      shown.get(session)?.();
      shown.delete(session);
      enforceLimits();
    },
    /** 上に頁を足す（before = 手元の oldestSeq）。足せた件数を返す。 */
    async loadOlder(session: string): Promise<number> {
      const s = sessions.get(session);
      if (!s || !s.hasOlder || s.oldestSeq === null) return 0;
      const page = await api.page(session, s.oldestSeq, opts.pageLimit);
      if (sessions.get(session) !== s) return 0;
      if (page.epoch !== s.epoch) {
        await resync(session, page.epoch);
        return 0;
      }
      const older = page.events.filter((e) => e.seq < (s.oldestSeq ?? Infinity));
      s.events = [...older, ...s.events];
      s.bytes += older.reduce((n, e) => n + sizeOf(e), 0);
      s.oldestSeq = s.events[0]?.seq ?? null;
      s.hasOlder = page.hasOlder;
      s.truncatedBefore = page.truncatedBefore;
      enforceLimits();
      changed(session);
      return older.length;
    },
    /** 手元を捨てて latest から取り直す。 */
    resync: (session: string) => resync(session, null),
    get: (session: string): ConversationSessionState | undefined => sessions.get(session),
    isShown: (session: string) => shown.has(session),
    heldSessions: () => [...sessions.keys()],
    sendMessage: (session: string, text: string, attachmentIds?: string[]) => api.sendMessage(session, text, attachmentIds),
    interrupt: (session: string) => api.interrupt(session),
    /** 問いに答える。already_resolved なら先に答えた方を覚える（「先に <誰> が <何> と答えた」の表示）。 */
    async answerAsk(session: string, askId: string, reply: AskReply): Promise<AnswerAskResult> {
      const r = await api.answerAsk(session, askId, reply);
      const s = sessions.get(session);
      if (r.result === "already_resolved" && s && r.by && r.decision) {
        s.askConflicts.set(askId, { by: r.by, decision: r.decision });
        changed(session);
      }
      return r;
    },
    onChange(fn: (session: string) => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** 全部止めて捨てる（target の切り替え等）。 */
    reset() {
      for (const stop of shown.values()) stop();
      shown.clear();
      sessions.clear();
      centerEpoch = null;
    },
  };
}

export type ConversationStore = ReturnType<typeof createConversationStore>;
