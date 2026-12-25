// Kuroco（@kuroco/runtime の SDK）に配置済みのエージェントを、Server の registry へ重ねる（#85）。
// 流れ: 配置済みの台帳（sdk.agents）→ createKurocoModel（createAgent → model key の factory）→ Model.query / Model.abort。
// - 読み込み・配置は SDK と daemon（catalog の準備）の仕事。ここは loader を持たない。
// - 止め方は Model.abort だけ（独自の interrupt を作らない）。
// - 既存の plugin（claude / codex / jai。#130 / #131 の Server JAI 経路）と同じ id の物は載せない（既存が勝つ）。
// - model は指定された値に合う key だけを使う。無い・曖昧・未指定は断る（別の model へ黙って替えない）。
import type { Message, Model, Options, PermissionResult } from "@kuroco/contract";
import { kuroco, type AgentInfo, type KurocoSDK } from "@kuroco/runtime";
import { createKurocoModel } from "@agent-hand/bantou-agent-bridge/kuroco";
import { createRegistry, type AgentDeps, type AgentHandle, type AgentInstance, type AgentManifest, type AgentPlugin, type AgentRegistry, type ProbeResult, type RunRequest } from "@agent-hand/bantou-agent-bridge/runtime";
import type { RunResult, RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime/events";

export type KurocoSdkLike = Pick<KurocoSDK, "agents" | "createAgent">;
type Log = (m: string) => void;

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 台帳の 1 件から model の一覧を作る。一覧を作れなければ null（選ぶと catalog_unavailable）。 */
export function kurocoCatalog(info: AgentInfo): AgentManifest["catalog"] {
  if (info.models.length === 0 || !info.models.some((m) => m.key === info.defaultModel)) return null;
  return { schemaVersion: 1, recommendedModelId: info.defaultModel, models: info.models.map((m) => ({ id: m.key, label: m.key, value: m.value })) };
}

/** 起動で渡された model の値から、Kuroco の model key を 1 つに決める。決まらなければ理由を投げる。 */
export function kurocoModelKey(agent: string, info: AgentInfo, modelValue: string | null | undefined): string {
  if (modelValue === null || modelValue === undefined || modelValue === "") throw new Error(`kuroco: エージェント ${agent} の model が指定されていない`);
  const keys = info.models.filter((m) => m.value === modelValue).map((m) => m.key);
  if (keys.length === 1) return keys[0]!;
  if (keys.length > 1) throw new Error(`kuroco: エージェント ${agent} の model ${modelValue} に合う key が複数在る（${keys.join(", ")}）`);
  throw new Error(`kuroco: エージェント ${agent} に無い model: ${modelValue}`);
}

const PASS_KINDS: readonly string[] = ["user_message", "assistant_block", "tool_call", "tool_result", "task", "status", "context", "notice"];

/** Kuroco の result を RunResult にする。形が読めない物は error にする（ok と見なさない）。 */
export function kurocoRunResult(body: Record<string, unknown>, sessionId: string | undefined): RunResult {
  // Kuroco の result は type（success / error / aborted）で終わり方を表す
  const raw = body["type"];
  const outcome: RunResult["outcome"] = raw === "success" ? "ok" : raw === "aborted" ? "cancelled" : "error";
  const err = isObj(body["error"]) ? body["error"] : undefined;
  const r: RunResult = { outcome };
  if (typeof sessionId === "string" && sessionId !== "") r.providerSessionId = sessionId;
  if (typeof body["finalText"] === "string") r.finalText = body["finalText"];
  if (body["structuredOutput"] !== undefined) r.structuredOutput = body["structuredOutput"];
  if (isObj(body["usage"])) r.usage = body["usage"] as RunResult["usage"];
  if (typeof body["durationMs"] === "number") r.durationMs = body["durationMs"];
  if (typeof body["reason"] === "string") r.reason = body["reason"];
  if (typeof body["signal"] === "string" || body["signal"] === null) r.signal = body["signal"];
  if (typeof body["timedOut"] === "boolean") r.timedOut = body["timedOut"];
  if (outcome === "error") {
    const code = typeof err?.["code"] === "string" ? err["code"] : raw === "error" ? "unknown" : `type=${String(raw)}`;
    const message = typeof err?.["message"] === "string" ? err["message"] : "kuroco の result が error";
    // Kuroco の code は自由な文字列。Bantou の code へは写さず、文面に残す
    r.error = { code: "provider_error", message: `${message}（kuroco: ${code}）` };
  }
  return r;
}

/** Kuroco の Message を RuntimeEvent にする。知らない種類は null（流さない）。 */
export function kurocoEvent(msg: Message): RuntimeEvent | null {
  const { sessionId, ...rest } = msg as unknown as Record<string, unknown> & { sessionId?: string; kind: string };
  if (rest.kind === "result") return { kind: "run_end", result: kurocoRunResult(rest, sessionId) };
  if (PASS_KINDS.includes(rest.kind)) return rest as unknown as RuntimeEvent;
  return null;
}

/** RunRequest を、この query の時点の Options にする。 */
function buildOptions(req: RunRequest, canUseTool: NonNullable<Options["canUseTool"]>): Options {
  const mcp = req.mcpServers as unknown;
  const mcpServers: Record<string, unknown> | undefined = Array.isArray(mcp)
    ? Object.fromEntries(mcp.filter(isObj).map((s) => { const { name, ...def } = s; return [String(name), def]; }))
    : isObj(mcp) ? mcp : undefined;
  const p = req.permissionPolicy;
  return {
    cwd: req.cwd,
    // 空の env は何も足さないので入れない。空でない env はそのまま渡し、受けられない agent は起動の段で拒否する（黙って落とさない）
    ...(req.env !== undefined && Object.keys(req.env).length > 0 ? { env: req.env } : {}),
    ...(req.resumeRef ? { resume: req.resumeRef } : {}),
    ...(req.newSessionId ? { sessionId: req.newSessionId } : {}),
    ...(req.instructions ? { systemPrompt: req.instructions } : {}),
    ...(mcpServers !== undefined ? { mcpServers } : {}),
    ...(p !== undefined ? { permissionMode: p.mode, ...(p.allowedTools ? { allowedTools: [...p.allowedTools] } : {}), ...(p.disallowedTools ? { disallowedTools: [...p.disallowedTools] } : {}), ...(p.sandbox !== undefined ? { sandbox: p.sandbox } : {}) } : {}),
    ...(req.outputSchema ? { outputFormat: { type: "json_schema", schema: req.outputSchema } } : {}),
    canUseTool,
  };
}

function startKuroco(agent: string, sdk: KurocoSdkLike, req: RunRequest, signal: AbortSignal, deps: AgentDeps): AgentHandle {
  const q: RuntimeEvent[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  let closed = false;
  let abortAsked = false;
  let model: Model | undefined;
  let askSeq = 0;
  const asks = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const push = (ev: RuntimeEvent): void => {
    if (ended) return;
    if (ev.kind === "run_end") { ended = true; if (timer) clearTimeout(timer); }
    q.push(ev);
    wake?.();
  };
  const cancelled = (reason: string): RuntimeEvent => ({ kind: "run_end", result: { outcome: "cancelled", reason } });
  const failed = (message: string): RuntimeEvent => ({ kind: "run_end", result: { outcome: "error", error: { code: "provider_error", message } } });
  /** 止める。Model が出来る前に頼まれた分は、出来た時点で query を始めずに終える。 */
  const abortModel = async (): Promise<void> => {
    abortAsked = true;
    asks.abort();
    const m = model;
    if (m) await m.abort().catch(() => undefined);
  };
  const canUseTool: NonNullable<Options["canUseTool"]> = async (toolName, input, request): Promise<PermissionResult> => {
    if (abortAsked) return { behavior: "deny", message: "停止中" };
    try {
      const d = await deps.approval({
        askId: request.toolUseId ?? `kuroco-${++askSeq}`, toolName, input, mode: req.mode, signal: asks.signal, kind: "permission",
        ...(request.suggestions !== undefined ? { suggestions: request.suggestions } : {}),
        ...(request.title !== undefined ? { description: request.title } : {}),
      });
      if (d.decision === "allow") return { behavior: "allow", ...(d.updatedInput !== undefined ? { updatedInput: d.updatedInput } : {}) };
      return { behavior: "deny", message: d.decision === "deny" ? d.reason ?? "許可されなかった" : "許可の要求に、許可・拒否以外の答えが返った" };
    } catch (e) {
      // 決められない時は拒否にする（許可へ倒さない）
      return { behavior: "deny", message: `許可を確かめられなかった: ${errMsg(e)}` };
    }
  };
  const run = async (): Promise<void> => {
    try {
      if (req.mode !== "worker") throw new Error(`kuroco: mode ${req.mode} は未対応（worker だけ）`);
      const agents = sdk.agents;
      const info = Object.hasOwn(agents, agent) ? agents[agent] : undefined;
      if (!info) throw new Error(`kuroco: 配置されていないエージェント: ${agent}`);
      const modelKey = kurocoModelKey(agent, info, req.modelValue);
      const m = await createKurocoModel({ agent, modelKey, options: buildOptions(req, canUseTool) }, sdk);
      model = m;
      if (abortAsked || signal.aborted) { await m.abort().catch(() => undefined); push(cancelled("起動の前に止められた")); return; }
      for await (const msg of m.query({ prompt: req.input.text })) {
        const ev = kurocoEvent(msg);
        if (ev) push(ev);
        if (ended) break;
      }
      if (!ended) push(abortAsked ? cancelled("abort") : failed("kuroco: result が無いまま query が終わった"));
    } catch (e) {
      push(abortAsked ? cancelled("abort") : failed(errMsg(e)));
    }
  };
  signal.addEventListener("abort", () => { void abortModel(); }, { once: true });
  if (signal.aborted) abortAsked = true;
  // run 全体の時間切れ。包み（guard.ts）は扱わないので、claude / codex / jai と同じく plugin が持つ。時間切れは error（timed_out）で終え、Model.abort で止める。
  if (req.timeoutMs && req.timeoutMs > 0) {
    const ms = req.timeoutMs;
    timer = setTimeout(() => {
      push({ kind: "run_end", result: { outcome: "error", timedOut: true, error: { code: "timed_out", message: `timed out after ${ms}ms` } } });
      void abortModel();
    }, ms);
  }
  void run();
  return {
    capabilities: KUROCO_HANDLE_CAPABILITIES,
    events: (async function* () {
      while (true) {
        const e = q.shift();
        if (e) { yield e; if (e.kind === "run_end") return; continue; }
        if (closed) return;
        await new Promise<void>((r) => { wake = r; });
      }
    })(),
    async send() { return { accepted: false, code: "provider_error", reason: "kuroco の worker は途中の発言を受けない" }; },
    async interrupt() { await abortModel(); },
    async setModel() { throw new Error("kuroco: setModel は無い（query ごとに model を決める）"); },
    async setPermissionMode() { throw new Error("kuroco: setPermissionMode は無い（query ごとに options を決める）"); },
    async close() { await abortModel(); closed = true; wake?.(); },
  };
}

// query ごとに model・options を決めるので、途中の切替・途中の発言は無い。止めるのは Model.abort。
const KUROCO_HANDLE_CAPABILITIES: AgentHandle["capabilities"] = { interrupt: true, setModel: false, setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: true };

/** 配置済みのエージェント 1 件の plugin。manifest はその時点の台帳の写しで、実行の度に台帳を読み直す。 */
export function kurocoAgentPlugin(agent: string, info: AgentInfo, sdk: KurocoSdkLike): AgentPlugin {
  const manifest = {
    schemaVersion: 1, id: agent, label: agent, transport: "sdk",
    capabilities: { interactive: false, worker: true, resume: true, interrupt: true, approval: true, usage: true },
    catalog: kurocoCatalog(info),
  } as unknown as AgentManifest;
  return {
    manifest,
    create(deps): AgentInstance {
      return {
        async probe(): Promise<ProbeResult> {
          const agents = sdk.agents;
          const now = Object.hasOwn(agents, agent) ? agents[agent] : undefined;
          if (!now) return { available: false, code: "provider_error", reason: `kuroco: 配置されていないエージェント: ${agent}` };
          return { available: true, catalog: kurocoCatalog(now) };
        },
        start: (req, signal) => startKuroco(agent, sdk, req, signal, deps),
      };
    },
  };
}

/** 既存の plugin の id。base に載っていない構成（例: JAI の実行子が無い）でも、Kuroco の同じ名前の物では埋めない（#130 / #131 の経路と id を取り合わない）。 */
const RESERVED_IDS: readonly string[] = ["claude", "codex", "jai"];

/**
 * Kuroco に配置済みなら、既存の plugin より Kuroco の物を使う id（Server の既定。#135）。
 * 台帳に在る間は既存の経路（JAI の実行子）を同じ id では使わない（二つの経路を同時に生かさない）。台帳に無ければ既存の経路のまま。
 */
export const KUROCO_PREFERRED_IDS: readonly string[] = ["jai"];

/** 既存の registry に、Kuroco の配置済みエージェントを重ねる。台帳は呼ばれる度に読む（配置・版の切替が次の呼び出しから見える）。 */
export function withKurocoAgents(base: AgentRegistry, o: { sdk?: KurocoSdkLike; log: Log; prefer?: readonly string[] }): AgentRegistry {
  const sdk = o.sdk ?? kuroco;
  const prefer = o.prefer ?? [];
  const cache = new Map<string, { sig: string; reg: AgentRegistry | null }>();
  const noted = new Map<string, string>();
  const note = (key: string, msg: string): void => { if (noted.get(key) !== msg) { noted.set(key, msg); o.log(msg); } };
  const read = (): Record<string, AgentInfo> => {
    try { noted.delete(""); return sdk.agents; } catch (e) { note("", `kuroco: 台帳を読めない（Kuroco のエージェントは載せない）: ${errMsg(e)}`); return {}; }
  };
  const sub = (id: string, agents: Record<string, AgentInfo> = read()): AgentRegistry | undefined => {
    const info = Object.hasOwn(agents, id) ? agents[id] : undefined;
    if (!info) { cache.delete(id); return undefined; }
    // prefer に在る id は、配置済みなら Kuroco の物が勝つ（既存の plugin は同じ id では使わない）
    if (!prefer.includes(id) && (RESERVED_IDS.includes(id) || base.ids().includes(id))) { note(id, `kuroco: ${id} は既存の plugin と同じ id なので載せない（既存を使う）`); return undefined; }
    const sig = JSON.stringify(info);
    const hit = cache.get(id);
    if (hit?.sig === sig) return hit.reg ?? undefined;
    let reg: AgentRegistry | null = null;
    try { reg = createRegistry([kurocoAgentPlugin(id, info, sdk)]); } catch (e) { note(id, `kuroco: ${id} を載せられない: ${errMsg(e)}`); }
    cache.set(id, { sig, reg });
    return reg ?? undefined;
  };
  const extra = (): { id: string; reg: AgentRegistry }[] => {
    const agents = read();
    return Object.keys(agents).sort().flatMap((id) => { const reg = sub(id, agents); return reg ? [{ id, reg }] : []; });
  };
  return {
    // 同じ id は 1 件だけ載せる（prefer で Kuroco が勝った id は、既存の位置のまま中身を Kuroco の物にする）
    ids: () => { const b = base.ids(); return [...b, ...extra().map((e) => e.id).filter((id) => !b.includes(id))]; },
    manifests: () => {
      const ex = extra();
      const by = new Map(ex.map((e) => [e.id, e.reg]));
      const b = base.manifests();
      const seen = new Set(b.map((m) => m.id));
      return [...b.map((m) => by.get(m.id)?.manifest(m.id) ?? m), ...ex.filter((e) => !seen.has(e.id)).map((e) => e.reg.manifest(e.id))];
    },
    manifest: (id) => (sub(id) ?? base).manifest(id),
    create: (id, deps) => {
      if (!prefer.includes(id)) return (sub(id) ?? base).create(id, deps);
      // prefer の id は台帳の変化で経路が替わる。host が instance を保持していても、呼ぶ度に今の経路の物を使う（前の経路で probe・起動し続けない）
      let held: { reg: AgentRegistry; inst: AgentInstance } | undefined;
      const cur = (): AgentInstance => {
        const reg = sub(id) ?? base;
        if (held?.reg !== reg) held = { reg, inst: reg.create(id, deps) };
        return held.inst;
      };
      cur(); // どちらにも無い id は、今までどおりここで投げる
      return { probe: (host) => cur().probe(host), start: (req, signal) => cur().start(req, signal) };
    },
  };
}
