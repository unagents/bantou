// 会話の表示の外枠（ConversationView.vue）の芯（設計 3.4.3・6、計画 UI2）。Vue・DOM を import しない（test で単独に動かす）。
// - rowsOf: store の event と進行中の partial を、描く行の並び（古い → 新しい）にする。
// - VirtualRows: 行の高さ（測った物 / 見積もり）から、描く範囲と上下の余白を出す。高さの変わる行は measure で直す。
// - ScrollFollow: 一番下に居る時だけ付いて行く。上を読んでいる時は、見ている行（anchor）の位置を保つ。

import type { ConversationEvent } from "../types/conversation";
import type { PartialText } from "./conversationStore";

export type ConversationRow =
  | { key: string; type: "event"; event: ConversationEvent }
  /** 進行中の block（まだ確定していない文）。 */
  | { key: string; type: "partial"; partial: PartialText };

/** 描く行の並び。確定した block と同じ messageId:index の partial は出さない（確定の方を描く）。 */
export function rowsOf(events: readonly ConversationEvent[], partials?: ReadonlyMap<string, PartialText>): ConversationRow[] {
  const rows: ConversationRow[] = events.map((event) => ({ key: `e${event.seq}`, type: "event", event }));
  if (partials && partials.size > 0) {
    const done = new Set<string>();
    for (const e of events) if (e.kind === "assistant_block") done.add(`${e.messageId}:${e.index}`);
    for (const [k, p] of partials) if (!done.has(k) && p.text) rows.push({ key: `p${k}`, type: "partial", partial: p });
  }
  return rows;
}

export interface VirtualRange {
  start: number;
  /** 含まない */
  end: number;
  padTop: number;
  padBottom: number;
  total: number;
}

/** 行の高さを持ち、見えている範囲を出す。行は key で覚える（上に古い行が足されても測った高さが残る）。 */
export class VirtualRows {
  private keys: string[] = [];
  private heights = new Map<string, number>();
  private offsets: number[] = [0];

  constructor(
    readonly estimate = 64,
    readonly overscan = 6,
  ) {}

  setKeys(keys: readonly string[]): void {
    this.keys = [...keys];
    this.rebuild();
  }

  get count(): number {
    return this.keys.length;
  }

  heightOf(i: number): number {
    return this.heights.get(this.keys[i] ?? "") ?? this.estimate;
  }

  /** 行 i の上端 */
  offsetOf(i: number): number {
    return this.offsets[Math.max(0, Math.min(i, this.keys.length))] ?? 0;
  }

  get total(): number {
    return this.offsets[this.keys.length] ?? 0;
  }

  indexOfKey(key: string): number {
    return this.keys.indexOf(key);
  }

  keyAt(i: number): string | undefined {
    return this.keys[i];
  }

  /** 測った高さを入れる。変わったら true。 */
  measure(key: string, height: number): boolean {
    if (this.heights.get(key) === height) return false;
    this.heights.set(key, height);
    this.rebuild();
    return true;
  }

  /** y を含む行の番号 */
  indexAt(y: number): number {
    let lo = 0;
    let hi = this.keys.length - 1;
    if (hi < 0) return 0;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((this.offsets[mid] ?? 0) <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  range(scrollTop: number, viewport: number): VirtualRange {
    const n = this.keys.length;
    const total = this.total;
    if (n === 0) return { start: 0, end: 0, padTop: 0, padBottom: 0, total };
    const first = this.indexAt(Math.max(0, scrollTop));
    const last = this.indexAt(Math.max(0, scrollTop + viewport - 1));
    const start = Math.max(0, first - this.overscan);
    const end = Math.min(n, last + 1 + this.overscan);
    return { start, end, padTop: this.offsetOf(start), padBottom: total - this.offsetOf(end), total };
  }

  /** 測った高さのうち、今の行に無い物を捨てる（古い event が捨てられた時）。 */
  prune(): void {
    const live = new Set(this.keys);
    for (const k of this.heights.keys()) if (!live.has(k)) this.heights.delete(k);
  }

  private rebuild(): void {
    const o = new Array<number>(this.keys.length + 1);
    o[0] = 0;
    for (let i = 0; i < this.keys.length; i++) o[i + 1] = (o[i] ?? 0) + this.heightOf(i);
    this.offsets = o;
  }
}

/** 見ている位置の印: 一番上に見えている行と、その行の上端から scrollTop までの差。 */
export interface ScrollAnchor {
  key: string;
  offset: number;
}

/** 一番下と見なす余裕（px） */
export const BOTTOM_SLACK = 24;

export function isAtBottom(scrollTop: number, viewport: number, total: number, slack = BOTTOM_SLACK): boolean {
  return total - (scrollTop + viewport) <= slack;
}

/**
 * 付いて行きと位置の保ち方。
 * - 行・高さが変わる前に capture() し、変わった後に resolve() で新しい scrollTop を得る。
 * - 一番下に居た → 新しい一番下（付いて行く）。上を読んでいた → anchor の行の上端 + 差（上に行が足されても、上の行の高さが変わっても動かない）。
 * - 上を読んでいる間に足された行は unseen に数える（「新しい発言 n 件」）。一番下に戻ると 0。
 */
export class ScrollFollow {
  atBottom = true;
  unseen = 0;
  private anchor: ScrollAnchor | null = null;
  private lastKey: string | undefined;

  constructor(private readonly rows: VirtualRows) {}

  /** 利用者が scroll した時 */
  onScroll(scrollTop: number, viewport: number): void {
    this.atBottom = isAtBottom(scrollTop, viewport, this.rows.total);
    if (this.atBottom) this.unseen = 0;
  }

  capture(scrollTop: number): void {
    if (this.rows.count === 0) {
      this.anchor = null;
      return;
    }
    const i = this.rows.indexAt(scrollTop);
    const key = this.rows.keyAt(i);
    this.anchor = key === undefined ? null : { key, offset: scrollTop - this.rows.offsetOf(i) };
    this.lastKey = this.rows.keyAt(this.rows.count - 1);
  }

  /** 行の並びが変わった後の scrollTop */
  resolve(viewport: number): number {
    const bottom = Math.max(0, this.rows.total - viewport);
    if (this.atBottom) {
      this.unseen = 0;
      return bottom;
    }
    // 上を読んでいる: 前の最後の行より後ろに足された行を数える
    if (this.lastKey !== undefined) {
      const at = this.rows.indexOfKey(this.lastKey);
      if (at >= 0) this.unseen += this.rows.count - 1 - at;
    }
    this.lastKey = this.rows.keyAt(this.rows.count - 1);
    if (!this.anchor) return 0;
    const i = this.rows.indexOfKey(this.anchor.key);
    if (i < 0) return 0;
    return Math.min(bottom, this.rows.offsetOf(i) + this.anchor.offset);
  }

  /** 「新しい発言 n 件」を押した時 */
  jumpToBottom(viewport: number): number {
    this.atBottom = true;
    this.unseen = 0;
    return Math.max(0, this.rows.total - viewport);
  }
}

/** 他の kind の仮の 1 行（UI3・UI4 で部品にする）。 */
export function oneLineOf(e: ConversationEvent): string {
  switch (e.kind) {
    case "tool_call":
      return `tool: ${e.name}`;
    case "tool_result":
      return `tool result${e.isError ? " (error)" : ""}`;
    case "ask":
      return `ask: ${e.type} ${e.toolName}`;
    case "ask_resolved":
      return `ask resolved: ${e.decision}`;
    case "task":
      return `task ${e.phase}${e.summary ? `: ${e.summary}` : ""}`;
    case "status":
      return `status: ${e.state}`;
    case "turn_end":
      return `turn end: ${e.result}`;
    case "context":
      return `context: ${Math.round(e.percentage)}%`;
    case "divider":
      return `— ${e.reason} —`;
    case "notice":
      return `${e.level}: ${e.text}`;
    case "resync":
      return "resync";
    default:
      return e.kind;
  }
}
