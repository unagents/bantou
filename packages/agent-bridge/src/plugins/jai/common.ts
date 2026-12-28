/** interactive・run が共有する物: 依存の型、非同期の queue、失敗の分類、session の組み立て。 */
import type { AgentDeps, McpServerDef, RunRequest } from "../../runtime/index.ts";
import type { RunErrorCode } from "../../runtime/index.ts";
import type { RuntimeEvent } from "../../runtime/events.ts";
import type { NormalizedOutput } from "../../runtime/normalize.ts";
import { JAI_DEFAULT_AGENT_ID } from "./options.js";
import type { JaiSdkDriverOptions, JaiSdkDriver } from "./sdk-driver.js";
import type { JaiMcpServer } from "./sdk-types.js";
import type { JaiSessionLaunch } from "./session-launch.js";
import { createJaiSession, type JaiApprovalAnswer, type JaiSession, type JaiSessionOptions } from "./session.js";

/** 実行子の起こし方と、test で差し替える口。 */
export type JaiRunDeps = {
  agent: AgentDeps;
  launch: JaiSessionLaunch;
  driverFactory?: (o: JaiSdkDriverOptions) => JaiSdkDriver;
  readyTimeoutMs?: number;
  turnStartTimeoutMs?: number;
  /** この host の manifest に出した catalog。起動前の再検証に使う。 */
  catalog?: import("../../runtime/manifest.ts").ModelCatalog | null;
};

export class EventQueue {
  private q: RuntimeEvent[] = [];
  private wake: (() => void) | null = null;
  private closed = false;
  push(e: RuntimeEvent): void {
    if (this.closed) return;
    this.q.push(e);
    this.wake?.();
  }
  end(): void {
    this.closed = true;
    this.wake?.();
  }
  readonly events: AsyncIterable<RuntimeEvent> = {
    [Symbol.asyncIterator]: () => ({
      next: async (): Promise<IteratorResult<RuntimeEvent>> => {
        while (true) {
          const e = this.q.shift();
          if (e) return { value: e, done: false };
          if (this.closed) return { value: undefined, done: true };
          await new Promise<void>((r) => (this.wake = r));
          this.wake = null;
        }
      },
    }),
  };
}

/** 正規化器の出力 → 契約の event（進行中の差分は契約に無いので捨てる。at・sessionId は host が付ける）。 */
export function toRuntime(out: NormalizedOutput): RuntimeEvent | null {
  if (out.type !== "event") return null;
  const { at: _at, sessionId: _s, ...body } = out.event;
  return body as RuntimeEvent;
}

/** run 中の失敗の notice（正規化器の code）→ 契約の code。 */
export const codeOfNotice = (code: string): RunErrorCode | null =>
  code === "auth_required" ? "auth_missing" : code === "jai_error" || code === "jai_limit" || code === "jai_sdk_failed" ? "provider_error" : null;

const isStrRec = (v: unknown): v is Record<string, string> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");
const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)(:-([^}]*))?\}/g;
const expandRefs = (s: string, env: Record<string, string | undefined>): string => s.replace(ENV_REF, (_m, n: string, _d, def: string | undefined) => env[n] ?? def ?? "");
const missingRef = (v: string, env: Record<string, string | undefined>): boolean => [...v.matchAll(ENV_REF)].some((m) => m[2] === undefined && env[m[1] ?? ""] === undefined);

/** http の url・headers の展開。SDK 0.2.0 の host（Center の jaiMcpServers）と同じ読み方: 空の値は無い扱いで、default が在ればそれ。参照先が無ければ null（空の認証 header で繋がない）。stdio は expandRefs のまま。 */
const expandHttp = (s: string, env: Record<string, string | undefined>): string | null => {
  let missing = false;
  const out = s.replace(ENV_REF, (_m, n: string, _d, def: string | undefined) => {
    const x = env[n];
    if (x !== undefined && x !== "") return x;
    if (def !== undefined) return def;
    missing = true;
    return "";
  });
  return missing ? null : out;
};

/** 添付の path を文に足す（SDK に添付の口が無い）。image も path で渡す。 */
export const withPathText = (text: string, paths: readonly string[]): string => text + paths.map((p) => ` ${p} `).join("");

/**
 * MCP を SDK に渡せる物（stdio・Streamable HTTP）と付けられない物の名前に分ける。`${VAR}` は子の env で展開し、参照先が無い物は unresolved（付けない）。http は空の値も無い扱い（default が在ればそれ）、stdio は空の値へ展開する。
 * SSE・形の違う定義・http(s) で始まらない url は dropped。出すのは名前だけ（args・env・url・headers の値は出さない）。
 */
export function jaiStdioMcp(defs: McpServerDef[] | undefined, env: Record<string, string | undefined> = {}): { servers: Record<string, JaiMcpServer>; dropped: string[]; unresolved: string[] } {
  const servers: Record<string, JaiMcpServer> = {};
  const dropped: string[] = [];
  const unresolved: string[] = [];
  const expandAll = (r: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, expandRefs(v, env)]));
  for (const d of defs ?? []) {
    if (d.type === "stdio" && d.command) {
      if ([...(d.args ?? []), ...Object.values(d.env ?? {})].some((v) => missingRef(v, env))) { unresolved.push(d.name); continue; }
      servers[d.name] = {
        command: d.command,
        ...(d.args ? { args: d.args.map((a) => expandRefs(a, env)) } : {}),
        ...(d.env ? { env: expandAll(d.env) } : {}),
      };
      continue;
    }
    if (d.type === "http" && typeof d.url === "string" && (d.headers === undefined || isStrRec(d.headers))) {
      const rawUrl = expandHttp(d.url, env);
      const headers = Object.entries(d.headers ?? {}).map(([k, v]) => [k, expandHttp(v, env)] as const);
      if (rawUrl === null || headers.some(([, v]) => v === null)) { unresolved.push(d.name); continue; }
      const url = rawUrl.trim();
      if (!url.startsWith("http://") && !url.startsWith("https://")) { dropped.push(d.name); continue; }
      servers[d.name] = { type: "http", url, ...(d.headers ? { headers: Object.fromEntries(headers.map(([k, v]) => [k, v ?? ""])) } : {}) };
      continue;
    }
    dropped.push(d.name);
  }
  return { servers, dropped, unresolved };
}

export type SessionWiring = Pick<JaiSessionOptions, "emit" | "onProcess" | "onFail" | "onStateChange" | "onTurnStart" | "onSessionId" | "onChildExit" | "onUsage" | "maxRestarts" | "onAsksCancelled"> & { decide: JaiSessionOptions["decide"]; instructions?: string; mode?: "ask" | "auto" | "readOnly" };

export function makeSession(deps: JaiRunDeps, req: RunRequest, w: SessionWiring): JaiSession {
  const env = { ...deps.launch.env, ...req.env };
  let mcpWarned = false;
  const jai = req.providerOptions?.jai;
  return createJaiSession({
    command: deps.launch.command,
    args: deps.launch.args,
    cwd: req.cwd,
    env,
    plan: () => {
      const { servers, dropped, unresolved } = jaiStdioMcp(req.mcpServers, env);
      const warn = !mcpWarned && (dropped.length > 0 || unresolved.length > 0);
      if (warn) mcpWarned = true;
      const notices: { level: "warn"; code: string; text: string }[] = [];
      if (warn && unresolved.length > 0) notices.push({ level: "warn", code: "jai_mcp_env_missing", text: `JAI に付けなかった MCP（参照する環境変数が無い）: ${unresolved.join(", ").slice(0, 256)}` });
      if (warn && dropped.length > 0) notices.push({ level: "warn", code: "jai_mcp_unsupported", text: `JAI に付けられない MCP（未対応の transport・不正な定義）: ${dropped.join(", ").slice(0, 256)}` });
      return {
        options: {
          agent: jai?.agent || JAI_DEFAULT_AGENT_ID,
          // system prompt の後ろに付き、サブエージェントにも届く口（systemPrompt は main の先頭に入り、サブエージェントに届かない）
          ...(w.instructions ? { instructions: w.instructions } : {}),
          // resume は保存済みの会話の認証のまま（project を足さない）
          ...(jai?.project && !req.resumeRef ? { project: jai.project } : {}),
          builtinTools: true,
          mcpServers: servers,
          subagents: {},
          // 呼び手が渡した時だけ SDK へ渡す（無指定は SDK の既定 = Ask）
          ...(w.mode ? { mode: w.mode } : {}),
        },
        notices,
      };
    },
    ...(req.modelValue ? { model: req.modelValue } : {}),
    ...(req.resumeRef ? { resumeSessionId: req.resumeRef } : {}),
    readyTimeoutMs: deps.readyTimeoutMs,
    turnStartTimeoutMs: deps.turnStartTimeoutMs,
    driverFactory: deps.driverFactory,
    log: (m) => deps.agent.logger.debug(m),
    emit: w.emit,
    decide: w.decide,
    onProcess: w.onProcess,
    onFail: w.onFail,
    onStateChange: w.onStateChange,
    onTurnStart: w.onTurnStart,
    onChildExit: w.onChildExit,
    onSessionId: w.onSessionId,
    onUsage: w.onUsage,
    onAsksCancelled: w.onAsksCancelled,
    maxRestarts: w.maxRestarts,
  });
}

export const denyAll = async (): Promise<JaiApprovalAnswer> => ({ decision: "deny", reason: "worker run: approval is not available" });
