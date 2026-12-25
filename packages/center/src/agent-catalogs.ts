// 種類（plugin id）ごとの model catalog を引く 1 か所（一覧の表示・定義の保存・session の選択が全部ここを通る）。
// 元は組み込み registry の manifest.catalog。Codex だけ、app-server の model/list で足した一覧（取れた時）を優先する。JAI は SDK の置き場の models.json から読む（#112。無い・壊れている時は null）。
import { codexCatalogWithModelList } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import { claudeCatalogWithModelList } from "@agent-hand/bantou-agent-bridge/plugins/claude";
import { mergeChildEnv } from "./agents/claude/parent-env.js";
import { createBuiltinRegistry } from "@agent-hand/bantou-agent-bridge/plugins/builtin";
import { jaiCatalogFrom } from "@agent-hand/bantou-agent-bridge/plugins/catalogs";
import { readJaiModels } from "@agent-hand/bantou-agent-bridge/plugins/jai";
import type { ModelCatalog, SelectionSource } from "@agent-hand/bantou-agent-bridge/runtime";
import { log as defaultLog } from "./log.js";

/** 組み込みの registry（manifest だけを読む。process は起こさない）。JAI は差し込む口（opts.jai）だけで、今は載せない。 */
const builtin = createBuiltinRegistry();

/** probe が返した・取り直した catalog（manifest の一覧より優先）。 */
const live = new Map<string, ModelCatalog>();

/** JAI の一覧を覚えておく長さ。models.json は SDK を置く時にだけ変わるので短く覚え、置いた後は center を起こし直さなくても次の読みで出る。 */
export const JAI_CATALOG_TTL_MS = 5000;
const defaultJaiRead = (): unknown => readJaiModels();
let jaiRead: () => unknown = defaultJaiRead;
let jaiMemo: { at: number; catalog: ModelCatalog | null } | null = null;
let jaiNow: () => number = Date.now;
let jaiLog: (m: string) => void = defaultLog;
/** 前の読みで使えなかった理由の code（同じ理由を続けて log に出さない）。 */
let jaiWhy: string | null = null;
/** 失敗の code だけ（文・中身は出さない。model の値が混ざりうる）。 */
const jaiFailureCode = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === "string" && /^[a-z_]{1,40}$/.test(c) ? c : "read_failed";
};
/**
 * JAI の catalog（#112）。組み込みの registry には JAI の plugin を載せないので、置き場の models.json を直に読む。
 * 無い・壊れている・形が違う時は null（= 選べない）。値（provider に渡す model 名）は log に出さない。
 */
function jaiCatalog(now: number = jaiNow()): ModelCatalog | null {
  if (jaiMemo && now >= jaiMemo.at && now - jaiMemo.at < JAI_CATALOG_TTL_MS) return jaiMemo.catalog;
  let catalog: ModelCatalog | null = null;
  let why: string | null = null;
  try { catalog = jaiCatalogFrom(jaiRead()); } catch (e) { catalog = null; why = jaiFailureCode(e); }
  if (why !== jaiWhy) {
    jaiWhy = why;
    if (why) jaiLog(`JAI のモデルの一覧（models.json）を使えない（選べない）: ${why}`);
  }
  jaiMemo = { at: now, catalog };
  return catalog;
}
/** test 用: JAI の models.json の読み元を差し替える（null で元へ戻す）。覚えも消す。 */
export function setJaiModelsReaderForTest(read: (() => unknown) | null, opts: { now?: () => number; log?: (m: string) => void } = {}): void {
  jaiRead = read ?? defaultJaiRead;
  jaiNow = opts.now ?? Date.now;
  jaiLog = opts.log ?? defaultLog;
  jaiMemo = null;
  jaiWhy = null;
}

/** その種類の catalog（得られない・知らない種類は null）。 */
export function catalogFor(kind: string): ModelCatalog | null {
  const l = live.get(kind);
  if (l) return l;
  if (kind === "jai") return jaiCatalog();
  try { return builtin.manifest(kind).catalog ?? null; } catch { return null; }
}
/**
 * 従来の組み込み（Kuroco の採用を経ない互換経路）の種類か。catalogFor と同じ明示の分岐（jai と、組み込み registry に載る物）だけで決める。
 * 名前からの推定はしない。ここで false の物は Kuroco の採用が要る（remote launch は採用版を保証できなければ送らない）。
 */
export function isBuiltinKind(kind: string): boolean {
  if (kind === "jai") return true;
  try { builtin.manifest(kind); return true; } catch { return false; }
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

/** Claude の一覧を取り直す最短の間隔（Codex と同じ決まり。失敗も同じ間隔を空ける）。 */
export const CLAUDE_CATALOG_MIN_INTERVAL_MS = 10 * 60 * 1000;
let claudeAt = 0;
let claudeInflight: Promise<void> | null = null;
/** 今の claude の実行 file を返す口（daemon が渡す。未設定・null なら取らない = 試験で本物を起こさない）。 */
let claudeSource: (() => string | null) | null = null;
export function setClaudeCatalogSource(f: (() => string | null) | null): void { claudeSource = f; }

/**
 * Claude のモデルの一覧を裏で取り直す（待たない。#160）。初回と、前回から MIN_INTERVAL より経った時だけ claude を 1 回起こし、
 * control の initialize の答えの models を読む（prompt は送らない。取得の口が必ず止める）。
 * 失敗は理由を log に残し、前の一覧（無ければ固定の一覧）のまま。一覧は種類ごとに 1 つ（名前つき agent ごとの設定の差は見ない）。
 */
export function refreshClaudeCatalog(opts: { env?: NodeJS.ProcessEnv; now?: () => number; log?: (m: string) => void; connect?: typeof claudeCatalogWithModelList } = {}): void {
  const now = (opts.now ?? Date.now)();
  const log = opts.log ?? defaultLog;
  if (claudeInflight || (claudeAt !== 0 && now - claudeAt < CLAUDE_CATALOG_MIN_INTERVAL_MS)) return;
  let claudePath: string | null = null;
  try { claudePath = claudeSource ? claudeSource() : null; } catch { claudePath = null; }
  if (!claudePath) return;
  claudeAt = now;
  const fetchList = opts.connect ?? claudeCatalogWithModelList;
  const path = claudePath;
  claudeInflight = (async () => {
    try {
      // env は session の起動と同じ決まりで作る（mergeChildEnv。親の印・ANTHROPIC_API_KEY・TMUX を除く）。違う認証で起こすと一覧が session の時と違いうる
      const r = await fetchList({ claudePath: path, cwd: process.cwd(), env: mergeChildEnv(opts.env ?? process.env) }, { logger: { warn: (m) => log(`claude models: ${m}`) } });
      if (r.extraError) log(`claude のモデルの一覧を取れない（前の一覧のまま）: ${r.extraError.code}: ${r.extraError.message}`);
      else live.set("claude", r.catalog);
    } catch (e) {
      log(`claude のモデルの一覧を取れない（前の一覧のまま）: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      claudeInflight = null;
    }
  })();
}
/** 初回の一覧の取得を待つ上限（ms）。本物の claude での取得は 2 秒前後。 */
export const CLAUDE_CATALOG_FIRST_WAIT_MS = 4000;
/**
 * まだ Claude の一覧を取れていない間だけ、進行中の取得を上限つきで待つ（#160）。
 * 画面は一覧を開いた時に 1 回だけ読むので、待たないと起動後の初回が固定の一覧のまま残る。取得済み・取得が走っていない時は待たない。
 */
export async function settleFirstClaudeCatalog(ms: number = CLAUDE_CATALOG_FIRST_WAIT_MS): Promise<void> {
  const p = claudeInflight;
  if (!p || live.has("claude")) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([p, new Promise<void>((r) => { timer = setTimeout(r, ms); })]);
  clearTimeout(timer);
}
/** test 用: 取り直しの覚えを消す。 */
export function resetCatalogsForTest(): void { live.clear(); codexAt = 0; codexInflight = null; claudeAt = 0; claudeInflight = null; claudeSource = null; setJaiModelsReaderForTest(null); }
/** test 用: 取り直しの完了を待つ。 */
export const catalogRefreshIdle = (): Promise<void> => Promise.all([codexInflight, claudeInflight]).then(() => {});
