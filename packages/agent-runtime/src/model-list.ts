/** Codex app-server の `model/list` から catalog を足す純関数と頁送り（実際の接続は別）。browser-safe。 */
import { catalogEntryProblem, validateCatalog, type CatalogModel, type ModelCatalog } from "./manifest.ts";

export type ModelListPage = { data?: unknown; nextCursor?: unknown };
export type ModelListParams = { cursor?: string; limit?: number; includeHidden?: boolean };
export type ModelListLogger = { warn(msg: string): void };
/** 取得の呼び出し。signal は時間切れ・打ち切りで abort される（相手も止められる）。 */
export type ModelListCall = (params: ModelListParams, signal: AbortSignal) => Promise<ModelListPage>;
export type ModelListErrorCode = "failed" | "timeout" | "aborted" | "method_not_found" | "cursor_loop" | "page_limit" | "malformed_page";

/** 追加分を足した catalog。`extraError` は取得に失敗した時の理由（固定だけを返した印）。 */
export type ExtendedCatalog = { catalog: ModelCatalog; extraError?: { code: ModelListErrorCode; message: string } };

export const DEFAULT_MODEL_LIST_TIMEOUT_MS = 10_000;
export const DEFAULT_MODEL_LIST_MAX_PAGES = 20;
export const DEFAULT_MODEL_LIST_LIMIT = 100;

const posInt = (v: unknown, dflt: number): number => (typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.floor(v) : dflt);
/** log に出す文字列。制御文字を出さず、長さを切る。 */
const safe = (v: unknown): string => {
  const t = typeof v === "string" ? v : typeof v;
  return JSON.stringify(t.length > 40 ? t.slice(0, 40) + "…" : t).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?");
};

/** 1 行ずつ検める。hidden を除き、決まりに合わない行（hidden が真偽値でない行も）・重複は理由を logger へ出して捨てる。 */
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
      if (r.hidden !== undefined && r.hidden !== false) { drop(`hidden is not a boolean (id ${safe(r.id)})`); continue; }
      const why = catalogEntryProblem(r.id, r.displayName, r.model);
      if (why) { drop(`${why} (id ${safe(r.id)})`); continue; }
      const id = r.id as string, value = r.model as string;
      if (ids.has(id) || values.has(value)) { drop(`duplicate id or value (id ${safe(id)})`); continue; }
      ids.add(id); values.add(value);
      out.push({ id, label: r.displayName as string, value });
    }
  }
  return out;
}

/**
 * 固定の catalog の後ろに追加分を足す。id か value が固定と同じ物は固定を優先（捨てた行は logger へ）。追加分は id の昇順。
 * 決まりに合わない行・追加分の中の重複も捨てる。返す物は必ず `validateCatalog` を通る。
 */
export function mergeCatalog(fixed: ModelCatalog, extra: readonly CatalogModel[], logger?: ModelListLogger): ModelCatalog {
  const ids = new Set(fixed.models.map((m) => m.id));
  const values = new Set(fixed.models.map((m) => m.value));
  const add: CatalogModel[] = [];
  for (const m of [...extra].sort((a, b) => (a?.id < b?.id ? -1 : a?.id > b?.id ? 1 : 0))) {
    const why = catalogEntryProblem(m?.id, m?.label, m?.value);
    if (why) { logger?.warn(`model/list: dropped extra ${safe(m?.id)}: ${why}`); continue; }
    if (ids.has(m.id) || values.has(m.value)) { logger?.warn(`model/list: dropped extra ${safe(m.id)}: same id or value as an existing model`); continue; }
    ids.add(m.id); values.add(m.value);
    add.push({ id: m.id, label: m.label, value: m.value });
  }
  return validateCatalog({ ...fixed, models: [...fixed.models, ...add] });
}

type FetchOpts = { limit?: number; maxPages?: number; timeoutMs?: number; includeHidden?: boolean; signal?: AbortSignal };

/**
 * 頁を最後まで送る。同じ cursor の繰り返し・頁数の上限・失敗・形の崩れた頁では `error` 付きで、それまでの頁を返す。
 * `timeoutMs`・`maxPages`・`limit` の 0・NaN・負・非数は既定に直す。call には AbortSignal を渡し、時間切れ・`opts.signal` の打ち切りで abort する。
 */
export async function fetchAllModelPages(
  call: ModelListCall,
  opts: FetchOpts = {},
): Promise<{ pages: ModelListPage[]; error?: NonNullable<ExtendedCatalog["extraError"]> }> {
  const limit = posInt(opts.limit, DEFAULT_MODEL_LIST_LIMIT);
  const maxPages = posInt(opts.maxPages, DEFAULT_MODEL_LIST_MAX_PAGES);
  const timeoutMs = posInt(opts.timeoutMs, DEFAULT_MODEL_LIST_TIMEOUT_MS);
  const includeHidden = opts.includeHidden === true;
  const pages: ModelListPage[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let n = 0; ; n++) {
    if (n >= maxPages) return { pages, error: { code: "page_limit", message: `more than ${maxPages} pages` } };
    if (opts.signal?.aborted) return { pages, error: { code: "aborted", message: "aborted" } };
    let page: ModelListPage;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ac = new AbortController();
    let timedOut = false;
    const onAbort = () => ac.abort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const params: ModelListParams = { limit, includeHidden, ...(cursor !== undefined ? { cursor } : {}) };
      page = await Promise.race([
        call(params, ac.signal),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => { timedOut = true; ac.abort(); rej(new Error("model/list timed out")); }, timeoutMs);
          ac.signal.addEventListener("abort", () => rej(new Error(timedOut ? "model/list timed out" : "model/list aborted")), { once: true });
        }),
      ]);
    } catch (e) {
      const err = e as { code?: unknown; message?: unknown };
      const message = typeof err?.message === "string" ? err.message : String(e);
      if (timedOut) return { pages, error: { code: "timeout", message } };
      if (opts.signal?.aborted) return { pages, error: { code: "aborted", message } };
      if (err?.code === -32601) return { pages, error: { code: "method_not_found", message } };
      return { pages, error: { code: "failed", message } };
    } finally {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    }
    if (typeof page !== "object" || page === null || Array.isArray(page) || !Array.isArray(page.data)) return { pages, error: { code: "malformed_page", message: "page is not { data: [] }" } };
    const next = page.nextCursor;
    if (next !== undefined && next !== null && !(typeof next === "string" && next !== "")) return { pages, error: { code: "malformed_page", message: "nextCursor is neither a non-empty string nor null" } };
    pages.push(page);
    if (typeof next !== "string") return { pages };
    if (seen.has(next) || next === cursor) return { pages, error: { code: "cursor_loop", message: `cursor repeated: ${safe(next)}` } };
    seen.add(next);
    cursor = next;
  }
}

/** 固定の catalog に model/list の結果を足す。どの失敗でも固定だけを返し、理由を添える（黙って別のモデルにしない）。 */
export async function extendCatalogFromModelList(
  fixed: ModelCatalog,
  call: ModelListCall,
  opts: { logger?: ModelListLogger; limit?: number; maxPages?: number; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ExtendedCatalog> {
  const { pages, error } = await fetchAllModelPages(call, opts);
  if (error) {
    opts.logger?.warn(`model/list: using fixed catalog only (${error.code}: ${safe(error.message)})`);
    return { catalog: fixed, extraError: error };
  }
  return { catalog: mergeCatalog(fixed, modelsFromPages(pages, opts.logger), opts.logger) };
}
