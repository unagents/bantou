/**
 * Kuroco の SDK が作った Model（query・abort）を、会話の道の契約（AgentInstance・AgentHandle）へ写す（Issue #135）。
 * Model → AgentHandle の変換は Bantou 共通の一箇所（agent-bridge の runtime/kuroco-agent）に在る。ここは Center 固有の外側だけ: RunRequest → Options の組立、起動を断る判定、添付の取得。
 * 会話の管理（createAgentConversation）は今のまま: 起動の済み = 最初の status idle、会話の id = provider_session、終わり = run_end を 1 回。
 */
import { basename, dirname } from "node:path";
import { resolveAttachments } from "../conversation/attachment-input.js";
import type { AgentHandle, AgentInstance, ToolApproval } from "@agent-hand/bantou-agent-bridge/runtime";
import { startKurocoAgent } from "@agent-hand/bantou-agent-bridge/runtime/kuroco-agent";
export { KUROCO_CLOSE_GRACE_MS, KUROCO_CLOSE_TIMEOUT_MS } from "@agent-hand/bantou-agent-bridge/runtime/kuroco-agent";
import type { Options } from "@kuroco/contract";
import type { KurocoSDK } from "@kuroco/runtime";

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
      const append = req.instructions ?? req.providerOptions?.claude?.appendSystemPrompt;
      const mcp = mcpServersOf(req);
      const refused = refusedOf(req);
      const options: Omit<Options, "canUseTool"> = {
        cwd: req.cwd,
        env: req.env,
        permissionMode: req.permissionPolicy.mode as Options["permissionMode"],
        ...(req.resumeRef ? { resume: req.resumeRef } : req.newSessionId ? { sessionId: req.newSessionId } : {}),
        ...(append ? { systemPrompt: { type: "preset" as const, preset: SYSTEM_PROMPT_PRESET, append } } : {}),
        ...(mcp.servers ? { mcpServers: mcp.servers as Options["mcpServers"] } : {}),
        ...(req.permissionPolicy.allowedTools ? { allowedTools: req.permissionPolicy.allowedTools } : {}),
        ...(req.permissionPolicy.disallowedTools ? { disallowedTools: req.permissionPolicy.disallowedTools } : {}),
        ...(req.outputSchema ? { outputFormat: { type: "json_schema" as const, schema: req.outputSchema } } : {}),
      };
      return startKurocoAgent({
        agent: o.agent,
        ...(o.modelKey !== undefined ? { modelKey: o.modelKey } : {}),
        ...(o.sdk ? { sdk: o.sdk } : {}),
        options,
        approval,
        mode: req.mode,
        modelValue: req.modelValue,
        // 渡せない設定は、黙って落とさず起動を断る
        refuse: () => {
          const refusal = o.refuse?.();
          if (refusal) return refusal;
          if (mcp.skipped) return "MCP の設定（file の path か読めない JSON）は渡せない";
          if (refused.length > 0) return `渡せない起動の設定: ${refused.join(", ")}`;
          return undefined;
        },
        images: !!o.attachments,
        // 黙って落とさない: 画像でない添付は断る。画像は保存済みの添付の取得経路で id から引き直す（ここで path を読まない）
        attachments: async (i) => {
          const list = i.attachments ?? [];
          if (list.some((a) => !a.image)) return { reason: "画像でない添付は渡せない" };
          if (!o.attachments) return { reason: "添付の取得経路が無いので、添付つきの発言を受けない" };
          let got: readonly { image?: { mediaType: string; data: string } }[];
          try {
            got = await o.attachments(list.map((a) => a.ref.id));
          } catch (e) {
            return { reason: `添付を読めない: ${textOf(e)}` };
          }
          const images = got.flatMap((g) => (g.image ? [{ type: "image" as const, mediaType: g.image.mediaType, data: g.image.data }] : []));
          if (images.length !== list.length) return { reason: "添付の画像を取得できない" };
          return { item: { blocks: [...(i.text !== "" ? [{ type: "text" as const, text: i.text }] : []), ...images] } };
        },
      }, signal);
    },
  });
}
