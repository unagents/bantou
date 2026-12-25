import { assertJaiLaunchInput } from "./launch-input.js";
/** worker の 1 run: 実行子を起こす → query → 終端ちょうど 1 回 → 実行子を止める。許可の問いは host に問わず、permissionPolicy に明示された MCP の道具だけを通す（他は断る）。 */
import { AgentRuntimeError, type AgentHandle, type RunErrorCode, type RunRequest } from "../../runtime/index.ts";
import type { RunEnd, RuntimeEvent } from "../../runtime/events.ts";
import { codeOfNotice, denyAll, EventQueue, makeSession, toRuntime, type JaiRunDeps } from "./common.js";
import { DEFAULT_JAI_TURN_START_TIMEOUT_MS } from "./session.js";

/** outputSchema を追加の指示に足す文（1 か所）。SDK に構造化の結果の option が在るかは非公開で確かめられないので、文で頼む。 */
export const jaiSchemaInstruction = (schema: Record<string, unknown>): string =>
  `最後の返答は、次の JSON schema に合う JSON だけにしてください（前後に説明や code fence を付けない）。\n${JSON.stringify(schema)}`;

/**
 * worker の許可の問いの答え。RunRequest の permissionPolicy に明示された MCP の道具だけを通す（mode は見ない。auto でも通さない）。
 * - 道具の名前は SDK が `mcp__<server>__<tool>` と作る。SDK は host の設定の MCP も足すので、実際に付く server の集合はここからは分からない。
 * - そのため境目が 1 通りにしか読めない名前だけを扱う: 入口の `mcp__` の後に `__` がちょうど 1 つで、両側が空でない。`__` が 2 つ以上・`___` のように重なる名前は、許可が在っても無条件で断る。
 * - 読めた server が、この run の mcpServers の名前に無ければ断る。
 * - disallowedTools が先。道具の名前、`<指定>__` で始まる道具、`名前(...)`、`*` の前までの一致のどれに当たっても断る（読み切れない形は断る側に倒す）。
 * - allowedTools は `mcp__<server>`（その server の道具すべて）か `mcp__<server>__<tool>`（その道具だけ）の完全一致だけ。MCP でない名前・`(...)`・`*` の入った指定は一致しない。
 * - 無い・空・一致しない・MCP でない道具（対話の質問を含む）は、これまでどおり断る。
 */
export function jaiWorkerAllows(policy: Pick<RunRequest["permissionPolicy"], "allowedTools" | "disallowedTools">, toolName: string, servers: Iterable<string>): boolean {
  if (!toolName.startsWith("mcp__")) return false;
  const rest = toolName.slice(5);
  const at = rest.indexOf("__");
  if (at <= 0 || at + 2 >= rest.length || rest.indexOf("__", at + 1) >= 0) return false;
  const name = rest.slice(0, at);
  if (![...servers].includes(name)) return false;
  const server = `mcp__${name}`;
  for (const d of policy.disallowedTools ?? []) {
    const base = d.split("(")[0].trim();
    const star = base.indexOf("*");
    if (star >= 0 ? toolName.startsWith(base.slice(0, star)) : base === toolName || toolName.startsWith(`${base}__`)) return false;
  }
  return (policy.allowedTools ?? []).some((e) => e === toolName || e === server);
}

export function startWorkerRun(deps: JaiRunDeps, request: RunRequest, signal: AbortSignal): AgentHandle {
  assertJaiLaunchInput(request, deps.catalog ?? null);
  const q = new EventQueue();
  const startedAt = Date.now();
  let ended = false;
  let lastText = "";
  let failure: { code: RunErrorCode; message: string } | null = null;
  let timer: NodeJS.Timeout | undefined;
  const instructions = [request.instructions, request.outputSchema ? jaiSchemaInstruction(request.outputSchema) : undefined].filter(Boolean).join("\n\n") || undefined;

  let liveChild: number | null = null;
  const exitChild = () => {
    if (liveChild === null) return;
    const pid = liveChild;
    liveChild = null;
    try { request.hooks?.onExit?.(pid); } catch { /* host の例外は run を止めない */ }
  };
  const finish = (result: RunEnd["result"]) => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    exitChild();
    q.push({ kind: "run_end", result: { durationMs: Date.now() - startedAt, ...(session.sessionId ? { providerSessionId: session.sessionId } : {}), ...result } });
    q.end();
    void session.stop();
  };
  const err = (code: RunErrorCode, message: string, extra: Partial<RunEnd["result"]> = {}) => finish({ outcome: "error", error: { code, message }, ...extra });

  const onTurnEnd = (ev: Extract<RuntimeEvent, { kind: "turn_end" }>) => {
    if (ev.result === "interrupted") return finish({ outcome: "cancelled", reason: "interrupted" });
    if (ev.result === "error" && (ev.reason === "process_exited" || ev.reason === "protocol_error")) return err("crashed", `JAI の実行子が止まった (${ev.reason})`);
    if (ev.result === "error") return err(failure?.code ?? "provider_error", failure?.message ?? "run failed");
    if (request.outputSchema) {
      let value: unknown;
      try { value = JSON.parse(lastText.trim()); } catch { return err("output_invalid", "the last message is not JSON", { finalText: lastText }); }
      return finish({ outcome: "ok", finalText: lastText, structuredOutput: value });
    }
    finish({ outcome: "ok", finalText: lastText });
  };

  const session = makeSession(deps, request, {
    instructions,
    maxRestarts: 0,
    emit: (outs) => {
      for (const o of outs) {
        const e = toRuntime(o);
        if (!e || ended || e.kind === "user_message" || e.kind === "status") continue;
        if (e.kind === "assistant_block" && e.block === "text" && !e.parentToolUseId) lastText = e.text;
        if (e.kind === "notice") { const c = codeOfNotice(e.code); if (c) failure = { code: c, message: e.text }; }
        q.push(e);
        if (e.kind === "turn_end") onTurnEnd(e);
      }
    },
    decide: async (ask) => (jaiWorkerAllows(request.permissionPolicy, ask.toolName, (request.mcpServers ?? []).map((d) => d.name)) ? { decision: "allow" } : denyAll()),
    // 子が発言を受けた合図（run.started）を返さない: session は待ちを解いて ready に戻すだけで turn_end を出さないので、run はここで終える
    // （timeoutMs が無くても終わる）。session が同じ時に流す notice（turn_start_timeout）を先に通してから終える
    onTurnStart: (ok, why) => {
      if (!ok && why === "timeout") queueMicrotask(() => err("timed_out", `JAI did not start the run (no run.started within ${deps.turnStartTimeoutMs ?? DEFAULT_JAI_TURN_START_TIMEOUT_MS}ms)`, { timedOut: true }));
    },
    onProcess: (pid) => { if (!ended) { liveChild = pid; request.hooks?.onSpawn?.({ pid, pgid: pid }); } },
    onChildExit: () => exitChild(),
    onFail: (_code, text, runCode) => err(runCode, text),
  });

  const onAbort = () => finish({ outcome: "cancelled", reason: "aborted" });
  if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });
  if (request.timeoutMs) timer = setTimeout(() => err("timed_out", `timed out after ${request.timeoutMs}ms`, { timedOut: true }), request.timeoutMs);

  // 呼び出しの直後の abort に勝てるよう、実行子は 1 tick 待ってから起こす（起こした後に止められた子は plugin が止める）
  void Promise.resolve().then(() => (ended ? { ok: false as const, reason: "state" as const, message: undefined } : session.start())).then((r) => {
    if (ended) { void session.stop(); return; }
    if (!r.ok) return err(r.code ?? "crashed", r.message ?? "start failed");
    if (!session.send(request.input.text, { text: request.input.text, from: { kind: "user" } })) err("crashed", "could not send the input");
  });

  return {
    capabilities: { interrupt: true, setModel: false, setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: true },
    events: q.events,
    async send() { throw new AgentRuntimeError("unsupported_operation", "worker run takes input only at start"); },
    async interrupt() { await session.interrupt(); },
    async setModel() { throw new AgentRuntimeError("unsupported_operation", "setModel is not supported in a worker run"); },
    async setPermissionMode() { throw new AgentRuntimeError("unsupported_operation", "setPermissionMode is not supported in a worker run"); },
    async close() { finish({ outcome: "cancelled", reason: "closed" }); await session.stop(); },
  };
}
