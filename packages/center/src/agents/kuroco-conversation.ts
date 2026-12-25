/**
 * Kuroco の SDK が作った Model（query・abort）を、会話の道の契約（AgentInstance・AgentHandle）へ写す（Issue #135）。
 * 生成は Kuroco の公式の入口 kuroco.createAgent(name, options) が返す、model の key ごとの factory を呼ぶ（配置・設定は管理側。ここは持たない）。状態は 1 回の start の中だけ。
 * 会話の管理（createAgentConversation）は今のまま: 起動の済み = 最初の status idle、会話の id = provider_session、終わり = run_end を 1 回。
 */
import { randomUUID } from "node:crypto";
import { basename, dirname } from "node:path";
import { resolveAttachments } from "../conversation/attachment-input.js";
import { AgentRuntimeError, type AgentHandle, type AgentInstance, type RunInput, type RunResult, type RuntimeEvent, type ToolApproval } from "@agent-hand/bantou-agent-bridge/runtime";
import type { CanUseTool, Message, Model, Options, PromptInput } from "@kuroco/contract";
import { kuroco, type KurocoSDK } from "@kuroco/runtime";

/** 採用した agent 名と model の key（無ければ台帳の既定）。sdk は test 用の差し替え（無ければ本体の SDK）。 */
export interface KurocoAgentChoice {
  agent: string;
  modelKey?: string;
  sdk?: Pick<KurocoSDK, "agents" | "createAgent">;
  /** 発言の添付を、保存済みの添付の取得経路（center の resolveAttachments）で id から引き直す（画像の実データ）。無い時は添付つきの発言を断る。 */
  attachments?: (ids: readonly string[]) => Promise<readonly { image?: { mediaType: string; data: string } }[]>;
  /** 呼ぶ側だけが知る、起動を断る理由（無ければ起動する）。 */
  refuse?: () => string | undefined;
}

/**
 * 起動の入口が外から受け取る、Kuroco の採用の解決の結果（Issue #135）。解決（正規の台帳・採用版との対応づけ）は呼ぶ側が持ち、ここは推測しない。
 * ok: false = 採用しているが agent 名・model の key を解決できない（起動を断る。旧い道へは落とさない）。採用していない session は、この値自体を渡さない（undefined）。
 */
export type KurocoLaunchChoice = ({ ok: true } & KurocoAgentChoice) | { ok: false; error: string };

/** 添付の取得経路を、session の置き場（<workspace>/<session>）から組んで足す（既に在る時・置き場が無い時はそのまま）。 */
export function withSessionAttachments(k: KurocoAgentChoice, sessionDir: string | undefined): KurocoAgentChoice {
  if (k.attachments || !sessionDir) return k;
  return { ...k, attachments: (ids) => resolveAttachments({ workspace: dirname(sessionDir), session: basename(sessionDir), ids }) };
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

/** system prompt の後ろへ足す時の preset 名（Kuroco の Options は preset + append の形）。 */
const SYSTEM_PROMPT_PRESET = "claude_code";

type Req = Parameters<AgentInstance["start"]>[0];

/** RunRequest の MCP（共通の mcpServers と、claude の --mcp-config の JSON）を Kuroco の mcpServers へ。path の mcpConfig は渡せない（skipped）。 */
function mcpServersOf(req: Req): { servers?: Record<string, unknown>; skipped: boolean } {
  const servers: Record<string, unknown> = {};
  let skipped = false;
  const cfg = req.providerOptions?.claude?.mcpConfig;
  if (typeof cfg === "string" && cfg.trim() !== "") {
    try {
      const j = JSON.parse(cfg) as { mcpServers?: unknown } | null;
      const m = j && typeof j === "object" ? (j.mcpServers ?? j) : null;
      if (m && typeof m === "object" && !Array.isArray(m)) Object.assign(servers, m);
      else skipped = true;
    } catch { skipped = true; }
  }
  for (const { name, ...def } of req.mcpServers ?? []) servers[name] = def;
  return { ...(Object.keys(servers).length > 0 ? { servers } : {}), skipped };
}

/** RunRequest に在るが、Kuroco の Options へ渡せない項目の名前（黙って落とさず、起動を断る理由に出す）。 */
function refusedOf(req: Req): string[] {
  const keys: string[] = [];
  const has = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : v != null && v !== "");
  if (has(req.timeoutMs)) keys.push("timeoutMs");
  if (has(req.permissionPolicy.sandbox)) keys.push("permissionPolicy.sandbox");
  const c = req.providerOptions?.claude;
  if (has(c?.pluginDirs)) keys.push("claude.pluginDirs");
  if (has(c?.settings)) keys.push("claude.settings");
  if (has(c?.extraArgs)) keys.push("claude.extraArgs");
  const x = req.providerOptions?.codex;
  if (has(x?.writableRoots)) keys.push("codex.writableRoots");
  if (has(x?.workspaceWriteNetworkAccess)) keys.push("codex.workspaceWriteNetworkAccess");
  if (has(x?.extraArgs)) keys.push("codex.extraArgs");
  return keys;
}

/** createAgentConversation の `agent:` に渡す形。 */
export function kurocoAgent(o: KurocoAgentChoice): (approval: ToolApproval) => AgentInstance {
  return (approval) => ({
    probe: async () => ({ available: true }),
    start(req, signal): AgentHandle {
      const out = queue<RuntimeEvent>();
      const input = queue<PromptInput>();
      let model: Model | null = null;
      /** 送ったが result の来ていない発言の数 */
      let pending = 0;
      /** 今の turn の Message が 1 つでも来た（止める指示が届く） */
      let active = false;
      let closed = false;
      let ended = false;
      let told: string | null = null;
      /** 積んだ発言を捨て、動いている turn を止める（signal の abort と close） */
      const stop = (): void => {
        closed = true;
        input.clear();
        input.close();
        if (model && pending > 0) void Promise.resolve().then(() => model?.abort()).catch(() => {});
      };
      const onAbort = (): void => stop();
      const end = (result: RunResult): void => {
        if (ended) return;
        ended = true;
        signal.removeEventListener("abort", onAbort);
        out.push({ kind: "run_end", result: { ...result, ...(told ? { providerSessionId: told } : {}) } });
        out.close();
        input.clear();
        input.close();
      };
      const canUseTool: CanUseTool = async (toolName, toolInput, r) => {
        let a: Awaited<ReturnType<ToolApproval>>;
        try {
          a = await approval({ askId: r?.toolUseId ?? randomUUID(), toolName, input: toolInput, mode: req.mode, signal, ...(r?.suggestions ? { suggestions: r.suggestions } : {}), ...(r?.title ? { description: r.title } : {}) });
        } catch (e) {
          // 判断を得られない時は通さない
          return { behavior: "deny", message: `許可を確かめられない: ${textOf(e)}` };
        }
        if (a.decision === "allow") return { behavior: "allow", ...(a.updatedInput ? { updatedInput: a.updatedInput } : {}) };
        if (a.decision === "answer") return { behavior: "allow", updatedInput: { ...(toolInput as Record<string, unknown>), answers: a.answers } };
        return { behavior: "deny", message: a.reason ?? "" };
      };
      const append = req.instructions ?? req.providerOptions?.claude?.appendSystemPrompt;
      const mcp = mcpServersOf(req);
      const refused = refusedOf(req);
      const options: Options = {
        cwd: req.cwd,
        env: req.env,
        permissionMode: req.permissionPolicy.mode as Options["permissionMode"],
        ...(req.resumeRef ? { resume: req.resumeRef } : req.newSessionId ? { sessionId: req.newSessionId } : {}),
        ...(append ? { systemPrompt: { type: "preset" as const, preset: SYSTEM_PROMPT_PRESET, append } } : {}),
        ...(mcp.servers ? { mcpServers: mcp.servers as Options["mcpServers"] } : {}),
        ...(req.permissionPolicy.allowedTools ? { allowedTools: req.permissionPolicy.allowedTools } : {}),
        ...(req.permissionPolicy.disallowedTools ? { disallowedTools: req.permissionPolicy.disallowedTools } : {}),
        ...(req.outputSchema ? { outputFormat: { type: "json_schema" as const, schema: req.outputSchema } } : {}),
        canUseTool,
      };
      const onMessage = (m: Message): void => {
        if (m.sessionId && m.sessionId !== told) { out.push({ kind: "provider_session", id: m.sessionId, prev: told }); told = m.sessionId; }
        if (m.kind === "result") {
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
        // user_message は center が 1 つだけ作る（Kuroco の側の写しは流さない）
        if (m.kind === "user_message") return;
        const { sessionId: _s, ...body } = m;
        out.push(body);
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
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
          if (mcp.skipped) throw new Error("kuroco: MCP の設定（file の path か読めない JSON）は渡せない");
          if (refused.length > 0) throw new Error(`kuroco: 渡せない起動の設定: ${refused.join(", ")}`);
          if (req.modelValue != null && req.modelValue !== "" && req.modelValue !== chosen.value) throw new Error(`kuroco: model の指定 ${req.modelValue} が、model の key ${key} の値 ${chosen.value} と食い違う`);
          const made = await sdk.createAgent(o.agent, options);
          const make = Object.hasOwn(made, key) ? made[key] : undefined;
          if (typeof make !== "function") throw new Error(`kuroco: agent ${o.agent} が model の key ${key} を export していない`);
          model = make();
          if (signal.aborted) { end({ outcome: "cancelled" }); return; }
          out.push({ kind: "status", state: "idle" });
          for await (const m of model.query({ prompt: input.items })) onMessage(m);
          end({ outcome: signal.aborted ? "cancelled" : "ok" });
        } catch (e) {
          end(signal.aborted ? { outcome: "cancelled" } : { outcome: "error", error: { code: "provider_error", message: textOf(e) } });
        }
      })();
      return {
        capabilities: { interrupt: true, setModel: false, setPermissionMode: false, steer: false, images: !!o.attachments, contextUsage: true, resume: true },
        events: out.items,
        async send(i: RunInput) {
          if (ended) return { accepted: false, code: "crashed", reason: "kuroco: 実行は終わっている" };
          if (closed) return { accepted: false, code: "crashed", reason: "kuroco: 実行を閉じている" };
          let item: PromptInput = { text: i.text };
          if (i.attachments && i.attachments.length > 0) {
            // 黙って落とさない: 画像でない添付は断る。画像は保存済みの添付の取得経路で id から引き直す（ここで path を読まない）
            if (i.attachments.some((a) => !a.image)) return { accepted: false, code: "provider_error", reason: "kuroco: 画像でない添付は渡せない" };
            if (!o.attachments) return { accepted: false, code: "provider_error", reason: "kuroco: 添付の取得経路が無いので、添付つきの発言を受けない" };
            let got: readonly { image?: { mediaType: string; data: string } }[];
            try {
              got = await o.attachments(i.attachments.map((a) => a.ref.id));
            } catch (e) {
              return { accepted: false, code: "provider_error", reason: `kuroco: 添付を読めない: ${textOf(e)}` };
            }
            const images = got.flatMap((g) => (g.image ? [{ type: "image" as const, mediaType: g.image.mediaType, data: g.image.data }] : []));
            if (images.length !== i.attachments.length) return { accepted: false, code: "provider_error", reason: "kuroco: 添付の画像を取得できない" };
            if (ended || closed) return { accepted: false, code: "crashed", reason: "kuroco: 実行は終わっている" };
            item = { blocks: [...(i.text !== "" ? [{ type: "text" as const, text: i.text }] : []), ...images] };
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
        async close() { stop(); },
      };
    },
  });
}
