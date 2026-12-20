import type { AgentPlugin } from "../runtime/index.ts";

/** 組み込みプラグインの固定の一覧。claude / codex / jai は後の Issue（#5〜#7）で足す。 */
export const builtinPlugins: readonly AgentPlugin[] = [];
export { createBuiltinRegistry, type BuiltinRegistryOptions } from "./builtin.ts";
