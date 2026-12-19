import { accessSync, constants as fsConstants } from "node:fs";
import { CLAUDE_CAPABILITIES, createClaudeAdapter, type ClaudeAdapterDeps } from "./claude/adapter.js";
import { CLAUDE_WORDING } from "./claude/wording.js";
import { CODEX_CAPABILITIES } from "./codex/adapter.js";
import { createCodexAdapter } from "./codex/adapter.js";
import { resolveCodex } from "./codex/path.js";
import { log as defaultLog } from "../log.js";
import { CODEX_WORDING } from "./codex/wording.js";
import type { AgentWording } from "./wording.js";
import type { AgentCapabilities, AgentId, InteractiveAgentAdapter } from "./types.js";
import type { ResolvedClaude } from "./claude/path.js";

export { CLAUDE_CAPABILITIES };

export const DEFAULT_AGENT: AgentId = "claude";
/** 保存に agent が無い（古い記録）は既定。 */
export const agentOf = (id: AgentId | undefined): AgentId => id ?? DEFAULT_AGENT;
/** 種類が claude か（agent が未指定の古い記録も claude の種類）。行を引く事ではない。 */
export const isClaudeKind = (id: AgentId | undefined): boolean => agentOf(id) === "claude";

/** center が使えるエージェントの一覧の 1 件（GraphQL の agents query の元）。 */
export interface AgentAvailability {
  id: AgentId;
  label: string;
  available: boolean;
  /** 使えない理由（使える時は null）。 */
  reason: string | null;
  capabilities: AgentCapabilities | null;
}

/** codex の実行 file の確かめの結果（probeAgents が更新する。確かめる前は「未確認」で選べない）。 */
let codexProbe: { ok: true; path: string; source: string } | { ok: false; reason: string } = { ok: false, reason: "codex の実行 file をまだ確かめていない" };

/** codex の実行 file を確かめ直す（遅い host を待たせないよう、API の入口で呼ぶ）。 */
export async function probeAgents(resolve: typeof resolveCodex = resolveCodex): Promise<void> {
  try {
    const r = await resolve(undefined, defaultLog);
    codexProbe = r.ok ? { ok: true, path: r.path, source: r.source } : { ok: false, reason: r.reason };
  } catch (e) {
    codexProbe = { ok: false, reason: `codex の実行 file を確かめられない: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** claude の実行 file の確かめ元（daemon が起動時に渡す。無い間は確かめず available: true）。 */
let claudeCheck: (() => string | null) | null = null;
export function setClaudeCheck(f: (() => string | null) | null): void { claudeCheck = f; }
/** PATH・指定 path から実行 file が見つかるか。見つからない時は理由。 */
export function claudeExecutableProblem(path: string): string | null {
  const cands = path.includes("/") ? [path] : (process.env.PATH ?? "").split(":").filter(Boolean).map((d) => `${d}/${path}`);
  for (const c of cands) { try { accessSync(c, fsConstants.X_OK); return null; } catch { /* 次 */ } }
  return `claude の実行 file が見つからない: ${path}`;
}

/** test 用: 確かめの結果を直接決める。 */
export function setCodexProbeForTest(p: typeof codexProbe): void {
  codexProbe = p;
}

/**
 * 部品の起動に使う実行 file。claude は渡された物（設定 remoteControl.claude を含む決め方は claude/path.ts のまま）、
 * 他は確かめた実行 file（無ければ id の名前を PATH 任せにする）。
 */
export function executableFor(id: AgentId, claude: ResolvedClaude): { path: string; source: string } {
  if (id === "claude") return claude;
  return id === "codex" && codexProbe.ok ? { path: codexProbe.path, source: codexProbe.source } : { path: id, source: "PATH" };
}

const claudeReason = (): string | null => (claudeCheck ? claudeCheck() : null);

/** この版の center が使えるエージェント。codex は実行 file が確かめられた時だけ選べる。 */
export function listAgents(): AgentAvailability[] {
  return [
    { id: "claude", label: CLAUDE_CAPABILITIES.label, available: claudeReason() === null, reason: claudeReason(), capabilities: CLAUDE_CAPABILITIES },
    { id: "codex", label: CODEX_CAPABILITIES.label, available: codexProbe.ok, reason: codexProbe.ok ? null : codexProbe.reason, capabilities: CODEX_CAPABILITIES },
  ];
}

/** id のエージェントの今の状態。知らない id は使えない（理由つき）。 */
export function agentAvailability(id: AgentId): AgentAvailability {
  return listAgents().find((a) => a.id === id) ?? { id, label: id, available: false, reason: `この版の center では使えないエージェント: ${id}`, capabilities: null };
}

/** この版の center の部品（session ごとに保存されている agent から選ぶ。部品を足す所はここだけ）。 */
export function createAdapters(claude: ClaudeAdapterDeps): Map<AgentId, InteractiveAgentAdapter> {
  return new Map<AgentId, InteractiveAgentAdapter>([
    ["claude", createClaudeAdapter(claude)],
    ["codex", createCodexAdapter({ log: claude.log })],
  ]);
}

/** 部品ごとの語（部品を足す所はここだけ）。知らない id は claude（今の動き）。 */
const WORDINGS: Record<AgentId, AgentWording> = { claude: CLAUDE_WORDING, codex: CODEX_WORDING };
export function wordingFor(agent: string | undefined): AgentWording {
  return (agent !== undefined ? WORDINGS[agent] : undefined) ?? CLAUDE_WORDING;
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
export const defaultCapabilities = (): AgentCapabilities => CLAUDE_CAPABILITIES;
