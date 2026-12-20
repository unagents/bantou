import type { AgentPlugin } from "@agent-hand/bantou-agent-runtime";

/** 旧い固定の一覧（空のまま。組み込みの一覧は `createBuiltinRegistry`）。 */
export const builtinPlugins: readonly AgentPlugin[] = [];

export { createBuiltinRegistry, type BuiltinRegistryOptions } from "./builtin.ts";
