/**
 * JAI の会話の子 process（session-child.ts。center 自身の `jai-session`）を起こす driver。
 * 子の中で jai-tui の SDK が動く。ここは子との 1 行 1 JSON と、process の起動・停止だけを持つ（橋の frame・hello・版の確かめは SDK の中）。
 * - start() は SDK の `query.ready`（会話の id）を待つ。失敗は投げずに結果で返す。
 * - 子 → 親の event は onEvent（SDK の JaiEvent のまま）、道具の許可の問いは onPermission、取り消しは onCancel。答えは permit()。
 * - 子の行を読めない・行が長すぎる時は fail closed: onProtocolError を呼び、子を止める。
 * - 止める: close を送る → stdin を閉じる → 猶予 → SIGTERM → 猶予 → SIGKILL。signal は子の process group（detached）へ。
 * - 子の stdin へは共通の口（runtime/process/child-stdin.ts。claude・codex の driver と同じ）で書く。子が stdin だけを閉じた・壊れた時は、
 *   最初の書き込みから false（node・bun とも）で、writable も false になる（届かない発言・interrupt を送れた扱いにしない）。
 * - 止めたのでなく落ちた時（signal で終わった時を含む）は、動いていた道具の command を止める（SDK は道具を別の process group で起こす。descendants.ts）。
 * - stderr の本文・行の中身は log に出さない（長さ・名前だけ）。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { createChildStdin } from "../../runtime/process/index.ts";
import type { JaiUsageReport } from "./context-usage.ts";
import { createDescendants, type Descendants, type ProcRow } from "./descendants.ts";
import type { JaiEvent, PermissionResult } from "./sdk-types.js";
import type { JaiStartCause } from "./start-failure.ts";
import type { JaiChildFatal, JaiChildIn, JaiChildOut, JaiChildStart, JaiPermissionAsk } from "./session-child.js";

export const DEFAULT_JAI_START_TIMEOUT_MS = 60_000;
export const DEFAULT_JAI_REQUEST_TIMEOUT_MS = 30_000;
/** 子の 1 行の上限（超えたら壊れた物として止める）。 */
export const JAI_CHILD_LINE_MAX = 32 * 1024 * 1024;

export type JaiSdkExit = { code: number | null; signal: NodeJS.Signals | null };
export type JaiSdkProtocolErrorCode = "invalid_json" | "invalid_object" | "line_too_long";

export type JaiSdkStartResult =
  | { ok: true; sessionId: string }
  /** error = SDK が失敗で答えた（hostKind は JaiHostError の kind・usage・run・internal）。 */
  | { ok: false; kind: "timeout" | "exited" | "not_sent" | "error"; hostKind?: string; code?: string; message?: string; cause?: JaiStartCause };

export type JaiSdkResult = { ok: true } | { ok: false; kind: "timeout" | "exited" | "not_sent" | "error"; code?: string; message?: string };

export interface JaiSdkDriverOptions {
  /** 子を起こす実行 file と引数（center 自身 + `jai-session`。test では node + 偽の script）。 */
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  onEvent?: (e: JaiEvent) => void;
  onPermission?: (p: JaiPermissionAsk) => void;
  onCancel?: (id: string) => void;
  /** 始まった後の致命の失敗（この後、子は終わる）。 */
  onFatal?: (f: JaiChildFatal) => void;
  /** 使用量の知らせ（形の違う物は渡さない）。 */
  onUsage?: (r: JaiUsageReport) => void;
  onProtocolError?: (code: JaiSdkProtocolErrorCode) => void;
  onExit?: (exit: JaiSdkExit) => void;
  onError?: (err: Error) => void;
  log?: (msg: string) => void;
  closeGraceMs?: number;
  killGraceMs?: number;
  /** test 用: process の一覧の取り方。 */
  listProcRows?: () => Promise<ProcRow[] | null>;
}

export interface JaiSdkDriver {
  readonly pid: number | undefined;
  readonly exited: JaiSdkExit | null;
  readonly writable: boolean;
  start(options: JaiChildStart, opts?: { timeoutMs?: number }): Promise<JaiSdkStartResult>;
  /** 発言を送る。送れたら true（受け付けの結果は event で来る）。 */
  input(id: string, text: string): boolean;
  interrupt(opts?: { timeoutMs?: number }): Promise<JaiSdkResult>;
  setModel(model: string | undefined, opts?: { timeoutMs?: number }): Promise<JaiSdkResult>;
  permit(id: string, result: PermissionResult): boolean;
  stop(): Promise<JaiSdkExit>;
  /** 控えている、実行子の子孫の pid（道具が動いている間だけ増える。test・log 用）。 */
  descendants(): number[];
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 子の使用量の行の形を確かめる。値は、数と run の情報が全部揃う時だけ。揃わない「測れない」は、分かる欄だけを渡す。 */
function usageReport(v: unknown): JaiUsageReport | null {
  if (!isRec(v)) return null;
  const count = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0;
  const runModel = v.runModel === null || typeof v.runModel === "string" ? v.runModel : undefined;
  const runAgeMs = count(v.runAgeMs) ? v.runAgeMs : undefined;
  if (v.measured === true) return count(v.usedTokens) && Number.isInteger(v.usedTokens) && runModel !== undefined && runAgeMs !== undefined ? { measured: true, usedTokens: v.usedTokens, runModel, runAgeMs } : null;
  return v.measured === false ? { measured: false, ...(runModel !== undefined ? { runModel } : {}), ...(runAgeMs !== undefined ? { runAgeMs } : {}) } : null;
}

export function startJaiSdkChild(o: JaiSdkDriverOptions): JaiSdkDriver {
  const log = o.log ?? (() => {});
  const child: ChildProcess = spawn(o.command, o.args, { cwd: o.cwd, env: o.env, stdio: ["pipe", "pipe", "pipe"], detached: true });
  let exited: JaiSdkExit | null = null;
  let leaderExit: JaiSdkExit | null = null;
  const stdin = createChildStdin(child, (code) => log(`JAI の子の stdin が壊れた: ${code}`));
  let stopArmed = false;
  let broken = false;
  let seq = 0;
  let startSent = false;
  let startWait: { resolve: (r: JaiSdkStartResult) => void; timer: NodeJS.Timeout } | null = null;
  const pending = new Map<string, { resolve: (r: JaiSdkResult) => void; timer: NodeJS.Timeout }>();
  const waiters: ((e: JaiSdkExit) => void)[] = [];
  const timers: NodeJS.Timeout[] = [];
  const decoder = new StringDecoder("utf8");
  const tree: Descendants | null = child.pid === undefined ? null : createDescendants({ root: child.pid, log, ...(o.killGraceMs !== undefined ? { killGraceMs: o.killGraceMs } : {}), ...(o.listProcRows ? { list: o.listProcRows } : {}) });
  let rest = "";

  function safe(fn: () => void, what: string) {
    try {
      fn();
    } catch (err) {
      log(`${what} が投げた: ${err instanceof Error ? err.name : "error"}`);
    }
  }

  const canWrite = (): boolean => !exited && stdin.open;

  function write(m: JaiChildIn): boolean {
    if (!canWrite()) return false;
    let line: string;
    try {
      line = `${JSON.stringify(m)}\n`;
    } catch {
      log(`子へ送れない: ${m.op}`);
      return false;
    }
    return stdin.write(line);
  }

  function settleStart(r: JaiSdkStartResult) {
    const w = startWait;
    if (!w) return;
    startWait = null;
    clearTimeout(w.timer);
    w.resolve(r);
  }

  function settle(rid: string, r: JaiSdkResult) {
    const p = pending.get(rid);
    if (!p) return;
    pending.delete(rid);
    clearTimeout(p.timer);
    p.resolve(r);
  }

  function ask(make: (rid: string) => JaiChildIn, timeoutMs: number | undefined): Promise<JaiSdkResult> {
    if (exited) return Promise.resolve({ ok: false, kind: "exited" });
    const rid = `r-${++seq}`;
    if (!write(make(rid))) return Promise.resolve({ ok: false, kind: "not_sent" });
    return new Promise<JaiSdkResult>((resolve) => {
      const timer = setTimeout(() => settle(rid, { ok: false, kind: "timeout" }), timeoutMs ?? DEFAULT_JAI_REQUEST_TIMEOUT_MS);
      pending.set(rid, { resolve, timer });
    });
  }

  function protocolFail(code: JaiSdkProtocolErrorCode) {
    if (broken) return;
    broken = true;
    log(`子の出力を読めない: ${code}`);
    if (o.onProtocolError) safe(() => o.onProtocolError!(code), "protocol error の受け手");
    void stop();
  }

  function handle(line: string) {
    if (line.trim() === "") return;
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      return protocolFail("invalid_json");
    }
    if (!isRec(v) || typeof v.t !== "string") return protocolFail("invalid_object");
    const m = v as JaiChildOut;
    switch (m.t) {
      case "event": {
        const e = m.event;
        if (!isRec(e) || typeof e.type !== "string") return protocolFail("invalid_object");
        if (e.type === "query.ready" && typeof e.sessionId === "string" && e.sessionId !== "") settleStart({ ok: true, sessionId: e.sessionId });
        if (e.type === "tool.started" && typeof e.toolUseID === "string") tree?.toolStarted(e.toolUseID);
        else if (e.type === "tool.finished" && typeof e.toolUseID === "string") tree?.toolFinished(e.toolUseID);
        else if (e.type === "run.completed" || e.type === "run.failed" || e.type === "run.cancelled" || e.type === "run.limitReached") tree?.runEnded();
        if (o.onEvent) safe(() => o.onEvent!(e), "event の受け手");
        return;
      }
      case "permission": {
        if (typeof m.id !== "string" || typeof m.toolName !== "string" || typeof m.toolUseID !== "string") return protocolFail("invalid_object");
        const { t: _t, ...p } = m;
        if (o.onPermission) safe(() => o.onPermission!({ ...p, input: isRec(p.input) ? p.input : {}, preview: typeof p.preview === "string" ? p.preview : "" }), "許可の問いの受け手");
        else write({ op: "permit", id: m.id, result: { behavior: "deny", message: "no handler" } });
        return;
      }
      case "cancel":
        if (typeof m.id === "string" && o.onCancel) safe(() => o.onCancel!(m.id), "取り消しの受け手");
        return;
      case "result":
        if (typeof m.rid !== "string") return;
        settle(m.rid, m.ok === true ? { ok: true } : { ok: false, kind: "error", ...(typeof m.code === "string" ? { code: m.code } : {}), ...(typeof m.message === "string" ? { message: m.message } : {}) });
        return;
      case "error": {
        const f: JaiChildFatal = { kind: typeof m.kind === "string" ? m.kind : "internal", ...(typeof m.code === "string" ? { code: m.code } : {}), message: typeof m.message === "string" ? m.message : "", ...(typeof m.cause === "string" ? { cause: m.cause } : {}), ...(m.at === "query" || m.at === "command" || m.at === "input" ? { at: m.at } : {}) };
        if (startWait) settleStart({ ok: false, kind: "error", hostKind: f.kind, ...(f.code ? { code: f.code } : {}), message: f.message, ...(f.cause ? { cause: f.cause } : {}) });
        else if (o.onFatal) safe(() => o.onFatal!(f), "致命の失敗の受け手");
        return;
      }
      case "usage": {
        const r = usageReport(m.report);
        if (r && o.onUsage) safe(() => o.onUsage!(r), "使用量の受け手");
        return;
      }
      case "end":
        return;
      default:
        // 新しい子の知らない行は読み飛ばす
        return;
    }
  }

  child.stdout?.on("data", (chunk: Buffer) => {
    if (broken) return;
    rest += decoder.write(chunk);
    for (;;) {
      const i = rest.indexOf("\n");
      if (i < 0) break;
      const line = rest.slice(0, i);
      rest = rest.slice(i + 1);
      handle(line);
      if (broken) return;
    }
    if (rest.length > JAI_CHILD_LINE_MAX) protocolFail("line_too_long");
  });
  child.stderr?.on("data", (chunk: Buffer) => log(`JAI の子の stderr: ${chunk.length} bytes`));
  child.on("error", (err) => {
    log(`JAI の子を起こせない: ${err.name}`);
    o.onError?.(err);
    finish({ code: null, signal: null });
  });
  child.on("exit", (code, signal) => {
    leaderExit = { code, signal };
    // close を送って自分で終わった時は、SDK が道具を片付けている。落ちた時・signal で終わった時だけ、残った command を止める
    void tree?.stop(!stopArmed || signal !== null);
  });
  child.on("close", (code, signal) => {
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

  function finish(e: JaiSdkExit) {
    if (exited) return;
    exited = e;
    if (!(stopArmed && groupAlive())) for (const t of timers) clearTimeout(t);
    settleStart({ ok: false, kind: "exited" });
    for (const rid of [...pending.keys()]) settle(rid, { ok: false, kind: "exited" });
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

  function stop(): Promise<JaiSdkExit> {
    if (exited) {
      if (groupAlive()) killGroup("SIGTERM");
      return Promise.resolve(exited);
    }
    const p = new Promise<JaiSdkExit>((r) => waiters.push(r));
    // 口が開いていれば close を送ってから閉じる（壊れていれば送らない。どちらでも停止の timer は下で 1 回だけ仕掛ける）
    write({ op: "close" });
    stdin.end();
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
    start(options, opts) {
      if (exited || child.pid === undefined) return Promise.resolve({ ok: false, kind: "exited" });
      if (startSent || !write({ op: "start", options })) return Promise.resolve({ ok: false, kind: "not_sent" });
      startSent = true;
      return new Promise<JaiSdkStartResult>((resolve) => {
        const timer = setTimeout(() => settleStart({ ok: false, kind: "timeout" }), opts?.timeoutMs ?? DEFAULT_JAI_START_TIMEOUT_MS);
        startWait = { resolve, timer };
      });
    },
    input: (id, text) => write({ op: "input", id, text }),
    interrupt: (opts) => ask((rid) => ({ op: "interrupt", rid }), opts?.timeoutMs),
    setModel: (model, opts) => ask((rid) => ({ op: "setModel", rid, ...(model !== undefined ? { model } : {}) }), opts?.timeoutMs),
    permit: (id, result) => write({ op: "permit", id, result }),
    stop,
    descendants: () => tree?.pids() ?? [],
  };
}
