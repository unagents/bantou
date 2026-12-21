/**
 * 会話 1 つの管理の、外から見える形（型だけ）。作るのは `agent-conversation.ts`（Claude・Codex・一時チャット。契約の plugin の上）と
 * `agents/jai/supervisor.ts`。使う側（sessions・GraphQL・temp・agent-events）はこの型だけを見る。
 */
import type { HandleCapabilities, RunErrorCode } from "@agent-hand/bantou-agent-bridge/runtime";
import type { UserAttachment } from "./attachment-input.js";
import type { ClientRef } from "./types.js";

export type SupervisorState = "starting" | "ready" | "busy" | "stopped" | "failed";
export type SupervisorStartResult = { ok: true } | { ok: false; reason: "running" | "locked" | "spawn" | "initialize" | "state" | "gate"; message?: string; /** 失敗の種類（契約の error の code。分かる時だけ） */ code?: RunErrorCode };

/** 操作（interrupt・setModel・setPermissionMode）の結果。投げずに型どおりの値で返す。 */
export type ControlResult<T = unknown> =
  | { ok: true; response: T }
  | { ok: false; kind: "unsupported" | "error" | "timeout" | "exited" | "cancelled" | "not_sent"; subtype: string; message?: string };

/** 発言の結末。interrupted = 渡す前に中断で取りやめた、refused = 動いているが渡せなかった（理由は会話の知らせに出す）、not_running = 動いていない */
export type SendOutcome = "ok" | "interrupted" | "refused" | "not_running";

export interface ConversationSupervisor {
  start(): Promise<SupervisorStartResult>;
  /** 発言を送る。相手が受け取った時だけ true（user_message の event は center が hub に入れる）。 */
  send(text: string, from?: ClientRef, attachments?: readonly UserAttachment[]): Promise<boolean>;
  /** send と同じに送り、渡せなかった時の種類まで返す（無い会話は、send の真偽で見る） */
  sendOutcome?(text: string, from?: ClientRef, attachments?: readonly UserAttachment[]): Promise<SendOutcome>;
  interrupt(): Promise<ControlResult>;
  setModel(model: string): Promise<ControlResult>;
  setPermissionMode(mode: string): Promise<ControlResult>;
  /** 止める。restarting = 続きから起こし直す為に止める（途切れた turn の印を「再起動で中断した」にする） */
  stop(how?: { restarting?: boolean }): Promise<void>;
  readonly state: SupervisorState;
  readonly sessionId: string | null;
  readonly capabilities: HandleCapabilities | null;
  readonly pid: number | undefined;
  readonly restarts: number;
  /**
   * 入力の lock（B12）。最初の turn が始まるまで true（firstMessage が在れば、それを送るまで。無ければ ready まで）。
   * 起動の失敗・止めた時も解く。client の発言（sendMessage）はこれが true の間 locked で断る。center の send は止めない。
   */
  readonly inputLocked: boolean;
}
