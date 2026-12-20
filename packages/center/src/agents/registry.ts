import { CLAUDE_CAPABILITIES, createClaudeAdapter, type ClaudeAdapterDeps } from "./claude/adapter.js";
import { CLAUDE_WORDING } from "./claude/wording.js";
import { CODEX_CAPABILITIES } from "./codex/adapter.js";
import { createCodexAdapter } from "./codex/adapter.js";
import { resolveCodex } from "./codex/path.js";
import { log as defaultLog, type Logger } from "../log.js";
import { CODEX_WORDING } from "./codex/wording.js";
import type { AgentWording } from "./wording.js";
import type { AgentCapabilities, AgentId, InteractiveAgentAdapter } from "./types.js";
import { createCodexPlugin, CODEX_VERSION_TIMEOUT_MS } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import { hostDeps } from "./claude/conversation.js";
import { createBuiltinRegistry, type BuiltinRegistryOptions } from "@agent-hand/bantou-agent-bridge/plugins/builtin";
import type { AgentRegistry } from "@agent-hand/bantou-agent-bridge/runtime";
import { MODEL_OPTION, type AgentDescriptor, type AgentOptionSpec, type AgentProbe } from "./descriptor.js";
import type { ResolvedClaude } from "./claude/path.js";
import { CLAUDE_HOME, CLAUDE_LOGIN, CLAUDE_SHARED, CLAUDE_VERSION } from "./claude/named.js";
import { CODEX_HOME, CODEX_LOGIN, CODEX_SHARED, CODEX_VERSION } from "./codex/named.js";
import { createClaudeConversation } from "./claude/conversation.js";
import { codexLaunchTrust, createCodexConversation } from "./codex/conversation.js";
import { JAI_CAPABILITIES, createJaiAdapter } from "./jai/adapter.js";
import { createJaiConversation } from "./jai/conversation.js";
import { JAI_HOME, JAI_SHARED, JAI_VERSION } from "./jai/named.js";
import { resolveJai } from "./jai/sdk.js";
import { JAI_WORDING } from "./jai/wording.js";
import { JAI_OPTIONS } from "./jai/options.js";

export { CLAUDE_CAPABILITIES };
export type { AgentDescriptor, AgentLoginSpec, AgentProbe } from "./descriptor.js";
export { parseClaudeVersion } from "./claude/named.js";

export const DEFAULT_AGENT: AgentId = "claude";
/** 保存に agent が無い（古い記録）は既定。 */
export const agentOf = (id: AgentId | undefined): AgentId => id ?? DEFAULT_AGENT;
/** 種類が claude か（agent が未指定の古い記録も claude の種類）。行を引く事ではない。 */
export const isClaudeKind = (id: AgentId | undefined): boolean => agentOf(id) === "claude";
/** 既定の部品か（agent が未指定の古い記録も既定の部品）。 */
export const isDefaultAgent = (id: AgentId | undefined): boolean => agentOf(id) === DEFAULT_AGENT;

/**
 * 共有の組み込み registry（名前・id の取り元。manifest だけを読み、process は起こさない）。
 * JAI の plugin ができたら、ここへ `sharedRegistry({ jai: createJaiPlugin(...) })` の 1 行で載せる（口 = setSharedRegistryOptions）。
 */
let sharedOpts: BuiltinRegistryOptions = {};
let shared: AgentRegistry | undefined;
export const sharedRegistry = (): AgentRegistry => (shared ??= createBuiltinRegistry(sharedOpts));
/** 共有 registry の作り方を差し替える（JAI の plugin を載せる口。次の読みから効く）。 */
export function setSharedRegistryOptions(o: BuiltinRegistryOptions): void { sharedOpts = o; shared = undefined; }

/** 一覧に出す名前: 共有の manifest の label（claude の manifest の label が画面の値「Claude」）。manifest が無い部品は能力表の label、無ければ id。 */
function labelOf(id: AgentId, fallback: string | undefined): string {
  try { return sharedRegistry().manifest(id).label; } catch { return fallback ?? id; }
}

/** center が使えるエージェントの一覧の 1 件（GraphQL の agents query の元）。 */
export interface AgentAvailability {
  id: AgentId;
  label: string;
  available: boolean;
  /** 使えない理由（使える時は null）。 */
  reason: string | null;
  capabilities: AgentCapabilities | null;
  /** 設定画面に出す項目（記述表 options）。知らない id は空。 */
  options: readonly AgentOptionSpec[];
  /** 画面上の login を bantou から扱う種類か（記述表 login が在るか）。false の種類は、画面が login の段と button を出さない。 */
  login: boolean;
}

/** codex の実行 file の確かめ（版は持たない）。 */
const codexProbeWith = (resolve: typeof resolveCodex) => async (log: Logger): Promise<AgentProbe> => {
  // 判定は共有の plugin（agent-bridge）の probe。実行 file の path・source は plugin の probe が返さないので、同じ resolve の結果を控えて使う
  let found: Awaited<ReturnType<typeof resolveCodex>> | undefined;
  const plugin = createCodexPlugin({ catalog: null, resolve: async () => (found = await resolve(undefined, log)) });
  const r = await plugin.create(hostDeps((m) => log(m))).probe({ platform: process.platform, env: process.env });
  if (r.available && found?.ok) return { ok: true, path: found.path, source: found.source };
  return { ok: false, reason: r.available ? (found && !found.ok ? found.reason : "codex の実行 file を確かめられない") : r.reason };
};

/** JAI の SDK の addon の確かめ（見つからない・版を読めない時は理由つきで選べない）。path = addon の場所。 */
const jaiProbe = async (log: Logger): Promise<AgentProbe> => {
  const r = await resolveJai(undefined, log);
  return r.ok ? { ok: true, path: r.path, source: r.source } : { ok: false, reason: r.reason };
};

/**
 * この版の center の部品の記述表（部品を足す所はここだけ）。並びは一覧（agents query）の並び。
 * 読み込みの順に依らないよう、最初に使う時に作る。
 */
let table: readonly AgentDescriptor[] | undefined;
export function agentDescriptors(): readonly AgentDescriptor[] {
  table ??= [
    { id: "claude", capabilities: CLAUDE_CAPABILITIES, wording: CLAUDE_WORDING, createAdapter: (deps) => createClaudeAdapter(deps), probe: null, home: CLAUDE_HOME, shared: CLAUDE_SHARED, version: CLAUDE_VERSION, login: CLAUDE_LOGIN, createConversation: createClaudeConversation, launchTrust: null, options: [MODEL_OPTION] },
    { id: "codex", capabilities: CODEX_CAPABILITIES, wording: CODEX_WORDING, createAdapter: (deps) => createCodexAdapter({ log: deps.log }), probe: codexProbeWith(resolveCodex), home: CODEX_HOME, shared: CODEX_SHARED, version: CODEX_VERSION, login: CODEX_LOGIN, createConversation: createCodexConversation, launchTrust: codexLaunchTrust, options: [MODEL_OPTION] },
    { id: "jai", capabilities: JAI_CAPABILITIES, wording: JAI_WORDING, createAdapter: (deps) => createJaiAdapter({ log: deps.log }), probe: jaiProbe, home: JAI_HOME, shared: JAI_SHARED, version: JAI_VERSION, login: null, createConversation: createJaiConversation, launchTrust: null, options: JAI_OPTIONS },
  ];
  return table;
}
/** id の記述。知らない id は undefined。 */
export const descriptorOf = (id: AgentId): AgentDescriptor | undefined => agentDescriptors().find((d) => d.id === id);
/** 会話の道の supervisor の作り方。知らない id・作り方を持たない部品は既定の部品の物（今の動き）。 */
export function conversationFactoryFor(id: AgentId): NonNullable<AgentDescriptor["createConversation"]> {
  const f = descriptorOf(id)?.createConversation ?? descriptorOf(DEFAULT_AGENT)?.createConversation;
  if (!f) throw new Error(`会話の道の作り方が無い: ${id}`);
  return f;
}

/** 実行 file の確かめの結果（probeAgents が更新する。確かめる前は「未確認」で選べない）。 */
const probes = new Map<AgentId, AgentProbe>();
const probeOf = (id: AgentId): AgentProbe => probes.get(id) ?? { ok: false, reason: `${id} の実行 file をまだ確かめていない` };
/** 一覧の外側の上限 = plugin の確かめの上限 + 1 秒。plugin の上限で出た「使えない + 理由」を先に受け取り、外側まで過ぎた時だけ前の答え（無ければ「使える」）のまま（起動の時に理由が出る）。 */
export const PROBE_TIMEOUT_MS = CODEX_VERSION_TIMEOUT_MS + 1000;
let probeTimeoutMs = PROBE_TIMEOUT_MS;
/** test 用: 上限を縮める（undefined で戻す）。前の答えも空にする。 */
export function resetProbesForTest(timeoutMs?: number): void { invalidateProbes(); probeAppliedSeq.clear(); probes.clear(); probeTimeoutMs = timeoutMs ?? PROBE_TIMEOUT_MS; }
let probeFlight: Promise<void> | null = null;
/** 部品ごとの確かめの 1 つ。上限を過ぎた物（late）には新しい依頼が合流しない。late でも終われば答えは控えに入る（後から答えが変われば一覧も変わる）。 */
interface Flight { p: Promise<void>; late: boolean }
const flights = new Map<AgentId, Flight>();
let probeGeneration = 0;
let probeSeq = 0;
const probeAppliedSeq = new Map<AgentId, number>();
/** 設定（実行 file の path 等）が替わった時: 実行中の確かめを切り離す（その答えは控えに入れない。次の確かめは新しく始まる）。 */
export function invalidateProbes(): void { probeGeneration++; flights.clear(); probeFlight = null; }

/**
 * 確かめの要る部品の実行 file を確かめ直す（遅い host を待たせないよう、API の入口で呼ぶ）。
 * resolve = codex の探し方の差し替え（test 用）。
 * 同時に聞かれたら 1 つに合流する。ただし上限を過ぎた確かめには合流しない。
 */
export function probeAgents(resolve?: typeof resolveCodex): Promise<void> {
  if (resolve) return runProbes({ resolve });
  return (probeFlight ??= runProbes({}).finally(() => { probeFlight = null; }));
}
/** 起動・復帰用: 依頼より前に始まった確かめに合流せず、新しく確かめる。 */
export function probeAgentsFresh(): Promise<void> { return runProbes({ fresh: true }); }
/** 一覧用: 確かめを始めるだけで待たない。 */
export function refreshProbesInBackground(): void { void probeAgents().catch(() => undefined); }
/** 一覧用: 毎回、確かめの答えを待つ（上限は PROBE_TIMEOUT_MS。過ぎた時は控え、無ければ「使える」。時間切れは控えに書かない）。 */
export async function settleProbesForList(): Promise<void> {
  await probeAgents().catch(() => undefined);
}

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T | "timeout"> => {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<"timeout">((r) => { t = setTimeout(() => r("timeout"), ms); })]).finally(() => clearTimeout(t));
};

function startFlight(d: AgentDescriptor, probe: NonNullable<AgentDescriptor["probe"]>, shared: boolean): Flight {
  const gen = probeGeneration;
  const seq = ++probeSeq;
  const f: Flight = { late: false, p: Promise.resolve() };
  f.p = (async () => {
    let r: AgentProbe;
    try { r = await probe(defaultLog); }
    catch (e) { r = { ok: false, reason: `${d.id} の実行 file を確かめられない: ${e instanceof Error ? e.message : String(e)}` }; }
    // 確かめの最中に設定が替わった（世代・確かめ方が違う）時は古い答えを控えに入れない。後に始まった確かめの答えを古い物で上書きしない
    if (gen !== probeGeneration || (shared && d.probe !== probe)) return;
    if (seq < (probeAppliedSeq.get(d.id) ?? 0)) return;
    probeAppliedSeq.set(d.id, seq);
    probes.set(d.id, r);
  })();
  if (shared) {
    flights.set(d.id, f);
    void f.p.finally(() => { if (flights.get(d.id) === f) flights.delete(d.id); });
  }
  return f;
}

async function runProbes(o: { resolve?: typeof resolveCodex; fresh?: boolean }): Promise<void> {
  await Promise.all(
    agentDescriptors().map(async (d) => {
      const probe = o.resolve && d.id === "codex" ? codexProbeWith(o.resolve) : d.probe;
      if (!probe) return;
      // 差し替えの resolve の確かめはその場で（共有の物に載せない）
      const shared = !o.resolve;
      let f = shared && !o.fresh ? flights.get(d.id) : undefined;
      if (!f || f.late) f = startFlight(d, probe, shared);
      const r = await withTimeout(f.p, probeTimeoutMs);
      if (r === "timeout") f.late = true; // 上限を過ぎた確かめには合流しない。控えには書かない（控えが無ければ一覧は「使える」）
    }),
  );
}

/** claude の実行 file の確かめ元（daemon が起動時に渡す。無い間は確かめず available: true）。 */
let claudeCheck: (() => string | null) | null = null;
export function setClaudeCheck(f: (() => string | null) | null): void { claudeCheck = f; }
/** PATH・指定 path から実行 file が見つかるか（判定は agent-bridge の claude plugin の 1 か所。Center が呼ぶ）。 */
export { claudeExecutableProblem } from "@agent-hand/bantou-agent-bridge/plugins/claude";

/** test 用: 確かめの結果を直接決める。 */
export function setProbeForTest(id: AgentId, p: AgentProbe): void {
  probes.set(id, p);
}
/** test 用: codex の確かめの結果を直接決める。 */
export function setCodexProbeForTest(p: AgentProbe): void {
  setProbeForTest("codex", p);
}

/**
 * 部品の起動に使う実行 file。claude は渡された物（設定 remoteControl.claude を含む決め方は claude/path.ts のまま）、
 * 他は確かめた実行 file（無ければ id の名前を PATH 任せにする）。
 */
export function executableFor(id: AgentId, claude: ResolvedClaude): { path: string; source: string } {
  if (id === DEFAULT_AGENT) return claude;
  const p = descriptorOf(id)?.probe ? probeOf(id) : undefined;
  return p?.ok ? { path: p.path, source: p.source } : { path: id, source: "PATH" };
}

/** 確かめの要る部品の実行 file を今探す（確かめの覚えは使わず、更新もしない）。見つからない・確かめの無い部品は id の名前（PATH 任せ）。 */
export async function findExecutable(id: AgentId, log: Logger): Promise<string> {
  const probe = descriptorOf(id)?.probe;
  if (!probe) return id;
  const r = await probe(log);
  return r.ok ? r.path : id;
}

const claudeReason = (): string | null => (claudeCheck ? claudeCheck() : null);

/**
 * 一覧の能力。manifest の真偽値と重なる項目は manifest から導く（conversation = interactive）。
 * 残る項目（remoteUrl・messenger・history・options・login・wording 等）は Center の GraphQL の約束なので記述表のまま。
 */
function capabilitiesOf(d: AgentDescriptor): AgentCapabilities {
  const { label: _own, ...rest } = d.capabilities;
  const label = labelOf(d.id, _own); // label を先頭に置く（画面・golden の項目の並びは変えない）
  try { return { label, ...rest, conversation: sharedRegistry().manifest(d.id).capabilities.interactive }; } catch { return { label, ...rest }; }
}

/** この版の center が使えるエージェント。確かめの要る部品は実行 file が確かめられた時だけ選べる。 */
export function listAgents(): AgentAvailability[] {
  return agentDescriptors().map((d) => {
    // まだ確かめていない間は「使える」（一覧の答えを確かめで待たせない。起動の時に理由が出る）
    const p: AgentProbe | null = d.probe ? (probes.get(d.id) ?? { ok: true, path: d.id, source: "PATH" }) : null;
    // 確かめの無い部品（既定の部品）は、daemon が渡した確かめ元で見る（渡される前は選べる）
    const reason = p ? (p.ok ? null : p.reason) : d.id === DEFAULT_AGENT ? claudeReason() : null;
    return { id: d.id, label: labelOf(d.id, d.capabilities.label), available: reason === null, reason, capabilities: capabilitiesOf(d), options: d.options, login: d.login !== null };
  });
}

/** id のエージェントの今の状態。知らない id は使えない（理由つき）。 */
export function agentAvailability(id: AgentId): AgentAvailability {
  return listAgents().find((a) => a.id === id) ?? { id, label: id, available: false, reason: `この版の center では使えないエージェント: ${id}`, capabilities: null, options: [], login: false };
}

/** この版の center の部品（session ごとに保存されている agent から選ぶ）。 */
export function createAdapters(claude: ClaudeAdapterDeps): Map<AgentId, InteractiveAgentAdapter> {
  return new Map<AgentId, InteractiveAgentAdapter>(agentDescriptors().map((d) => [d.id, d.createAdapter(claude)]));
}

/** 部品ごとの語。知らない id は claude（今の動き）。 */
export function wordingFor(agent: string | undefined): AgentWording {
  return (agent !== undefined ? descriptorOf(agent)?.wording : undefined) ?? CLAUDE_WORDING;
}

// agents/ の外は、claude の部品の file を直に import せず、ここを通る（部品を足す・差し替える所をここに集める）。
export { claudeAllowRule, claudeDenyRule, claudeEnvRef, toClaudeEntry } from "./claude/mcp.js";
export { HOOK_TS_FIELD } from "./claude/hook-config.js";
export type { ResolvedClaude } from "./claude/path.js";
export { resolveClaude, defaultClaudeExecutable, disableLoginShellDiscovery } from "./claude/path.js";
export type { ReferencePlugins } from "./claude/reference-plugins.js";
export { createReferencePlugins, REFERENCE_PLUGINS_DIR } from "./claude/reference-plugins.js";
export { createClaudeUsageSource } from "./claude/context-usage.js";
export { eventsFromHook } from "./claude/hook-events.js";

export { DEFAULT_WORDING } from "./wording.js";
/** 部品の能力が分からない時の既定（今の動き = claude）。読み込みの順に依らないよう関数にする。 */
export const defaultCapabilities = (): AgentCapabilities => ({ ...CLAUDE_CAPABILITIES, label: labelOf(DEFAULT_AGENT, undefined) });
