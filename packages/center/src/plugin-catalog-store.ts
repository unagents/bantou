// Center 実行カタログの永続化と revision の規則（external-plugin-catalog §2.2 / §4）。
// 専用の 1 file に catalog v1 本体と差分の履歴を 1 object で持つ。1 回の rename が同一トランザクション。
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { validateCatalogV1, nextCatalogRevision, catalogContentEquals, canonicalJson, type CatalogV1, type CatalogPlugin } from "@agent-hand/bantou-agent-bridge/contract";
import { atomicWriteSync } from "./atomic-file.ts";

// protocol 2.6.0 の CatalogEntryShell / CatalogChange に合わせた型（protocol 2.6.0 が入ったら import に差し替える）。
export interface CatalogEntryShell { pluginId: string; [key: string]: unknown }
export type CatalogChange = { op: "upsert"; pluginId: string; entry: CatalogEntryShell } | { op: "disable" | "remove"; pluginId: string };
export type CatalogReadResult =
  | { kind: "unchanged"; catalogId: string; revision: number }
  | { kind: "delta"; catalogId: string; fromRevision: number; revision: number; changes: CatalogChange[] }
  | { kind: "snapshot"; catalogId: string; revision: number; plugins: CatalogEntryShell[] };

/** revision 0 = まだ何も採用していない空のカタログ（contract の revision は 1 以上なので、ここだけ別扱い）。 */
export interface StoredCatalog { schemaVersion: 1; catalogId: string; revision: number; plugins: CatalogPlugin[] }
export interface HistoryItem { revision: number; changes: CatalogChange[] }
interface FileShape { version: 1; catalog: StoredCatalog; history: HistoryItem[] }

export type CatalogMutation =
  | { op: "upsert"; plugin: unknown; /** 指定すると、現行がこの版・execution・enabled と同じ時だけ採用する（違えば何も変えず skipped） */ ifCurrent?: { pluginVersion: string; execution: unknown; enabled: boolean } }
  | { op: "disable" | "remove"; pluginId: string };
export interface CatalogChangedEvent { catalogId: string; revision: number; previousRevision: number; changes: CatalogChange[] }
export class PluginCatalogError extends Error {}

export interface PluginCatalogStoreOptions {
  file: string;
  /** 残す差分の revision 数。 */
  historyLimit?: number;
  /** 書き込み（test が差し替える）。 */
  write?: (file: string, content: string) => void;
  newCatalogId?: () => string;
}

export interface PluginCatalogStore {
  snapshot(): StoredCatalog;
  /** fromRevision / catalogId を持つ相手への答え。連続した差分が無ければ完全版。 */
  read(query?: { catalogId?: string; revision?: number }): CatalogReadResult;
  mutate(ops: CatalogMutation[]): Promise<{ changed: boolean; revision: number; skipped?: boolean }>;
  /** 直列の中で、その時の現行を見て変更を決める（読んでから書くまでの間に変わった物を巻き戻さない）。fn が投げたらそのまま投げ直す。 */
  mutateWith(fn: (current: StoredCatalog) => CatalogMutation[]): Promise<{ changed: boolean; revision: number; skipped?: boolean }>;
  onChange(fn: (e: CatalogChangedEvent) => void): () => void;
}


function parseFile(raw: string): FileShape {
  let o: any;
  try { o = JSON.parse(raw); } catch { throw new PluginCatalogError("カタログの file が壊れている（JSON として読めない）"); }
  const c = o?.catalog;
  if (o?.version !== 1 || !c || !Array.isArray(o.history)) throw new PluginCatalogError("カタログの file が壊れている（形が違う）");
  if (c.revision === 0) {
    if (typeof c.catalogId !== "string" || !Array.isArray(c.plugins) || c.plugins.length) throw new PluginCatalogError("カタログの file が壊れている（空のカタログが不正）");
    return { version: 1, catalog: { schemaVersion: 1, catalogId: c.catalogId, revision: 0, plugins: [] }, history: [] };
  }
  const v = validateCatalogV1(c);
  if (!v.ok) throw new PluginCatalogError(`カタログの file が壊れている: ${v.problems.join("; ")}`);
  // 履歴の形が壊れていたら履歴だけ捨てる（本体は保つ。read は snapshot に倒れる）
  const okItem = (h: any): boolean => !!h && typeof h === "object" && Number.isInteger(h.revision) && Array.isArray(h.changes) && h.changes.every((c: any) => !!c && typeof c === "object" && (c.op === "upsert" || c.op === "disable" || c.op === "remove") && typeof c.pluginId === "string");
  const history = (o.history as unknown[]).every(okItem) ? (o.history as HistoryItem[]) : [];
  return { version: 1, catalog: v.value, history };
}

function diff(prev: CatalogPlugin[], next: CatalogPlugin[]): CatalogChange[] {
  const out: CatalogChange[] = [];
  const pm = new Map(prev.map((p) => [p.pluginId, p]));
  const nm = new Map(next.map((p) => [p.pluginId, p]));
  for (const n of next) {
    const p = pm.get(n.pluginId);
    if (p && canonicalJson(p) === canonicalJson(n)) continue;
    if (p && p.enabled && !n.enabled && canonicalJson({ ...p, enabled: false }) === canonicalJson(n)) out.push({ op: "disable", pluginId: n.pluginId });
    else out.push({ op: "upsert", pluginId: n.pluginId, entry: n as unknown as CatalogEntryShell });
  }
  for (const p of prev) if (!nm.has(p.pluginId)) out.push({ op: "remove", pluginId: p.pluginId });
  return out;
}

export function openPluginCatalogStore(opts: PluginCatalogStoreOptions): PluginCatalogStore {
  const limit = opts.historyLimit ?? 50;
  const write = opts.write ?? ((f, c) => atomicWriteSync(f, c));
  const serialize = (s: FileShape): string => JSON.stringify(s, null, 2) + "\n";
  let state: FileShape;
  let raw: string | null = null;
  try { raw = readFileSync(opts.file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  if (raw === null) {
    // 無い file だけ新しく作る。壊れた file は parseFile が投げ、上書きしない。
    state = { version: 1, catalog: { schemaVersion: 1, catalogId: (opts.newCatalogId ?? (() => `c-${randomBytes(12).toString("hex")}`))(), revision: 0, plugins: [] }, history: [] };
    write(opts.file, serialize(state));
  } else state = parseFile(raw);

  const listeners = new Set<(e: CatalogChangedEvent) => void>();
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T,>(fn: () => Promise<T>): Promise<T> => { const r = chain.then(fn, fn); chain = r.catch(() => undefined); return r; };

  function apply(ops: CatalogMutation[]): { changed: boolean; revision: number; skipped?: boolean } {
    const cur = state.catalog;
    const map = new Map(cur.plugins.map((p) => [p.pluginId, p as unknown]));
    for (const m of ops) {
      if (m.op === "upsert") {
        const id = (m.plugin as { pluginId?: unknown } | null)?.pluginId;
        if (typeof id !== "string") throw new PluginCatalogError("pluginId が無い");
        if (m.ifCurrent) {
          const c = map.get(id) as CatalogPlugin | undefined;
          if (!c || !c.enabled !== !m.ifCurrent.enabled || c.pluginVersion !== m.ifCurrent.pluginVersion || canonicalJson(c.execution) !== canonicalJson(m.ifCurrent.execution)) return { changed: false, revision: cur.revision, skipped: true };
        }
        map.set(id, m.plugin); // 同じ pluginId は置き換え（契約は pluginId の重複を 1 つの catalog に許さない）
      } else {
        const p = map.get(m.pluginId) as CatalogPlugin | undefined;
        if (!p) throw new PluginCatalogError(`未登録の pluginId: ${m.pluginId}`);
        if (m.op === "remove") map.delete(m.pluginId); else map.set(m.pluginId, { ...p, enabled: false });
      }
    }
    // 契約の検証（秘密値・未知の key・版・execution）。revision は仮に 1 以上を置く。
    const v = validateCatalogV1({ schemaVersion: 1, catalogId: cur.catalogId, revision: Math.max(cur.revision, 1), plugins: [...map.values()] });
    if (!v.ok) throw new PluginCatalogError(`カタログの検証に失敗: ${v.problems.join("; ")}`);
    const next = v.value;
    const changes = diff(cur.plugins, next.plugins);
    if (cur.revision === 0 ? next.plugins.length === 0 : catalogContentEquals({ ...cur }, next)) return { changed: false, revision: cur.revision };
    const revision = cur.revision === 0 ? 1 : nextCatalogRevision(cur as CatalogV1, next);
    const nextState: FileShape = { version: 1, catalog: { ...next, revision }, history: [...state.history, { revision, changes }].slice(-limit) };
    write(opts.file, serialize(nextState)); // 投げたらメモリは変わらない
    const previousRevision = cur.revision;
    state = nextState;
    for (const l of [...listeners]) { try { l({ catalogId: next.catalogId, revision, previousRevision, changes }); } catch { /* 受け手の失敗で保存を戻さない */ } }
    return { changed: true, revision };
  }

  return {
    snapshot: () => structuredClone(state.catalog),
    read(q = {}) {
      const c = state.catalog;
      const snap: CatalogReadResult = { kind: "snapshot", catalogId: c.catalogId, revision: c.revision, plugins: structuredClone(c.plugins) as unknown as CatalogEntryShell[] };
      if (q.catalogId === undefined || q.revision === undefined || q.catalogId !== c.catalogId || q.revision > c.revision) return snap;
      if (q.revision === c.revision) return { kind: "unchanged", catalogId: c.catalogId, revision: c.revision };
      const items = state.history.filter((h) => h.revision > q.revision!);
      const contiguous = items.length === c.revision - q.revision && items.every((h, i) => h.revision === q.revision! + 1 + i);
      if (!contiguous) return snap;
      return { kind: "delta", catalogId: c.catalogId, fromRevision: q.revision, revision: c.revision, changes: structuredClone(items.flatMap((h) => h.changes)) };
    },
    mutate: (ops) => serial(async () => apply(ops)),
    mutateWith: (fn) => serial(async () => apply(fn(structuredClone(state.catalog)))),
    onChange(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
}
