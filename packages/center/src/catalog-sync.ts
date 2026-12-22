// Center → Server のカタログの同期の配線（external-plugin-catalog §4 / §5、#84）。
// 通知（catalog-sync）は「保存した・確認した」の知らせで、適用ではない。適用は Server の catalog-state でだけ分かる。
// 旧 Server（catalogSync の能力が無い）には新形式を送らない。
import { isCatalogResponse, supportsCatalogSync } from "@agent-hand/bantou-protocol";
import type { CatalogQuery, CatalogState, PluginPrepareState } from "@agent-hand/bantou-protocol";
import { existsSync, readFileSync } from "node:fs";
import { atomicWriteSync } from "./atomic-file.js";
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
  /** Server ごとの catalog-state（適用した rev・準備状態）の保存先。再起動の後に読み直す。無ければ保存しない。 */
  stateFile?: string;
  /** 通知の再試行の初めの待ち（ms、倍々）。既定 2000。 */
  retryBaseMs?: number;
  /** 通知の再試行の回数の上限。既定 6。 */
  maxRetries?: number;
  log?: (msg: string) => void;
}): CatalogSyncService {
  const log = o.log ?? (() => {});
  const states = new Map<string, CatalogState>();
  const notified = new Map<string, { catalogId: string; revision: number }>();
  /** 保存 file を読めなかった理由。在る間は上書きしない（壊れた file を消さない）。 */
  let loadError: string | null = null;
  if (o.stateFile && existsSync(o.stateFile)) {
    try {
      const j = JSON.parse(readFileSync(o.stateFile, "utf8")) as { version?: unknown; states?: unknown };
      if (j.version !== 1 || typeof j.states !== "object" || j.states === null || Array.isArray(j.states)) throw new Error("形式が違う");
      const registered = new Set(o.registered());
      for (const [server, st] of Object.entries(j.states as Record<string, CatalogState>)) {
        if (!registered.has(server)) { log(`catalog-state の保存 file の未登録の server を捨てる: ${server}`); continue; }
        if (typeof st?.catalogId === "string" && Number.isInteger(st.revision) && Array.isArray(st.plugins)) states.set(server, st);
      }
    } catch (e) {
      loadError = e instanceof Error ? e.message : String(e);
      log(`catalog-state の保存 file を読めない（上書きしない）: ${o.stateFile} ${loadError}`);
    }
  }
  const saveStates = (): void => {
    if (!o.stateFile) return;
    if (loadError !== null) return;
    try { atomicWriteSync(o.stateFile, JSON.stringify({ version: 1, states: Object.fromEntries(states) }, null, 2) + "\n"); }
    catch (e) { log(`catalog-state を保存できない: ${msg(e)}`); }
  };
  const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

  const retryBase = o.retryBaseMs ?? 2000;
  const maxRetries = o.maxRetries ?? 6;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;
  /** 1 台への通知。失敗はバックオフで再試行（新しい通知が来たら古い再試行は捨てる）。 */
  async function notifyOne(name: string, why: string, attempt: number): Promise<void> {
    const t = timers.get(name);
    if (t) { clearTimeout(t); timers.delete(name); }
    if (closed || !o.registered().includes(name)) return;
    const { catalogId, revision } = o.store.snapshot();
    try {
      await o.link.sendCatalog(name, { protocol: "bantou", callType: "invoke", order: "catalog-sync", catalogId, revision });
      notified.set(name, { catalogId, revision });
      log(`catalog-sync を送った（${why}）: to=${name} rev=${revision}`);
    } catch (e) {
      if (attempt >= maxRetries) return log(`catalog-sync を送れない（再試行を打ち切る）: to=${name} ${msg(e)}`);
      const wait = retryBase * 2 ** attempt;
      log(`catalog-sync を送れない（${wait}ms 後に再試行 ${attempt + 1}/${maxRetries}）: to=${name} ${msg(e)}`);
      timers.set(name, setTimeout(() => void notifyOne(name, why, attempt + 1), wait));
    }
  }

  async function notify(why: string): Promise<void> {
    const regs = new Set(o.registered());
    if (regs.size === 0) return;
    let list;
    try { list = await o.link.listCapabilities({ servers: [...regs] }); } catch (e) { return log(`catalog-sync: 能力を読めない: ${msg(e)}`); }
    await Promise.all(list.servers.filter((s) => regs.has(s.name) && supportsCatalogSync(s.capabilities)).map((s) => notifyOne(s.name, why, 0))); // 旧 Server には送らない
  }

  o.link.onCatalogMessage((from, m, peerId) => {
    if (m.kind === "state") {
      if (!o.registered().includes(from)) return log(`catalog-state を受けない（未登録の server）: from=${from}`);
      states.set(from, m.state);
      saveStates();
      return;
    }
    if (!o.registered().includes(from)) return log(`catalog-query に答えない（未登録の server）: from=${from}`);
    const q: CatalogQuery = m.query;
    void (async () => {
      // 能力の無い Server（旧スキーマ）には新形式を送らない
      const caps = await o.link.listCapabilities({ servers: [from] });
      if (!caps.servers.some((s) => s.name === from && supportsCatalogSync(s.capabilities))) return log(`catalog-query に答えない（catalogSync の能力が無い）: from=${from}`);
      const snap = o.store.snapshot();
      const r = o.store.read(q.catalogId !== undefined && q.revision !== undefined ? { catalogId: q.catalogId, revision: q.revision } : {});
      const res = { protocol: "bantou", callType: "reply", order: "catalog-response", requestId: q.requestId, ...r, ...(r.kind === "unchanged" ? {} : { schemaVersion: snap.schemaVersion }) };
      if (!isCatalogResponse(res)) return log(`catalog-response の形が不正で送らない: to=${from}`);
      await o.link.sendCatalog(from, res, peerId);
    })().catch((e: unknown) => log(`catalog-response を送れない: to=${from} ${msg(e)}`));
  });

  const offChange = o.store.onChange(() => void notify("マスタ保存"));
  const offTrigger = o.trigger?.subscribe((ev) => void notify(ev.reason));

  return {
    statuses() {
      const master = o.store.snapshot();
      const names = new Set([...o.registered()]);
      // 登録から外れた Server の分は、実行中の控えからも保存 file からも消す
      let pruned = false;
      for (const k of [...states.keys()]) if (!names.has(k)) { states.delete(k); pruned = true; }
      for (const k of [...notified.keys()]) if (!names.has(k)) notified.delete(k);
      if (pruned) saveStates();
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
    close() { closed = true; offChange(); offTrigger?.(); for (const t of timers.values()) clearTimeout(t); timers.clear(); },
  };
}

/**
 * Center が使う登録済みの server の集合（重複なし）: remotes の控え + config の servers（name と peer）+ 各 session の settings.servers の範囲。
 * center-info の宛先は控え（remotes.ts announce）、launch の宛先は session の settings.servers の範囲（remotes.ts inRange）で決まるので、その和集合。
 */
export function registeredServers(o: { remotes: string[]; config: Array<{ name: string; peer?: string }>; sessions: Array<string[] | undefined> }): string[] {
  const out = new Set<string>(o.remotes);
  for (const c of o.config) { out.add(c.name); if (c.peer) out.add(c.peer); }
  for (const r of o.sessions) for (const n of r ?? []) out.add(n);
  return [...out];
}
