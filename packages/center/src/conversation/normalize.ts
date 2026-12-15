/**
 * stream-json の行 → 会話の event（docs/design/conversation-view.md 2・3.1・3.4.5）。計画の単位 B4。
 *
 * 口: `createNormalizer()` が返す `push(line)`（見分けた行）と `pushText(text)`（stdout の 1 行の文字列）。
 * どちらも `NormalizedOutput[]` を返す。
 *   - `{ type: "event", event }`   確定の event。seq は付けない（B5 の buffer が付ける）。`UnsequencedEvent` = ConversationEvent − seq
 *   - `{ type: "partial", partial }` 進行中の block の文の差分（live だけ。buffer に入れない）
 *
 * 行の種類 → event:
 *   assistant の text / thinking block → assistant_block（messageId + message 内の block の順の index。thinking の本文は空、
 *     直前の system/thinking_tokens の見積りを thinkingTokens に）
 *   assistant の tool_use block        → tool_call（input が 64 KiB 超なら先頭 16 KiB の文字列と truncated・originalBytes）
 *   assistant の error authentication_failed → notice（error, code auth_required）。block は別に出す
 *   user の tool_result block          → tool_result（同じ切り詰め）。user の文（echo・subagent への指示）は出さない
 *     （発言の user_message は center が送る時に自分で作る。echo を拾うと二重になる）
 *   user の文で center 由来でない物（B22: messenger の知らせで claude が自分で始めた turn 等）→ user_message
 *     （from = { kind: "peer" }、本文は先頭 PEER_TEXT_MAX 文字）。見分けは isExternalUserLine
 *   command_lifecycle（started / completed）  → 出さない（supervisor が状態の材料にする。notice にしない）
 *   stream_event message_start / content_block_delta(text_delta) → partial（block が assistant で確定したら消える）
 *   system init → status running（turn の始め。帯が待機と出ない）（model・permissionMode）。thinking_tokens → 次の thinking block に持ち越すだけ
 *   system task_started / task_updated / task_notification → task（task_type・is_backgrounded・status・owned_by_subagent も写す）
 *   system background_tasks_changed・task_progress → 出さない（task の event と重なる）。system api_retry → notice（warn, api_retry。再試行中）
 *   system permission_denied → notice（warn）。system hook_* → 無視。system status → permissionMode が在れば status、無ければ出さない。その他の system → notice（info, system:<subtype>）
 *   tool_result の outcome（denied / interrupted）は tool_result_meta から。background で起動した知らせの結果には backgrounded: true
 *   結果の来ない子（parentToolUseId の在る tool_call。前景の subagent を中断した時）→ 親の結果か turn_end の前に interrupted の tool_result で閉じる。background の subagent の子は閉じない
 *   result → turn_end（success / error / interrupted。reason = terminal_reason か subtype）
 *   control_request can_use_tool → ask（AskUserQuestion = question、ExitPlanMode = plan、他 = permission）。他の subtype は無視（driver の物）
 *   control_cancel_request（待っている ask の）→ ask_resolved cancelled（by = claude）。control_response → 無視（center が書いた物の答え）
 *   知らない type → notice（info, unknown_line、本文は type の名前だけ。command_lifecycle は読み捨て、rate_limit_event は allowed 以外だけ notice（rate_limit））。JSON でない行 → notice（unparsed_line、先頭 512 文字）
 * parent_tool_use_id は assistant_block・tool_call・tool_result の parentToolUseId に移す（subagent の親子）。
 */
import {
  parseStreamLine,
  type ClassifiedStreamLine,
  type ClientRef,
  type ConversationEventBody,
  type PartialEvent,
  type StreamContentBlock,
} from "./types.js";

export type UnsequencedEvent = ConversationEventBody & { at: number; sessionId: string };

export type NormalizedOutput = { type: "event"; event: UnsequencedEvent } | { type: "partial"; partial: PartialEvent };

export type NormalizerOptions = {
  now?: () => number;
  /** 行に session_id が無い時の既定 */
  sessionId?: string;
};

export type Normalizer = {
  push(line: ClassifiedStreamLine): NormalizedOutput[];
  pushText(text: string): NormalizedOutput[];
  /** 今の進行中の block（latest の頁に付ける用。B6） */
  partials(): PartialEvent[];
  /** process が終わった時に呼ぶ: 結果の来ていない子の tool_call と、終わりの知らせの来ていない task を閉じる event を返す（2 回目は空） */
  closeRunning(): NormalizedOutput[];
  /** center が ask に答えた時に呼ぶ（後の control_cancel_request を cancelled にしない。B7 が使う） */
  forgetAsk(askId: string): void;
};

/** これを越えたら切り詰める（設計 3.4.5） */
export const TRUNCATE_OVER_BYTES = 64 * 1024;
/** 切り詰めた時に残す先頭 */
export const TRUNCATE_KEEP_BYTES = 16 * 1024;
const NOTICE_TEXT_MAX = 512;
/** 知らない system の通知に添える項目（これ以外は保存も表示もしない） */
const NOTICE_FIELDS = ["content", "text", "message", "status", "error", "reason", "filename"] as const;
/** 結果の来ない子の tool_call を閉じる時の本文 */
export const INTERRUPTED_TEXT = "中断した";
/** 子の tool_call の対応を覚える上限 */
const CALLS_MAX = 2000;
/** center が送っていない発言（peer 等）の本文として残す先頭の長さ（文字） */
export const PEER_TEXT_MAX = 2000;
/**
 * system 以外で、進み具合・内部の状態だけの行の type（会話に出さない）。claude 2.1.330 の本体の出力の type から:
 * tool_progress（長い道具の経過・heartbeat）・keep_alive・ping・stream_request_start・compact_progress・sdk_status・session_state_changed・
 * command_lifecycle・prompt_suggestion。rate_limit_event は status が allowed 以外の時だけ notice（下の rateLimitNotice）。UI の表（systemNotice.ts の NON_SYSTEM_LINE_CLASS）と同じ顔ぶれ。
 * これ以外の知らない type は unknown_line の notice（UI が「通知 N 件」にまとめる）。
 */
export const SILENT_LINE_TYPES: ReadonlySet<string> = new Set([
  "command_lifecycle", "tool_progress", "keep_alive", "ping", "stream_request_start",
  "compact_progress", "sdk_status", "session_state_changed", "prompt_suggestion",
]);

/** origin.kind がこれなら利用者（自分）の発言と見る。human は端末で利用者が打った発言（transcript の実測） */
const OWN_ORIGIN_KINDS = new Set(["center", "user", "sdk", "stdin", "human"]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** claude が画像を縮めた時の meta の文（「[Image: original WxH, displayed at …]」）。会話には出さない */
export const IMAGE_META_TEXT = /^\s*\[Image: original \d+x\d+, displayed at/;

/**
 * user の行が center の送った発言の echo でなく、外（他の session の messenger の知らせ等）から来た発言か（B22）。
 *   - isSynthetic が true → 外（center は synthetic の発言を書かない）
 *   - origin が object で kind が文字列、かつ center の物（OWN_ORIGIN_KINDS）でない → 外（実測: kind "peer"）
 *   - それ以外（origin が無い・形が違う・kind が文字列でない）→ center の echo と見て出さない（二重にしない）
 * origin の形が変わっても投げない（知らない形は「外ではない」に倒す）。
 */
export function isExternalUserLine(line: { [key: string]: unknown }): boolean {
  if (line.isSynthetic === true) return true;
  const origin = line.origin;
  if (!isRecord(origin) || typeof origin.kind !== "string") return false;
  return !OWN_ORIGIN_KINDS.has(origin.kind);
}

/** 外から来た発言の from（peer の印。from・pid は在れば label・id に） */
function peerRef(origin: unknown): ClientRef {
  const ref: ClientRef = { kind: "peer" };
  if (isRecord(origin)) {
    if (typeof origin.from === "string" && origin.from !== "" && origin.from !== "unknown") ref.label = origin.from;
    const pid = origin.verifiedPeerPid;
    if (typeof pid === "number" || (typeof pid === "string" && pid !== "")) ref.id = String(pid);
  }
  return ref;
}

/** user の行の文（string か text の block を繋いだ物）。文が無ければ undefined */
function userText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts = content.filter((b) => isRecord(b) && b.type === "text" && typeof b.text === "string").map((b) => (b as { text: string }).text);
  return parts.length ? parts.join("\n") : undefined;
}

const CLAUDE: ClientRef = { kind: "claude" };

/** 大きければ先頭 16 KiB の文字列にする。文字列はそのまま、他は JSON にして測る。 */
export function truncateLarge(value: unknown): { value: unknown; truncated?: true; originalBytes?: number } {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= TRUNCATE_OVER_BYTES) return { value };
  // UTF-8 の途中で切らない（切れた尾の文字は toString で U+FFFD になるので落とす）
  let head = Buffer.from(text, "utf8").subarray(0, TRUNCATE_KEEP_BYTES).toString("utf8");
  if (head.endsWith("�")) head = head.replace(/�+$/, "");
  return { value: head, truncated: true, originalBytes: bytes };
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const short = (v: unknown): string => {
  let s: string;
  try {
    s = typeof v === "string" ? v : JSON.stringify(v);
  } catch {
    s = String(v);
  }
  return s.length > NOTICE_TEXT_MAX ? s.slice(0, NOTICE_TEXT_MAX) : s;
};

const TASK_PHASES: Record<string, "started" | "updated" | "notification"> = {
  task_started: "started",
  task_updated: "updated",
  task_notification: "notification",
};

/**
 * 道具が失敗した訳でない tool_result の種類（実測 2.1.347）。
 *   denied      = 許可の問いでの拒否・規則での拒否（permission_decision.decision "reject"、non_execution_kind "permission-rule"）
 *   interrupted = 中断（non_execution_kind "user-rejected"）。background の subagent の中の道具は meta が無く、tool_use_result の文だけで分かる
 * transcript（履歴の取り込み）の行は同じ事を toolDenialKind・permissionDecision・toolUseResult で持つ。
 * 本当の失敗・成功・知らない形は undefined。
 */
export function toolOutcomeOf(line: { [key: string]: unknown }, block: { [key: string]: unknown }): "denied" | "interrupted" | undefined {
  if (block.is_error !== true) return undefined;
  const metas = Array.isArray(line.tool_result_meta) ? line.tool_result_meta.filter(isRecord) : [];
  const meta = metas.find((m) => m.id === block.tool_use_id);
  const why = meta ? meta.non_execution_kind : line.toolDenialKind;
  const decision = meta ? meta.permission_decision : line.permissionDecision;
  if (why === "user-rejected") return "interrupted";
  if (why === "permission-rule" || (isRecord(decision) && decision.decision === "reject")) return "denied";
  if (!meta && (line.tool_use_result ?? line.toolUseResult) === "User rejected tool use") return "interrupted";
  return undefined;
}

export function createNormalizer(options: NormalizerOptions = {}): Normalizer {
  const now = options.now ?? Date.now;
  let sessionId = options.sessionId ?? "";
  /** message id → 次の block の index（block 単位で来る assistant を数える） */
  const blockCounts = new Map<string, number>();
  /** stream_event の今の message id */
  let streamingMessageId: string | undefined;
  /** "messageId:index" → 進行中の block */
  const open = new Map<string, PartialEvent>();
  let pendingThinkingTokens: number | undefined;
  /** system/init から result までの間（turn の途中） */
  let inTurn = false;
  /** 待っている ask の id */
  const pendingAsks = new Set<string>();
  /** 動いている task: task_id → 起こした親の tool_use_id と種類（task_updated には無いので、覚えて埋める）。 */
  const tasks = new Map<string, { toolUseId?: string; taskType?: string }>();
  /** 子の tool_call の id → 親の id（入れ子を上へたどる為。上限つき） */
  const parentOfCall = new Map<string, string>();
  /** 結果の来ていない子の tool_call */
  const openChildren = new Set<string>();
  /** background で動いている道具の id（本体の turn が終わっても、その子は動き続ける） */
  const detached = new Set<string>();

  const ev = (body: ConversationEventBody): NormalizedOutput => ({ type: "event", event: { ...body, at: now(), sessionId } });
  const notice = (level: "info" | "warn" | "error", code: string, text: string) => ev({ kind: "notice", level, code, text });
  /** compact_boundary の後、要約の発言（synthetic の user）が来るまで。要約は他の session の発言として出さない。 */
  let afterCompact = false;
  /** 直前に出した利用制限の状態（同じ状態が続く間は 1 回だけ出す。allowed に戻ったら消す） */
  let lastRateLimit = "";
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const rateLimitNotice = (line: Record<string, unknown>): NormalizedOutput[] => {
    const info = isRecord(line.rate_limit_info) ? line.rate_limit_info : undefined;
    const status = info !== undefined && typeof info.status === "string" ? info.status : "";
    if (status === "") return [];
    if (status === "allowed") { lastRateLimit = ""; return []; }
    const type = typeof info!.rateLimitType === "string" ? info!.rateLimitType : "";
    const key = `${status}:${type}`;
    if (key === lastRateLimit) return [];
    lastRateLimit = key;
    const reached = status === "rejected";
    let text = reached ? "使用量の上限に達した" : "使用量の上限に近い";
    const at = info!.resetsAt;
    if (typeof at === "number" && Number.isFinite(at) && at > 0) {
      const d = new Date(at < 1e12 ? at * 1000 : at);
      if (!Number.isNaN(d.getTime())) text += `（${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())} に戻る）`;
    }
    return [notice(reached ? "error" : "warn", "rate_limit", text)];
  };
  const parentOf = (v: unknown) => str(v) ?? undefined;

  /**
   * 結果の来ていない子の tool_call を interrupted の tool_result で閉じる。
   * root = その道具の下だけ、"turn" = background で動いている物の下を除く全部、"all" = 全部（process の終わり）。
   */
  function closeChildren(scope: { root: string } | "turn" | "all"): NormalizedOutput[] {
    const out: NormalizedOutput[] = [];
    for (const id of [...openChildren]) {
      const parentToolUseId = parentOfCall.get(id);
      let hit = scope === "all" || scope === "turn";
      if (scope !== "all") {
        for (let p = parentToolUseId, n = 0; p !== undefined && n < 100; p = parentOfCall.get(p), n++) {
          if (scope !== "turn" && p === scope.root) {
            hit = true;
            break;
          }
          if (detached.has(p)) {
            hit = false;
            break;
          }
        }
      }
      if (!hit) continue;
      openChildren.delete(id);
      out.push(ev({ kind: "tool_result", toolUseId: id, content: INTERRUPTED_TEXT, isError: true, outcome: "interrupted", ...(parentToolUseId ? { parentToolUseId } : {}) }));
    }
    return out;
  }

  function assistant(line: Extract<ClassifiedStreamLine, { kind: "assistant" }>["line"]): NormalizedOutput[] {
    const out: NormalizedOutput[] = [];
    const msg = line.message;
    const messageId = str(msg.id) ?? str(line.uuid) ?? "";
    const parentToolUseId = parentOf(line.parent_tool_use_id);
    if (line.error === "authentication_failed") out.push(notice("error", "auth_required", "claude の login が切れている（authentication_failed）"));
    else if (str(line.error)) out.push(notice("error", `assistant:${line.error}`, short(line.error)));
    const blocks: StreamContentBlock[] = typeof msg.content === "string" ? [{ type: "text", text: msg.content }] : (msg.content ?? []);
    // API の合成の行（model が "<synthetic>"）の「No response requested.」は出さない（error 等の他の合成の行は出す）
    const hideNoResponse = msg.model === "<synthetic>" && !str(line.error);
    for (const block of blocks) {
      if (hideNoResponse && block.type === "text" && (str(block.text) ?? "").trim() === "No response requested.") continue;
      const index = blockCounts.get(messageId) ?? 0;
      blockCounts.set(messageId, index + 1);
      open.delete(`${messageId}:${index}`);
      const parent = parentToolUseId ? { parentToolUseId } : {};
      if (block.type === "text") {
        out.push(ev({ kind: "assistant_block", messageId, index, block: "text", text: str(block.text) ?? "", ...parent }));
      } else if (block.type === "thinking") {
        const tokens = pendingThinkingTokens;
        pendingThinkingTokens = undefined;
        out.push(ev({ kind: "assistant_block", messageId, index, block: "thinking", text: "", ...(tokens !== undefined ? { thinkingTokens: tokens } : {}), ...parent }));
      } else if (block.type === "tool_use") {
        const t = truncateLarge(block.input);
        const callId = str(block.id);
        if (callId && parentToolUseId) {
          parentOfCall.set(callId, parentToolUseId);
          openChildren.add(callId);
          if (parentOfCall.size > CALLS_MAX) {
            const oldest = parentOfCall.keys().next().value as string;
            parentOfCall.delete(oldest);
            openChildren.delete(oldest);
          }
        }
        out.push(
          ev({
            kind: "tool_call",
            toolUseId: str(block.id) ?? "",
            name: str(block.name) ?? "",
            input: t.value,
            ...parent,
            ...(t.truncated ? { truncated: true, originalBytes: t.originalBytes } : {}),
          }),
        );
      } else {
        out.push(notice("info", `assistant_block:${String(block.type)}`, String(block.type)));
      }
    }
    return out;
  }

  function user(line: Extract<ClassifiedStreamLine, { kind: "user" }>["line"]): NormalizedOutput[] {
    const out: NormalizedOutput[] = [];
    const content = line.message.content;
    if (isExternalUserLine(line) && !str(line.parent_tool_use_id) && !(afterCompact && line.isSynthetic === true)) {
      const text = userText(content);
      if (text !== undefined && text.trim() !== "" && !IMAGE_META_TEXT.test(text))
        out.push(ev({ kind: "user_message", text: text.length > PEER_TEXT_MAX ? text.slice(0, PEER_TEXT_MAX) : text, from: peerRef(line.origin), queued: false }));
    }
    if (!Array.isArray(content)) return out;
    const parentToolUseId = parentOf(line.parent_tool_use_id);
    const use = line.tool_use_result;
    const asyncAgent = isRecord(use) && use.isAsync === true;
    const launched = asyncAgent || (isRecord(use) && typeof use.backgroundTaskId === "string" && use.backgroundTaskId !== "");
    for (const block of content) {
      if (block.type !== "tool_result") continue;
      const t = truncateLarge(block.content ?? "");
      const id = str(block.tool_use_id);
      const outcome = toolOutcomeOf(line, block);
      if (id) {
        openChildren.delete(id);
        if (asyncAgent) detached.add(id);
        // 前景の subagent が終わった（中断も）。結果の来なかった子はここで閉じる
        else if (!detached.has(id)) out.push(...closeChildren({ root: id }));
      }
      out.push(
        ev({
          kind: "tool_result",
          toolUseId: str(block.tool_use_id) ?? "",
          content: t.value,
          isError: block.is_error === true,
          ...(outcome ? { outcome } : {}),
          ...(launched ? { backgrounded: true as const } : {}),
          ...(parentToolUseId ? { parentToolUseId } : {}),
          ...(t.truncated ? { truncated: true, originalBytes: t.originalBytes } : {}),
        }),
      );
    }
    return out;
  }

  function streamEvent(line: Extract<ClassifiedStreamLine, { kind: "stream_event" }>["line"]): NormalizedOutput[] {
    const e = line.event;
    if (e.type === "message_start") {
      const m = e.message as { id?: unknown } | undefined;
      streamingMessageId = str(m?.id);
      return [];
    }
    if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && streamingMessageId !== undefined && num(e.index) !== undefined) {
      const index = e.index as number;
      const textDelta = str(e.delta.text) ?? "";
      const key = `${streamingMessageId}:${index}`;
      const cur = open.get(key);
      if (cur) cur.textDelta += textDelta;
      else open.set(key, { kind: "partial", sessionId, messageId: streamingMessageId, index, textDelta });
      return [{ type: "partial", partial: { kind: "partial", sessionId, messageId: streamingMessageId, index, textDelta } }];
    }
    return [];
  }

  function system(line: Extract<ClassifiedStreamLine, { kind: "system" }>["line"]): NormalizedOutput[] {
    const sub = line.subtype;
    if (sub === "init") {
      inTurn = true;
      return [
        ev({
          kind: "status",
          // init は turn の始めに出る。会話の帯は最後の status の state を先に見るので、idle を出すと作業中に「待機」と出る
          state: "running",
          ...(str(line.model) ? { model: line.model as string } : {}),
          ...(str(line.permissionMode) ? { permissionMode: line.permissionMode as string } : {}),
        }),
      ];
    }
    if (sub === "thinking_tokens") {
      pendingThinkingTokens = num(line.tokens) ?? num(line.thinking_tokens) ?? num(line.estimated_tokens) ?? num(line.count);
      return [];
    }
    const phase = TASK_PHASES[sub];
    if (phase) {
      const taskId = str(line.task_id) ?? str(line.tool_use_id) ?? "";
      const known = tasks.get(taskId);
      const toolUseId = str(line.tool_use_id) ?? known?.toolUseId;
      const taskType = str(line.task_type) ?? known?.taskType;
      // started は is_backgrounded、前景から background に移った時は task_updated の patch（実測: Bash の timeout）
      const bg = phase === "updated" && isRecord(line.patch) ? line.patch.is_backgrounded : line.is_backgrounded;
      const backgrounded = typeof bg === "boolean" ? bg : undefined;
      if (phase === "notification") {
        tasks.delete(taskId);
        if (toolUseId !== undefined) detached.delete(toolUseId);
      } else {
        if (taskId !== "" && (phase === "started" || known)) tasks.set(taskId, { ...(toolUseId !== undefined ? { toolUseId } : {}), ...(taskType !== undefined ? { taskType } : {}) });
        // 項目の無い古い claude では前景か分からないので、子を閉じない側に倒す
        if (toolUseId !== undefined && (phase === "started" ? backgrounded !== false : backgrounded === true)) detached.add(toolUseId);
      }
      const summary = str(line.summary) ?? str(line.description) ?? str(line.message);
      const taskStatus = phase === "notification" ? str(line.status) : undefined;
      return [
        ev({
          kind: "task",
          taskId,
          phase,
          ...(toolUseId !== undefined ? { toolUseId } : {}),
          ...(summary !== undefined ? { summary } : {}),
          ...(taskType !== undefined ? { taskType } : {}),
          ...(backgrounded !== undefined ? { backgrounded } : {}),
          ...(taskStatus !== undefined ? { taskStatus } : {}),
          ...(line.owned_by_subagent === true ? { ownedBySubagent: true as const } : {}),
        }),
      ];
    }
    // 裏の作業の一覧と途中の進み。数と終わりは task の event で出しているので、会話には出さない
    if (sub === "background_tasks_changed" || sub === "task_progress") return [];
    if (sub === "api_retry") {
      const attempt = num(line.attempt);
      const max = num(line.max_retries);
      const status = num(line.error_status);
      const detail = [attempt !== undefined ? `${attempt}${max !== undefined ? `/${max}` : ""} 回目` : "", status !== undefined ? `HTTP ${status}` : ""].filter((x) => x !== "").join("、");
      return [notice("warn", "api_retry", `API の呼び出しに失敗したので再試行中${detail ? `（${detail}）` : ""}`)];
    }
    if (sub === "permission_denied") {
      const tool = str(line.tool_name);
      return [notice("warn", "permission_denied", tool ? `道具 ${tool} が拒否された` : short(line))];
    }
    if (sub.startsWith("hook_")) return [];
    if (sub === "status") {
      // 圧縮の失敗は独立して出す。成功は compact_boundary の divider だけ（二重に出さない）
      const out: NormalizedOutput[] = [];
      const cr = line.compact_result;
      const crFailed = cr === "failed" || cr === "error" || (isRecord(cr) && (cr.status === "failed" || cr.status === "error" || cr.error !== undefined));
      const ce = line.compact_error;
      if ((ce !== undefined && ce !== null && ce !== "") || crFailed) {
        const why = (typeof ce === "string" ? ce : ce ? short(ce) : undefined) ?? (isRecord(cr) ? str(cr.error) ?? str(cr.reason) ?? str(cr.message) : undefined);
        out.push(notice("error", "system:compact_failed", short(`会話の圧縮に失敗した${why ? `: ${why}` : ""}`)));
      }
      // system/status は他は notice にしない。permissionMode が在れば status の event、無ければ出さない
      if (!str(line.permissionMode)) return out;
      // turn の途中（plan を抜けた時等）は running。待機中に mode を替えた時にも来るので、その時は idle（running だと次の turn まで作業中と出る）
      out.push(ev({ kind: "status", state: inTurn ? "running" : "idle", permissionMode: line.permissionMode as string }));
      return out;
    }
    if (sub === "compact_boundary") {
      afterCompact = true;
      return [ev({ kind: "divider", reason: "compact" })];
    }
    // 許可の判定の途中（checking → done）。text を status にして、画面が「許可を確認中」を出し入れできるようにする（一覧には出ない）。道具の id と agent の id を添える
    if (sub === "permission_check_status") {
      const tid = str(line.tool_use_id);
      const aid = str(line.agent_id);
      return [ev({ kind: "notice", level: "info", code: "system:permission_check_status", text: str(line.status) ?? sub, ...(tid ? { toolUseId: tid } : {}), ...(aid ? { agentId: aid } : {}) })];
    }
    const namesOf = (v: unknown): string[] =>
      (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).flatMap((x) => {
        if (typeof x === "string") return [x];
        if (isRecord(x)) {
          const n = str(x.filename) ?? str(x.name) ?? str(x.path) ?? str(x.file);
          const why = str(x.error) ?? str(x.reason) ?? str(x.message);
          return n ? [why ? `${n}（${why}）` : n] : [];
        }
        return [];
      });
    const whyOf = () => str(line.reason) ?? str(line.error) ?? str(line.message);
    if (sub === "file_attachments_missing") {
      const names = namesOf(line.missing ?? line.files ?? line.attachments ?? line.filenames ?? line.filename);
      const why = whyOf();
      return [notice("warn", `system:${sub}`, short(`添付を claude に渡せなかった${names.length ? `: ${names.join("、")}` : ""}${why ? `（${why}）` : ""}`))];
    }
    if (sub === "files_persisted") {
      const failed = namesOf(line.failed);
      if (failed.length === 0) return [];
      return [notice("error", `system:${sub}`, short(`file を保存できなかった: ${failed.join("、")}`))];
    }
    // 知らない system: 画面が「通知 N 件」にまとめ、開くと中身が読めるよう、決めた項目だけを text に添える（他の項目は保存も表示もしない）
    const lv = str(line.level)?.toLowerCase();
    let level: "info" | "warn" | "error" = lv === "error" ? "error" : lv === "warning" || lv === "warn" ? "warn" : "info";
    if (sub === "plugin_install" && /^fail/i.test(str(line.status) ?? "")) level = "error";
    const parts = sub.startsWith("memory_")
      ? []
      : NOTICE_FIELDS.flatMap((k) => {
          const v = line[k];
          if (v === undefined || v === null || v === "") return [];
          return [`${k}=${(typeof v === "string" ? v : short(v)).slice(0, 120)}`]; // 1 項目 120 文字まで（後ろの項目が切れない様に）
        });
    const text = parts.length > 0 ? `${sub}: ${parts.join(" ")}` : sub;
    return [notice(level, `system:${sub}`, text.length > NOTICE_TEXT_MAX ? text.slice(0, NOTICE_TEXT_MAX) : text)];
  }

  function result(line: Extract<ClassifiedStreamLine, { kind: "result" }>["line"]): NormalizedOutput[] {
    open.clear();
    streamingMessageId = undefined;
    inTurn = false;
    afterCompact = false;
    const reasonText = str(line.terminal_reason);
    // 実測: interrupt で止めた turn は subtype "error_during_execution"・terminal_reason "aborted_streaming"（文の途中）か "aborted_tools"（道具の実行中・許可待ち）
    const interrupted = reasonText?.startsWith("aborted_") === true || /interrupt/i.test(reasonText ?? "") || /interrupt/i.test(line.subtype);
    const isError = line.is_error === true || line.subtype !== "success";
    const res: "success" | "error" | "interrupted" = interrupted ? "interrupted" : isError ? "error" : "success";
    const reason = res === "success" ? undefined : (reasonText ?? (line.subtype !== "success" ? line.subtype : (str(line.result) ?? line.subtype)));
    return [...closeChildren("turn"), ev({ kind: "turn_end", result: res, ...(reason !== undefined ? { reason } : {}) })];
  }

  function push(classified: ClassifiedStreamLine): NormalizedOutput[] {
    const sid = str((classified.line as { session_id?: unknown }).session_id);
    if (sid) sessionId = sid;
    switch (classified.kind) {
      case "assistant":
        return assistant(classified.line);
      case "user":
        return user(classified.line);
      case "stream_event":
        return streamEvent(classified.line);
      case "system":
        return system(classified.line);
      case "result":
        return result(classified.line);
      case "control_request": {
        const r = classified.line.request;
        if (r.subtype !== "can_use_tool") return [];
        const toolName = str(r.tool_name) ?? "";
        const askId = classified.line.request_id;
        pendingAsks.add(askId);
        const type = toolName === "AskUserQuestion" ? "question" : toolName === "ExitPlanMode" ? "plan" : "permission";
        return [
          ev({
            kind: "ask",
            askId,
            type,
            toolName,
            input: r.input,
            ...(str(r.description) ? { description: r.description as string } : {}),
            ...(r.permission_suggestions !== undefined ? { suggestions: r.permission_suggestions } : {}),
          }),
        ];
      }
      case "control_cancel_request": {
        const askId = classified.line.request_id;
        if (!pendingAsks.delete(askId)) return [];
        return [ev({ kind: "ask_resolved", askId, decision: "cancelled", by: CLAUDE })];
      }
      case "control_response":
        return [];
      case "unknown":
        if (classified.line.type === "conversation_reset") return [ev({ kind: "divider", reason: "clear" })];
        if (classified.line.type === "rate_limit_event") return rateLimitNotice(classified.line);
        if (typeof classified.line.type === "string" && SILENT_LINE_TYPES.has(classified.line.type)) return [];
        // 生の JSON は出さない（account の利用制限などが入る）。type の名前だけ
        return [notice("info", "unknown_line", typeof classified.line.type === "string" && classified.line.type !== "" ? classified.line.type : "(type 無し)")];
    }
  }

  return {
    push,
    pushText(text) {
      const c = parseStreamLine(text);
      if (c) return push(c);
      if (text.trim() === "") return [];
      return [notice("info", "unparsed_line", short(text.trim()))];
    },
    partials: () => [...open.values()].map((p) => ({ ...p })),
    closeRunning() {
      const out = closeChildren("all");
      for (const [taskId, t] of tasks) out.push(ev({ kind: "task", taskId, phase: "notification", ...t, taskStatus: "stopped" }));
      tasks.clear();
      detached.clear();
      return out;
    },
    forgetAsk: (askId) => void pendingAsks.delete(askId),
  };
}
