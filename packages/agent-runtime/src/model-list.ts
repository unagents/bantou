/** Codex app-server の `model/list` から catalog を足す純関数と頁送り（実際の接続は別）。browser-safe。 */
import type { CatalogModel, ModelCatalog } from "./manifest.ts";

export type ModelListPage = { data?: unknown; nextCursor?: unknown };
export type ModelListParams = { cursor?: string; limit?: number; includeHidden?: boolean };
export type ModelListLogger = { warn(msg: string): void };

/** 追加分を足した catalog。`extraError` は取得に失敗した時の理由（固定だけを返した印）。 */
export type ExtendedCatalog = { catalog: ModelCatalog; extraError?: { code: "failed" | "timeout" | "method_not_found" | "cursor_loop" | "page_limit"; message: string } };

const str = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** 1 行ずつ検める。hidden を除き、壊れた行・重複は理由を logger へ出して捨てる。 */
export function modelsFromPages(pages: readonly ModelListPage[], logger?: ModelListLogger): CatalogModel[] {
  const out: CatalogModel[] = [];
  const ids = new Set<string>();
  const values = new Set<string>();
  const drop = (why: string) => logger?.warn(`model/list: dropped row: ${why}`);
  for (const page of pages) {
    if (!Array.isArray(page?.data)) { drop("page.data is not an array"); continue; }
    for (const row of page.data as unknown[]) {
      if (typeof row !== "object" || row === null) { drop("row is not an object"); continue; }
      const r = row as Record<string, unknown>;
      if (r.hidden === true) continue;
      if (!str(r.id) || !str(r.model) || !str(r.displayName)) { drop(`empty or non-string id/model/displayName (${String(r.id)})`); continue; }
      if (ids.has(r.id) || values.has(r.model)) { drop(`duplicate ${r.id}`); continue; }
      ids.add(r.id); values.add(r.model);
      out.push({ id: r.id, label: r.displayName, value: r.model });
    }
  }
  return out;
}

/** 固定の catalog の後ろに追加分を足す。id か value が固定と同じ物は固定を優先。追加分は id の昇順。 */
export function mergeCatalog(fixed: ModelCatalog, extra: readonly CatalogModel[]): ModelCatalog {
  const ids = new Set(fixed.models.map((m) => m.id));
  const values = new Set(fixed.models.map((m) => m.value));
  const add = extra.filter((m) => !ids.has(m.id) && !values.has(m.value)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { ...fixed, models: [...fixed.models, ...add] };
}

/** 頁を最後まで送る。呼び出しは引数。同じ cursor の繰り返し・頁数の上限・失敗では `error` 付きで、それまでの頁を返す。 */
export async function fetchAllModelPages(
  call: (params: ModelListParams) => Promise<ModelListPage>,
  opts: { limit?: number; maxPages?: number; timeoutMs?: number; includeHidden?: boolean } = {},
): Promise<{ pages: ModelListPage[]; error?: NonNullable<ExtendedCatalog["extraError"]> }> {
  const { limit = 100, maxPages = 20, timeoutMs = 10_000, includeHidden = false } = opts;
  const pages: ModelListPage[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let n = 0; ; n++) {
    if (n >= maxPages) return { pages, error: { code: "page_limit", message: `more than ${maxPages} pages` } };
    let page: ModelListPage;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const params: ModelListParams = { limit, includeHidden, ...(cursor !== undefined ? { cursor } : {}) };
      page = await Promise.race([
        call(params),
        new Promise<never>((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error("model/list timed out"), { timedOut: true })), timeoutMs); }),
      ]);
    } catch (e) {
      const err = e as { code?: unknown; message?: unknown; timedOut?: boolean };
      const message = typeof err?.message === "string" ? err.message : String(e);
      if (err?.timedOut) return { pages, error: { code: "timeout", message } };
      if (err?.code === -32601) return { pages, error: { code: "method_not_found", message } };
      return { pages, error: { code: "failed", message } };
    } finally {
      if (timer) clearTimeout(timer);
    }
    pages.push(page);
    const next = page?.nextCursor;
    if (!str(next)) return { pages };
    if (seen.has(next) || next === cursor) return { pages, error: { code: "cursor_loop", message: `cursor repeated: ${next}` } };
    seen.add(next);
    cursor = next;
  }
}

/** 固定の catalog に model/list の結果を足す。どの失敗でも固定だけを返し、理由を添える（黙って別のモデルにしない）。 */
export async function extendCatalogFromModelList(
  fixed: ModelCatalog,
  call: (params: ModelListParams) => Promise<ModelListPage>,
  opts: { logger?: ModelListLogger; limit?: number; maxPages?: number; timeoutMs?: number } = {},
): Promise<ExtendedCatalog> {
  const { pages, error } = await fetchAllModelPages(call, opts);
  if (error) {
    opts.logger?.warn(`model/list: using fixed catalog only (${error.code}: ${error.message})`);
    return { catalog: fixed, extraError: error };
  }
  return { catalog: mergeCatalog(fixed, modelsFromPages(pages, opts.logger)) };
}
