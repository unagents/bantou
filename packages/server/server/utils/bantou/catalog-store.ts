import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PROTOCOL_NAME, checkCatalogResponse, isCatalogEntry, isCatalogResponse, type CatalogEntryShell, type CatalogQuery, type CatalogResponse } from "@agent-hand/bantou-protocol";

/**
 * Center から受け取る実行カタログの永続コピー（bantou protocol 2.6.0、external-plugin-catalog.md §1・§4）。
 * Server は独自の公式定義を持たない。ここにあるのは「登録済み Center から受け取って適用した最後のコピー」だけ。
 * 置き場: `<workspace>/catalog.json`（1 file。tmp + rename で原子的に書く）。
 */
export const CATALOG_FILE = "catalog.json";

/**
 * version 2 の launch の照合（2.6.0）に使う、写しの中のその plugin の版と写しの revision。
 * 写しが無い・項目が無い・項目が契約に合わない時は undefined（worker は起こさずに断る）。
 */
export function adoptedFromCopy(copy: CatalogCopy | undefined, pluginId: string): { pluginVersion: string; catalogRevision: number } | undefined {
  if (copy === undefined) return undefined;
  for (const e of copy.body.plugins) {
    if (isCatalogEntry(e) && e.pluginId === pluginId) return { pluginVersion: e.pluginVersion, catalogRevision: copy.revision };
  }
  return undefined;
}

/** 適用したコピー。`center` = 受け取った Center の識別（message の送り主の名前。daemon.ts の centerName と同じ）。 */
export interface CatalogCopy {
  catalogId: string;
  revision: number;
  /** カタログの本体。中身の検証は注入する validate の仕事（agent-bridge の契約に差し替える）。 */
  body: { plugins: CatalogEntryShell[] };
  center: string;
}

/** 本体の検証。ok でなければ適用しない（最後のコピーを保つ）。 */
export type CatalogValidator = (body: unknown) => { ok: true } | { ok: false; reason: string };

/** 既定: 全項目が protocol の isCatalogEntry（型つきの本体）。1 件でも不正なら全体を適用しない（最後のコピーを保つ）。 */
export const defaultCatalogValidator: CatalogValidator = (body) => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, reason: "本体が object でない" };
  const plugins = (body as { plugins?: unknown }).plugins;
  if (!Array.isArray(plugins)) return { ok: false, reason: "plugins が配列でない" };
  for (const p of plugins) if (!isCatalogEntry(p)) return { ok: false, reason: `plugins の項目が契約に合わない: ${typeof p === "object" && p !== null ? String((p as { pluginId?: unknown }).pluginId) : typeof p}` };
  return { ok: true };
};

/** 応答の適用の判定。 */
export type CatalogDecision =
  | { kind: "applied"; copy: CatalogCopy }
  /** 変更なし（unchanged で同じ rev）。 */
  | { kind: "noop" }
  /** 完全版を取り直す（照会を catalogId・revision 無しで出し直す）。 */
  | { kind: "refetch"; reason: "no-copy" | "gap" | "catalog-id-changed" }
  /** 適用しない（古い応答・別の Center・今より古い revision）。 */
  | { kind: "discarded"; reason: "stale-request" | "other-center" | "older-revision" }
  /** 本体が検証に落ちた・形が不正。最後のコピーを保つ。 */
  | { kind: "invalid"; reason: string };

export interface CatalogApplyContext {
  /** 出した照会の requestId（出していなければ undefined = どの応答も古い扱い）。 */
  pendingRequestId: string | undefined;
  /** 照会を出した Center の識別。応答の送り主がこれと違えば適用しない。 */
  center: string;
  validate?: CatalogValidator;
}

/** 照会の組み立て。初回（コピー無し）は catalogId・revision 無し、以降は今のコピーの値。 */
export function buildCatalogQuery(copy: CatalogCopy | undefined, requestId: string): CatalogQuery {
  return {
    protocol: PROTOCOL_NAME,
    callType: "status",
    order: "catalog-query",
    requestId,
    ...(copy !== undefined ? { catalogId: copy.catalogId, revision: copy.revision } : {}),
  };
}

const validated = (copy: CatalogCopy, validate: CatalogValidator): CatalogDecision => {
  const v = validate(copy.body);
  return v.ok ? { kind: "applied", copy } : { kind: "invalid", reason: v.reason };
};

/**
 * 応答の適用（純関数。保存はしない）。可否は protocol の checkCatalogResponse（登録外・別の送り主・古い requestId・未対応 schema・古い rev・欠落）に任せる。
 * `from` = 応答の送り主の名前。ここは、その判定に従ってコピーを作る（delta の畳み込みと本体の検証）だけ。
 */
export function decideCatalogResponse(copy: CatalogCopy | undefined, from: string, res: CatalogResponse, ctx: CatalogApplyContext): CatalogDecision {
  if (!isCatalogResponse(res)) return { kind: "invalid", reason: "catalog-response の形が不正" };
  const chk = checkCatalogResponse(
    { registeredCenter: ctx.center, ...(copy !== undefined ? { applied: { catalogId: copy.catalogId, revision: copy.revision } } : {}) },
    from,
    ctx.pendingRequestId,
    res,
  );
  const validate = ctx.validate ?? defaultCatalogValidator;
  if (!chk.ok) {
    switch (chk.reason) {
      case "needs-snapshot":
        return { kind: "refetch", reason: copy === undefined ? "no-copy" : copy.catalogId !== res.catalogId ? "catalog-id-changed" : "gap" };
      case "revision-mismatch":
        // 手元に無い・別のカタログ・先の rev の unchanged: 完全版を取り直す
        return { kind: "refetch", reason: copy === undefined ? "no-copy" : copy.catalogId !== res.catalogId ? "catalog-id-changed" : "gap" };
      case "request-mismatch": return { kind: "discarded", reason: "stale-request" };
      case "stale-revision": return { kind: "discarded", reason: "older-revision" };
      case "unsupported-schema": return { kind: "invalid", reason: "未対応の schemaVersion（適用しない）" };
      default: return { kind: "discarded", reason: "other-center" };
    }
  }
  if (copy !== undefined && copy.center !== from) return { kind: "discarded", reason: "other-center" };
  if (chk.action === "keep") return { kind: "noop" };
  if (res.kind === "snapshot") {
    return validated({ catalogId: res.catalogId, revision: res.revision, body: { plugins: res.plugins.map((p) => ({ ...p })) }, center: from }, validate);
  }
  if (res.kind !== "delta" || copy === undefined) return { kind: "refetch", reason: "no-copy" };
  const byId = new Map(copy.body.plugins.map((p) => [p.pluginId, p] as const));
  for (const c of res.changes) {
    if (c.op === "upsert") byId.set(c.pluginId, { ...c.entry });
    else if (c.op === "remove") byId.delete(c.pluginId);
    else {
      const e = byId.get(c.pluginId);
      if (e !== undefined) byId.set(c.pluginId, { ...e, enabled: false });
    }
  }
  return validated({ catalogId: copy.catalogId, revision: res.revision, body: { plugins: [...byId.values()] }, center: from }, validate);
}

export interface CatalogStore {
  /** 今のコピー（無ければ undefined）。 */
  get(): CatalogCopy | undefined;
  /** 読めない一時の失敗（権限・I/O）の間 true。この間は何も書かない（file はそのまま）。reload() で読み直す。 */
  readonly unreadable: boolean;
  /** 読み直す。読めない一時の失敗が続くなら unreadable のまま。中身が壊れていたら 1 回だけ退避して「コピー無し」にする。 */
  reload(): Promise<void>;
  /** コピーを捨てる（file を消す。直列。配置済みの成果物には触らない）。file を消せなくてもメモリ上のコピーは捨てる（残った file は次の起動の reconcile で捨てる）。 */
  clear(): Promise<void>;
  /** 応答を適用して、applied なら保存する。保存に失敗したら invalid（コピーは変えない）。直列に処理する。 */
  apply(from: string, res: CatalogResponse, ctx: CatalogApplyContext): Promise<CatalogDecision>;
}

const isCopy = (v: unknown): v is CatalogCopy => {
  if (typeof v !== "object" || v === null) return false;
  const c = v as Partial<CatalogCopy>;
  return (
    typeof c.catalogId === "string" && c.catalogId !== "" && Number.isInteger(c.revision) && (c.revision as number) >= 0 &&
    typeof c.center === "string" && c.center !== "" && typeof c.body === "object" && c.body !== null && Array.isArray(c.body.plugins)
  );
};

/** 壊れた file の退避名。上書きで前の退避を消さないよう、時刻と乱数で一意にする。 */
export const corruptName = (): string => `${CATALOG_FILE}.corrupt-${Date.now()}-${randomBytes(3).toString("hex")}`;

type ReadResult = { kind: "ok"; copy: CatalogCopy } | { kind: "none" } | { kind: "corrupt"; reason: string } | { kind: "unreadable"; reason: string };

async function readCopy(path: string): Promise<ReadResult> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { kind: "none" };
    return { kind: "unreadable", reason: e instanceof Error ? e.message : String(e) };
  }
  try {
    const d: unknown = JSON.parse(text);
    return isCopy(d) ? { kind: "ok", copy: d } : { kind: "corrupt", reason: "殻が違う" };
  } catch (e) {
    return { kind: "corrupt", reason: `JSON として読めない: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * file を読んでコピーを作る。無ければ空（未同期）。
 * 読めない一時の失敗（権限・I/O）: 上書きしない。unreadable にして、reload() で後で読み直す。
 * 中身が壊れている（JSON として読めない・殻が違う）: 元の file を 1 回だけ退避（rename。一意の名前）して「コピー無し」にする。Center から完全版を取り直す。
 */
export async function loadCatalogStore(workspace: string, log: (msg: string) => void = () => {}): Promise<CatalogStore> {
  const path = join(workspace, CATALOG_FILE);
  let copy: CatalogCopy | undefined;
  let unreadable = false;

  const reload = async (): Promise<void> => {
    const r = await readCopy(path);
    if (r.kind === "ok") {
      copy = r.copy;
      unreadable = false;
    } else if (r.kind === "none") {
      copy = undefined;
      unreadable = false;
    } else if (r.kind === "unreadable") {
      unreadable = true;
      log(`カタログの永続コピーを読めない（上書きしない。後で読み直す）: ${path} ${r.reason}`);
    } else {
      const dest = join(workspace, corruptName());
      try {
        await rename(path, dest);
        log(`カタログの永続コピーが壊れていた（${r.reason}）。退避して、コピー無しとして Center から取り直す: ${dest}`);
        copy = undefined;
        unreadable = false;
      } catch (e) {
        // 退避できない間は消えない（上書きもしない）。後で読み直す
        unreadable = true;
        log(`壊れたカタログを退避できない（上書きしない。後で読み直す）: ${path} ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };
  await reload();

  let chain: Promise<unknown> = Promise.resolve();
  return {
    get: () => copy,
    get unreadable() {
      return unreadable;
    },
    reload() {
      const p = chain.then(reload, reload);
      chain = p.catch(() => {});
      return p;
    },
    clear() {
      const run = async (): Promise<void> => {
        copy = undefined;
        try {
          await unlink(path);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") log(`カタログのコピーの file を消せない: ${path} ${e instanceof Error ? e.message : String(e)}`);
        }
      };
      const p = chain.then(run, run);
      chain = p.catch(() => {});
      return p;
    },
    apply(from, res, ctx) {
      const run = async (): Promise<CatalogDecision> => {
        if (unreadable) await reload();
        if (unreadable) return { kind: "invalid", reason: "永続コピーが読めない（上書きしない）" };
        const d = decideCatalogResponse(copy, from, res, ctx);
        if (d.kind !== "applied") return d;
        const tmp = join(workspace, `.${CATALOG_FILE}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`);
        try {
          await mkdir(workspace, { recursive: true });
          await writeFile(tmp, JSON.stringify(d.copy, null, 2) + "\n", { mode: 0o600 });
          await rename(tmp, path);
        } catch (e) {
          await unlink(tmp).catch(() => {});
          const reason = `カタログを保存できない: ${e instanceof Error ? e.message : String(e)}`;
          log(reason);
          return { kind: "invalid", reason };
        }
        copy = d.copy;
        return d;
      };
      const p = chain.then(run, run);
      chain = p.catch(() => {});
      return p;
    },
  };
}
