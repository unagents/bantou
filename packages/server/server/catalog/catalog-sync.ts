import { randomUUID } from "node:crypto";
import { PROTOCOL_NAME, checkCatalogSyncNotice, type CatalogResponse, type CatalogState, type CatalogSyncNotice, type PluginPrepareState } from "@agent-hand/bantou-protocol";
import type { CatalogPreparer } from "./catalog-prepare";
import { buildCatalogQuery, type CatalogCopy, type CatalogStore, type CatalogValidator } from "../stores/catalog-store";

/**
 * カタログ同期の配線（external-plugin-catalog.md §4）。Center の名前は CenterBook の名前（message の送り主）。
 * 照会の出し方・適用の判定は catalog-store.ts。ここは「いつ照会するか」「何を受けるか」「状態をどう返すか」。
 */

/** プラグインの準備状態の取り方（#82 の別の作業。注入する）。 */
export type PrepareStates = (copy: CatalogCopy) => PluginPrepareState[] | Promise<PluginPrepareState[]>;

export interface CatalogSyncDeps {
  store: CatalogStore;
  /** 登録済みの Center。get が undefined の名前の message は受けない。 */
  centers: { get(name: string): unknown; names(): string[] };
  /** protocol の message（meta 付き）を Center へ送る。 */
  send: (to: string, text: string) => Promise<void>;
  /** 準備状態の取り方。preparer と、どちらかは必須（daemon は常に preparer を渡す）。 */
  prepareStates?: PrepareStates;
  /** 採用版の準備（catalog-prepare.ts）。在れば prepareStates の既定になり、適用・起動で準備を回し、状態が変わる度に catalog-state を送り直す。 */
  preparer?: CatalogPreparer;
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
  /** 起動の時に手元のコピーが在れば、その enabled の項目の準備を回す（待たない）。 */
  prepareStored(): void;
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
 * 宛先を問わない接続の失敗か（messenger-client 0.10.0）。
 * 宛先ごとの失敗（broker が ok:false を返す `Failed to send: …`。宛先が居ない等）と引数の誤り（`Invalid delivery`）は数えない。
 * 数える: `Not registered with broker yet`（messenger-client.CoDKzubj.mjs:902）、`broker not resolved`（:407）、`Broker error (…)`（:413）、broker に届かない通信の例外。
 */
export function isConnectionFailure(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e);
  return !/^(Failed to send:|Invalid delivery)/.test(m);
}

export const RECONNECT_MIN_INTERVAL_MS = 60 * 1000;

/**
 * 再接続の検出（messenger-client 0.10.0 に接続状態の合図が無い）。
 * Server からの送信の結果で見る: 接続の失敗の後の最初の成功 = 再接続とみなして onReconnect を呼ぶ。
 * - 最初の成功の前の失敗（起動直後の未登録）は数えない
 * - 宛先ごとの失敗（isConnectionFailure でない物）は数えない
 * - 出した後は minIntervalMs の間は再び出さない
 * Center 宛のカタログの照会の送信は呼び出し側がこの関数に渡さない。
 * 返す関数に、送信の成否（true = 成功）と、失敗なら例外を渡す。
 */
export function createReconnectWatch(
  onReconnect: () => void,
  opts: { now?: () => number; minIntervalMs?: number } = {},
): (ok: boolean, err?: unknown) => void {
  const now = opts.now ?? Date.now;
  const minInterval = opts.minIntervalMs ?? RECONNECT_MIN_INTERVAL_MS;
  let started = false;
  let lost = false;
  let lastAt: number | undefined;
  return (ok, err) => {
    if (!ok) {
      if (started && isConnectionFailure(err)) lost = true;
      return;
    }
    started = true;
    if (!lost) return;
    lost = false;
    const t = now();
    if (lastAt !== undefined && t - lastAt < minInterval) return;
    lastAt = t;
    onReconnect();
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
  const preparer = d.preparer;
  const prepare: PrepareStates | undefined = d.prepareStates ?? (preparer !== undefined ? (copy) => preparer.states(copy) : undefined);
  if (prepare === undefined) throw new Error("createCatalogSync: prepareStates か preparer が要る");
  /** 再接続・center-info の後の最初の照会（応答 1 通で閉じる）。応答が unchanged でも catalog-state を 1 回送る。 */
  const resendState = new Set<string>();
  /** Center ごとに最後に送った catalog-state（同じ状態なら送らない）。 */
  const lastState = new Map<string, string>();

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
      const text = JSON.stringify(msg);
      if (lastState.get(to) === text) return;
      await d.send(to, text);
      lastState.set(to, text);
      d.log(`catalog-state を返した: to=${to} catalogId=${copy.catalogId} revision=${copy.revision}`);
    } catch (e) {
      d.log(`catalog-state を返せない: to=${to} ${errText(e)}`);
    }
  };

  preparer?.onChange(() => {
    const c = d.store.get();
    if (c === undefined || d.centers.get(c.center) === undefined) return;
    void sendState(c.center, c);
  });

  const dropOrphanCopy = async (): Promise<boolean> => {
    const c = d.store.get();
    if (c === undefined || d.centers.get(c.center) !== undefined) return false;
    d.log(`カタログのコピーを捨てる（コピーの Center が登録から外れた。配置済みの成果物には触らない）: center=${c.center} catalogId=${c.catalogId} revision=${c.revision}`);
    await d.store.clear();
    // 外れた Center のカタログ由来の許す配布元・準備の slot・ref・先取りも空にする
    preparer?.clear();
    lastState.delete(c.center);
    // 捨てたコピーの Center の失敗数・timer だけ消す（他の Center のバックオフは残す）
    noteSuccess(c.center);
    return true;
  };

  const tick = async (): Promise<void> => {
    planNext(interval);
    await dropOrphanCopy();
    // バックオフ中の Center は、その timer が取り直す（日次で割り込まない）
    for (const n of d.centers.names()) if ((failureCounts.get(n) ?? 0) === 0) await issue(n, false, "日次");
  };

  return {
    queryCenter: (name, why) => {
      resendState.add(name);
      return issue(name, false, why);
    },
    dropOrphanCopy,
    async reconcile(why) {
      if (!(await dropOrphanCopy())) return;
      const first = d.centers.names()[0];
      if (first === undefined) return;
      await issue(first, true, why);
    },
    async onNotice(from, n) {
      const c = d.store.get();
      const chk = checkCatalogSyncNotice({ ...(d.centers.get(from) !== undefined ? { registeredCenter: from } : {}), ...(c !== undefined && c.center === from ? { applied: { catalogId: c.catalogId, revision: c.revision } } : {}) }, from, n);
      if (!chk.ok) {
        d.log(`catalog-sync を受けない（${chk.reason}）: from=${from}`);
        return;
      }
      if (chk.action === "up-to-date") {
        d.log(`catalog-sync: 手元と同じか古い（本文を取り直さない）: from=${from} revision=${n.revision}`);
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
      // 再接続の後の最初の応答: Center が適用済み rev の記憶を失っていても分かる様に、重複の抑止を解く
      const resend = resendState.delete(from);
      if (resend) lastState.delete(from);
      const r = await d.store.apply(from, res, { pendingRequestId: p.id, center: from, ...(d.validate !== undefined ? { validate: d.validate } : {}) });
      switch (r.kind) {
        case "applied":
          d.log(`カタログを適用した: from=${from} catalogId=${r.copy.catalogId} revision=${r.copy.revision}`);
          noteSuccess(from);
          preparer?.reconcile(r.copy);
          await sendState(from, r.copy);
          return;
        case "noop": {
          noteSuccess(from);
          const c = d.store.get();
          if (resend && c !== undefined && c.center === from) await sendState(from, c);
          return;
        }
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
          // Center への通知（適用しなかった事）は protocol 2.6.0 の catalog-state に項目が無いので、wire は変えない。Center への通知は protocol の次の版で。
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
      preparer?.stop();
    },
    prepareStored() {
      const c = d.store.get();
      if (c !== undefined) preparer?.reconcile(c);
    },
    status: () => (d.store.get() === undefined ? "unsynced" : "synced"),
    failures: (name) => (name !== undefined ? (failureCounts.get(name) ?? 0) : [...failureCounts.values()].reduce((a, b) => a + b, 0)),
  };
}
