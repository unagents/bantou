/**
 * JAI の橋の event → 会話の event（契約は jai-agent-sdk の docs/contract-ipc.md 5 章）。口は codex-normalize.ts と同じ（push が NormalizedOutput[] を返す）。
 *   run.started        → status running
 *   turn.started       → 貯めた文を assistant_block にし、次の messageId へ
 *   text.delta         → partial（文は貯める。橋は確定した文を run の最後にしか返さないので、境目で center が assistant_block にする）
 *   approval.required  → 出さない（道具の名前だけ覚える。入力は permission.request に載るので、supervisor が toolCall を呼ぶ）
 *   tool.started       → tool_call（まだ出していない時だけ。この event に入力は無いので空）
 *   tool.finished      → tool_result（ok / error = isError、denied = outcome denied、unknown = outcome interrupted。橋は結果の本文を返さない）
 *   subrun.started     → 親の tool_call（名前は Agent、toolUseId は subrunId、input は { description: role }）
 *   subrun.finished    → 貯めたサブエージェントの文を assistant_block + 親の tool_result
 *   run.completed      → 貯めた文を assistant_block + turn_end success（delta が 1 つも無かった時は text を assistant_block にする）
 *   run.cancelled      → 閉じていない道具と subrun を閉じる + turn_end interrupted
 *   run.failed         → 閉じていない道具と subrun を閉じる + notice（資格情報の文なら auth_required、他は jai_error。SDK の文は出さず決まった文）+ turn_end error
 *   run.limitReached   → 閉じていない道具と subrun を閉じる + notice jai_limit + turn_end error
 *   他（query.*・input.delivered・tool.requested・checkpoint.saved）→ 出さない
 * subrunId の在る turn.started・text.delta・道具はサブエージェントの物。サブエージェントは並んで動くので、文は subrunId ごとに貯め、
 * assistant_block・tool_call・tool_result に parentToolUseId（= 親の toolUseId）を付ける。
 * サブエージェントの進行中の文は partial に出さない（partial に親を表す項目が無く、出すと main の本文に見える）。確定した assistant_block だけを出す。
 * 思考（think タグで囲まれた部分。SDK に思考用の event は無く、text.delta と run.completed の text に混ざって届く。分けるのは think-split.ts）:
 *   本文にも partial の文にも出さない。思考の始まりで partial（thinking: true、文は空）を出し、画面は「考え中」を点滅させる（main だけ）。
 *   思考の終わり・文の区切りで assistant_block（block は thinking）にする。同じ messageId:index なので hub が partial を消す。
 *   思考の直後の本文の頭の空白と、思考の直前の空白だけの文は捨てる（空の本文の行を作らない）。空白だけの間は partial を出さない。
 */
import type { ConversationEventBody } from "../../runtime/events.ts";
import { truncateLarge, type NormalizedOutput, type PartialEvent, type UnsequencedEvent } from "../../runtime/normalize.ts";
import type { JaiEvent } from "./sdk-types.js";
import { createThinkSplitter, type ThinkPiece, type ThinkSplitter } from "./think-split.js";

const NOTICE_TEXT_MAX = 512;
/** 資格情報が原因の失敗の印（jai-tui の is_credential_error と同じ文）。 */
const AUTH_MARKS = ["Invalid API key", "User not found", "requires userId"];
/** subrun の親の道具の名前（画面が subagent の束として描く名前）。 */
const SUBAGENT_TOOL = "Agent";

export type JaiNormalizerOptions = { now?: () => number; sessionId: string; /** 起こし直しの回数（id を前の子の物と別にする）。既定 0。 */ epoch?: number };

export type JaiNormalizer = {
  push(e: JaiEvent): NormalizedOutput[];
  /** 許可を問う道具（permission.request）。入力つきの tool_call を出す。 */
  toolCall(callId: string, name: string, input: unknown): NormalizedOutput[];
  /** 今の進行中の文（main だけ）。 */
  partials(): PartialEvent[];
  /** 貯めた文を確定し、結果の来ていない道具と subrun を閉じる（橋の終了・中断）。 */
  closeOpen(interrupted: boolean): NormalizedOutput[];
  /** 橋を起こし直した（橋の id は 1 から振り直されるので、以降の id を別物にする）。 */
  nextEpoch(): void;
};

/** 貯めている文の 1 本（main か、subrun の 1 件）。 */
type Stream = {
  messageId: string | null;
  index: number;
  partial: string;
  split: ThinkSplitter;
  /** 貯めている思考の文。 */
  think: string;
  /** 思考の途中。 */
  inThink: boolean;
  /** 思考の直後（本文の頭の空白を捨てる）。 */
  afterThink: boolean;
};
const newStream = (): Stream => ({ messageId: null, index: 0, partial: "", split: createThinkSplitter(), think: "", inThink: false, afterThink: false });

export function createJaiNormalizer(options: JaiNormalizerOptions): JaiNormalizer {
  const now = options.now ?? Date.now;
  const sessionId = options.sessionId;
  let epoch = options.epoch ?? 0;
  let seq = 0;
  const main = newStream();
  /** subrunId → サブエージェントの文。 */
  const streams = new Map<string, Stream>();
  /** 始まって、まだ終わっていない subrun。 */
  const subruns = new Set<string>();
  /** callId → その道具を呼んだ subrun。 */
  const subOf = new Map<string, string>();
  /** この run で main の文を 1 つでも確定したか。 */
  let ranText = false;
  const open = new Set<string>();
  const names = new Map<string, string>();

  const ev = (body: ConversationEventBody): NormalizedOutput => ({ type: "event", event: { ...body, at: now(), sessionId } as UnsequencedEvent });
  const notice = (level: "info" | "warn" | "error", code: string, text: string): NormalizedOutput => ev({ kind: "notice", level, code, text: text.slice(0, NOTICE_TEXT_MAX) });
  /** turn の外で来た文にも id を付ける。 */
  const mid = (s: Stream): string => (s.messageId ??= `jai-${epoch}-x${++seq}`);
  const tid = (callId: string): string => (epoch === 0 ? callId : `${callId}~${epoch}`);
  const parent = (sub: string | undefined) => (sub === undefined ? {} : { parentToolUseId: tid(sub) });

  function streamOf(sub: string | undefined): Stream {
    if (sub === undefined) return main;
    let s = streams.get(sub);
    if (!s) {
      s = newStream();
      streams.set(sub, s);
    }
    return s;
  }

  function own(callId: string, sub: string | undefined) {
    if (sub !== undefined) subOf.set(callId, sub);
  }

  const live = (s: Stream, textDelta: string, thinking = false): NormalizedOutput => ({ type: "partial", partial: { kind: "partial", sessionId, messageId: mid(s), index: s.index, textDelta, ...(thinking ? { thinking: true } : {}) } });

  /** 進行中の思考を閉じ、thinking の block にする（文が空でも出す。hub が「考え中」の partial を消す）。 */
  function closeThink(sub: string | undefined, s: Stream): NormalizedOutput[] {
    if (!s.inThink) return [];
    const out = ev({ kind: "assistant_block", messageId: mid(s), index: s.index, block: "thinking", text: s.think.trim(), ...parent(sub) });
    s.index++;
    s.think = "";
    s.inThink = false;
    s.afterThink = true;
    if (sub === undefined) ranText = true;
    return [out];
  }

  /** 分けた文を貯め、進行中の文（main だけ）と、思考の区切りの block を出す。 */
  function take(sub: string | undefined, s: Stream, pieces: ThinkPiece[]): NormalizedOutput[] {
    const out: NormalizedOutput[] = [];
    for (const p of pieces) {
      if (p.kind === "open") {
        if (s.partial.trim() === "") s.partial = "";
        out.push(...closeText(sub));
        s.inThink = true;
        if (sub === undefined) out.push(live(s, "", true));
      } else if (p.kind === "close") out.push(...closeThink(sub, s));
      else if (p.kind === "thinking") s.think += p.text;
      else {
        const text = s.afterThink && s.partial === "" ? p.text.trimStart() : p.text;
        if (text === "") continue;
        s.afterThink = false;
        const before = s.partial;
        s.partial += text;
        // 空白だけの間は出さず、字が来た時にまとめて出す
        if (sub === undefined && s.partial.trim() !== "") out.push(live(s, before.trim() === "" ? s.partial : text));
      }
    }
    return out;
  }

  /** 文の区切り。持っていた末尾を出し、閉じていない思考と貯めた本文を block にする。 */
  function flush(sub?: string): NormalizedOutput[] {
    const s = streamOf(sub);
    const out = take(sub, s, s.split.end());
    out.push(...closeThink(sub, s), ...closeText(sub));
    s.afterThink = false;
    return out;
  }

  function closeText(sub: string | undefined): NormalizedOutput[] {
    const s = streamOf(sub);
    if (s.partial === "") return [];
    const out = ev({ kind: "assistant_block", messageId: mid(s), index: s.index, block: "text", text: s.partial, ...parent(sub) });
    s.index++;
    s.partial = "";
    if (sub === undefined) ranText = true;
    return [out];
  }

  function call(callId: string, name: string, input: unknown): NormalizedOutput[] {
    if (open.has(callId)) return [];
    open.add(callId);
    const sub = subOf.get(callId);
    const t = truncateLarge(input ?? {});
    return [...flush(sub), ev({ kind: "tool_call", toolUseId: tid(callId), name, input: t.value, ...parent(sub), ...(t.truncated ? { truncated: true, originalBytes: t.originalBytes } : {}) })];
  }

  function closeOpen(interrupted: boolean): NormalizedOutput[] {
    const out = [
      ...flush(),
      ...[...streams.keys()].flatMap((sub) => flush(sub)),
      ...[...open].map((id) => ev({ kind: "tool_result", toolUseId: tid(id), content: "", isError: true, ...(interrupted ? { outcome: "interrupted" as const } : {}), ...parent(subOf.get(id)) })),
      // 子を閉じてから、親（subrun）を閉じる
      ...[...subruns].map((sub) => ev({ kind: "tool_result", toolUseId: tid(sub), content: "", isError: true, ...(interrupted ? { outcome: "interrupted" as const } : {}) })),
    ];
    open.clear();
    names.clear();
    streams.clear();
    subruns.clear();
    subOf.clear();
    return out;
  }

  function endRun() {
    main.messageId = null;
    main.index = 0;
    main.partial = "";
    main.split = createThinkSplitter();
    main.think = "";
    main.inThink = false;
    main.afterThink = false;
    streams.clear();
    ranText = false;
  }

  return {
    push(e) {
      switch (e.type) {
        case "query.ready":
        case "input.delivered":
        case "checkpoint.saved":
          return [];
        case "run.started":
          endRun();
          return [ev({ kind: "status", state: "running" })];
        case "subrun.started": {
          if (subruns.has(e.subrunId)) return [];
          subruns.add(e.subrunId);
          return [...flush(), ev({ kind: "tool_call", toolUseId: tid(e.subrunId), name: SUBAGENT_TOOL, input: { description: e.role } })];
        }
        case "subrun.finished": {
          // 中断で既に閉じた subrun の終わりは出さない
          if (!subruns.delete(e.subrunId)) return [];
          const out = flush(e.subrunId);
          streams.delete(e.subrunId);
          return [...out, ev({ kind: "tool_result", toolUseId: tid(e.subrunId), content: "", isError: false })];
        }
        case "turn.started": {
          const out = flush(e.subrunId);
          const s = streamOf(e.subrunId);
          s.messageId = `jai-${epoch}-${e.runId}-${e.turnId}`;
          s.index = 0;
          return out;
        }
        case "text.delta": {
          if (e.text === "") return [];
          const s = streamOf(e.subrunId);
          return take(e.subrunId, s, s.split.push(e.text));
        }
        case "tool.requested":
        case "approval.required":
          names.set(e.toolUseID, e.toolName);
          own(e.toolUseID, e.subrunId);
          return [];
        case "tool.started":
          own(e.toolUseID, e.subrunId);
          return call(e.toolUseID, e.toolName, {});
        case "tool.finished": {
          own(e.toolUseID, e.subrunId);
          // 許可の問いが来る前に拒まれた道具にも、対の tool_call を出す
          const pre = open.has(e.toolUseID) ? [] : call(e.toolUseID, names.get(e.toolUseID) ?? "unknown", {});
          const sub = subOf.get(e.toolUseID);
          open.delete(e.toolUseID);
          names.delete(e.toolUseID);
          subOf.delete(e.toolUseID);
          const outcome = e.outcome === "denied" ? { outcome: "denied" as const } : e.outcome === "unknown" ? { outcome: "interrupted" as const } : {};
          return [...pre, ev({ kind: "tool_result", toolUseId: tid(e.toolUseID), content: "", isError: e.outcome !== "ok", ...outcome, ...parent(sub) })];
        }
        case "run.completed": {
          const out = flush();
          // delta が無かった時の text にも思考が混ざるので、同じ道で分ける（確定だけ出す）
          if (!ranText && e.text !== "") out.push(...[...take(undefined, main, main.split.push(e.text)), ...flush()].filter((o) => o.type === "event"));
          out.push(...closeOpen(false));
          endRun();
          return [...out, ev({ kind: "turn_end", result: "success" })];
        }
        case "run.cancelled": {
          const out = closeOpen(true);
          endRun();
          return [...out, ev({ kind: "turn_end", result: "interrupted" })];
        }
        case "run.failed": {
          const out = closeOpen(false);
          endRun();
          const text = e.errors.join("\n");
          const auth = AUTH_MARKS.some((m) => text.includes(m));
          return [...out, notice("error", auth ? "auth_required" : "jai_error", auth ? "JAI の認証に失敗しました。JAI_PROJECT_API_KEY か、jai-tui の project.json の Project の鍵を確かめてください" : "JAI の応答がエラーで終わりました"), ev({ kind: "turn_end", result: "error", ...(auth ? { reason: "auth" } : {}) })];
        }
        case "run.limitReached": {
          const out = closeOpen(false);
          endRun();
          return [...out, notice("warn", "jai_limit", "JAI が上限で止まりました"), ev({ kind: "turn_end", result: "error", reason: "limit" })];
        }
      }
    },
    toolCall: call,
    partials() {
      if (!main.messageId) return [];
      if (main.inThink) return [{ kind: "partial", sessionId, messageId: main.messageId, index: main.index, textDelta: "", thinking: true }];
      return main.partial.trim() ? [{ kind: "partial", sessionId, messageId: main.messageId, index: main.index, textDelta: main.partial }] : [];
    },
    closeOpen,
    nextEpoch() {
      epoch++;
      endRun();
    },
  };
}
