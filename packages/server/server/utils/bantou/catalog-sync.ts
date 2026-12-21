import { randomUUID } from "node:crypto";
import { PROTOCOL_NAME, type CatalogResponse, type CatalogState, type CatalogSyncNotice, type PluginPrepareState } from "@agent-hand/bantou-protocol";
import { buildCatalogQuery, type CatalogCopy, type CatalogStore, type CatalogValidator } from "./catalog-store";

/**
 * カタログ同期の配線（external-plugin-catalog.md §4）。Center の名前は CenterBook の名前（message の送り主）。
 * 照会の出し方・適用の判定は catalog-store.ts。ここは「いつ照会するか」「何を受けるか」「状態をどう返すか」。
 */

/** プラグインの準備状態の取り方（#82 の別の作業。注入する）。 */
export type PrepareStates = (copy: CatalogCopy) => PluginPrepareState[] | Promise<PluginPrepareState[]>;

/** 既定: 準備の仕組みが無い。ready と偽らず、failed + 理由で返す。 */
export const noPrepareMechanism: PrepareStates = (copy) =>
  copy.body.plugins.map((p) => ({ pluginId: p.pluginId, state: "failed" as const, reason: "準備の仕組みが無い（未実装）" }));

export interface CatalogSyncDeps {
  store: CatalogStore;
  /** 登録済みの Center。get が undefined の名前の message は受けない。 */
  centers: { get(name: string): unknown; names(): string[] };
  /** protocol の message（meta 付き）を Center へ送る。 */
  send: (to: string, text: string) => Promise<void>;
  prepareStates?: PrepareStates;
  validate?: CatalogValidator;
  /** 一回きりの timer（時計の注入）。戻り値で取り消す。 */
  schedule?: (fn: () => void, ms: number) => () => void;
  newRequestId?: () => string;
  /** 日次の間隔（既定 24 時間）。 */
  intervalMs?: number;
  /** バックオフの最初の待ち・上限。 */
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** 照会への応答を待つ上限。超えたら失敗（バックオフ）。 */
  responseTimeoutMs?: number;
  log: (msg: string) => void;
}

export const CATALOG_DAILY_MS = 24 * 60 * 60 * 1000;

export interface CatalogSync {
  /** 登録済みの Center へ照会を出す（起動時・再接続時）。 */
  queryCenter(name: string, why: string): Promise<void>;
  onNotice(from: string, n: CatalogSyncNotice): Promise<void>;
  onResponse(from: string, res: CatalogResponse): Promise<void>;
  /** 日次の確認を始める（初回の照会は呼び出し側が queryCenter で出す）。 */
  start(): void;
  stop(): void;
  /** 手元が無ければ未同期。 */
  status(): "unsynced" | "synced";
  /** 連続の失敗数（テスト・log 用）。Center ごとに数える。名前を省くと全 Center の合計。 */
  failures(name?: string): number;
  /** コピーの Center が登録から外れていたらコピーを捨てる（配置済みの成果物には触らない）。捨てたら true。照会は出さない。 */
  dropOrphanCopy(): Promise<boolean>;
  /** dropOrphanCopy して、捨てたなら登録されている Center から完全版を取る（forget の後）。 */
  reconcile(why: string): Promise<void>;
}

/** 完全版の照会に差分・unchanged が返り続ける時の、連続の取り直しの上限。越えたらバックオフに回す。 */
export const MAX_REFETCH = 3;

/**
 * Server 自身の messenger の接続が切れて戻った時の検出（messenger-client の streamHandlers.onStreamState に渡す）。
 * 最初の streaming は起動（起動時の照会は別に出す）。backoff / old_broker を経てからの streaming = 再接続。
 */
export function createReconnectWatch(onReconnect: () => void): (state: string) => void {
  let seenStreaming = false;
  let lost = false;
  return (state) => {
    if (state === "streaming") {
      const re = seenStreaming && lost;
      seenStreaming = true;
      lost = false;
      if (re) onReconnect();
    } else if (state === "backoff" || state === "old_broker") {
      lost = true;
    }
  };
}

export function createCatalogSync(d: CatalogSyncDeps): CatalogSync {
  const schedule = d.schedule ?? ((fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return () => clearTimeout(t);
  });
  const newId = d.newRequestId ?? randomUUID;
  const interval = d.intervalMs ?? CATALOG_DAILY_MS;
  const base = d.backoffBaseMs ?? 5 * 60 * 1000;
  const max = d.backoffMaxMs ?? interval;
  const timeoutMs = d.responseTimeoutMs ?? 60 * 1000;
  const prepare = d.prepareStates ?? noPrepareMechanism;

  /** Center ごとに、出した照会の requestId を 1 個だけ持つ（応答 1 通で閉じる）。 */
  const pending = new Map<string, { id: string; cancel: () => void }>();
  /** Center ごとの連続の失敗数・バックオフの timer・連続の refetch 数。 */
  const failureCounts = new Map<string, number>();
  const retryTimers = new Map<string, () => void>();
  const refetchCounts = new Map<string, number>();
  let cancelNext: (() => void) | undefined;
  let running = false;
  const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

  const backoff = (name: string): number => Math.min(base * 2 ** Math.max(0, (failureCounts.get(name) ?? 0) - 1), max);
  const planNext = (ms: number): void => {
    if (!running) return;
    cancelNext?.();
    cancelNext = schedule(() => void tick(), ms);
  };
  /** 失敗はその Center だけ数え、その Center だけバックオフで取り直す。日次の timer は全 Center のままで動かす。 */
  const noteFailure = (name: string): void => {
    failureCounts.set(name, (failureCounts.get(name) ?? 0) + 1);
    if (!running) return;
    retryTimers.get(name)?.();
    retryTimers.set(name, schedule(() => {
      retryTimers.delete(name);
      void issue(name, false, "バックオフ").catch((e: unknown) => d.log(`カタログの照会でエラー: ${errText(e)}`));
    }, backoff(name)));
  };
  const noteSuccess = (name: string): void => {
    refetchCounts.delete(name);
    failureCounts.delete(name);
    retryTimers.get(name)?.();
    retryTimers.delete(name);
  };

  const issue = async (name: string, full: boolean, why: string): Promise<void> => {
    if (d.centers.get(name) === undefined) return;
    pending.get(name)?.cancel();
    pending.delete(name);
    if (d.store.unreadable) await d.store.reload();
    const id = newId();
    const q = buildCatalogQuery(full ? undefined : d.store.get(), id);
    const cancel = schedule(() => {
      if (pending.get(name)?.id !== id) return;
      pending.delete(name);
      d.log(`カタログの照会に応答が無い: to=${name} requestId=${id}`);
      noteFailure(name);
    }, timeoutMs);
    pending.set(name, { id, cancel });
    try {
      await d.send(name, JSON.stringify(q));
      d.log(`カタログを照会した（${why}）: to=${name} requestId=${id}${q.revision !== undefined ? ` catalogId=${q.catalogId} revision=${q.revision}` : "（完全版）"}`);
    } catch (e) {
      if (pending.get(name)?.id === id) {
        cancel();
        pending.delete(name);
      }
      d.log(`カタログを照会できない（${why}）: to=${name} ${errText(e)}`);
      noteFailure(name);
    }
  };

  const sendState = async (to: string, copy: CatalogCopy): Promise<void> => {
    try {
      const msg: CatalogState = {
        protocol: PROTOCOL_NAME,
        callType: "status",
        order: "catalog-state",
        catalogId: copy.catalogId,
        revision: copy.revision,
        plugins: await prepare(copy),
      };
      await d.send(to, JSON.stringify(msg));
      d.log(`catalog-state を返した: to=${to} catalogId=${copy.catalogId} revision=${copy.revision}`);
    } catch (e) {
      d.log(`catalog-state を返せない: to=${to} ${errText(e)}`);
    }
  };

  const dropOrphanCopy = async (): Promise<boolean> => {
    const c = d.store.get();
    if (c === undefined || d.centers.get(c.center) !== undefined) return false;
    d.log(`カタログのコピーを捨てる（コピーの Center が登録から外れた。配置済みの成果物には触らない）: center=${c.center} catalogId=${c.catalogId} revision=${c.revision}`);
    await d.store.clear();
    for (const n of [...failureCounts.keys(), ...refetchCounts.keys()]) noteSuccess(n);
    return true;
  };

  const tick = async (): Promise<void> => {
    planNext(interval);
    await dropOrphanCopy();
    // バックオフ中の Center は、その timer が取り直す（日次で割り込まない）
    for (const n of d.centers.names()) if ((failureCounts.get(n) ?? 0) === 0) await issue(n, false, "日次");
  };

  return {
    queryCenter: (name, why) => issue(name, false, why),
    dropOrphanCopy,
    async reconcile(why) {
      if (!(await dropOrphanCopy())) return;
      const first = d.centers.names()[0];
      if (first === undefined) return;
      await issue(first, true, why);
    },
    async onNotice(from, n) {
      if (d.centers.get(from) === undefined) {
        d.log(`catalog-sync を受けない（登録の無い Center）: from=${from}`);
        return;
      }
      const c = d.store.get();
      if (c !== undefined && c.center === from && c.catalogId === n.catalogId && c.revision === n.revision) {
        d.log(`catalog-sync: 手元と同じ（照会しない）: from=${from} revision=${n.revision}`);
        return;
      }
      await issue(from, false, "catalog-sync");
    },
    async onResponse(from, res) {
      const p = pending.get(from);
      if (d.centers.get(from) === undefined) {
        d.log(`catalog-response を捨てた（登録の無い Center）: from=${from}`);
        return;
      }
      if (p === undefined || p.id !== res.requestId) {
        d.log(`catalog-response を捨てた（出した照会と合わない）: from=${from} requestId=${res.requestId}`);
        return;
      }
      p.cancel();
      pending.delete(from);
      const r = await d.store.apply(from, res, { pendingRequestId: p.id, center: from, ...(d.validate !== undefined ? { validate: d.validate } : {}) });
      switch (r.kind) {
        case "applied":
          d.log(`カタログを適用した: from=${from} catalogId=${r.copy.catalogId} revision=${r.copy.revision}`);
          noteSuccess(from);
          await sendState(from, r.copy);
          return;
        case "noop":
          noteSuccess(from);
          return;
        case "refetch": {
          const n = (refetchCounts.get(from) ?? 0) + 1;
          if (n > MAX_REFETCH) {
            refetchCounts.delete(from);
            d.log(`完全版の取り直しが ${MAX_REFETCH} 回続いた（${r.reason}）。バックオフに回す: from=${from}`);
            noteFailure(from);
            return;
          }
          refetchCounts.set(from, n);
          d.log(`完全版を取り直す（${r.reason}）: from=${from} ${n}/${MAX_REFETCH}`);
          await issue(from, true, `refetch:${r.reason}`);
          return;
        }
        case "discarded":
          d.log(`catalog-response を適用しなかった（${r.reason}）: from=${from}`);
          return;
        case "invalid":
          d.log(`catalog-response を適用しなかった（最後のコピーを保つ）: from=${from} ${r.reason}`);
          refetchCounts.delete(from);
          noteFailure(from);
          return;
      }
    },
    start() {
      if (running) return;
      running = true;
      planNext(interval);
    },
    stop() {
      running = false;
      cancelNext?.();
      cancelNext = undefined;
      for (const c of retryTimers.values()) c();
      retryTimers.clear();
      for (const p of pending.values()) p.cancel();
      pending.clear();
    },
    status: () => (d.store.get() === undefined ? "unsynced" : "synced"),
    failures: (name) => (name !== undefined ? (failureCounts.get(name) ?? 0) : [...failureCounts.values()].reduce((a, b) => a + b, 0)),
  };
}
