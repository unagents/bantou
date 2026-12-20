// 実体は agent-bridge/src/plugins/codex/launch.ts。祖先の一覧（launch-gate）をここで渡す。
import { codexTrusts as pluginCodexTrusts } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import { selfAndAncestors } from "./launch-gate.js";

export {
  PERMISSION_MODE_TO_CODEX,
  CODEX_DEFAULT_PERMISSION,
  codexAppServerFromArgs,
  codexPermissionOf,
  readCodexTrustedProjects,
  readCodexWorkspaceWriteNetworkAccess,
} from "@agent-hand/bantou-agent-bridge/plugins/codex";

/** codex の側の記録で信頼済みか（祖先を含む） */
export const codexTrusts = (trusted: ReadonlySet<string>, dir: string): boolean => pluginCodexTrusts(trusted, dir, selfAndAncestors);
