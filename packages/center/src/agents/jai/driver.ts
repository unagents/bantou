/**
 * JAI の橋（jai-agent-sdk の jai-host。1 行 1 JSON の frame。契約は docs/contract-ipc.md）を子 process で起こす driver。
 * conversation/codex-app-server-driver.ts と同じ形（起動・行・停止）。行の切り出しは jsonl.ts、形の検証は protocol.ts。
 * - center → 橋の request は request() で送り、同じ id の response を待つ（投げずに `JaiRequestResult` で返す）。hello は hello()。
 * - 橋 → center の event は onEvent、request（permission.request・callback.cancel）は onRequest に渡す。答えは respond()。
 *   知らない event の type は onUnknownType（落とさず読み飛ばす）、形の違う物は onInvalid。知らない method には unknownMethod を返す。
 * - JSON でない行・上限超え・途中で切れた行・frame の形でない行・版の違う frame は fail closed: onProtocolError を呼び、橋を止める。
 * - 止める: close を送る → stdin を閉じる → 猶予 → SIGTERM → 猶予 → SIGKILL。signal は子の process group（detached）へ。
 * - stderr の本文・frame の中身は log に出さない（長さ・type・method の名前だけ）。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { encodeJaiJsonl, JaiJsonlDecoder, JaiJsonlError, type JaiJsonlErrorCode } from "./jsonl.js";
import {
  JAI_PROTOCOL_VERSION,
  JAI_SDK_VERSION,
  jaiErrorFrame,
  jaiOkFrame,
  jaiRequestFrame,
  parseJaiFrame,
  parseJaiHello,
  parseJaiHostEvent,
  parseJaiHostRequest,
  parseJaiResponse,
  type JaiHello,
  type JaiHostEvent,
  type JaiHostRequest,
} from "./protocol.js";

export const DEFAULT_JAI_HELLO_TIMEOUT_MS = 10_000;
export const DEFAULT_JAI_REQUEST_TIMEOUT_MS = 30_000;

export type JaiBridgeExit = { code: number | null; signal: NodeJS.Signals | null };

export type JaiRequestResult =
  | { ok: true; result: Record<string, unknown> }
  /** error = 橋がエラーで答えた（code は契約 6 章）。message は橋の文（秘密は入らない約束だが、設定の値を写し得るので出す側が選ぶ）。 */
  | { ok: false; kind: "timeout" | "exited" | "not_sent" | "error"; code?: string; message?: string };

export type JaiHelloResult =
  | { ok: true; hello: JaiHello }
  /** unsupported_protocol = 共通の版が無い（橋が version で断った、または答えの版がこの center の話せない版）。 */
  | { ok: false; kind: "timeout" | "exited" | "not_sent" | "unsupported_protocol" | "error"; protocol?: number; code?: string };

export interface JaiBridgeDriverOptions {
  /** 橋の実行 file（test では node）。 */
  bridgePath: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** 橋の引数の前に足す引数（test で偽の script を node に渡す等）。 */
  prefixArgs?: string[];
  extraArgs?: string[];
  onEvent?: (e: JaiHostEvent) => void;
  /** 橋からの request。受け手が無い時は internal のエラーで答える。 */
  onRequest?: (r: JaiHostRequest) => void;
  /** この版の center が知らない event の type・request の method（名前だけ）。 */
  onUnknownType?: (type: string) => void;
  /** 知っている type・method だが形が違う（名前だけ。名前の無い物は null）。 */
  onInvalid?: (type: string | null) => void;
  /** 行・frame として読めなかった（jsonl.ts の code）。この後、橋は止まる。 */
  onProtocolError?: (code: JaiJsonlErrorCode) => void;
  onExit?: (exit: JaiBridgeExit) => void;
  onError?: (err: Error) => void;
  log?: (msg: string) => void;
  closeGraceMs?: number;
  killGraceMs?: number;
}

export interface JaiBridgeDriver {
  readonly pid: number | undefined;
  readonly exited: JaiBridgeExit | null;
  /** 今 frame を書けるか（終了後・stdin が閉じた後は false）。 */
  readonly writable: boolean;
  /** request を送り、response を待つ。 */
  request(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<JaiRequestResult>;
  /** 橋の request に答える。送れたら true。 */
  respond(id: string, result: Record<string, unknown>): boolean;
  respondError(id: string, code: string, message: string): boolean;
  /** hello を送り、版を確かめる。 */
  hello(opts?: { timeoutMs?: number }): Promise<JaiHelloResult>;
  stop(): Promise<JaiBridgeExit>;
}

export function startJaiBridge(o: JaiBridgeDriverOptions): JaiBridgeDriver {
  const log = o.log ?? (() => {});
  const args = [...(o.prefixArgs ?? []), ...(o.extraArgs ?? [])];
  const child: ChildProcess = spawn(o.bridgePath, args, { cwd: o.cwd, env: o.env, stdio: ["pipe", "pipe", "pipe"], detached: true });
  let exited: JaiBridgeExit | null = null;
  let leaderExit: JaiBridgeExit | null = null;
  let stdinOpen = true;
  let stopArmed = false;
  /** 行として読めない物が来た（以降の出力は読まない）。 */
  let broken = false;
  let seq = 0;
  const pending = new Map<string, { resolve: (r: JaiRequestResult) => void; timer: NodeJS.Timeout }>();
  const decoder = new JaiJsonlDecoder();
  const waiters: ((e: JaiBridgeExit) => void)[] = [];
  const timers: NodeJS.Timeout[] = [];

  function safe(fn: () => void, what: string) {
    try {
      fn();
    } catch (err) {
      log(`${what} が投げた: ${err instanceof Error ? err.name : "error"}`);
    }
  }

  const canWrite = (): boolean => !exited && stdinOpen && !!child.stdin && !child.stdin.destroyed;

  function write(value: Record<string, unknown>, what: string): boolean {
    if (!canWrite()) return false;
    let buf: Buffer;
    try {
      buf = encodeJaiJsonl(value);
    } catch (err) {
      log(`橋へ送れない: ${what} ${err instanceof JaiJsonlError ? err.code : "error"}`);
      return false;
    }
    child.stdin!.write(buf);
    return true;
  }

  function settle(id: string, r: JaiRequestResult) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(r);
  }

  function request(method: string, params: Record<string, unknown> = {}, opts?: { timeoutMs?: number }): Promise<JaiRequestResult> {
    if (exited) return Promise.resolve({ ok: false, kind: "exited" });
    const id = `s-${++seq}`;
    if (!write(jaiRequestFrame(id, method, params), method)) return Promise.resolve({ ok: false, kind: "not_sent" });
    return new Promise<JaiRequestResult>((resolve) => {
      const timer = setTimeout(() => settle(id, { ok: false, kind: "timeout" }), opts?.timeoutMs ?? DEFAULT_JAI_REQUEST_TIMEOUT_MS);
      pending.set(id, { resolve, timer });
    });
  }

  function invalid(type: string | null) {
    if (o.onInvalid) safe(() => o.onInvalid!(type), "形の違う frame の受け手");
  }

  function handleFrame(value: Record<string, unknown>) {
    const f = parseJaiFrame(value);
    if (!f || f.protocolVersion !== JAI_PROTOCOL_VERSION) {
      protocolFail("invalid_object");
      void stop();
      return;
    }
    if (f.kind === "response") {
      const r = parseJaiResponse(f.payload);
      if (!r) return invalid("response");
      // 対応する request の無い response は、状態を変えずに捨てる（契約 1 章）
      if (!pending.has(f.id)) return log("対応する request の無い response を捨てた");
      settle(f.id, r.ok ? { ok: true, result: r.result } : { ok: false, kind: "error", code: r.code, message: r.message });
      return;
    }
    if (f.kind === "event") {
      const r = parseJaiHostEvent(f.payload);
      if (r.ok) {
        if (o.onEvent) safe(() => o.onEvent!(r.event), "event の受け手");
      } else if (r.reason === "unknown_type") {
        if (o.onUnknownType) safe(() => o.onUnknownType!(r.type ?? ""), "知らない type の受け手");
      } else invalid(r.type);
      return;
    }
    const r = parseJaiHostRequest(f.id, f.payload);
    if (r.ok) {
      if (o.onRequest) safe(() => o.onRequest!(r.request), "request の受け手");
      else write(jaiErrorFrame(f.id, "internal", "no handler"), "response");
      return;
    }
    if (r.reason === "unknown_method") {
      write(jaiErrorFrame(f.id, r.method === "appTool.invoke" ? "unknownRegistration" : "unknownMethod", "unsupported"), "response");
      if (o.onUnknownType) safe(() => o.onUnknownType!(r.method ?? ""), "知らない method の受け手");
      return;
    }
    write(jaiErrorFrame(f.id, "internal", "invalid params"), "response");
    invalid(r.method);
  }

  function protocolFail(code: JaiJsonlErrorCode) {
    if (broken) return;
    broken = true;
    log(`橋の出力を読めない: ${code}`);
    if (o.onProtocolError) safe(() => o.onProtocolError!(code), "protocol error の受け手");
  }

  child.stdout?.on("data", (chunk: Buffer) => {
    if (broken) return;
    let frames: Record<string, unknown>[];
    try {
      frames = decoder.push(chunk);
    } catch (err) {
      protocolFail(err instanceof JaiJsonlError ? err.code : "invalid_json");
      void stop();
      return;
    }
    for (const f of frames) {
      if (broken) break;
      handleFrame(f);
    }
  });
  child.stdout?.on("end", () => {
    if (broken) return;
    try {
      decoder.finish();
    } catch (err) {
      protocolFail(err instanceof JaiJsonlError ? err.code : "incomplete_frame");
    }
  });
  child.stderr?.on("data", (chunk: Buffer) => log(`橋の stderr: ${chunk.length} bytes`));
  child.stdin?.on("error", () => {
    stdinOpen = false;
  });
  child.on("error", (err) => {
    log(`橋を起こせない: ${err.name}`);
    o.onError?.(err);
    finish({ code: null, signal: null });
  });
  child.on("exit", (code, signal) => {
    stdinOpen = false;
    leaderExit = { code, signal };
  });
  child.on("close", (code, signal) => {
    stdinOpen = false;
    finish(leaderExit ?? { code, signal });
  });

  function groupAlive(): boolean {
    if (child.pid === undefined) return false;
    try {
      process.kill(-child.pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  function finish(e: JaiBridgeExit) {
    if (exited) return;
    exited = e;
    if (!(stopArmed && groupAlive())) for (const t of timers) clearTimeout(t);
    for (const id of [...pending.keys()]) settle(id, { ok: false, kind: "exited" });
    safe(() => o.onExit?.(e), "終了の受け手");
    for (const w of waiters.splice(0)) w(e);
  }

  function killGroup(sig: NodeJS.Signals) {
    if (child.pid === undefined) return;
    try {
      process.kill(-child.pid, sig);
    } catch {
      if (exited || leaderExit) return;
      try {
        child.kill(sig);
      } catch {
        /* 居ない */
      }
    }
  }

  function stop(): Promise<JaiBridgeExit> {
    if (exited) {
      if (groupAlive()) killGroup("SIGTERM");
      return Promise.resolve(exited);
    }
    const p = new Promise<JaiBridgeExit>((r) => waiters.push(r));
    if (stdinOpen) {
      // 答えは待たない（橋は close の答えの後に query.closed を出して終わる。stdin の終わりでも終わる）
      write(jaiRequestFrame(`s-${++seq}`, "close", {}), "close");
      stdinOpen = false;
      child.stdin?.end();
    }
    if (!stopArmed) {
      stopArmed = true;
      timers.push(
        setTimeout(() => {
          killGroup("SIGTERM");
          timers.push(setTimeout(() => killGroup("SIGKILL"), o.killGraceMs ?? 3000));
        }, o.closeGraceMs ?? 5000),
      );
    }
    return p;
  }

  return {
    get pid() {
      return child.pid;
    },
    get exited() {
      return exited;
    },
    get writable() {
      return canWrite();
    },
    request,
    respond: (id, result) => write(jaiOkFrame(id, result), "response"),
    respondError: (id, code, message) => write(jaiErrorFrame(id, code, message), "response"),
    async hello(opts) {
      const r = await request("hello", { sdkVersion: JAI_SDK_VERSION, protocolVersions: [JAI_PROTOCOL_VERSION], capabilities: [] }, { timeoutMs: opts?.timeoutMs ?? DEFAULT_JAI_HELLO_TIMEOUT_MS });
      if (!r.ok) {
        if (r.kind !== "error") return { ok: false, kind: r.kind };
        return r.code === "version" ? { ok: false, kind: "unsupported_protocol" } : { ok: false, kind: "error", ...(r.code ? { code: r.code } : {}) };
      }
      const h = parseJaiHello(r.result);
      if (!h) return { ok: false, kind: "error", code: "invalid_hello" };
      return h.protocolVersion === JAI_PROTOCOL_VERSION ? { ok: true, hello: h } : { ok: false, kind: "unsupported_protocol", protocol: h.protocolVersion };
    },
    stop,
  };
}
