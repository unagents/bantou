/**
 * center ⇄ claude の control の対応づけ（計画の単位 B3。設計 2.1 の control-channel.ts、1 節の実測 3・4・10・11・18）。
 *
 * center → claude:
 *   `request(subtype, body)` が `{type:"control_request", request_id:"c-<連番>", request:{subtype, ...body}}` を書き、
 *   同じ request_id の control_response を待つ。結果は投げずに型どおりの値（`ControlResult`）で返す:
 *     ok          = subtype "success"（`response` に答えの中身）
 *     unsupported = claude が unsupported_request を返した subtype（以後は呼ばない。capabilities は機能の印で、subtype の有無に使わない）
 *     error       = subtype "error"（unsupported 以外）
 *     timeout     = 待ちの上限を越えた（既定: initialize 30 s、他 10 s。設計 2.1）
 *     exited      = process が終わった（`close()`）。待ちは全部これで解く
 *     cancelled   = 呼び元が AbortSignal で取り消した（claude へ control_cancel_request を書く）
 *     not_sent    = 書けなかった（stdin が閉じている等）
 * claude → center:
 *   control_request（can_use_tool 等）は `onRequest` の handler に渡す。handler の答え（成功 / 失敗）を control_response で書く。
 *   handler が無い・投げた時は error の control_response を書く（claude は返事が無いと無期限に待つ。実測 4）。
 *   claude の control_cancel_request は、その request の handler の AbortSignal を abort し、以後その request には書かない。
 *
 * 使い方: driver の onLine で `handleLine(line)`（control の行なら true）、onExit で `close()`。
 */
import type { ClassifiedStreamLine, StreamControlRequestLine } from "./stream-types.js";
import { parseInitializeResponse, type ClaudeCapabilities } from "./capabilities.js";

type Loose = { [key: string]: unknown };

export const DEFAULT_CONTROL_TIMEOUT_MS = 10_000;
export const DEFAULT_INITIALIZE_TIMEOUT_MS = 30_000;

export type ControlFailureKind = "unsupported" | "error" | "timeout" | "exited" | "cancelled" | "not_sent";

export type ControlResult<T = unknown> =
  | { ok: true; response: T }
  | { ok: false; kind: ControlFailureKind; subtype: string; message?: string };

/** claude から来た control_request への handler の答え。 */
export type ControlReply = { ok: true; response?: unknown } | { ok: false; error: string };

export type IncomingControlRequest = {
  requestId: string;
  subtype: string;
  /** request の中身（subtype を含む、来た形のまま） */
  request: { subtype: string } & Loose;
  /** claude が control_cancel_request でこの request を取り消した時 abort する */
  signal: AbortSignal;
};

export type IncomingControlHandler = (req: IncomingControlRequest) => ControlReply | Promise<ControlReply>;

export interface ControlChannelOptions {
  /** 1 行を JSON にして claude の stdin に書く（driver の send）。書けなければ false。 */
  send: (value: unknown) => boolean;
  /** claude から来る control_request（can_use_tool 等）の受け口。 */
  onRequest?: IncomingControlHandler;
  /** subtype ごとの timeout（ms）。無い subtype は defaultTimeoutMs。 */
  timeouts?: Record<string, number>;
  defaultTimeoutMs?: number;
  log?: (msg: string) => void;
}

export interface RequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ControlChannel {
  /** center → claude の control_request。投げない。 */
  request<T = unknown>(subtype: string, body?: Loose, opts?: RequestOptions): Promise<ControlResult<T>>;
  /** initialize の答えを capabilities として覚える（以後 `request` は unsupported_request が返った subtype を呼ばない）。 */
  setCapabilities(caps: ClaudeCapabilities | null): void;
  readonly capabilities: ClaudeCapabilities | null;
  /** stdout の 1 行を渡す。control の行（control_request / control_response / control_cancel_request）なら扱って true。 */
  handleLine(line: ClassifiedStreamLine): boolean;
  /** process の終了。待ちを全部 exited で解き、claude からの request の handler を abort する。以後の request は exited。 */
  close(reason?: string): void;
  /** 答えを待っている center の request の数。 */
  readonly pendingCount: number;
  /** handler が答えていない claude からの request の数。 */
  readonly incomingCount: number;
}

type Pending = {
  subtype: string;
  timer: NodeJS.Timeout;
  resolve: (r: ControlResult) => void;
  cleanup: () => void;
};

/**
 * error の答えが unsupported_request か。実測（claude 2.1.346）の形は
 * `{subtype:"error", error:"Unsupported control request subtype: <名>", error_code:"unsupported_request"}`。
 * error_code で見分け、subtype・error の文は予備。
 */
export function isUnsupportedResponse(response: { subtype: string; error?: unknown } & Loose): boolean {
  if (response.error_code === "unsupported_request") return true;
  // error_code が在る時はそれを正とし、文の一致では見ない
  if (response.error_code !== undefined && response.error_code !== null) return false;
  if (response.subtype === "unsupported_request") return true;
  const e = response.error;
  return typeof e === "string" && /unsupported[_ ]request|unsupported control request/i.test(e);
}

/** 一度 unsupported_request が返っても呼ぶ subtype（無いと何も始まらない物）。 */
const ALWAYS_CALLABLE = new Set(["initialize"]);

export function createControlChannel(o: ControlChannelOptions): ControlChannel {
  const log = o.log ?? (() => {});
  const timeouts: Record<string, number> = { initialize: DEFAULT_INITIALIZE_TIMEOUT_MS, ...(o.timeouts ?? {}) };
  const defaultTimeout = o.defaultTimeoutMs ?? DEFAULT_CONTROL_TIMEOUT_MS;
  const pending = new Map<string, Pending>();
  const incoming = new Map<string, AbortController>();
  let seq = 0;
  let closed = false;
  let closeReason: string | undefined;
  let caps: ClaudeCapabilities | null = null;

  const settle = (id: string, r: ControlResult) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    p.cleanup();
    p.resolve(r);
  };

  function request<T>(subtype: string, body: Loose = {}, opts: RequestOptions = {}): Promise<ControlResult<T>> {
    if (closed) return Promise.resolve({ ok: false, kind: "exited", subtype, message: closeReason });
    if (caps && !ALWAYS_CALLABLE.has(subtype) && caps.supports(subtype) === "no")
      return Promise.resolve({ ok: false, kind: "unsupported", subtype, message: "unsupported_request が返った subtype" });
    if (opts.signal?.aborted) return Promise.resolve({ ok: false, kind: "cancelled", subtype });
    const id = `c-${++seq}`;
    const sent = o.send({ type: "control_request", request_id: id, request: { ...body, subtype } });
    if (!sent) return Promise.resolve({ ok: false, kind: "not_sent", subtype });
    return new Promise<ControlResult<T>>((resolve) => {
      const ms = opts.timeoutMs ?? timeouts[subtype] ?? defaultTimeout;
      const onAbort = () => {
        o.send({ type: "control_cancel_request", request_id: id });
        settle(id, { ok: false, kind: "cancelled", subtype });
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        log(`control の答えが来ない: ${subtype} (${id}) ${ms}ms`);
        settle(id, { ok: false, kind: "timeout", subtype, message: `${ms}ms` });
      }, ms);
      pending.set(id, {
        subtype,
        timer,
        resolve: resolve as (r: ControlResult) => void,
        cleanup: () => opts.signal?.removeEventListener("abort", onAbort),
      });
    });
  }

  function writeReply(requestId: string, reply: ControlReply) {
    const response = reply.ok
      ? { subtype: "success", request_id: requestId, response: reply.response ?? {} }
      : { subtype: "error", request_id: requestId, error: reply.error };
    if (!o.send({ type: "control_response", response })) log(`control の返事を書けない (${requestId})`);
  }

  function onIncoming(line: StreamControlRequestLine) {
    const requestId = line.request_id;
    const subtype = line.request.subtype;
    if (closed) return;
    if (incoming.has(requestId)) {
      log(`同じ request_id の control_request が重ねて来た (${requestId})`);
      return;
    }
    if (!o.onRequest) {
      writeReply(requestId, { ok: false, error: `unsupported_request: ${subtype}` });
      return;
    }
    const ac = new AbortController();
    incoming.set(requestId, ac);
    let result: Promise<ControlReply>;
    try {
      result = Promise.resolve(o.onRequest({ requestId, subtype, request: line.request, signal: ac.signal }));
    } catch (err) {
      result = Promise.reject(err);
    }
    result.then(
      (reply) => {
        if (incoming.get(requestId) !== ac || ac.signal.aborted) return;
        incoming.delete(requestId);
        writeReply(requestId, reply);
      },
      (err) => {
        if (incoming.get(requestId) !== ac || ac.signal.aborted) return;
        incoming.delete(requestId);
        log(`control_request の handler が投げた: ${subtype} ${err instanceof Error ? err.name : "error"}`);
        writeReply(requestId, { ok: false, error: "handler failed" });
      },
    );
  }

  function handleLine(l: ClassifiedStreamLine): boolean {
    switch (l.kind) {
      case "control_response": {
        const r = l.line.response;
        const p = pending.get(r.request_id);
        if (!p) {
          log(`待っていない control_response (${r.request_id})`);
          return true;
        }
        if (r.subtype === "success") settle(r.request_id, { ok: true, response: r.response });
        else if (isUnsupportedResponse(r)) {
          caps?.markUnsupported(p.subtype);
          settle(r.request_id, { ok: false, kind: "unsupported", subtype: p.subtype, message: typeof r.error === "string" ? r.error : undefined });
        } else settle(r.request_id, { ok: false, kind: "error", subtype: p.subtype, message: typeof r.error === "string" ? r.error : r.subtype });
        return true;
      }
      case "control_request":
        onIncoming(l.line);
        return true;
      case "control_cancel_request": {
        const ac = incoming.get(l.line.request_id);
        if (ac) {
          incoming.delete(l.line.request_id);
          ac.abort();
        }
        return true;
      }
      case "unknown": {
        // request_id は在るが request.subtype が無い等の壊れた control_request。返事が無いと claude が待ち続けるので error を返す
        const raw = l.line as { type?: unknown; request_id?: unknown };
        if (raw.type === "control_request" && typeof raw.request_id === "string" && raw.request_id !== "") {
          log(`形の崩れた control_request (${raw.request_id})`);
          if (!closed) writeReply(raw.request_id, { ok: false, error: "malformed control_request" });
          return true;
        }
        return false;
      }
      default:
        return false;
    }
  }

  return {
    request,
    setCapabilities(c) {
      caps = c;
    },
    get capabilities() {
      return caps;
    },
    handleLine,
    close(reason) {
      if (closed) return;
      closed = true;
      closeReason = reason;
      for (const [id, p] of [...pending]) settle(id, { ok: false, kind: "exited", subtype: p.subtype, message: reason });
      for (const ac of incoming.values()) ac.abort();
      incoming.clear();
    },
    get pendingCount() {
      return pending.size;
    },
    get incomingCount() {
      return incoming.size;
    },
  };
}

/** initialize を送り、答えを読んで channel に覚えさせる（以後、無い機能は呼ばない）。失敗はそのまま返す。 */
export async function initializeControl(ch: ControlChannel, body: Loose = {}, opts?: RequestOptions): Promise<ControlResult<ClaudeCapabilities>> {
  const r = await ch.request("initialize", body, opts);
  if (!r.ok) return r;
  const caps = parseInitializeResponse(r.response);
  ch.setCapabilities(caps);
  return { ok: true, response: caps };
}
