// 種類（plugin id）ごとの model catalog を引く 1 か所（一覧の表示・定義の保存・session の選択が全部ここを通る）。
// 元は組み込み registry の manifest.catalog。Codex だけ、app-server の model/list で足した一覧（取れた時）を優先する。JAI は #7 でつなぐ（今は null）。
import { codexCatalogWithModelList } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import { createBuiltinRegistry } from "@agent-hand/bantou-agent-bridge/plugins/builtin";
import type { ModelCatalog, SelectionSource } from "@agent-hand/bantou-agent-bridge/runtime";
import { log as defaultLog } from "./log.js";

/** 組み込みの registry（manifest だけを読む。process は起こさない）。JAI は差し込む口（opts.jai）だけで、今は載せない。 */
const builtin = createBuiltinRegistry();

/** probe が返した・取り直した catalog（manifest の一覧より優先）。 */
const live = new Map<string, ModelCatalog>();
/** probe の catalog を覚える（test・probe の結果の取り込み用）。null で消す。 */
export function setLiveCatalog(kind: string, cat: ModelCatalog | null): void {
  if (cat) live.set(kind, cat);
  else live.delete(kind);
}

/** その種類の catalog（得られない・知らない種類は null）。 */
export function catalogFor(kind: string): ModelCatalog | null {
  const l = live.get(kind);
  if (l) return l;
  try { return builtin.manifest(kind).catalog ?? null; } catch { return null; }
}
/** named-agents の store に渡す形（検証は plugin id の一致も見る）。 */
export function selectionSourceOf(kind: string): SelectionSource {
  return { id: kind, catalog: catalogFor(kind) };
}

/** Codex の一覧を取り直す最短の間隔（これより新しければ取り直さない。失敗も同じ間隔を空ける）。 */
export const CODEX_CATALOG_MIN_INTERVAL_MS = 10 * 60 * 1000;
let codexAt = 0;
let codexInflight: Promise<void> | null = null;

/**
 * Codex のモデルの一覧を裏で取り直す（待たない）。初回と、前回から MIN_INTERVAL より経った時だけ app-server を 1 回起こす。
 * 失敗は理由を log に残し、前の一覧（無ければ固定の一覧）のまま。resolveCodex = 今の実行 file（無ければ取り直さない）。
 */
export function refreshCodexCatalog(opts: { codexPath: string | null; env?: NodeJS.ProcessEnv; now?: () => number; log?: (m: string) => void; connect?: typeof codexCatalogWithModelList }): void {
  const now = (opts.now ?? Date.now)();
  const log = opts.log ?? defaultLog;
  if (!opts.codexPath || codexInflight || (codexAt !== 0 && now - codexAt < CODEX_CATALOG_MIN_INTERVAL_MS)) return;
  codexAt = now;
  const fetchList = opts.connect ?? codexCatalogWithModelList;
  codexInflight = (async () => {
    try {
      const r = await fetchList({ codexPath: opts.codexPath as string, cwd: process.cwd(), env: opts.env ?? process.env }, { logger: { warn: (m) => log(`codex model/list: ${m}`) } });
      if (r.extraError) log(`codex のモデルの追加一覧を取れない（固定の一覧のまま）: ${r.extraError.code}: ${r.extraError.message}`);
      else live.set("codex", r.catalog);
    } catch (e) {
      log(`codex のモデルの追加一覧を取れない（固定の一覧のまま）: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      codexInflight = null;
    }
  })();
}
/** test 用: 取り直しの覚えを消す。 */
export function resetCatalogsForTest(): void { live.clear(); codexAt = 0; codexInflight = null; }
/** test 用: 取り直しの完了を待つ。 */
export const catalogRefreshIdle = (): Promise<void> => codexInflight ?? Promise.resolve();
