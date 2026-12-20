/**
 * claude の問い（can_use_tool）の受け口（計画の単位 B7。設計 3.1 の ask / ask_resolved、7.1 の守る物、1 節の実測 4・5・19）。
 *
 * - supervisor の `onCanUseTool` に `broker.onCanUseTool` を繋ぐ（または supervisor の `askBroker` に渡す）。
 *   問いを覚え（askId = request_id）、hub に `ask` を入れ、client の返事を待つ。claude は返事が無いと無期限に待つ（実測 4）。
 * - `answer(askId, reply, by)`: 最初の 1 つで確定する。control_response（allow / deny）を返し、hub に `ask_resolved`（誰が・何を）を入れる。
 *   2 つ目以降は `already_resolved`（先に確定した by・decision を付ける）。
 * - claude の取り消し（control_cancel_request → signal の abort）・process の終了・session の停止（channel.close → abort）は
 *   `cancelled` で確定する。返事は書かない（問いを出した plugin が abort 後の答えを捨てる）。
 * - 「今後も許可」は permission_suggestions を `updatedPermissions` にして返す（claude が cwd の .claude/settings.local.json を書く。実測 19）。
 * - AskUserQuestion は `updatedInput.answers`、ExitPlanMode の承認は allow（mode は default に戻る）、差し戻しは deny + message。
 * - 誰が答えてよいか（その session を操作できる client か）は呼び元（GraphQL の answerAsk）が確かめる。ここは確かめない。
 * 会話の本文（input・答え）は log に出さない。
 */
import { ASK_RUN_ENDED } from "@agent-hand/bantou-agent-bridge/runtime";
import type { ConversationHub } from "./conversation-hub.js";
import type { NormalizedOutput } from "./normalize.js";
import type { AskBody, AskResolvedBody, ClientRef, ConversationEventBody } from "./types.js";

/** 問い（can_use_tool の control_request の形）。signal は相手が問いを取り消した時に abort する */
export type IncomingControlRequest = { requestId: string; subtype: string; request: { subtype: string } & { [key: string]: unknown }; signal: AbortSignal };
/** 問いへの答え */
export type ControlReply = { ok: true; response?: unknown } | { ok: false; error: string };
export type IncomingControlHandler = (req: IncomingControlRequest) => ControlReply | Promise<ControlReply>;

/** client からの返事（answerAsk の中身）。 */
export type AskReply =
  /** 許可 / plan の承認。remember = 今後も許可（permission の時だけ）。updatedInput は入力の書き換え（無ければ元の input） */
  | { decision: "allow"; remember?: boolean; updatedInput?: Record<string, unknown> }
  /** 拒否 / plan の差し戻し（message = claude に返す理由） */
  | { decision: "deny"; message?: string }
  /** AskUserQuestion の答え（question の時だけ）。answers = 問いの文 → 選んだ label の配列（古い形の文字 1 つも受ける） */
  | { decision: "answer"; answers: Record<string, string | readonly string[]> };

/** 答えの値 → label の配列（文字 1 つは要素 1 つの配列） */
export const answerLabels = (v: string | readonly string[]): string[] => (typeof v === "string" ? [v] : [...v]);

/**
 * onCanUseTool の答え（behavior: allow）に添える「問い → label の配列」。symbol の key なので claude へ送る JSON には出ない
 * （claude は updatedInput.answers の ", " で繋いだ文字を読む。codex は配列のまま要る）。
 */
export const ASK_ANSWER_LISTS: unique symbol = Symbol("bantou.askAnswerLists");

export type AnswerResult =
  | { ok: true; decision: AskResolvedBody["decision"] }
  | { ok: false; reason: "already_resolved"; by: ClientRef; decision: AskResolvedBody["decision"] }
  | { ok: false; reason: "unknown" }
  | { ok: false; reason: "invalid"; message: string };

/** 待っている問い（新しく開いた client に出す用）。 */
export type PendingAsk = Omit<AskBody, "kind"> & { at: number };

export interface AskBrokerOptions {
  session: string;
  hub: ConversationHub;
  /** event に付ける claude の session_id（supervisor が `bindSessionId` で繋ぐ） */
  sessionId?: () => string;
  /** 確定した時に呼ぶ（normalize の forgetAsk に合わせる口） */
  forgetAsk?: (askId: string) => void;
  /** 確定済みを覚えておく数（already_resolved を返す為。既定 200） */
  resolvedLimit?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

export interface AskBroker {
  /** supervisor の onCanUseTool に繋ぐ handler */
  readonly onCanUseTool: (req: IncomingControlRequest, opts?: { reason?: string }) => ReturnType<IncomingControlHandler>;
  answer(askId: string, reply: AskReply, by: ClientRef): AnswerResult;
  /** 待ちを全部 cancelled で解く（process の終了・session の停止。返事は書かない） */
  cancelAll(by?: ClientRef): void;
  pending(): PendingAsk[];
  bindSessionId(get: () => string): void;
  /**
   * center の関門の問い（B21: 作業フォルダの信頼・会話の持ち主）。process を起こす前に出す。
   * 形は permission の ask（toolName は `center:*`）で、答えは allow / deny。最初の 1 つで確定。
   * 返り値: allow / deny / cancelled（cancelAll・signal の abort）。
   */
  requestGate(g: { askId: string; toolName: string; input: unknown; description?: string; signal?: AbortSignal }): Promise<"allow" | "deny" | "cancelled">;
}

const CLAUDE: ClientRef = { kind: "claude" };
const CENTER: ClientRef = { kind: "center" };

type Waiting = {
  ask: PendingAsk;
  suggestions: unknown;
  resolve: (r: ControlReply) => void;
  cleanup: () => void;
};

const askType = (toolName: string): AskBody["type"] =>
  toolName === "AskUserQuestion" ? "question" : toolName === "ExitPlanMode" ? "plan" : "permission";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function createAskBroker(o: AskBrokerOptions): AskBroker {
  const now = o.now ?? Date.now;
  const log = o.log ?? (() => {});
  const limit = o.resolvedLimit ?? 200;
  let sessionId = o.sessionId ?? (() => "");
  const waiting = new Map<string, Waiting>();
  const resolved = new Map<string, { by: ClientRef; decision: AskResolvedBody["decision"] }>();

  const push = (body: ConversationEventBody) => {
    o.hub.push(o.session, { type: "event", event: { ...body, at: now(), sessionId: sessionId() } } as NormalizedOutput);
  };

  /** 確定。返す答えが null なら返事は書かない（取り消し・終了）。 */
  const settle = (askId: string, decision: AskResolvedBody["decision"], by: ClientRef, reply: ControlReply | null) => {
    const w = waiting.get(askId);
    if (!w) return false;
    waiting.delete(askId);
    w.cleanup();
    resolved.set(askId, { by, decision });
    while (resolved.size > limit) resolved.delete(resolved.keys().next().value as string);
    o.forgetAsk?.(askId);
    push({ kind: "ask_resolved", askId, decision, by });
    // reply が null の時は問いを出した側が既に abort 済みで、何を返しても書かれない
    w.resolve(reply ?? { ok: false, error: "cancelled" });
    return true;
  };

  const onCanUseTool: AskBroker["onCanUseTool"] = (req, opts) => {
    const askId = req.requestId;
    const r = req.request;
    const toolName = typeof r.tool_name === "string" ? r.tool_name : "";
    if (waiting.has(askId) || resolved.has(askId)) {
      log(`ask-broker: 同じ askId が重ねて来た (${askId})`);
      return { ok: true, response: { behavior: "deny", message: "duplicate request" } };
    }
    if (req.signal.aborted) return { ok: false, error: "cancelled" };
    const ask: PendingAsk = {
      askId,
      type: askType(toolName),
      toolName,
      input: r.input,
      ...(typeof r.description === "string" && r.description ? { description: r.description } : {}),
      ...(r.permission_suggestions !== undefined ? { suggestions: r.permission_suggestions } : {}),
      reason: opts?.reason ? opts.reason.slice(0, 300) : null,
      at: now(),
    };
    return new Promise<ControlReply>((resolve) => {
      // process が終わった為の取り消し（plugin が理由を付ける）は center、それ以外は相手の取り下げ
      const onAbort = () => settle(askId, "cancelled", req.signal.reason === ASK_RUN_ENDED ? CENTER : CLAUDE, null);
      req.signal.addEventListener("abort", onAbort, { once: true });
      waiting.set(askId, { ask, suggestions: r.permission_suggestions, resolve, cleanup: () => req.signal.removeEventListener("abort", onAbort) });
      const { at: _at, ...body } = ask;
      push({ kind: "ask", ...body });
    });
  };

  const requestGate: AskBroker["requestGate"] = async (g) => {
    const signal = g.signal ?? new AbortController().signal;
    const r = await onCanUseTool({
      requestId: g.askId,
      subtype: "can_use_tool",
      request: { subtype: "can_use_tool", tool_name: g.toolName, input: g.input, ...(g.description ? { description: g.description } : {}) },
      signal,
    });
    if (!r.ok) return "cancelled";
    const behavior = (r.response as { behavior?: unknown } | undefined)?.behavior;
    return behavior === "allow" ? "allow" : behavior === "deny" ? "deny" : "cancelled";
  };

  return {
    onCanUseTool,
    requestGate,
    answer(askId, reply, by) {
      const w = waiting.get(askId);
      if (!w) {
        const done = resolved.get(askId);
        return done ? { ok: false, reason: "already_resolved", by: done.by, decision: done.decision } : { ok: false, reason: "unknown" };
      }
      const { ask } = w;
      const input = isRecord(ask.input) ? ask.input : {};
      switch (reply.decision) {
        case "allow": {
          if (ask.type === "question") return { ok: false, reason: "invalid", message: "question は answer で答える" };
          const response: Record<string, unknown> = { behavior: "allow", updatedInput: reply.updatedInput ?? input };
          if (reply.remember) {
            if (ask.type !== "permission" || !Array.isArray(w.suggestions) || w.suggestions.length === 0)
              return { ok: false, reason: "invalid", message: "今後も許可の候補が無い" };
            response.updatedPermissions = w.suggestions;
          }
          settle(askId, "allow", by, { ok: true, response });
          return { ok: true, decision: "allow" };
        }
        case "deny":
          settle(askId, "deny", by, { ok: true, response: { behavior: "deny", message: reply.message || "ユーザーが拒否しました" } });
          return { ok: true, decision: "deny" };
        case "answer": {
          if (ask.type !== "question") return { ok: false, reason: "invalid", message: "answer は question の時だけ" };
          if (!isRecord(reply.answers)) return { ok: false, reason: "invalid", message: "answers が無い" };
          const lists: Record<string, string[]> = {};
          const joined: Record<string, string> = {};
          for (const [q, v] of Object.entries(reply.answers)) {
            lists[q] = answerLabels(v);
            joined[q] = lists[q].join(", ");
          }
          settle(askId, "answered", by, { ok: true, response: { behavior: "allow", updatedInput: { ...input, answers: joined }, [ASK_ANSWER_LISTS]: lists } });
          return { ok: true, decision: "answered" };
        }
        default:
          return { ok: false, reason: "invalid", message: "decision が違う" };
      }
    },
    cancelAll(by = CENTER) {
      for (const id of [...waiting.keys()]) settle(id, "cancelled", by, null);
    },
    pending() {
      return [...waiting.values()].map((w) => ({ ...w.ask }));
    },
    bindSessionId(get) {
      sessionId = get;
    },
  };
}
