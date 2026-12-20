/**
 * 契約の対話の側（Claude）。stream driver・control channel・normalize を包んで AgentHandle にするだけで、新しい動きは足さない。
 * - 許可の問い（can_use_tool）は deps.approval へ渡す。run の終了・中断（signal）は問いの signal に伝える。
 * - 認証の home・env は request.env をそのまま子へ渡す（足し引きしない。親の claude の印を外すのは driver の今の動き）。
 * - 失敗は契約の error の code に対応させる（実行 file が無い = executable_missing、認証切れ = auth_missing、
 *   session が無い = session_missing、子の異常終了 = crashed）。
 * center の supervisor はまだこれを使わない（#8 で切り替える）。
 */
import type { AgentDeps, AgentHandle, McpServerDef, RunRequest, RunInput } from "@agent-hand/bantou-agent-runtime";
import type { RunEnd, RunErrorCode, RuntimeEvent } from "@agent-hand/bantou-agent-runtime";
import { randomUUID } from "node:crypto";
import { createControlChannel, type ControlChannel } from "./control-channel.ts";
import { AUTH_RE } from "./errors.ts";
import { createNormalizer } from "./normalize.ts";
import { startClaudeStream, type ClaudeStreamDriver, type ClaudeStreamExit } from "./stream-driver.ts";

export type InteractiveDeps = AgentDeps & {
  /** claude の実行 file（解決済み）。無ければ `resolveClaude` で start の中で解く。 */
  claudePath?: string;
  /** 実行 file を解く（plugin が 1 つの口から渡す）。null = 見つからない。 */
  resolveClaude?: () => Promise<string | null>;
  /** 実行 file の前に足す引数（test で偽の script を node に渡す等）。 */
  prefixArgs?: string[];
};

const SESSION_RE = /no conversation found/i;

function mcpConfigOf(defs: McpServerDef[] | undefined): string | null {
  if (!defs || defs.length === 0) return null;
  const mcpServers: Record<string, unknown> = {};
  for (const { name, ...rest } of defs) mcpServers[name] = rest;
  return JSON.stringify({ mcpServers });
}

export function startInteractive(deps: InteractiveDeps, request: RunRequest, signal: AbortSignal): AgentHandle {
  const startedAt = Date.now();
  const queue: RuntimeEvent[] = [];
  const waiters: ((r: IteratorResult<RuntimeEvent>) => void)[] = [];
  let ended = false;
  let closing = false;
  let sessionId = request.resumeRef;
  let finalText: string | undefined;
  let failure: { code: RunErrorCode; message: string } | undefined;
  let spawnError: Error | undefined;
  let stderrTail = "";
  const normalizer = createNormalizer({ sessionId: sessionId ?? "" });
  const abort = new AbortController();
  let channel: ControlChannel | undefined;
  let driver: ClaudeStreamDriver | undefined;

  const emit = (e: RuntimeEvent) => {
    if (ended) return;
    if (e.kind === "run_end") ended = true;
    const w = waiters.shift();
    if (w) w({ value: e, done: false });
    else queue.push(e);
    if (ended) for (const x of waiters.splice(0)) x({ value: undefined, done: true });
  };

  const finish = (exit: ClaudeStreamExit | null) => {
    if (ended) return;
    for (const o of normalizer.closeRunning()) if (o.type === "event") emit(bodyOf(o.event));
    abort.abort();
    channel?.close("exit");
    let result: RunEnd["result"];
    const base = { ...(sessionId ? { providerSessionId: sessionId } : {}), ...(finalText !== undefined ? { finalText } : {}), durationMs: Date.now() - startedAt };
    if (spawnError) {
      const missing = (spawnError as NodeJS.ErrnoException).code === "ENOENT";
      result = { ...base, outcome: "error", error: { code: missing ? "executable_missing" : "crashed", message: `claude を起こせない: ${spawnError.name}` } };
    } else if (closing || signal.aborted) {
      result = { ...base, outcome: "cancelled", signal: exit?.signal ?? null };
    } else if (failure) {
      result = { ...base, outcome: "error", error: failure };
    } else if (exit && exit.code !== 0) {
      const text = stderrTail;
      const code: RunErrorCode = AUTH_RE.test(text) ? "auth_missing" : SESSION_RE.test(text) ? "session_missing" : "crashed";
      result = { ...base, outcome: "error", signal: exit.signal, error: { code, message: `claude が異常終了した (code=${exit.code} signal=${exit.signal})` } };
    } else {
      result = { ...base, outcome: "ok" };
    }
    emit({ kind: "run_end", result });
  };

  const bodyOf = (e: { at: number; sessionId: string } & Record<string, unknown>): RuntimeEvent => {
    const { at: _a, sessionId: _s, ...body } = e;
    return body as unknown as RuntimeEvent;
  };

  const start = async () => {
    // 解決の口（resolveClaude）が返した物は存在を確かめ済み。claudePath を直接渡された時だけ fs で確かめる。
    const claudePath = deps.claudePath ?? (await deps.resolveClaude?.().catch(() => null)) ?? null;
    if (closing || ended) return; // 起こす前に close・abort された: 子を起こさない
    if (!claudePath || (deps.claudePath !== undefined && !(await deps.fs.exists(claudePath).catch(() => true)))) {
      spawnError = Object.assign(new Error("not found"), { code: "ENOENT" });
      return finish(null);
    }
    driver = startClaudeStream({
      claudePath,
      cwd: request.cwd,
      env: request.env,
      prefixArgs: deps.prefixArgs,
      stream: {
        ...(request.resumeRef ? { resume: request.resumeRef } : {}),
        permissionMode: request.permissionPolicy.mode,
        ...(request.modelValue ? { model: request.modelValue } : {}),
        ...(request.instructions ? { appendSystemPrompt: request.instructions } : {}),
        mcpConfig: mcpConfigOf(request.mcpServers),
      },
      onLine: (line) => {
        if (channel?.handleLine(line)) return;
        if (line.kind === "system" && line.line.subtype === "init" && typeof line.line.session_id === "string") sessionId = line.line.session_id;
        if (line.kind === "result") {
          if (typeof line.line.session_id === "string") sessionId = line.line.session_id;
          if (typeof line.line.result === "string") finalText = line.line.result;
          const sub = line.line.subtype;
          if (line.line.is_error === true || (typeof sub === "string" && sub !== "success")) {
            const t = typeof line.line.result === "string" && line.line.result.trim() !== "" ? line.line.result.trim()
              : Array.isArray(line.line.errors) ? line.line.errors.filter((x): x is string => typeof x === "string").join("; ") : "";
            const msg = t || "claude が error の result を返した";
            failure = { code: AUTH_RE.test(msg) ? "auth_missing" : "provider_error", message: msg };
          }
        }
        for (const o of normalizer.push(line)) {
          if (o.type !== "event") continue;
          if (o.event.kind === "notice" && o.event.code === "auth_required") failure = { code: "auth_missing", message: o.event.text };
          emit(bodyOf(o.event));
        }
      },
      onExit: (e) => finish(e),
      onError: (e) => {
        spawnError = e;
      },
      onStderr: (t) => {
        stderrTail = (stderrTail + t).slice(-2000);
      },
      closeGraceMs: request.closeGraceMs,
    });
    channel = createControlChannel({
      send: (v) => driver!.send(v),
      onRequest: async (req) => {
        if (req.subtype !== "can_use_tool") return { ok: false, error: `unsupported: ${req.subtype}` };
        const body = req.request as { tool_name?: string; input?: unknown };
        const askId = req.requestId;
        const merged = new AbortController();
        const fwd = () => merged.abort();
        req.signal.addEventListener("abort", fwd, { once: true });
        abort.signal.addEventListener("abort", fwd, { once: true });
        try {
          const d = await deps.approval({ askId, toolName: String(body.tool_name ?? ""), input: body.input, mode: request.mode, signal: merged.signal });
          if (d.decision === "allow") return { ok: true, response: { behavior: "allow", updatedInput: body.input ?? {} } };
          return { ok: true, response: { behavior: "deny", message: d.reason || "denied" } };
        } catch {
          return { ok: true, response: { behavior: "deny", message: "approval failed" } };
        } finally {
          req.signal.removeEventListener("abort", fwd);
          abort.signal.removeEventListener("abort", fwd);
        }
      },
      log: (m) => deps.logger.debug(m),
    });
    deliver(request.input);
  };

  const deliver = (input: RunInput): boolean =>
    driver?.send({ type: "user", message: { role: "user", content: input.text }, parent_tool_use_id: null, session_id: sessionId ?? "", uuid: randomUUID() }) ?? false;

  const stop = async () => {
    if (closing) return;
    closing = true;
    if (driver) await driver.stop();
    else finish(null);
  };

  const onAbort = () => void stop();
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  const ready = start().catch((e) => {
    failure = { code: "crashed", message: e instanceof Error ? e.name : "error" };
    finish(null);
  });

  return {
    events: {
      [Symbol.asyncIterator]() {
        return {
          next: () => {
            const q = queue.shift();
            if (q) return Promise.resolve({ value: q, done: false });
            if (ended) return Promise.resolve({ value: undefined, done: true });
            return new Promise((r) => waiters.push(r));
          },
        };
      },
    },
    async send(input) {
      await ready;
      if (!deliver(input)) throw new Error("run_closed");
    },
    async interrupt() {
      await ready;
      await channel?.request("interrupt");
    },
    async setModel(modelValue) {
      await ready;
      await channel?.request("set_model", modelValue ? { model: modelValue } : {});
    },
    async close() {
      await ready;
      await stop();
    },
  };
}
