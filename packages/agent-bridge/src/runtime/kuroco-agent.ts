/**
 * Kuroco の SDK が作った Model（query・abort）を、既存の AgentHandle へ写す Bantou 共通の変換（Issue #135・#85）。Center と Server はここだけを使い、写しを別に持たない。
 * 生成は Kuroco の公式の入口 createAgent(name, options) が返す、model の key ごとの factory を呼ぶ（配置・設定は管理側。ここは持たない）。状態は 1 回の start の中だけ。
 * 呼ぶ側が持つ物: RunRequest → Options の組立、起動を断る判定（sandbox など）、添付の取得。ここは組み立て済みの Options を受けるだけ。
 * 子 process を起こさないので、PID は作らない（onSpawn に当たる物は無い）。
 */
import { randomUUID } from "node:crypto";
import type { CanUseTool, Message, Model, Options, PromptInput } from "@kuroco/contract";
import { kuroco, type KurocoSDK } from "@kuroco/runtime";
import { AgentRuntimeError, KUROCO_STOP_UNCONFIRMED, type AgentHandle, type RunErrorCode, type RunInput, type RunResult, type RuntimeEvent, type ToolApproval } from "./index.ts";

/** SDK のうち、ここが使う口（test では差し替える）。 */
export type KurocoSdkPort = Pick<KurocoSDK, "agents" | "createAgent">;
/** 単発の入力（文字列か型付きブロックの列）。 */
export type KurocoSinglePrompt = Exclude<Parameters<Model["query"]>[0]["prompt"], AsyncIterable<PromptInput>>;
/** Kuroco の turn の結果（kind=result の Message）。 */
export type KurocoResult = Extract<Message, { kind: "result" }>;

export interface KurocoAgentStart {
  /** 採用した agent 名と model の key（無ければ台帳の既定）。 */
  agent: string;
  modelKey?: string;
  /** test 用の差し替え（無ければ本体の SDK）。 */
  sdk?: KurocoSdkPort;
  /** 呼ぶ側が組み立てた Options。canUseTool は approval から、ここが足す。 */
  options: Omit<Options, "canUseTool">;
  approval: ToolApproval;
  mode: Parameters<ToolApproval>[0]["mode"];
  /** RunRequest の model の指定。選んだ key の値と食い違う時は起動を断る。 */
  modelValue?: string | null;
  /** 呼ぶ側だけが知る、起動を断る理由（無ければ起動する）。 */
  refuse?: () => string | undefined;
  /** 単発の入力。在る時は model.query へそのまま渡し、stream の終端で run_end を 1 回出す（開いた入力を待たない。send は受けない）。無い時は開いた入力（send で積む）。 */
  prompt?: KurocoSinglePrompt;
  /** 実行時間の上限（ms）。過ぎたら model.abort() を呼び、abort の完了と query の終端を待ってから run_end を error / timed_out で 1 回出す。無い時は時間で止めない。 */
  timeoutMs?: number;
  /** 添付つきの発言を PromptInput へ写す（取得は呼ぶ側）。無い時は添付つきの発言を断る。 */
  attachments?: (i: RunInput) => Promise<{ item: PromptInput } | { reason: string }>;
  /** capabilities.images（既定 false）。 */
  images?: boolean;
}

/** 積んだ順に 1 つずつ渡す列。close の後は、残りを渡してから終わる（残りを渡さない時は先に clear）。 */
function queue<T>(): { push(v: T): void; clear(): void; close(): void; items: AsyncIterable<T> } {
  const buf: T[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  return {
    push(v) { if (closed) return; buf.push(v); wake?.(); },
    clear() { buf.length = 0; },
    close() { closed = true; wake?.(); },
    items: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          if (buf.length > 0) { yield buf.shift() as T; continue; }
          if (closed) return;
          await new Promise<void>((r) => { wake = r; });
          wake = null;
        }
      },
    },
  };
}

const textOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const RUN_ERROR_CODES = ["auth_missing", "permission_denied", "unsupported_platform", "executable_missing", "session_missing", "timed_out", "crashed", "output_invalid", "provider_error"] as const satisfies readonly RunErrorCode[];
/** Kuroco の code は任意の文字列。bridge の code に在る値はそのまま、無い値は provider_error。 */
const codeOf = (c: string | undefined): RunErrorCode => ((RUN_ERROR_CODES as readonly string[]).includes(c ?? "") ? (c as RunErrorCode) : "provider_error");

/** Kuroco の turn の結果を RunResult へ写す（success→ok、aborted→cancelled、error→error。timedOut=true は error / timed_out）。 */
export function kurocoRunResult(m: KurocoResult): RunResult {
  const rest = {
    ...(m.finalText !== undefined ? { finalText: m.finalText } : {}),
    ...(m.structuredOutput !== undefined ? { structuredOutput: m.structuredOutput } : {}),
    // 両方 null の時は usage を付けない（RunUsage の決まり）
    ...(m.usage && (m.usage.contextTokens != null || m.usage.contextWindow != null) ? { usage: { contextTokens: m.usage.contextTokens, contextWindow: m.usage.contextWindow } } : {}),
    ...(m.durationMs !== undefined ? { durationMs: m.durationMs } : {}),
    ...(m.signal !== undefined ? { signal: m.signal } : {}),
    ...(m.reason !== undefined ? { reason: m.reason } : {}),
  };
  if (m.timedOut) return { outcome: "error", ...rest, timedOut: true, error: { code: "timed_out", message: m.error?.message ?? m.reason ?? "kuroco: 時間切れ" } };
  if (m.type === "success") return { outcome: "ok", ...rest };
  if (m.type === "aborted") return { outcome: "cancelled", ...rest };
  return { outcome: "error", ...rest, error: { code: codeOf(m.error?.code), message: m.error?.message ?? m.reason ?? "kuroco: 失敗（理由は届いていない）" } };
}

/** 止める指示の出所。 */
type StopReason = "timeout" | "abort" | "close";
/** 止める指示の後、終了を待つ上限の既定（ms）。 */
const STOP_GRACE_MS = 10_000;
/** Kuroco の handle を包む側（guard）の RunRequest.closeGraceMs に入れる値（ms）。adapter の猶予より長くし、猶予超過の run_end（reason が KUROCO_STOP_UNCONFIRMED）を包みが先に cancelled で終えないようにする。 */
export const KUROCO_CLOSE_GRACE_MS = STOP_GRACE_MS + 2_000;
/** 包みの外側（会話・worker の管理）が、close の後に終端を読み切るのを待つ上限（ms）。包みの猶予より長くする。 */
export const KUROCO_CLOSE_TIMEOUT_MS = KUROCO_CLOSE_GRACE_MS + 1_000;
/** 猶予を過ぎても実行の終了を確認できなかった run_end の RunResult.reason に入る固定値（実行が止まった証明ではない。読む側は同じ worker・会話を再利用しない判断に使う）。 */
export { KUROCO_STOP_UNCONFIRMED };

/**
 * Model を起こし、AgentHandle として返す。終わりは run_end を 1 回。
 * 止める指示（時間切れ・signal の abort・close）の後、終了を待つ上限は内部の既定（STOP_GRACE_MS）。過ぎたら「終了を確認できない」error で run_end を出す（正常終了にも cancelled にもしない）。
 * test は試験だけの注入（猶予を短くする）。本番の呼ぶ側は渡さない。
 */
export function startKurocoAgent(o: KurocoAgentStart, signal: AbortSignal, test?: { stopGraceMs?: number }): AgentHandle {
  const single = o.prompt !== undefined;
  const out = queue<RuntimeEvent>();
  const input = queue<PromptInput>();
  let model: Model | null = null;
  /** 送ったが result の来ていない発言の数（単発は最初から 1） */
  let pending = single ? 1 : 0;
  /** 今の turn の Message が 1 つでも来た（止める指示が届く） */
  let active = false;
  let closed = false;
  let ended = false;
  let told: string | null = null;
  /** 単発の、最後の turn の結果 */
  let last: KurocoResult | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let grace: ReturnType<typeof setTimeout> | undefined;
  /** 止める指示の出所（最初の 1 つだけ採る） */
  let stopReason: StopReason | null = null;
  const why = (): StopReason | null => stopReason;
  /** 止める指示で呼んだ model.abort()（1 回だけ） */
  let abortP: Promise<void> | null = null;
  /** run_end を出した時に解決する（close はこれを待つ） */
  let settle = (): void => {};
  const settled = new Promise<void>((r) => { settle = r; });
  const graceMs = test?.stopGraceMs != null && test.stopGraceMs > 0 ? test.stopGraceMs : STOP_GRACE_MS;
  const timedOut = (): RunResult => ({ outcome: "error", timedOut: true, error: { code: "timed_out", message: `kuroco: 実行時間の上限 ${o.timeoutMs}ms を超えた` } });
  /**
   * 止める入口は、ここ 1 つ（時間切れ・signal の abort・close）。積んだ発言を捨て、動いている turn へ model.abort() を 1 回だけ呼ぶ。
   * run_end はここでは出さない（abort の完了と query の終端の後に finish が出す）。猶予を過ぎても終わらない時だけ、終了を確認できない error で終える。
   */
  const stop = (reason: StopReason): Promise<void> => {
    if (ended || stopReason) return settled;
    stopReason = reason;
    closed = true;
    if (timer) clearTimeout(timer);
    input.clear();
    input.close();
    const m = model;
    if (m && pending > 0) abortP = Promise.resolve().then(() => m.abort()).catch(() => {});
    grace = setTimeout(() => {
      const label = reason === "timeout" ? `実行時間の上限 ${o.timeoutMs}ms を超えて止めた` : reason === "abort" ? "中断の指示" : "close";
      end({ outcome: "error", reason: KUROCO_STOP_UNCONFIRMED, ...(reason === "timeout" ? { timedOut: true } : {}), error: { code: reason === "timeout" ? "timed_out" : "provider_error", message: `kuroco: ${label}後 ${graceMs}ms 待っても、実行の終了を確認できない（model.abort か query の終端が未応答）` } });
    }, graceMs);
    return settled;
  };
  const onAbort = (): void => { void stop("abort"); };
  const end = (result: RunResult): void => {
    if (ended) return;
    ended = true;
    if (timer) clearTimeout(timer);
    if (grace) clearTimeout(grace);
    signal.removeEventListener("abort", onAbort);
    out.push({ kind: "run_end", result: { ...result, ...(told ? { providerSessionId: told } : {}) } });
    out.close();
    input.clear();
    input.close();
    settle();
  };
  const canUseTool: CanUseTool = async (toolName, toolInput, r) => {
    let a: Awaited<ReturnType<ToolApproval>>;
    try {
      a = await o.approval({ askId: r?.toolUseId ?? randomUUID(), toolName, input: toolInput, mode: o.mode, signal, ...(r?.suggestions ? { suggestions: r.suggestions } : {}), ...(r?.title ? { description: r.title } : {}) });
    } catch (e) {
      // 判断を得られない時は通さない
      return { behavior: "deny", message: `許可を確かめられない: ${textOf(e)}` };
    }
    if (a.decision === "allow") return { behavior: "allow", ...(a.updatedInput ? { updatedInput: a.updatedInput } : {}) };
    if (a.decision === "answer") return { behavior: "allow", updatedInput: { ...(toolInput as Record<string, unknown>), answers: a.answers } };
    return { behavior: "deny", message: a.reason ?? "" };
  };
  const options: Options = { ...o.options, canUseTool };
  const onMessage = (m: Message): void => {
    if (m.sessionId && m.sessionId !== told) { out.push({ kind: "provider_session", id: m.sessionId, prev: told }); told = m.sessionId; }
    if (m.kind === "result") {
      last = m;
      pending = Math.max(0, pending - 1);
      active = false;
      out.push({ kind: "turn_end", result: m.type === "aborted" ? "interrupted" : m.type, ...(m.reason ?? m.error?.message ? { reason: m.reason ?? m.error?.message } : {}) });
      out.push({ kind: "status", state: "idle" });
      return;
    }
    // turn の最初の Message で「動いている」を知らせる（Kuroco の側が status を出すならそれに任せる）
    if (pending > 0 && !active) {
      active = true;
      if (m.kind !== "status") out.push({ kind: "status", state: "running" });
    }
    // user_message は呼ぶ側が 1 つだけ作る（Kuroco の側の写しは流さない）
    if (m.kind === "user_message") return;
    const { sessionId: _s, ...body } = m;
    out.push(body);
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  if (o.timeoutMs != null && o.timeoutMs > 0) {
    const ms = o.timeoutMs;
    timer = setTimeout(() => { void stop("timeout"); }, ms);
  }
  /** 終わりを出すのは、ここ 1 つ（query の終端・失敗・起動の中止の後にだけ呼ぶ）。止める指示で呼んだ abort の完了を待ってから run_end を出す。 */
  const finish = async (natural: () => RunResult): Promise<void> => {
    if (abortP) await abortP;
    const reason = why();
    end(reason === "timeout" ? timedOut() : reason === "abort" || signal.aborted ? { outcome: "cancelled" } : natural());
  };
  void (async () => {
    try {
      // 選んだ agent・model の key が無い時は断る（別の model へ黙って替えない）。option を外した作り直しはしない（env などの値を黙って落とさない）
      const sdk = o.sdk ?? kuroco;
      const agents = sdk.agents;
      const info = Object.hasOwn(agents, o.agent) ? agents[o.agent] : undefined;
      if (!info) throw new Error(`kuroco: 配置されていない agent: ${o.agent}`);
      const key = o.modelKey ?? info.defaultModel;
      const chosen = info.models.find((x) => x.key === key);
      if (!chosen) throw new Error(`kuroco: agent ${o.agent} に無い model の key: ${key}`);
      // 渡せない設定・食い違う model の指定は、黙って落とさず起動を断る
      const refusal = o.refuse?.();
      if (refusal) throw new Error(`kuroco: ${refusal}`);
      if (o.modelValue != null && o.modelValue !== "" && o.modelValue !== chosen.value) throw new Error(`kuroco: model の指定 ${o.modelValue} が、model の key ${key} の値 ${chosen.value} と食い違う`);
      const made = await sdk.createAgent(o.agent, options);
      if (ended) return;
      // createAgent の途中で止められた時は、query を始めない
      if (why() || signal.aborted) { await finish(() => ({ outcome: single ? "cancelled" : "ok" })); return; }
      const make = Object.hasOwn(made, key) ? made[key] : undefined;
      if (typeof make !== "function") throw new Error(`kuroco: agent ${o.agent} が model の key ${key} を export していない`);
      model = make();
      if (single) {
        for await (const m of model.query({ prompt: o.prompt as KurocoSinglePrompt })) onMessage(m);
        await finish(() => {
          const r = last as KurocoResult | null;
          return r ? kurocoRunResult(r) : { outcome: "error", error: { code: "provider_error", message: "kuroco: 結果が来ないまま実行が終わった" } };
        });
        return;
      }
      out.push({ kind: "status", state: "idle" });
      for await (const m of model.query({ prompt: input.items })) onMessage(m);
      await finish(() => ({ outcome: "ok" }));
    } catch (e) {
      await finish(() => ({ outcome: "error", error: { code: "provider_error", message: textOf(e) } }));
    }
  })();
  return {
    capabilities: { interrupt: true, setModel: false, setPermissionMode: false, steer: false, images: !!o.images, contextUsage: true, resume: true },
    events: out.items,
    async send(i: RunInput) {
      if (ended) return { accepted: false, code: "crashed", reason: "kuroco: 実行は終わっている" };
      if (closed) return { accepted: false, code: "crashed", reason: "kuroco: 実行を閉じている" };
      if (single) return { accepted: false, code: "provider_error", reason: "kuroco: 単発の実行は追加の発言を受けない" };
      let item: PromptInput = { text: i.text };
      if (i.attachments && i.attachments.length > 0) {
        // 黙って落とさない: 添付の取得は呼ぶ側の経路だけ（ここで path を読まない）
        if (!o.attachments) return { accepted: false, code: "provider_error", reason: "kuroco: 添付の取得経路が無いので、添付つきの発言を受けない" };
        const got = await o.attachments(i);
        if ("reason" in got) return { accepted: false, code: "provider_error", reason: `kuroco: ${got.reason}` };
        if (ended || closed) return { accepted: false, code: "crashed", reason: "kuroco: 実行は終わっている" };
        item = got.item;
      }
      pending++;
      input.push(item);
      return { accepted: true, queued: false };
    },
    async interrupt() {
      if (ended || closed) throw new AgentRuntimeError("run_closed", "kuroco: 実行は終わっている");
      if (pending === 0) throw new AgentRuntimeError("not_running", "kuroco: 止める turn が無い");
      if (!model || !active) throw new AgentRuntimeError("turn_starting", "kuroco: turn が始まる前（止める指示は届かない）");
      await model.abort();
    },
    async setModel() { throw new AgentRuntimeError("unsupported_operation", "kuroco: 実行中の model の切替は無い"); },
    async setPermissionMode() { throw new AgentRuntimeError("unsupported_operation", "kuroco: 実行中の許可の方式の切替は無い"); },
    async close() { await stop("close"); },
  };
}
