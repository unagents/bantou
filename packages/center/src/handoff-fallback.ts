/**
 * center が作る代替の引継ぎ（docs/design/named-agents.md「引継ぎを agent が書けない時」）。
 * agent が session_resession を呼べない時（jai・上限到達・認証切れ・応答無し）と、引継ぎ無しで起こす・種類を替える時に、
 * center が持つ会話の履歴（無ければ名前・作業 dir・agent・状態）から本文を組む。置き場・形は agent が書いた引継ぎと同じ（resession.ts が保存する）。
 * 本文の先頭に、agent が書いた物でない事を明記する。投げない・本文は決まった上限に収める。
 */
import type { ConversationEvent } from "./conversation/types.js";

/** 本文の先頭の 1 行（代替だと分かる印）。 */
export const FALLBACK_HANDOFF_MARK = "【center が作った代替の引継ぎ】この引継ぎは agent が書いたものではなく、center が会話の履歴から作った代替。仕掛かり・決定・未決は含まれないので、続ける前に内容を確かめる。";

/** 起こした時の最初の発言に足す 1 文（代替の時だけ）。 */
export const FALLBACK_WAKE_NOTE = "この引継ぎは agent が書いたものではなく、center が履歴から作った代替（会話の文章そのものは引き継がれていない）。内容を確かめてから再開する。";

/** 履歴に出す最大の件数（発言・応答の単位）と、1 件の最大の長さ。 */
export const FALLBACK_MAX_ITEMS = 12;
export const FALLBACK_ITEM_CHARS = 600;
/** 本文全体の上限（外部記憶の上限より十分小さく）。 */
export const FALLBACK_BODY_MAX = 12000;

export interface FallbackInput {
  session: string;
  /** 作業 dir。 */
  path: string;
  /** agent の種類と、名前つき agent の名前（分かれば）。 */
  agent: string;
  agentName?: string;
  /** center が見た session の状態（state / activity）。 */
  state?: string;
  activity?: string;
  /** 代替にした理由（短い日本語）。 */
  reason: string;
  /** 会話の履歴（hub の頁。古い → 新しい）。無ければ空。 */
  events?: readonly ConversationEvent[];
  now?: number;
}

const clip = (s: string, n: number): string => {
  const t = s.replace(/\s+\n/g, "\n").trim();
  if (t.length <= n) return t;
  let cut = n;
  const c = t.charCodeAt(cut - 1);
  if (c >= 0xd800 && c <= 0xdbff) cut -= 1;
  return `${t.slice(0, cut)}…（以下略）`;
};

type Item = { role: "利用者" | "agent" | "通知" | "道具"; text: string };

/** 履歴を、利用者の発言・agent の応答（同じ message の text block をまとめる）・通知・道具の呼びの並びにする。 */
function itemsOf(events: readonly ConversationEvent[]): { items: Item[]; lastTurn: string | undefined } {
  const items: Item[] = [];
  let lastTurn: string | undefined;
  const byMsg = new Map<string, Item>();
  for (const ev of events) {
    switch (ev.kind) {
      case "user_message": {
        const text = ev.text.trim() === "" ? "（画像）" : ev.text;
        items.push({ role: "利用者", text });
        break;
      }
      case "assistant_block": {
        if (ev.block !== "text" || ev.parentToolUseId) break;
        const prev = byMsg.get(ev.messageId);
        if (prev) prev.text += ev.text;
        else {
          const it: Item = { role: "agent", text: ev.text };
          byMsg.set(ev.messageId, it);
          items.push(it);
        }
        break;
      }
      case "notice":
        if (ev.level !== "info") items.push({ role: "通知", text: `${ev.code}: ${ev.text}` });
        break;
      case "tool_call":
        if (!ev.parentToolUseId) items.push({ role: "道具", text: ev.name });
        break;
      case "turn_end":
        lastTurn = ev.result + (ev.reason ? `（${ev.reason}）` : "");
        break;
      default:
        break;
    }
  }
  return { items, lastTurn };
}

export function buildFallbackHandoff(i: FallbackInput): string {
  const at = new Date(i.now ?? Date.now()).toISOString();
  const lines: string[] = [FALLBACK_HANDOFF_MARK, ""];
  lines.push("## 状況");
  lines.push(`- session: ${i.session}`);
  lines.push(`- 作業 dir: ${i.path}`);
  lines.push(`- 前の agent: ${i.agentName ? `${i.agentName}（${i.agent}）` : i.agent}`);
  lines.push(`- 作った時刻: ${at}`);
  lines.push(`- 作った理由: ${i.reason}`);
  if (i.state !== undefined) lines.push(`- 止める時の状態: state=${i.state}${i.activity ? ` activity=${i.activity}` : ""}`);
  const { items, lastTurn } = itemsOf(i.events ?? []);
  if (lastTurn) lines.push(`- 最後の turn の結果: ${lastTurn}`);
  // 道具の呼びは連続を 1 件にまとめ、末尾の分だけ出す。通知は上限・認証切れが分かるよう残す
  const merged: Item[] = [];
  for (const it of items) {
    const last = merged[merged.length - 1];
    if (it.role === "道具" && last?.role === "道具") last.text = last.text.includes(it.text) ? last.text : `${last.text}, ${it.text}`;
    else merged.push({ ...it });
  }
  const tail = merged.slice(-FALLBACK_MAX_ITEMS);
  lines.push("");
  if (tail.length === 0) {
    lines.push("## 直近のやり取り");
    lines.push("（center に会話の履歴が残っていなかった。作業 dir の状態（git log・git status など）と session の名前から続きを確かめる）");
  } else {
    lines.push(`## 直近のやり取り（古い → 新しい。末尾 ${tail.length} 件。各 ${FALLBACK_ITEM_CHARS} 文字まで）`);
    for (const it of tail) lines.push(`- [${it.role}] ${clip(it.text, FALLBACK_ITEM_CHARS).replace(/\n/g, "\n  ")}`);
  }
  lines.push("");
  lines.push("## 再開する時");
  lines.push("- 上の履歴と作業 dir の実際の状態（差分・test・直近の commit）を突き合わせ、何が済んで何が残っているかを確かめてから続ける。");
  lines.push("- 分からない事は利用者に 1 つずつ聞く。推測で進めない。");
  let body = lines.join("\n");
  if (body.length > FALLBACK_BODY_MAX) body = `${body.slice(0, FALLBACK_BODY_MAX - 20)}\n…（以下略）`;
  return body;
}
