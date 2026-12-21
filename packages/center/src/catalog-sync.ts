// Center → Server のカタログの同期の配線（external-plugin-catalog §4 / §5、#84）。
// 通知（catalog-sync）は「保存した・確認した」の知らせで、適用ではない。適用は Server の catalog-state でだけ分かる。
// 旧 Server（catalogSync の能力が無い）には新形式を送らない。
import { supportsCatalogSync } from "@agent-hand/bantou-protocol";
import type { CatalogQuery, CatalogState, PluginPrepareState } from "@agent-hand/bantou-protocol";
import type { ServerLink as Link } from "./server-link.ts";
import type { PluginCatalogStore } from "./plugin-catalog-store.ts";
import type { CatalogSyncTrigger } from "./catalog-sync-check.ts";

export interface ServerCatalogStatus {
  server: string;
  /** Server が適用したと返した rev（まだ返していなければ null）。マスタの適用状態。 */
  applied: { catalogId: string; revision: number } | null;
  /** 適用した rev がマスタの今と一致か（applied が無ければ false）。 */
  matchesMaster: boolean;
  /** 最後に catalog-sync を送った rev（通知済みであって適用済みではない）。 */
  notified: { catalogId: string; revision: number } | null;
  /** プラグインごとの準備状態・失敗理由（マスタの適用とは別）。 */
  plugins: PluginPrepareState[];
}

export interface CatalogSyncService {
  statuses(): ServerCatalogStatus[];
  close(): void;
}

export function createCatalogSync(o: {
  store: PluginCatalogStore;
  link: Pick<Link, "sendCatalog" | "onCatalogMessage" | "listCapabilities">;
  trigger?: CatalogSyncTrigger;
  /** この Center が使う登録済みの server の名前。 */
  registered: () => string[];
  log?: (msg: string) => void;
}): CatalogSyncService {
  const log = o.log ?? (() => {});
  const states = new Map<string, CatalogState>();
  const notified = new Map<string, { catalogId: string; revision: number }>();
  const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

  async function notify(why: string): Promise<void> {
    const regs = new Set(o.registered());
    if (regs.size === 0) return;
    const { catalogId, revision } = o.store.snapshot();
    let list;
    try { list = await o.link.listCapabilities({ servers: [...regs] }); } catch (e) { return log(`catalog-sync: 能力を読めない: ${msg(e)}`); }
    for (const s of list.servers) {
      if (!regs.has(s.name) || !supportsCatalogSync(s.capabilities)) continue; // 旧 Server には送らない
      try {
        await o.link.sendCatalog(s.name, { protocol: "bantou", callType: "invoke", order: "catalog-sync", catalogId, revision });
        notified.set(s.name, { catalogId, revision });
        log(`catalog-sync を送った（${why}）: to=${s.name} rev=${revision}`);
      } catch (e) { log(`catalog-sync を送れない: to=${s.name} ${msg(e)}`); }
    }
  }

  o.link.onCatalogMessage((from, m) => {
    if (m.kind === "state") {
      if (!o.registered().includes(from)) return log(`catalog-state を受けない（未登録の server）: from=${from}`);
      states.set(from, m.state);
      return;
    }
    if (!o.registered().includes(from)) return log(`catalog-query に答えない（未登録の server）: from=${from}`);
    const q: CatalogQuery = m.query;
    const r = o.store.read(q.catalogId !== undefined && q.revision !== undefined ? { catalogId: q.catalogId, revision: q.revision } : {});
    void o.link.sendCatalog(from, { protocol: "bantou", callType: "reply", order: "catalog-response", requestId: q.requestId, ...r } as never)
      .catch((e: unknown) => log(`catalog-response を送れない: to=${from} ${msg(e)}`));
  });

  const offChange = o.store.onChange(() => void notify("マスタ保存"));
  const offTrigger = o.trigger?.subscribe((ev) => void notify(ev.reason));

  return {
    statuses() {
      const master = o.store.snapshot();
      const names = new Set([...o.registered()]);
      return [...names].map((server) => {
        const st = states.get(server);
        return {
          server,
          applied: st ? { catalogId: st.catalogId, revision: st.revision } : null,
          matchesMaster: !!st && st.catalogId === master.catalogId && st.revision === master.revision,
          notified: notified.get(server) ?? null,
          plugins: st ? st.plugins.map((p) => ({ ...p })) : [],
        };
      });
    },
    close() { offChange(); offTrigger?.(); },
  };
}
