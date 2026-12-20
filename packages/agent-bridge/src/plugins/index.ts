import type { AgentPlugin } from "../runtime/index.ts";

/** 旧い固定の一覧（空のまま）。組み込みの registry は createBuiltinRegistry。 */
export const builtinPlugins: readonly AgentPlugin[] = [];

export { createBuiltinRegistry, type BuiltinRegistryOptions } from "./builtin.ts";
