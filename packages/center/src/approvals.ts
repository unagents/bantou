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
}

/** 台帳の 1 行。 */
type LedgerEvent =
  | { type: "asked"; at: string; id: string; session: string; question: string; options: string[]; operation: string; target: Record<string, string>; digest: string }
  | { type: "resolved"; at: string; id: string; decision: "approved" | "rejected"; option?: string; by: ApprovalClient }
  | { type: "revoked"; at: string; id: string; by: ApprovalClient }
  | { type: "withdrawn"; at: string; id: string }
  | { type: "acked"; at: string; id: string; ack: "acted" | "declined"; reason?: DeclineReason }
  | { type: "notified"; at: string; id: string; status: ApprovalStatus };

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
  /** asked = 問いが増えた。ほかは増えた時の新しい状態。 */
  reason: ApprovalStatus;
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
  option?: string;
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

  /** 1 行を状態へ反映する（起動時の読み込みと、追記の後の反映で同じ関数を使う）。 */
  const apply = (e: LedgerEvent): ApprovalRecord | undefined => {
    if (e.type === "asked") {
      const r: ApprovalRecord = { id: e.id, session: e.session, question: e.question, options: e.options, operation: e.operation, target: e.target, digest: e.digest, status: "asked", askedAt: e.at };
      records.set(e.id, r);
      return r;
    }
    const r = records.get(e.id);
    if (!r) return undefined;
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
    }
    return r;
  };

  // 起動時: 全行を読む（壊れた行は飛ばして log に残す。file は直さない）
  try {
    const raw = await readFile(file, "utf8");
    let n = 0;
    for (const line of raw.split("\n")) {
      if (line.trim() === "") continue;
      n++;
      try {
        apply(JSON.parse(line) as LedgerEvent);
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
    await appendFile(file, `${JSON.stringify(e)}\n`, { mode: 0o600 });
  };
  const emit = (reason: ApprovalStatus, r: ApprovalRecord): void => {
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
    if (!r || r.session !== session) throw new ApprovalError("NOT_FOUND", `承認の件が無い: ${id}`);
    return r;
  };
  const existing = (id: string): ApprovalRecord => {
    const r = records.get(id);
    if (!r) throw new ApprovalError("NOT_FOUND", `承認の件が無い: ${id}`);
    return r;
  };
  const intact = (r: ApprovalRecord): boolean => digestOf(r) === r.digest;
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
        if (open) throw new ApprovalError("BUSY", `この session には待ちの問いが既にある（id=${open.id}）。同時に待てるのは 1 件。答えを待つか、approval_withdraw で取り下げる`);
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
        const mine = [...records.values()].filter((x) => x.session === session);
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
            (r.status === "approved" || r.status === "acted") &&
            intact(r) &&
            r.operation === input.operation &&
            sameTarget(r.target, target) &&
            (input.option === undefined || r.option === input.option),
        )
        .map(clone);
    },

    resolve: (id, option, by) =>
      exclusive(async () => {
        const r = existing(id);
        if (r.status !== "asked") throw settled(r);
        if (!r.options.includes(option)) throw new ApprovalError("BAD_INPUT", `選択肢に無い: ${option}`);
        await commit({ type: "resolved", at: stamp(), id, decision: "approved", option, by });
        emit("approved", r);
        return clone(r);
      }),

    reject: (id, by) =>
      exclusive(async () => {
        const r = existing(id);
        if (r.status !== "asked") throw settled(r);
        await commit({ type: "resolved", at: stamp(), id, decision: "rejected", by });
        emit("rejected", r);
        return clone(r);
      }),

    revoke: (id, by) =>
      exclusive(async () => {
        const r = existing(id);
        if (r.status !== "approved" && r.status !== "acted") throw new ApprovalError("BAD_STATE", `取り消せるのは承認済み（着手後を含む）の件だけ（状態 ${r.status}）`);
        await commit({ type: "revoked", at: stamp(), id, by });
        emit("revoked", r);
        return clone(r);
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
