/**
 * 承認の台帳（docs/design/approval-via-center.md 3.1・5 節・8.3）。
 *
 * center の状態 dir の `approvals.jsonl` に、1 行 1 事象で追記だけする（消す・書き換える入口は作らない）。
 * 起動時に全行を読んで状態を作り直すので、center の再起動をまたいで残る。
 * 確定（approved / rejected）・取り消し（revoked）は、呼ぶ側（GraphQL の resolver）が「承認用の鍵の種類（desktop）」を確かめてから呼ぶ。
 * session 向けの窓口（/mcp/session）は request / get / ack / check / withdraw だけを呼べる（自分の session の件だけ）。
 */
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "./log.js";

export type ApprovalStatus = "asked" | "approved" | "rejected" | "acted" | "declined" | "withdrawn" | "revoked";
/** cap が承認済みの件を拒んでよい理由の種類（設計書 5 節の表の物だけ）。 */
export const DECLINE_REASONS = ["mismatch", "superseded", "unclear", "safety", "blocked"] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];
export const APPROVAL_STATUSES: readonly ApprovalStatus[] = ["asked", "approved", "rejected", "acted", "declined", "withdrawn", "revoked"];

/** 確定した client。kind = 鍵の種類（desktop / mcp）。id = 鍵の識別（鍵そのものではない）。 */
export interface ApprovalClient {
  kind: "desktop" | "mcp";
  id: string;
}

export interface ApprovalRecord {
  id: string;
  /** 問いを出した session（認証済みの session 名）。 */
  session: string;
  question: string;
  options: string[];
  /** 操作の種類（merge・publish など）。 */
  operation: string;
  /** 対象（repo・branch・commit など）。値は文字列。 */
  target: Record<string, string>;
  /** 問い・選択肢・操作・対象の要約値（SHA-256）。 */
  digest: string;
  status: ApprovalStatus;
  askedAt: string;
  /** 確定で選ばれた選択肢（approved の時）。 */
  option?: string;
  resolvedBy?: ApprovalClient;
  resolvedAt?: string;
  revokedBy?: ApprovalClient;
  revokedAt?: string;
  withdrawnAt?: string;
  /** cap の ack（acted / declined）の時刻。 */
  ackedAt?: string;
  declineReason?: DeclineReason;
  /** cap の peer へ知らせた最後の状態（知らせ直しの判定）。 */
  notifiedStatus?: ApprovalStatus;
  /** 問いを出した session が消された時刻（設計書 8.1。session の名前では届かない・check に合わない。行は消さない）。 */
  sessionGoneAt?: string;
}

/** 台帳の 1 行。 */
type LedgerEvent =
  | { type: "asked"; at: string; id: string; session: string; question: string; options: string[]; operation: string; target: Record<string, string>; digest: string }
  | { type: "resolved"; at: string; id: string; digest: string; decision: "approved" | "rejected"; option?: string; by: ApprovalClient }
  | { type: "revoked"; at: string; id: string; digest: string; by: ApprovalClient }
  | { type: "withdrawn"; at: string; id: string }
  | { type: "acked"; at: string; id: string; ack: "acted" | "declined"; reason?: DeclineReason }
  | { type: "notified"; at: string; id: string; status: ApprovalStatus }
  | { type: "session_gone"; at: string; id: string }
  | { type: "session_renamed"; at: string; id: string; to: string };

export type ApprovalErrorCode = "NOT_FOUND" | "ALREADY_RESOLVED" | "BAD_STATE" | "BUSY" | "BAD_INPUT" | "CORRUPT";

export class ApprovalError extends Error {
  constructor(
    readonly code: ApprovalErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ApprovalChange {
  /** asked = 問いが増えた。ほかは増えた時の新しい状態。renamed = session の改名で件が付け替わった（状態は変わっていない。notifier は無視する）。 */
  reason: ApprovalStatus | "renamed";
  approval: ApprovalRecord;
}

export interface ApprovalRequestInput {
  question: string;
  options: string[];
  operation: string;
  target?: Record<string, string>;
}

export interface ApprovalCheckInput {
  operation: string;
  target?: Record<string, string>;
  /** 進める側の選択肢。選択肢のどれを選んでも状態は approved になるので、照合は選ばれた選択肢まで合わせる。 */
  option: string;
}

export interface Approvals {
  /** 問いを登録する（受理して即返す）。session ごとに状態が asked の件は 1 件まで。 */
  request(session: string, input: ApprovalRequestInput): Promise<ApprovalRecord>;
  /** 検証済みの記録（要約値を取り直して照合する）。id 省略時はその session の最新の件。待たない。 */
  get(session: string, id?: string): ApprovalRecord;
  /** cap が問いを取り下げる（asked の時だけ）。 */
  withdraw(session: string, id: string): Promise<ApprovalRecord>;
  /** cap の ack。acted = 着手した、declined = 拒む（理由の種類つき）。approved の件だけ。 */
  ack(session: string, id: string, input: { ack: "acted" } | { ack: "declined"; reason: DeclineReason }): Promise<ApprovalRecord>;
  /** その session の、操作と対象に合う承認済みの記録。 */
  check(session: string, input: ApprovalCheckInput): ApprovalRecord[];
  /** 確定: 選択肢を 1 つ選ぶ（approved）。asked の時だけ。 */
  resolve(id: string, option: string, by: ApprovalClient): Promise<ApprovalRecord>;
  /** 確定: 却下（rejected）。asked の時だけ。 */
  reject(id: string, by: ApprovalClient): Promise<ApprovalRecord>;
  /** 取り消し（revoked）。approved・acted の件だけ。 */
  revoke(id: string, by: ApprovalClient): Promise<ApprovalRecord>;
  /** session が消された（削除）。その session の待ちの問いを withdrawn にし、全部の件に「session が消えた」印を追記する（行は消さない）。同じ名前で作り直した session には届かず、check にも合わない。 */
  sessionRemoved(session: string): Promise<void>;
  /** session の名前が変わった。その session の件（消された印の無い物）を新しい名前へ付け替える行を追記する（行は消さない）。付け替えた後、元の名前を別の session が使っても、前の件は届かない・check に合わない（設計書 8.1）。 */
  sessionRenamed(from: string, to: string): Promise<void>;
  /** 知らせた事を記録する（知らせ直しの判定）。 */
  markNotified(id: string, status: ApprovalStatus): Promise<void>;
  list(filter?: { session?: string; status?: readonly ApprovalStatus[] }): ApprovalRecord[];
  byId(id: string): ApprovalRecord | undefined;
  subscribe(listener: (c: ApprovalChange) => void): () => void;
}

/** 正規化した JSON の SHA-256（問い・選択肢・操作・対象）。 */
export function digestOf(r: { question: string; options: readonly string[]; operation: string; target: Record<string, string> }): string {
  const target = Object.fromEntries(Object.entries(r.target).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return createHash("sha256")
    .update(JSON.stringify({ question: r.question, options: r.options, operation: r.operation, target }))
    .digest("hex");
}

const sameTarget = (a: Record<string, string>, b: Record<string, string>): boolean => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
};

const clone = (r: ApprovalRecord): ApprovalRecord => structuredClone(r);

export async function createApprovals(file: string, log: Logger, now: () => Date = () => new Date()): Promise<Approvals> {
  const records = new Map<string, ApprovalRecord>();
  const listeners = new Set<(c: ApprovalChange) => void>();

  /** 1 行の形の検査（必須の項目が欠けた行・型の違う行は throw して、読み込みが飛ばす）。 */
  const isStr = (v: unknown): v is string => typeof v === "string" && v !== "";
  const isClient = (v: unknown): v is ApprovalClient => typeof v === "object" && v !== null && ((v as ApprovalClient).kind === "desktop" || (v as ApprovalClient).kind === "mcp") && isStr((v as ApprovalClient).id);
  const validate = (e: unknown): LedgerEvent => {
    const o = e as Record<string, unknown> | null;
    if (typeof o !== "object" || o === null || !isStr(o.type) || !isStr(o.at) || !isStr(o.id)) throw new Error("形が違う（type・at・id）");
    const ok = (c: boolean): LedgerEvent => {
      if (!c) throw new Error(`形が違う（${String(o.type)}）`);
      return o as unknown as LedgerEvent;
    };
    switch (o.type) {
      case "asked":
        return ok(
          isStr(o.session) && isStr(o.question) && Array.isArray(o.options) && o.options.length > 0 && o.options.every(isStr) && isStr(o.operation) && isStr(o.digest) &&
            typeof o.target === "object" && o.target !== null && !Array.isArray(o.target) && Object.values(o.target).every((v) => typeof v === "string"),
        );
      case "resolved":
        return ok((o.decision === "approved" || o.decision === "rejected") && isClient(o.by) && (o.decision === "rejected" || isStr(o.option)) && (o.digest === undefined || isStr(o.digest)));
      case "revoked":
        return ok(isClient(o.by) && (o.digest === undefined || isStr(o.digest)));
      case "withdrawn":
        return ok(true);
      case "acked":
        return ok((o.ack === "acted" || (o.ack === "declined" && (DECLINE_REASONS as readonly unknown[]).includes(o.reason))));
      case "session_gone":
        return ok(true);
      case "session_renamed":
        return ok(isStr(o.to));
      case "notified":
        return ok(isStr(o.status) && (APPROVAL_STATUSES as readonly string[]).includes(o.status));
      default:
        throw new Error(`知らない type: ${String(o.type)}`);
    }
  };
  /** 要約値が、確定・取り消しの行に残した値と合わない件（台帳の改ざん）。get・check は断る。 */
  const mismatched = new Set<string>();

  /** 1 行を状態へ反映する（起動時の読み込みと、追記の後の反映で同じ関数を使う）。 */
  const apply = (e: LedgerEvent): ApprovalRecord | undefined => {
    if (e.type === "asked") {
      const r: ApprovalRecord = { id: e.id, session: e.session, question: e.question, options: e.options, operation: e.operation, target: e.target, digest: e.digest, status: "asked", askedAt: e.at };
      records.set(e.id, r);
      return r;
    }
    const r = records.get(e.id);
    if (!r) return undefined;
    if ((e.type === "resolved" || e.type === "revoked") && e.digest !== undefined && e.digest !== r.digest) mismatched.add(e.id);
    switch (e.type) {
      case "resolved":
        r.status = e.decision;
        if (e.option !== undefined) r.option = e.option;
        r.resolvedBy = e.by;
        r.resolvedAt = e.at;
        break;
      case "revoked":
        r.status = "revoked";
        r.revokedBy = e.by;
        r.revokedAt = e.at;
        break;
      case "withdrawn":
        r.status = "withdrawn";
        r.withdrawnAt = e.at;
        break;
      case "acked":
        r.status = e.ack;
        r.ackedAt = e.at;
        if (e.reason) r.declineReason = e.reason;
        break;
      case "notified":
        r.notifiedStatus = e.status;
        break;
      case "session_gone":
        r.sessionGoneAt = e.at;
        break;
      case "session_renamed":
        r.session = e.to;
        break;
    }
    return r;
  };

  // 起動時: 全行を読む（壊れた行は飛ばして log に残す。file は直さない）
  /** 読み込んだ file の末尾が改行で終わっていない（最後の追記が途中で切れた）時、最初の追記の前に改行を足す。 */
  let needNewline = false;
  try {
    const raw = await readFile(file, "utf8");
    needNewline = raw.length > 0 && !raw.endsWith("\n");
    let n = 0;
    for (const line of raw.split("\n")) {
      if (line.trim() === "") continue;
      n++;
      try {
        apply(validate(JSON.parse(line)));
      } catch (e) {
        log(`承認の台帳の行を読めない（飛ばす）: ${file} 行=${n} ${(e as Error).message}`);
      }
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") log(`承認の台帳を読めない（空として始める）: ${file} ${(e as Error).message}`);
  }

  // 追記・状態の確認・反映を 1 件ずつ行う（同時の確定は最初の 1 つだけが通る）
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
  let dirReady: Promise<unknown> | undefined;
  const append = async (e: LedgerEvent): Promise<void> => {
    dirReady ??= mkdir(dirname(file), { recursive: true });
    await dirReady;
    await appendFile(file, `${needNewline ? "\n" : ""}${JSON.stringify(e)}\n`, { mode: 0o600 });
    needNewline = false;
  };
  const emit = (reason: ApprovalChange["reason"], r: ApprovalRecord): void => {
    for (const l of [...listeners]) {
      try {
        l({ reason, approval: clone(r) });
      } catch (e) {
        log(`承認の購読の処理で例外: ${(e as Error).message}`);
      }
    }
  };
  /** 追記してから反映する（追記に失敗したら状態は変えない）。 */
  const commit = async (e: LedgerEvent): Promise<ApprovalRecord> => {
    await append(e);
    return apply(e)!;
  };
  const stamp = (): string => now().toISOString();

  const own = (session: string, id: string): ApprovalRecord => {
    const r = records.get(id);
    // 他の session の件は「無い」として扱う（存在も見せない）
    if (!r || r.session !== session || r.sessionGoneAt !== undefined) throw new ApprovalError("NOT_FOUND", `承認の件が無い: ${id}`);
    return r;
  };
  const existing = (id: string): ApprovalRecord => {
    const r = records.get(id);
    if (!r) throw new ApprovalError("NOT_FOUND", `承認の件が無い: ${id}`);
    return r;
  };
  const intact = (r: ApprovalRecord): boolean => digestOf(r) === r.digest && !mismatched.has(r.id);
  const settled = (r: ApprovalRecord): ApprovalError => new ApprovalError("ALREADY_RESOLVED", `既に決まっている: ${r.id}（状態 ${r.status}）`);

  return {
    request: (session, input) =>
      exclusive(async () => {
        const question = input.question.trim();
        if (question === "") throw new ApprovalError("BAD_INPUT", "question が空");
        if (input.options.length === 0) throw new ApprovalError("BAD_INPUT", "options が空");
        if (input.options.some((o) => o.trim() === "")) throw new ApprovalError("BAD_INPUT", "空の選択肢がある");
        if (new Set(input.options).size !== input.options.length) throw new ApprovalError("BAD_INPUT", "選択肢が重複している");
        if (input.operation.trim() === "") throw new ApprovalError("BAD_INPUT", "operation が空");
        const open = [...records.values()].find((r) => r.session === session && r.status === "asked");
        if (open) throw new ApprovalError("BUSY", `この session には待ちの問いが既にある（id=${open.id}）。同時に待てるのは 1 件。答えを待つ`);
        const target = input.target ?? {};
        const e: LedgerEvent = {
          type: "asked",
          at: stamp(),
          id: randomUUID(),
          session,
          question,
          options: [...input.options],
          operation: input.operation,
          target: { ...target },
          digest: digestOf({ question, options: input.options, operation: input.operation, target }),
        };
        const r = await commit(e);
        emit("asked", r);
        return clone(r);
      }),

    get(session, id) {
      let r: ApprovalRecord | undefined;
      if (id !== undefined) r = own(session, id);
      else {
        const mine = [...records.values()].filter((x) => x.session === session && x.sessionGoneAt === undefined);
        r = mine[mine.length - 1];
        if (!r) throw new ApprovalError("NOT_FOUND", "この session の承認の件が無い");
      }
      if (!intact(r)) throw new ApprovalError("CORRUPT", `台帳の要約値が合わない: ${r.id}。承認として扱わない`);
      return clone(r);
    },

    withdraw: (session, id) =>
      exclusive(async () => {
        const r = own(session, id);
        if (r.status !== "asked") throw new ApprovalError("BAD_STATE", `取り下げられるのは待ちの問いだけ（状態 ${r.status}）`);
        await commit({ type: "withdrawn", at: stamp(), id });
        emit("withdrawn", r);
        return clone(r);
      }),

    ack: (session, id, input) =>
      exclusive(async () => {
        const r = own(session, id);
        if (r.status !== "approved") throw new ApprovalError("BAD_STATE", `ack できるのは承認済みの件だけ（状態 ${r.status}）`);
        await commit({ type: "acked", at: stamp(), id, ack: input.ack, ...(input.ack === "declined" ? { reason: input.reason } : {}) });
        emit(input.ack, r);
        return clone(r);
      }),

    check(session, input) {
      const target = input.target ?? {};
      return [...records.values()]
        .filter(
          (r) =>
            r.session === session &&
            r.sessionGoneAt === undefined &&
            (r.status === "approved" || r.status === "acted") &&
            intact(r) &&
            r.operation === input.operation &&
            sameTarget(r.target, target) &&
            r.option === input.option,
        )
        .map(clone);
    },

    resolve: (id, option, by) =>
      exclusive(async () => {
        const r = existing(id);
        if (r.status !== "asked") throw settled(r);
        if (!r.options.includes(option)) throw new ApprovalError("BAD_INPUT", `選択肢に無い: ${option}`);
        await commit({ type: "resolved", at: stamp(), id, digest: r.digest, decision: "approved", option, by });
        emit("approved", r);
        return clone(r);
      }),

    reject: (id, by) =>
      exclusive(async () => {
        const r = existing(id);
        if (r.status !== "asked") throw settled(r);
        await commit({ type: "resolved", at: stamp(), id, digest: r.digest, decision: "rejected", by });
        emit("rejected", r);
        return clone(r);
      }),

    revoke: (id, by) =>
      exclusive(async () => {
        const r = existing(id);
        if (r.status !== "approved" && r.status !== "acted") throw new ApprovalError("BAD_STATE", `取り消せるのは承認済み（着手後を含む）の件だけ（状態 ${r.status}）`);
        await commit({ type: "revoked", at: stamp(), id, digest: r.digest, by });
        emit("revoked", r);
        return clone(r);
      }),

    sessionRemoved: (session) =>
      exclusive(async () => {
        for (const r of [...records.values()]) {
          if (r.session !== session || r.sessionGoneAt !== undefined) continue;
          if (r.status === "asked") {
            await commit({ type: "withdrawn", at: stamp(), id: r.id });
            // withdrawn は書けたが session_gone を書けなかった時も、書けた分は知らせる
            try {
              await commit({ type: "session_gone", at: stamp(), id: r.id });
            } catch (e) {
              emit(r.status, r);
              throw e;
            }
          } else await commit({ type: "session_gone", at: stamp(), id: r.id });
          // 印を付けた件ごとに知らせる（画面は「session は削除済み」へ変える。待ちだった件は withdrawn として届く）
          emit(r.status, r);
        }
      }),

    sessionRenamed: (from, to) =>
      exclusive(async () => {
        if (from === to) return;
        for (const r of [...records.values()]) {
          if (r.session !== from || r.sessionGoneAt !== undefined) continue;
          await commit({ type: "session_renamed", at: stamp(), id: r.id, to });
          emit("renamed", r);
        }
      }),

    markNotified: (id, status) =>
      exclusive(async () => {
        const r = records.get(id);
        if (!r || r.notifiedStatus === status) return;
        await commit({ type: "notified", at: stamp(), id, status });
      }),

    list(filter) {
      return [...records.values()]
        .filter((r) => (filter?.session === undefined || r.session === filter.session) && (filter?.status === undefined || filter.status.includes(r.status)))
        .map(clone);
    },
    byId: (id) => {
      const r = records.get(id);
      return r ? clone(r) : undefined;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
