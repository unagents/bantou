/** Session-local SDK host. Only bantou messages cross this process boundary; SDK IPC stays inside the SDK. */
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { jaiAuthOptions } from "./auth-options.js";
import { loadJaiSdk } from "./sdk.js";
import { createJaiUsageProbe, type JaiUsageReport } from "./context-usage.ts";
import { JaiStartError, jaiStartCauseOf, type JaiFatalAt, type JaiStartCause } from "./start-failure.ts";
import type { JaiEvent, JaiQuery, JaiStartOptions, JaiUserInput, PermissionResult } from "./sdk-types.js";

/** 親 → 子の start に載せる SDK の options（関数・process 内の物は子が足す。MCP は stdio の定義だけ）。 */
export type JaiChildStart = JaiStartOptions;
/** 子 → 親の道具の許可の問い（id は子が振る。答えは permit で返す）。 */
export type JaiPermissionAsk = { id: string; toolName: string; input: Record<string, unknown>; toolUseID: string; runId?: string; subrunId?: string; preview: string };
/** 子 → 親の致命の失敗（kind は SDK の JaiHostError の kind、他は internal）。 */
export type JaiChildFatal = { kind: string; code?: string; message: string; /** 失敗が起きた場所（実行子が決めた語）。 */ at?: JaiFatalAt; /** 起動の失敗の原因（実行子が分かった時だけ）。 */ cause?: JaiStartCause };
/** 親 → 子の 1 行。 */
export type JaiChildIn =
  | { op: "start"; options: JaiChildStart }
  | { op: "input"; id: string; text: string }
  | { op: "interrupt"; rid: string }
  | { op: "setModel"; rid: string; model?: string }
  | { op: "permit"; id: string; result: PermissionResult }
  | { op: "close" };
/** 子 → 親の 1 行。 */
export type JaiChildOut =
  | { t: "event"; event: JaiEvent }
  | ({ t: "permission" } & JaiPermissionAsk)
  | { t: "cancel"; id: string }
  | { t: "result"; rid: string; ok: boolean; kind?: string; code?: string; message?: string }
  | ({ t: "error" } & JaiChildFatal)
  /** 直近のメインの 1 リクエストの実測の入力（検証済み。SDK の生の答えは載せない）。run の終わりの後に 1 回。 */
  | { t: "usage"; report: JaiUsageReport }
  | { t: "end" };

class InputQueue implements AsyncIterable<JaiUserInput> {
  private values: JaiUserInput[] = [];
  private wake: (() => void) | undefined;
  private ended = false;
  push(input: JaiUserInput): boolean {
    if (this.ended) return false;
    this.values.push(input);
    this.wake?.();
    return true;
  }
  close(): void { this.ended = true; this.wake?.(); }
  async *[Symbol.asyncIterator](): AsyncGenerator<JaiUserInput> {
    while (true) {
      const input = this.values.shift();
      if (input) { yield input; continue; }
      if (this.ended) return;
      await new Promise<void>((resolve) => { this.wake = resolve; });
      this.wake = undefined;
    }
  }
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const errorOf = (e: unknown): { kind: string; code?: string; message: string } => {
  const x = e as { kind?: unknown; code?: unknown; message?: unknown } | null;
  return {
    kind: typeof x?.kind === "string" ? x.kind : "internal",
    ...(typeof x?.code === "string" ? { code: x.code } : {}),
    message: typeof x?.message === "string" ? x.message : "JAI SDK failed",
  };
};

export async function runJaiSessionChild(): Promise<number> {
  const inputs = new InputQueue();
  const abort = new AbortController();
  const permissions = new Map<string, (result: PermissionResult) => void>();
  let query: JaiQuery | undefined;
  let starting = false;
  let closing = false;
  let ended = false;
  let failed = false;
  let permissionSeq = 0;
  /** 会話が始まる（最初の event）までの失敗だけに、起動の失敗の原因を付ける。 */
  let ready = false;
  let given: { project: boolean; cwdMissing: boolean } = { project: false, cwdMissing: false };
  const send = (message: object): void => {
    if (!process.stdout.destroyed) process.stdout.write(JSON.stringify(message) + "\n");
  };
  /** 使用量の取得（Issue #23）。この会話に 1 つ。run の始めのモデルと時刻を控え、終わりに 1 回だけ取る（run の終わりを待たせない）。 */
  const usage = createJaiUsageProbe({ emit: (report) => { if (!closing && !ended) send({ t: "usage", report }); } });
  /** 今この会話に設定されているモデルの値（既定のままなら null）。 */
  let model: string | null = null;
  let run: { id: string; model: string | null; startedAtMs: number } | null = null;
  const watchUsage = (event: JaiEvent): void => {
    if (event.type === "run.started") run = { id: event.runId, model, startedAtMs: Date.now() };
    else if (event.type === "run.completed" || event.type === "run.failed" || event.type === "run.cancelled" || event.type === "run.limitReached") {
      if (run?.id === event.runId) usage.onRunEnd(event.runId, query, { model: run.model, startedAtMs: run.startedAtMs });
      run = null;
    }
  };
  const denyAll = (): void => {
    for (const finish of permissions.values()) finish({ behavior: "deny", message: "Session closed" });
    permissions.clear();
  };
  const close = (): void => {
    if (closing) return;
    closing = true;
    usage.advance(); // 止めた後の答えは使わない
    denyAll();
    inputs.close();
    query?.close();
    abort.abort();
  };
  const end = (): void => {
    if (ended) return;
    ended = true;
    denyAll();
    send({ t: "end" });
    lines.close();
    process.stdin.pause();
  };
  const fatal = (e: unknown, at: JaiFatalAt = "command"): void => {
    if (ended) return;
    failed = true;
    const err = errorOf(e);
    const cause = ready ? undefined : e instanceof JaiStartError ? e.startCause : jaiStartCauseOf(err, given);
    send({ t: "error", ...err, ...(cause ? { cause } : {}), at });
    close();
    end();
  };
  const start = async (options: Record<string, unknown>): Promise<void> => {
    if (starting || closing) throw new Error("Session already started or closed");
    starting = true;
    const sdk = await loadJaiSdk();
    if (closing) { end(); return; }
    const opts = jaiAuthOptions(options as JaiStartOptions);
    model = opts.model ?? null;
    if (opts.resume !== undefined) usage.advance();
    given = { project: typeof opts.project === "string" && opts.project !== "", cwdMissing: typeof opts.cwd === "string" && !existsSync(opts.cwd) };
    query = sdk.query({
      prompt: inputs,
      options: {
        ...opts,
        abortController: abort,
        stderr: (data: string) => { process.stderr.write(data); },
        canUseTool: (toolName, input, extra) => new Promise<PermissionResult>((resolve) => {
          if (closing || extra.signal.aborted) { resolve({ behavior: "deny", message: "Session closed" }); return; }
          const id = `p-${++permissionSeq}`;
          let settled = false;
          const finish = (result: PermissionResult): void => {
            if (settled) return;
            settled = true;
            permissions.delete(id);
            extra.signal.removeEventListener("abort", cancel);
            resolve(result);
          };
          const cancel = (): void => {
            send({ t: "cancel", id });
            finish({ behavior: "deny", message: "Permission request cancelled" });
          };
          permissions.set(id, finish);
          extra.signal.addEventListener("abort", cancel, { once: true });
          send({ t: "permission", id, toolName, input, toolUseID: extra.toolUseID, runId: extra.runId, ...(extra.subrunId ? { subrunId: extra.subrunId } : {}), preview: extra.preview });
        }),
      },
    });
    try {
      for await (const event of query) {
        ready = true;
        send({ t: "event", event });
        watchUsage(event);
      }
    } catch (e) {
      if (!closing) { fatal(e, "query"); return; }
    } finally {
      query.close();
    }
    end();
  };
  const command = async (message: unknown): Promise<void> => {
    if (!record(message) || typeof message.op !== "string") throw new Error("Invalid session command");
    if (message.op === "close") { close(); if (!query) end(); return; }
    if (message.op === "start") {
      if (!record(message.options) || typeof message.options.agent !== "string" || !message.options.agent) throw new Error("Missing SDK agent");
      await start(message.options);
      return;
    }
    if (message.op === "permit") {
      if (typeof message.id !== "string" || !record(message.result)) throw new Error("Invalid permission response");
      const result = message.result;
      if (result.behavior !== "allow" && !(result.behavior === "deny" && typeof result.message === "string")) throw new Error("Invalid permission behavior");
      if (result.updatedInput !== undefined && !record(result.updatedInput)) throw new Error("Invalid updatedInput");
      permissions.get(message.id)?.(result as PermissionResult);
      return;
    }
    if (message.op === "input") {
      if (!starting || closing || typeof message.id !== "string" || typeof message.text !== "string") throw new Error("Invalid input or session state");
      if (!inputs.push({ id: message.id, text: message.text, delivery: "next" })) throw new Error("Input closed");
      return;
    }
    if (message.op !== "interrupt" && message.op !== "setModel") throw new Error("Unknown session command");
    if (typeof message.rid !== "string") throw new Error("Missing control request id");
    try {
      if (!query || closing) throw new Error("Session not ready");
      if (message.op === "interrupt") await query.interrupt();
      else {
        if (message.model !== undefined && typeof message.model !== "string") throw new Error("Invalid model");
        await query.setModel(message.model as string | undefined);
        model = (message.model as string | undefined) ?? null;
      }
      send({ t: "result", rid: message.rid, ok: true });
    } catch (e) {
      send({ t: "result", rid: message.rid, ok: false, ...errorOf(e) });
    }
  };
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (ended || !line.trim()) return;
    if (Buffer.byteLength(line) > 8 * 1024 * 1024) { fatal(new Error("Session command too large"), "input"); return; }
    let message: unknown;
    try { message = JSON.parse(line); } catch { fatal(new Error("Invalid session JSON"), "input"); return; }
    void command(message).catch((e) => fatal(e, "command"));
  });
  lines.on("close", () => { close(); if (!query) end(); });
  process.stdout.on("error", close);
  await new Promise<void>((resolve) => {
    const timer = setInterval(() => { if (ended) { clearInterval(timer); resolve(); } }, 20);
  });
  return failed ? 1 : 0;
}
