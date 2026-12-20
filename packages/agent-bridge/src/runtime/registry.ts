import type { AgentDeps, AgentInstance, AgentPlugin } from "./contract.ts";
import { AgentRuntimeError, wrapPluginError } from "./errors.ts";
import { createAskGate, guardInstance } from "./guard.ts";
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
  // 検証した複製（freeze 済み）だけを持つ。plugin 側の manifest を後から書き換えても効かない。
  const map = new Map<string, AgentPlugin>();
  for (const p of plugins) {
    if (typeof p !== "object" || p === null) throw new AgentRuntimeError("invalid_manifest", "plugin must be an object");
    const rawManifest: unknown = Object.hasOwn(p, "manifest") ? p.manifest : undefined;
    const create: unknown = p.create;
    const manifest = validateManifest(rawManifest);
    if (typeof create !== "function") throw new AgentRuntimeError("invalid_manifest", "plugin.create must be a function", manifest.id);
    if (map.has(manifest.id)) throw new AgentRuntimeError("duplicate_agent", `duplicate agent id: ${manifest.id}`, manifest.id);
    map.set(manifest.id, { manifest, create: (deps) => (create as AgentPlugin["create"]).call(p, deps) });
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
      // host に届けるのは interactive の問いだけ。worker・未知・無指定は host に届けず deny（自動許可しない）。
      const asks = createAskGate();
      const approval: AgentDeps["approval"] = async (req) => {
        if (req.mode !== "interactive") return { decision: "deny", reason: "only interactive permission requests reach the host" };
        return req.inOrder ? asks.hold(req, () => deps.approval(req)) : deps.approval(req);
      };
      let inst: AgentInstance;
      try { inst = p.create({ ...deps, approval }); } catch (e) { throw wrapPluginError(e, "create", id); }
      if (typeof inst !== "object" || inst === null || typeof inst.start !== "function" || typeof inst.probe !== "function") throw new AgentRuntimeError("plugin_error", "create returned an invalid instance", id);
      return guardInstance(p.manifest, inst, undefined, deps.logger, asks);
    },
  };
}
