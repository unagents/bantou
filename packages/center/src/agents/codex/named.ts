// 実体は agent-bridge/src/plugins/codex/named.ts。
import { CODEX_HOME as H, CODEX_SHARED as S, CODEX_LOGIN as L, codexVersionSpec } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import type { AgentDescriptor, AgentLoginSpec } from "../descriptor.js";

export const CODEX_HOME: AgentDescriptor["home"] = H;
export const CODEX_SHARED: AgentDescriptor["shared"] = S;
export const CODEX_VERSION: AgentDescriptor["version"] = codexVersionSpec();
export const CODEX_LOGIN: AgentLoginSpec = L;
