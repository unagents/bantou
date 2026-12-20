// 実体は agent-plugins/src/codex/named.ts。版の解析と最小の版（path.ts。次の回で移す）をここで渡す。
import { CODEX_MIN_VERSION, parseCodexVersion } from "./path.js";
import { CODEX_HOME as H, CODEX_SHARED as S, CODEX_LOGIN as L, codexVersionSpec } from "@agent-hand/bantou-agent-plugins/codex";
import type { AgentDescriptor, AgentLoginSpec } from "../descriptor.js";

export const CODEX_HOME: AgentDescriptor["home"] = H;
export const CODEX_SHARED: AgentDescriptor["shared"] = S;
export const CODEX_VERSION: AgentDescriptor["version"] = codexVersionSpec({ parseCodexVersion, minVersion: CODEX_MIN_VERSION });
export const CODEX_LOGIN: AgentLoginSpec = L;
