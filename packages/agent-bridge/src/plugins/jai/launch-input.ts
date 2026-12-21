/**
 * 起動入力の再検証（Issue #7 / #40）。実行子を起こす前に、plugin の入口で型付きに拒む。
 * 黙って捨てない。今回の agentOptions の許可集合は空。Server の型は変えない。
 */
import { AgentRuntimeError, type RunRequest } from "../../runtime/index.ts";
import type { ModelCatalog } from "../../runtime/manifest.ts";

const REQUEST_KEYS = new Set([
  "mode", "cwd", "profileRef", "modelValue", "env", "instructions", "mcpServers",
  "outputSchema", "permissionPolicy", "resumeRef", "newSessionId", "timeoutMs",
  "closeGraceMs", "sendTimeoutMs", "providerOptions", "hooks", "input", "agentOptions",
]);

/** ローカルの session の指定だけ。遠隔の引数・env・経路・認証・権限は含めない。 */
const JAI_OPTION_KEYS = new Set(["project", "agent", "onUsage"]);

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 関数宣言にする（never を返す矢印関数の const では、呼んだ後の型の絞り込みが効かない）。 */
function reject(message: string): never {
  throw new AgentRuntimeError("invalid_request", message, "jai");
}

/**
 * catalog = この host が manifest に出した一覧。null は一覧が無い。
 * modelValue は解決済みの provider の値（id でも照合する）。null は指定なし（古い記録）。
 */
export function assertJaiLaunchInput(request: RunRequest, catalog: ModelCatalog | null): void {
  const raw = request as unknown as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!REQUEST_KEYS.has(key)) reject(`未定義の起動入力: ${key}`);
  }
  const agentOptions = raw.agentOptions;
  if (agentOptions !== undefined) {
    if (!isRec(agentOptions) || Object.keys(agentOptions).length > 0) reject("agentOptions は今回許可しない");
  }
  if (request.modelValue !== null) {
    if (catalog === null) reject("この host には model の一覧が無い");
    const ok = catalog.models.some((m) => m.value === request.modelValue || m.id === request.modelValue);
    if (!ok) reject("catalog に無い model");
  }
  const po = request.providerOptions as (Record<string, unknown> | undefined);
  if (po !== undefined) {
    if (!isRec(po)) reject("providerOptions は object");
    for (const key of Object.keys(po)) {
      if (key !== "jai") reject(`未定義の providerOptions: ${key}`);
    }
    const jai = po.jai;
    if (jai !== undefined) {
      if (!isRec(jai)) reject("providerOptions.jai は object");
      for (const key of Object.keys(jai)) {
        if (!JAI_OPTION_KEYS.has(key)) reject(`未定義の jai 起動入力: ${key}`);
      }
      const nested = jai.agentOptions;
      if (nested !== undefined) {
        if (!isRec(nested) || Object.keys(nested).length > 0) reject("agentOptions は今回許可しない");
      }
    }
  }
  const policy = request.permissionPolicy as unknown as Record<string, unknown> | undefined;
  if (policy && isRec(policy)) {
    for (const key of ["extraArgs", "workerArgs", "args", "env", "command", "credentials"]) {
      if (policy[key] !== undefined) reject(`権限の遠隔指定は許可しない: ${key}`);
    }
  }
}
