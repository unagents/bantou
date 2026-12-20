import type { AgentDeps, AgentInstance, AgentPlugin } from "./contract.ts";
import { AgentRuntimeError } from "./errors.ts";
import { guardInstance } from "./guard.ts";
import { validateManifest, type AgentManifest } from "./manifest.ts";

export type AgentRegistry = {
  ids(): string[];
  manifests(): AgentManifest[];
  manifest(id: string): AgentManifest;
  /** 起動の入口。返る instance は終端・順序・close を守る包み付き。 */
  create(id: string, deps: AgentDeps): AgentInstance;
};

/** 固定の一覧から registry を作る。外部の code の動的 load は無い。 */
export function createRegistry(plugins: readonly AgentPlugin[]): AgentRegistry {
  const map = new Map<string, AgentPlugin>();
  for (const p of plugins) {
    const manifest = validateManifest(p.manifest);
    if (map.has(manifest.id)) throw new AgentRuntimeError("duplicate_agent", `duplicate agent id: ${manifest.id}`, manifest.id);
    map.set(manifest.id, p);
  }
  const get = (id: string) => {
    const p = map.get(id);
    if (!p) throw new AgentRuntimeError("unknown_agent", `unknown agent: ${id}`, id);
    return p;
  };
  return {
    ids: () => [...map.keys()],
    manifests: () => [...map.values()].map((p) => p.manifest),
    manifest: (id) => get(id).manifest,
    create(id, deps) {
      const p = get(id);
      // worker で来た許可の問いは host に届けず deny（自動許可しない）。
      const approval: AgentDeps["approval"] = async (req) =>
        req.mode === "worker" ? { decision: "deny", reason: "worker run: permission requests are denied" } : deps.approval(req);
      return guardInstance(p.manifest, p.create({ ...deps, approval }));
    },
  };
}
