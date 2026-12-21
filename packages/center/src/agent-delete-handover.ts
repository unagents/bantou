// エージェント定義の削除の引き継ぎ（#11 前半。docs/design の agent の center 側の設計書 5 章）。
// 定義（agents.json）の削除と、その定義を使う session の記録の更新を、journal を通る「回復できる 1 つの手順」にする。
// 保存の手順だけ（会話の supervisor・GraphQL・画面へのつなぎは次の回）。sessions.ts・remote-control.ts・conversation/ は読むだけ。
import { existsSync, lstatSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, sep } from "node:path";
import { atomicWriteSync } from "./atomic-file.js";
import { agentOf, isClaudeKind } from "./agents/registry.js";
import { pinStoredModel } from "./session-model.js";
import { EMPTY_FILE_HINT, isTransientRead, READ_RETRY_WAITS } from "./store.js";
import { AGENT_GONE, AGENT_ID_RE, defaultAfterRemoval, homeOfRecord, pickAgentRow, readRemovedDefaults, REMOVED_DEFAULTS_FILE, resolveDefaultId, type NamedAgentRecord } from "./named-agents.js";

export const JOURNAL_FILE = "agent-delete-journal.json";
export const JOURNAL_VERSION = 1;
export const OWN_LOGIN_MARK = ".bantou-own-login";

/** 記録 1 行（SavedSession と同じ形。知らない項目は触らずに持つ）。 */
export type SessionRow = Record<string, unknown> & { name: string };
export interface PreviousSession { agentId: string; kind: string; providerSessionId: string; at: string }
export interface UnassignedBy { agentId: string; at: string; /** 未割当にする前の sleeping（再割当で戻す）。 */ wasSleeping?: boolean }

export type EntryState = "planned" | "sessions_written" | "source_removed" | "agent_removed";
const STATES: readonly EntryState[] = ["planned", "sessions_written", "source_removed", "agent_removed"];

/** 行が今どの定義を指しているか。引き継ぎは、これが計画の時のままの行だけを移す（もう移した行・利用者が別の定義に替えた行は触らない）。 */
export interface Held { agentId: string | null; kind: string; unassignedBy: string | null }
/**
 * 1 行の移し。行の写しは持たない: 書く時の行に moveRow を当てるので、計画の後に利用者が替えた項目はそのまま残る。
 * 同じ移しを、file の行と、sessions の手元の行の両方に当てる（file を読み直さない）。
 */
export interface Move { name: string; held: Held; from: { agentId: string; kind: string }; to: TargetDef | null; at: string; /** 計画の時のモデル（modelKey）。違っていれば、その後に利用者が選んだモデルなので残す。 */ model?: string; /** 種類が替わる時に渡す引継ぎの参照。 */ handoff?: unknown }
export interface TargetDef { agentId: string; kind: string; defaultModelId?: string; /** 実行に渡すモデルの値（一覧の id から引いた物。無ければ id をそのまま書く）。 */ defaultModelValue?: string }
/** journal に残す旧い定義の写し（実行に要る情報。資格情報・token は含まない）。 */
export interface DefinitionSnapshot { id: string; name: string; kind: string; path?: string; createdAt: string; home: "terminal" | "own"; method?: string | null; homeDir: string; defaultModelId?: string }
export interface JournalEntry {
  op: "remove" | "assign";
  /** 鍵。remove = 削除する agentId、assign = 新しく足した agentId。 */
  agentId: string;
  state: EntryState;
  startedAt: string;
  plan: {
    removed?: DefinitionSnapshot;
    defaultBefore: string | null;
    defaultAfter: string | null;
    target: TargetDef | null;
    moves: Move[];
    /** 実行中で移せなかった session の名前（記録・資格情報は旧いまま）。 */
    deferred: string[];
    /** deferred の行の、削除の時のモデル（modelKey。Move.model へ渡す）。 */
    deferredModels?: Record<string, string>;
    /** deferred を移し始めた物（書き終えるまでの印。落ちても続きで完了する）。 */
    deferredMoves: Record<string, Move>;
    /** 移した session に「migrated」の区切りを 1 回入れる要の一覧（会話 log へ書くのは次の回）。 */
    dividerFor: string[];
  };
}
export interface Journal { version: 1; entries: Record<string, JournalEntry> }

export class HandoverBlockedError extends Error {
  readonly code = "journal_blocked" as const;
  /** transient = 少し待てば読める失敗（isTransientRead）。 */
  constructor(message: string, readonly transient = false) { super(message); }
}

export interface MoveEstimate {
  name: string;
  running: boolean;
  sleeping: boolean;
  fromAgentId: string;
  fromKind: string;
  toAgentId: string | null;
  toKind: string | null;
  toModelId: string | null;
  kindChange: boolean;
  /** true = 実行中なので今は移さない（turn の後、次の送信の前に移す）。 */
  deferred: boolean;
}
export interface Estimate {
  agentId: string;
  moves: MoveEstimate[];
  movingCount: number;
  deferredCount: number;
  willBeUnassigned: boolean;
  newDefaultId: string | null;
  newDefaultModelId: string | null;
  defaultChanges: boolean;
}
export interface CredentialResult { released: boolean; reason?: string }
export interface RemoveResult {
  /** false = 途中で止まっていた削除の続きの移し先が、見せた見積り（expected）と違うので、何もしていない（estimate が新しい見積り）。 */
  removed: boolean;
  estimate: Estimate;
  /** 見積りと実行の時の違い（見積りを渡した時だけ。空 = 同じ）。 */
  differences: string[];
  deferred: string[];
  credentials: CredentialResult | "deferred";
  /** 途中で止まっていた続きを終えた・もう済んでいた（見積りの数とは比べない）。 */
  already?: true;
}

export interface HandoverDeps {
  /** center の設定 dir（agents.json・sessions.json・agent-sessions.json・agent-homes/・journal）。 */
  dir: string;
  now?: () => Date;
  log?: (m: string) => void;
  /** その session が今、定義を使っているか（process が在る・起動の組み立て中・一時チャットが開いている。sessions.inUse）。眠っている・止まっている物は false。 */
  isRunning?: (name: string) => boolean;
  /** 種類が変わる止まっている session の引継ぎ（setAgent と同じ。失敗・省略なら引継ぎ無しで移す）。 */
  makeHandoff?: (name: string, before: SessionRow) => Promise<unknown>;
  /** 端末側の置き場（共用の判定に使う。消さない）。 */
  terminalHomes?: string[];
  /** 置き場を消す前の logout（今の削除と同じ。method が token の時は呼ばない）。 */
  beforeRemoveHome?: (rec: DefinitionSnapshot, home: string) => Promise<void>;
  /** 同じ列に載せる（named-agents の serial）。省略時はこの module の中の列。 */
  serial?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** 一覧の id → 実行に渡す値（D25）。省略 = id のまま。 */
  modelValueOf?: (kind: string, id: string) => string | undefined;
  /** 試験用: file の書き込みの直前・直後（`write:<file>` / `wrote:<file>` / `rm:home`）に呼ぶ。投げると「そこで落ちた」。 */
  fault?: (point: string) => void;
  /** 試験用: file の読み・読み直すまでの間の差し替え。 */
  readFile?: (path: string) => string;
  readWaits?: readonly number[];
}

const MAIN = "sessions.json";
const OTHERS = "agent-sessions.json";
/**
 * 記録が定義 id を使うか。agentId が在ればそれだけ。無い古い記録は、種類と同じ id の行、無ければその種類の行が 1 件だけの時にその行
 * （sessions.ts の usesAgent / pickAgentRow の考え方。defaultId・pickAgent は読まない）。
 */
const usesDef = (r: SessionRow, id: string, defs: readonly NamedAgentRecord[]): boolean => {
  if (typeof r.agentId === "string" && r.agentId) return r.agentId === id;
  const kind = kindOfRow(r);
  if (defs.some((d) => d.id === kind)) return kind === id;
  const same = defs.filter((d) => d.kind === kind);
  return same.length === 1 && same[0]!.id === id;
};
/**
 * 削除で動かす行か。usesDef（消す定義を使っている）に加え、agentId の無い行が、起動の時と同じ引き方（pickAgentRow）で
 * 削除の前は決まらず（定義が複数）、削除の後は別の定義に決まってしまう時も動かす（旧い会話の id で別のアカウントが再開しない）。
 * 削除の前に決まっている行（消さない定義）と、前後とも決まらない行は動かさない。
 */
const usesRemoved = (r: SessionRow, before: readonly NamedAgentRecord[], after: readonly NamedAgentRecord[], id: string): boolean => {
  if (usesDef(r, id, before)) return true;
  if (typeof r.agentId === "string" && r.agentId) return false;
  const rec = { agent: r.agent as string | undefined };
  return !pickAgentRow(before, rec).ok && pickAgentRow(after, rec).ok;
};
const kindOfRow = (r: SessionRow): string => (r.agent as string | undefined) ?? "claude";

/** 利用者が自分で別の定義に替えた時に、unassignedBy を消す（setAgent から呼ぶ。次の回）。 */
export function clearUnassigned(rec: SessionRow): SessionRow {
  const n = { ...rec };
  delete n.unassignedBy;
  return n;
}

/** 記録を移し先の定義へ移した形にする（純関数。同じ入力 = 同じ出力）。target が null = 未割当。 */
export function migrateRow(before: SessionRow, from: { agentId: string; kind: string }, target: TargetDef | null, at: string): SessionRow {
  const after: SessionRow = { ...before };
  // 旧い会話の id は履歴専用へ（再開に使う項目から消す。別のアカウントへ移る時も、未割当の時も同じ。
  // 未割当の記録を今の公開版が claude として起こしても、旧い認証の会話を別の認証で再開しない）
  const prev = Array.isArray(after.previousSessions) ? ([...after.previousSessions] as PreviousSession[]) : [];
  const conv = typeof before.conversationId === "string" && before.conversationId ? before.conversationId : null;
  if (conv && !prev.some((p) => p.providerSessionId === conv && p.agentId === from.agentId)) prev.push({ agentId: from.agentId, kind: from.kind, providerSessionId: conv, at });
  if (prev.length) after.previousSessions = prev;
  delete after.conversationId;
  // 切れた turn の印は、再開しない会話の物なので一緒に外す
  delete after.turnCut;
  if (!target) {
    const prevBy = before.unassignedBy as UnassignedBy | undefined;
    // 公開版は定義の無い session を claude として起こすので、未割当の間は眠らせる（元の値を控え、再割当で戻す）
    after.unassignedBy = { agentId: from.agentId, at, wasSleeping: prevBy ? prevBy.wasSleeping === true : before.sleeping === true } satisfies UnassignedBy;
    after.sleeping = true;
    return after;
  }
  after.agentId = target.agentId;
  if (isClaudeKind(target.kind as never)) delete after.agent;
  else after.agent = target.kind;
  const by = before.unassignedBy as UnassignedBy | undefined;
  if (by) { if (by.wasSleeping) after.sleeping = true; else delete after.sleeping; }
  delete after.unassignedBy;
  // モデルの個別指定は消し、新しい定義の既定モデルを明示して書く（modelId = 一覧の id、agentConfig.model = 実行に渡す値）
  const cfg = { ...((before.agentConfig as Record<string, unknown> | undefined) ?? {}) };
  delete cfg.model;
  delete after.modelId;
  delete after.modelOverride;
  if (target.defaultModelId) { after.modelId = target.defaultModelId; cfg.model = target.defaultModelValue ?? target.defaultModelId; }
  if (Object.keys(cfg).length) after.agentConfig = cfg;
  else delete after.agentConfig;
  return after;
}

export const heldOf = (r: SessionRow): Held => ({
  agentId: typeof r.agentId === "string" && r.agentId ? r.agentId : null,
  kind: kindOfRow(r),
  unassignedBy: (r.unassignedBy as UnassignedBy | undefined)?.agentId ?? null,
});
const sameHeld = (a: Held, b: Held): boolean => a.agentId === b.agentId && a.kind === b.kind && a.unassignedBy === b.unassignedBy;

/** 行が計画の時の定義のままなら、移した形を返す（純関数）。違えば null（触らない）。移した後の行にもう一度当てても null なので、何度当ててもよい。 */
export function moveRow(row: SessionRow, m: Move): SessionRow | null {
  if (!sameHeld(heldOf(row), m.held)) return null;
  const next = migrateRow(m.handoff && !row.sleepHandoff ? { ...row, sleepHandoff: m.handoff, sleeping: true } : row, m.from, m.to, m.at);
  // 計画の後に利用者が選んだモデルは、同じ種類の定義へ移る間は残す（種類が替わると使えない値なので、移し先の既定にする）。
  // 「このセッションだけの指定」の印が無い行（既定へ戻した行）は残さず、移し先の既定へ解決する
  if (m.to && m.model !== undefined && m.to.kind === m.held.kind && modelKey(row) !== "default" && modelKey(row) !== m.model) {
    for (const k of ["modelId", "modelOverride", "agentConfig"] as const) {
      if (row[k] === undefined) delete next[k];
      else next[k] = row[k];
    }
  }
  return next;
}
/**
 * 計画の時と手元の行のモデルの比べ: 起動の固定（pinStoredModel。sessions と同じ関数）に通した写しで見る。起動の固定は利用者の変更ではない。
 * 「このセッションだけの指定」の印が無い行は、id・値が何であれ「定義の既定」（既定への解決は定義に依るので比べない）。
 */
export const modelKey = (r: SessionRow): string => {
  const p = { modelId: r.modelId as string | undefined, modelOverride: r.modelOverride as true | undefined, agentConfig: r.agentConfig as Record<string, unknown> | undefined };
  pinStoredModel(agentOf(r.agent as string | undefined), p);
  return p.modelOverride === true ? JSON.stringify([p.modelId ?? null, p.agentConfig?.model ?? null]) : "default";
};

/** 引き継ぎの後に届いた、旧い定義の会話の id を履歴にだけ足す（再開には使わない）。足したら true。 */
export function noteOldConversation(row: SessionRow, p: PreviousSession): boolean {
  const prev = (row.previousSessions as PreviousSession[] | undefined) ?? [];
  if (row.conversationId === p.providerSessionId || prev.some((x) => x.providerSessionId === p.providerSessionId && x.agentId === p.agentId)) return false;
  row.previousSessions = [...prev, p];
  return true;
}

/** その会話の id は、引き継ぎで履歴へ移した物か（今の定義の会話ではないので、再開しない）。 */
export const isOldConversation = (row: SessionRow, id: string): boolean =>
  row.conversationId !== id && ((row.previousSessions as PreviousSession[] | undefined) ?? []).some((p) => p.providerSessionId === id);

const fileOfKind = (kind: string): string => (isClaudeKind(kind as never) ? MAIN : OTHERS);
const sourceOf = (m: Move): string => fileOfKind(m.held.kind);
const destOf = (m: Move): string => fileOfKind(m.to ? m.to.kind : m.held.kind);

/**
 * 2 つの file の記録を 1 つに畳む（種類が替わる移しで、移し先に書いた後・移し元から消す前に止まった形だけ）。
 * journal に移しが在り、移し先の file に同じ session の行が在る時、移し元の旧い行を落とす。名前が同じだけの別の session（createdAt が違う）・journal に無い重なりは、両方返す（勝手に消さない）。
 */
export function collapseSessionRows(main: SessionRow[], others: SessionRow[], journal: Journal | null): { main: SessionRow[]; others: SessionRow[] } {
  if (!journal) return { main, others };
  const moves = Object.values(journal.entries).flatMap((e) => [...e.plan.moves, ...Object.values(e.plan.deferredMoves)]);
  const done = (r: SessionRow, dest: string, there: SessionRow[]): boolean =>
    moves.some((m) => m.name === r.name && destOf(m) === dest && sameHeld(heldOf(r), m.held)) && there.some((x) => x.name === r.name && x.createdAt === r.createdAt);
  return { main: main.filter((r) => !done(r, OTHERS, others)), others: others.filter((r) => !done(r, MAIN, main)) };
}

export function createAgentDeleteHandover(deps: HandoverDeps) {
  const dir = deps.dir;
  const log = deps.log ?? (() => undefined);
  const now = deps.now ?? (() => new Date());
  const isRunning = deps.isRunning ?? (() => false);
  const fault = deps.fault ?? (() => undefined);
  let chain: Promise<unknown> = Promise.resolve();
  const serial = deps.serial ?? (<T,>(fn: () => Promise<T>): Promise<T> => {
    const r = chain.then(fn, fn);
    chain = r.catch(() => undefined);
    return r;
  });

  /** この center が動いている間に外した定義と、その時の見積り（もう一度押された時に「済んでいる」と返す）。 */
  const removedHere = new Map<string, Estimate>();
  /** 移しを file に書いた直後に、同期で呼ぶ先（sessions の手元の行）。 */
  let onWritten: (moves: readonly Move[]) => void = () => undefined;

  // ---- file ----
  const put = (name: string, value: unknown, written: readonly Move[] = []): void => {
    fault(`write:${name}`);
    atomicWriteSync(join(dir, name), JSON.stringify(value, null, 2) + "\n");
    if (written.length) onWritten(written);
    fault(`wrote:${name}`);
  };
  const readJson = (name: string): { exists: boolean; value: unknown } => {
    let raw: string;
    try { raw = (deps.readFile ?? ((p: string) => readFileSync(p, "utf8")))(join(dir, name)); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { exists: false, value: undefined };
      throw new HandoverBlockedError(`${name} を読めない: ${(e as Error).message}`, isTransientRead(e));
    }
    if (raw.trim() === "" && name !== JOURNAL_FILE) throw new HandoverBlockedError(`${name} が${EMPTY_FILE_HINT}`);
    try { return { exists: true, value: JSON.parse(raw) }; } catch { throw new HandoverBlockedError(`${name} が壊れている（JSON として読めない）`); }
  };
  const readRows = (name: string): SessionRow[] => {
    const j = readJson(name);
    if (!j.exists) return [];
    if (!Array.isArray(j.value)) throw new HandoverBlockedError(`${name} が配列でない`);
    return j.value as SessionRow[];
  };
  const readAgents = (): { raw: Record<string, unknown>; rows: NamedAgentRecord[] } => {
    const j = readJson("agents.json");
    const raw = (j.exists && j.value && typeof j.value === "object" ? j.value : { version: 2, agents: [] }) as Record<string, unknown>;
    const rows = (Array.isArray(raw.agents) ? (raw.agents as NamedAgentRecord[]) : []).filter((a) => a && typeof a.id === "string" && typeof a.name === "string");
    return { raw, rows };
  };

  // ---- journal ----
  const loadJournal = (): Journal => {
    const j = readJson(JOURNAL_FILE);
    if (!j.exists) return { version: 1, entries: {} };
    const v = j.value as Partial<Journal> | null;
    if (!v || typeof v !== "object" || v.version !== JOURNAL_VERSION) throw new HandoverBlockedError(`${JOURNAL_FILE} の版が知らない物（${String((v as { version?: unknown } | null)?.version)}）`);
    if (!v.entries || typeof v.entries !== "object" || Array.isArray(v.entries)) throw new HandoverBlockedError(`${JOURNAL_FILE} の entries が不正`);
    for (const [k, e] of Object.entries(v.entries)) {
      const ok = e && (e.op === "remove" || e.op === "assign") && e.agentId === k && STATES.includes(e.state) && e.plan && Array.isArray(e.plan.moves) && e.plan.moves.every((m) => m && typeof m.name === "string" && m.held && m.from) && Array.isArray(e.plan.deferred) && e.plan.deferredMoves && typeof e.plan.deferredMoves === "object";
      if (!ok) throw new HandoverBlockedError(`${JOURNAL_FILE} の項目が不正: ${k}`);
    }
    return v as Journal;
  };
  const saveJournal = (j: Journal): void => {
    if (Object.keys(j.entries).length === 0) {
      fault(`write:${JOURNAL_FILE}`);
      try { unlinkSync(join(dir, JOURNAL_FILE)); } catch { /* 無い */ }
      fault(`wrote:${JOURNAL_FILE}`);
      return;
    }
    put(JOURNAL_FILE, j);
  };
  const guard = <T,>(fn: () => Promise<T>): Promise<T> =>
    serial(async () => {
      try { return await fn(); } catch (e) {
        if (e instanceof HandoverBlockedError) log(`削除の journal で止まった（消さずに残す）: ${e.message}`);
        throw e;
      }
    });

  // ---- 計画 ----
  const homeDirOf = (id: string): string => join(dir, "agent-homes", id);
  const snapshot = (r: NamedAgentRecord): DefinitionSnapshot => ({
    id: r.id, name: r.name, kind: r.kind, ...(r.path ? { path: r.path } : {}), createdAt: r.createdAt,
    home: homeOfRecord(r), method: r.method ?? null, homeDir: homeDirOf(r.id), ...(r.defaultModelId ? { defaultModelId: r.defaultModelId } : {}),
  });
  const targetOf = (r: NamedAgentRecord | undefined): TargetDef | null => {
    if (!r) return null;
    const v = r.defaultModelId ? deps.modelValueOf?.(r.kind, r.defaultModelId) : undefined;
    return { agentId: r.id, kind: r.kind, ...(r.defaultModelId ? { defaultModelId: r.defaultModelId } : {}), ...(v ? { defaultModelValue: v } : {}) };
  };
  const allRows = (): SessionRow[] => {
    const c = collapseSessionRows(readRows(MAIN), readRows(OTHERS), loadJournal());
    return [...c.main, ...c.others];
  };

  /** その定義を今も使っていて、まだ移していない行か（その定義の削除で未割当にした行は済み）。 */
  const toMove = (row: SessionRow, rows: readonly NamedAgentRecord[], id: string): boolean =>
    usesRemoved(row, rows, rows.filter((r) => r.id !== id), id) && heldOf(row).unassignedBy !== id;

  /** 今の定義と既定から引いた移し先と既定（removing = これから消す定義。もう無ければ今の既定のまま）。計画も続きも、移し先はここだけで決める。 */
  const aimNow = (removing: string | null): { before: string | null; after: string | null; target: TargetDef | null } => {
    const { raw, rows } = readAgents();
    const before = resolveDefaultId(rows, raw.defaultAgentId);
    const after = removing !== null && rows.some((r) => r.id === removing) ? defaultAfterRemoval(rows, removing, before) : before;
    return { before, after, target: targetOf(rows.find((r) => r.id !== removing && r.id === after)) };
  };

  async function buildPlan(agentId: string, withHandoff: boolean): Promise<{ plan: JournalEntry["plan"]; est: Estimate }> {
    const { rows } = readAgents();
    const removed = rows.find((r) => r.id === agentId);
    if (!removed) throw new Error(AGENT_GONE);
    const { before: eff, after: defaultAfter, target } = aimNow(agentId);
    const at = now().toISOString();
    const moves: Move[] = [];
    const deferred: string[] = [];
    const deferredModels: Record<string, string> = {};
    const dividerFor: string[] = [];
    const estMoves: MoveEstimate[] = [];
    const fromKind = removed.kind;
    const kindChange = target ? target.kind !== fromKind : false;
    for (const row of allRows()) {
      if (!toMove(row, rows, agentId)) continue;
      const running = isRunning(row.name);
      estMoves.push({ name: row.name, running, sleeping: row.sleeping === true, fromAgentId: agentId, fromKind, toAgentId: target?.agentId ?? null, toKind: target?.kind ?? null, toModelId: target?.defaultModelId ?? null, kindChange, deferred: running });
      if (running) { deferred.push(row.name); deferredModels[row.name] = modelKey(row); continue; }
      let handoff: unknown;
      if (withHandoff && target && kindChange && !row.sleepHandoff && deps.makeHandoff) {
        try { handoff = await deps.makeHandoff(row.name, row); } catch (e) { log(`引継ぎを作れないので無しで移す: ${row.name} ${(e as Error).message}`); }
      }
      moves.push({ name: row.name, held: heldOf(row), from: { agentId, kind: fromKind }, to: target, at, model: modelKey(row), ...(handoff ? { handoff } : {}) });
      if (target && row.conversationId !== undefined) dividerFor.push(row.name);
    }
    const est: Estimate = {
      agentId, moves: estMoves, movingCount: moves.length, deferredCount: deferred.length,
      willBeUnassigned: !target && estMoves.length > 0, newDefaultId: defaultAfter, newDefaultModelId: target?.defaultModelId ?? null, defaultChanges: defaultAfter !== eff,
    };
    return { plan: { removed: snapshot(removed), defaultBefore: eff, defaultAfter, target, moves, deferred, deferredModels, deferredMoves: {}, dividerFor }, est };
  }
  /** 最初の定義の追加で割り当て直す行（未割当の印の在る行）の移し。 */
  const assignMoves = (target: TargetDef, at: string): Move[] =>
    allRows().flatMap((r) => {
      const held = heldOf(r);
      return held.unassignedBy ? [{ name: r.name, held, from: { agentId: held.unassignedBy, kind: held.kind }, to: target, at }] : [];
    });
  /**
   * まだ移していない移しを、今の移し先へ向け直す（続きの前。止まっている間に利用者が替えた既定・消した定義を使い続けない）。
   * もう移した行と、移し先の file に書いてあって移し元から消すだけの行は、その先のまま終える（別の file にもう 1 行作らない）。
   */
  const aim = (m: Move, target: TargetDef | null): Move => {
    if (JSON.stringify(m.to) === JSON.stringify(target)) return m;
    const src = readRows(sourceOf(m)).find((r) => r.name === m.name && sameHeld(heldOf(r), m.held));
    if (!src || (destOf(m) !== sourceOf(m) && readRows(destOf(m)).some((x) => x.name === src.name && x.createdAt === src.createdAt))) return m;
    const { handoff, ...rest } = m;
    return { ...rest, to: target, ...(handoff && target && target.kind !== m.held.kind ? { handoff } : {}) };
  };
  /**
   * 続きの前に、計画を今の定義と行に合わせる: 移し先と既定を引き直し、止まっている間に利用者が改名した・作った行も、消す定義を使っているなら移し、その間に動き出した行は保留にする。
   * まだ移していない行が在れば最初の段（書く所）からやり直す（どの段も、済んだ行には何もしない）。
   */
  function refresh(e: JournalEntry): void {
    const { plan } = e;
    const { rows } = readAgents();
    const now = aimNow(e.op === "remove" ? e.agentId : null);
    plan.target = now.target;
    plan.defaultAfter = now.after;
    if (rows.some((r) => r.id === e.agentId)) plan.defaultBefore = now.before;
    plan.moves = plan.moves.map((m) => aim(m, now.target));
    // 割り当て直す先の定義がもう無い: 未割当のまま残す（次に定義を足した時に割り当て直す）
    if (e.op === "assign" && !now.target) { plan.moves = plan.moves.filter((m) => m.to); return; }
    const at = plan.moves[0]?.at ?? e.startedAt;
    const from = { agentId: e.agentId, kind: plan.removed?.kind ?? "claude" };
    const found = e.op === "assign"
      ? assignMoves(plan.target!, at)
      : allRows().filter((r) => rows.some((x) => x.id === e.agentId) && toMove(r, rows, e.agentId)).map((r): Move => ({ name: r.name, held: heldOf(r), from, to: plan.target, at }));
    for (const m of found) {
      if (plan.deferred.includes(m.name)) continue;
      if (e.op === "remove" && isRunning(m.name)) {
        const was = plan.moves.find((x) => x.name === m.name)?.model;
        if (was !== undefined) plan.deferredModels = { ...plan.deferredModels, [m.name]: was };
        plan.deferred.push(m.name);
        plan.moves = plan.moves.filter((x) => x.name !== m.name);
        continue;
      }
      // まだ移していない行が在る: 計画に在った名前でも、書く所からやり直す（同じ名前で作り直した行を、移さないまま移し元から消さない）
      if (!plan.moves.some((x) => x.name === m.name && sameHeld(x.held, m.held))) plan.moves = [...plan.moves.filter((x) => x.name !== m.name), m];
      e.state = "planned";
    }
  }

  // ---- 各段（どれも何度実行しても同じ結果） ----
  /** 2: 移し先の file に、今の行を移した形で書く（計画の時の定義のままの行だけ。移し終えた行・利用者が替えた行・消した行には何もしない）。 */
  function writeDest(moves: Move[]): void {
    for (const file of [MAIN, OTHERS]) {
      const mine = moves.filter((m) => destOf(m) === file);
      if (!mine.length) continue;
      const rows = [...readRows(file)];
      const written: Move[] = [];
      for (const m of mine) {
        const src = sourceOf(m) === file ? rows : readRows(sourceOf(m));
        const i = src.findIndex((r) => r.name === m.name && sameHeld(heldOf(r), m.held));
        const next = i < 0 ? null : moveRow(src[i]!, m);
        if (!next) continue;
        if (src === rows) rows[i] = next;
        // 移し先に、もう移した行が在る（書いた後・移し元から消す前に止まった）。同じ名前でも別の session（createdAt が違う）なら、上書きせず並べる
        else if (rows.some((r) => r.name === next.name && r.createdAt === next.createdAt)) continue;
        else rows.push(next);
        written.push(m);
      }
      if (written.length) put(file, rows, written);
    }
  }
  /** 3: 移し元の file から、移した行を消す（移し先に同じ session の行が在る時だけ。利用者が別の定義に替えた行・まだ移していない行は残す）。 */
  function removeSource(moves: Move[]): void {
    for (const file of [MAIN, OTHERS]) {
      const gone = moves.filter((m) => sourceOf(m) === file && destOf(m) !== file);
      if (!gone.length) continue;
      const rows = readRows(file);
      const there = readRows(file === MAIN ? OTHERS : MAIN);
      const rest = rows.filter((r) => !(gone.some((m) => m.name === r.name && sameHeld(heldOf(r), m.held)) && there.some((x) => x.name === r.name && x.createdAt === r.createdAt)));
      if (rest.length !== rows.length) put(file, rest);
    }
  }
  /** 4: agents.json から定義を消し、既定を付け替える（既定は今の file から引く。計画の時の物で巻き戻さない）。 */
  function removeDefinition(e: JournalEntry): void {
    const { raw, rows } = readAgents();
    const id = e.agentId;
    if (!rows.some((r) => r.id === id)) return;
    const next = { ...raw, agents: (raw.agents as NamedAgentRecord[]).filter((r) => r.id !== id), defaultAgentId: aimNow(id).after };
    // 外した claude・codex の id は別の file に残す（今の remove と同じ）
    if ((id === "claude" || id === "codex") && !readRemovedDefaults(dir).includes(id)) put(REMOVED_DEFAULTS_FILE, { removed: [...readRemovedDefaults(dir), id] });
    put("agents.json", next);
  }

  /** 5: 資格情報の掃除（全部の条件を満たす時だけ）。 */
  async function releaseCredentials(def: DefinitionSnapshot): Promise<CredentialResult> {
    const keep = (reason: string): CredentialResult => { log(`資格情報を消さずに残す（${def.id}）: ${reason}`); return { released: false, reason }; };
    if (def.home === "terminal") return keep("端末と同じログイン（terminal）の置き場");
    if (!AGENT_ID_RE.test(def.id)) return keep("agent の id の形が不正");
    const home = homeDirOf(def.id);
    let st;
    try { st = lstatSync(home); } catch { return { released: false, reason: "置き場が無い" }; }
    if (st.isSymbolicLink()) return keep("置き場が symlink");
    if (!st.isDirectory()) return keep("置き場が dir でない");
    let realHome: string, realRoot: string;
    try { realHome = realpathSync(home); realRoot = realpathSync(join(dir, "agent-homes")); } catch { return keep("置き場の実体を確かめられない"); }
    if (realHome !== join(realRoot, def.id)) return keep("利用者が指定した外部の path");
    if (!existsSync(join(home, OWN_LOGIN_MARK))) return keep("Center が作った置き場の印が無い");
    for (const t of deps.terminalHomes ?? []) {
      try { const rt = realpathSync(t); if (rt === realHome || rt.startsWith(realHome + sep) || realHome.startsWith(rt + sep)) return keep("端末側の置き場と重なる"); } catch { /* 無い */ }
    }
    const { rows } = readAgents();
    for (const o of rows) {
      if (o.id === def.id) return keep("定義がまだ在る");
      try { if (realpathSync(homeDirOf(o.id)) === realHome) return keep(`ほかの定義（${o.id}）と共用`); } catch { /* 無い */ }
    }
    for (const r of allRows()) {
      if (typeof r.agentId === "string" && r.agentId === def.id && (r.unassignedBy as UnassignedBy | undefined)?.agentId !== def.id) return keep(`session が使っている（${r.name}）`);
      if (r.agentId === def.id && isRunning(r.name)) return keep(`動いている（${r.name}）`);
    }
    if (deps.beforeRemoveHome && def.method !== "token") await deps.beforeRemoveHome(def, home).catch(() => undefined);
    fault("rm:home");
    await rm(home, { recursive: true, force: true });
    return { released: true };
  }

  /** 1 件の entry を、状態の次の段から終わりまで進める。deferred が残る remove は agent_removed で待つ。 */
  async function drive(j: Journal, e: JournalEntry): Promise<CredentialResult | "deferred" | null> {
    const save = (): void => saveJournal(j);
    if (e.state !== "agent_removed") {
      // 引き直した計画は、行を書く前に journal へ残す（書いた後に落ちても、移し先の file が分かる）
      const was = JSON.stringify(e);
      refresh(e);
      if (JSON.stringify(e) !== was) save();
    }
    if (e.state === "planned") { writeDest(e.plan.moves); e.state = "sessions_written"; save(); }
    if (e.state === "sessions_written") { removeSource(e.plan.moves); e.state = "source_removed"; save(); }
    if (e.op === "assign") { delete j.entries[e.agentId]; save(); return null; }
    if (e.state === "source_removed") { removeDefinition(e); removedHere.set(e.agentId, estimateOf(e)); e.state = "agent_removed"; save(); }
    return finishRemoval(j, e);
  }
  /** 消した定義を今も指している行か（保留の行。改名した物も agentId で拾う。利用者が別の定義に替えた・消した物は入らない）。 */
  const stillHolds = (r: SessionRow, e: JournalEntry): boolean => {
    const h = heldOf(r);
    return h.unassignedBy !== e.agentId && (h.agentId ? h.agentId === e.agentId : e.plan.deferred.includes(r.name));
  };
  /** deferredMoves の続き → deferred が空なら資格情報 → journal の entry を消す。 */
  async function finishRemoval(j: Journal, e: JournalEntry): Promise<CredentialResult | "deferred"> {
    const { target } = aimNow(null);
    for (const old of Object.values(e.plan.deferredMoves)) {
      const m = aim(old, target);
      if (m !== old) { e.plan.deferredMoves[m.name] = m; saveJournal(j); }
      writeDest([m]);
      removeSource([m]);
      delete e.plan.deferredMoves[m.name];
      e.plan.deferred = e.plan.deferred.filter((n) => n !== m.name);
      saveJournal(j);
    }
    const left = allRows().filter((r) => stillHolds(r, e)).map((r) => r.name);
    if (left.join("\n") !== e.plan.deferred.join("\n")) { e.plan.deferred = left; if (left.length) saveJournal(j); }
    if (e.plan.deferred.length > 0) return "deferred";
    const res = await releaseCredentials(e.plan.removed!);
    delete j.entries[e.agentId];
    saveJournal(j);
    return res;
  }

  /** 止まっている journal の続きを終える（直列の中から呼ぶ）。失敗したら理由つきで投げる。続きの要らない保留（実行中の session 待ち）はそのまま残る。 */
  async function settleIn(): Promise<void> {
    const j = loadJournal();
    for (const e of Object.values(j.entries).sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
      try { await drive(j, e); } catch (err) {
        if (err instanceof HandoverBlockedError) throw err;
        throw new Error(`前の削除の続きを終えられない（${e.agentId}）: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  /** 見積り（何も書かない）。 */
  async function estimate(agentId: string): Promise<Estimate> {
    return guard(async () => {
      loadJournal();
      return (await buildPlan(agentId, false)).est;
    });
  }

  /** 途中で止まっている（保留を待っている物も）か、この center が既に外した定義か。もう一度の削除は、続きを終えて成功を返す。 */
  const removing = (agentId: string): boolean => {
    if (removedHere.has(agentId)) return true;
    return loadJournal().entries[agentId]?.op === "remove";
  };
  /** 計画から作る見積り（定義がもう agents.json に無い時）。移した行は実際の移し先、保留の行はこれから移す先（今の既定）。 */
  const estimateOf = (e: JournalEntry): Estimate => {
    const { plan } = e;
    const kind = plan.removed?.kind ?? "claude";
    const now = plan.deferred.length > 0 ? aimNow(e.agentId) : { after: plan.defaultAfter, target: plan.target };
    const row = (name: string, to: TargetDef | null, deferred: boolean): MoveEstimate => ({ name, running: deferred, sleeping: false, fromAgentId: e.agentId, fromKind: kind, toAgentId: to?.agentId ?? null, toKind: to?.kind ?? null, toModelId: to?.defaultModelId ?? null, kindChange: !!to && to.kind !== kind, deferred });
    const moves = [...plan.moves.map((m) => row(m.name, m.to, false)), ...plan.deferred.map((n) => row(n, now.target, true))];
    return { agentId: e.agentId, moves, movingCount: plan.moves.length, deferredCount: plan.deferred.length, willBeUnassigned: moves.some((m) => m.toAgentId === null), newDefaultId: now.after, newDefaultModelId: now.target?.defaultModelId ?? null, defaultChanges: now.after !== plan.defaultBefore };
  };
  /**
   * 削除を実行する。expected を渡すと、見積りとの違いを differences に返す（実行の時の状態で行う）。途中で止まっていた・もう済んでいる削除は、続きを終えて成功を返す。
   * 止まっていた削除の続きの移し先（既定・モデル・未割当か）が expected と違う時は、何もせずに新しい見積りを返す（removed: false）。
   */
  async function remove(agentId: string, expected?: Estimate): Promise<RemoveResult> {
    return guard(async () => {
      const stuck = loadJournal().entries[agentId];
      if (stuck || removedHere.has(agentId)) {
        const listed = readAgents().rows.some((r) => r.id === agentId);
        // 定義がまだ一覧に在るなら、画面が見せた物と同じ数え方（今の行）の見積りを返す
        const est = listed ? (await buildPlan(agentId, false)).est : stuck ? estimateOf(stuck) : removedHere.get(agentId)!;
        if (expected && listed && aimChanged(expected, est)) return { removed: false, estimate: est, differences: diffEstimate(expected, est), deferred: [], credentials: { released: false, reason: "見せた見積りと移し先が違うので、実行していない" } };
        await settleIn();
        const left = loadJournal().entries[agentId]?.plan.deferred ?? [];
        if (!readAgents().rows.some((r) => r.id === agentId)) return { removed: true, already: true, estimate: est, differences: [], deferred: [...left], credentials: left.length ? "deferred" : { released: !existsSync(homeDirOf(agentId)) } };
      }
      await settleIn();
      const j = loadJournal();
      const { plan, est } = await buildPlan(agentId, true);
      const e: JournalEntry = { op: "remove", agentId, state: "planned", startedAt: now().toISOString(), plan };
      j.entries[agentId] = e;
      saveJournal(j);
      const differences = expected ? diffEstimate(expected, est) : [];
      const credentials = (await drive(j, e)) as CredentialResult | "deferred";
      return { removed: true, estimate: est, differences, deferred: [...e.plan.deferred], credentials };
    });
  }

  /** 起動時の続き。journal の各 entry を次の段から進める。壊れている・知らない版なら、理由を log に残して止まる（消さない）。一時的な読み込みの失敗は、短い間をおいてやり直す。 */
  async function resume(): Promise<{ resumed: string[]; blocked: string | null }> {
    const waits = [...(deps.readWaits ?? READ_RETRY_WAITS)];
    for (;;) {
      const { transient, ...r } = await resumeOnce();
      const wait = transient ? waits.shift() : undefined;
      if (wait === undefined) return r;
      await new Promise((ok) => setTimeout(ok, wait));
    }
  }
  async function resumeOnce(): Promise<{ resumed: string[]; blocked: string | null; transient?: boolean }> {
    return serial(async () => {
      let j: Journal;
      try { j = loadJournal(); } catch (e) {
        if (!(e instanceof HandoverBlockedError)) throw e;
        log(`削除の journal を読めないので進めない（消さずに残す）: ${e.message}`);
        return { resumed: [], blocked: e.message, transient: e.transient };
      }
      const resumed: string[] = [];
      for (const e of Object.values(j.entries).sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
        await drive(j, e);
        resumed.push(e.agentId);
      }
      // 起動時は turn が動いていない: 保留（deferred）を今の既定へ移す（旧い定義で session を起こさない）
      for (const e of Object.values(loadJournal().entries)) {
        if (e.op !== "remove" || e.state !== "agent_removed") continue;
        for (const n of [...e.plan.deferred]) {
          try { await applyDeferredIn(n); } catch (err) { if (err instanceof HandoverBlockedError) throw err; log(`保留の移しに失敗（次の送信で再試行）: ${n} ${err instanceof Error ? err.message : String(err)}`); }
        }
      }
      return { resumed, blocked: null };
    }).catch((e) => {
      if (e instanceof HandoverBlockedError) return { resumed: [], blocked: e.message, transient: e.transient };
      throw e;
    });
  }

  /**
   * 実行中だった session を、turn が終わった後・次の送信の前に移す（呼ぶのは次の回）。移す先は「その時の既定」。
   * 旧い定義の情報は journal に在るので、実行中の間も失わない。移し終えて deferred が空になれば資格情報の掃除をする。
   */
  async function applyDeferred(sessionName: string): Promise<{ applied: boolean; reason?: string }> {
    return guard(() => applyDeferredIn(sessionName));
  }
  async function applyDeferredIn(sessionName: string): Promise<{ applied: boolean; reason?: string }> {
    {
      const j = loadJournal();
      const waiting = Object.values(j.entries).filter((x) => x.op === "remove" && x.state === "agent_removed");
      const row = waiting.length ? allRows().find((r) => r.name === sessionName) : undefined;
      const e = Object.values(j.entries).find((x) => x.op === "remove" && x.plan.deferred.includes(sessionName)) ?? waiting.find((x) => row && stillHolds(row, x));
      if (!e) return { applied: false, reason: "移しの保留は無い" };
      if (e.state !== "agent_removed") return { applied: false, reason: "削除の途中（resume が先）" };
      if (!row || !stillHolds(row, e)) {
        // 消した・利用者が別の定義に替えた: 保留から外す（残りが無ければ、資格情報の掃除まで進める）
        await finishRemoval(j, e);
        return { applied: false, reason: row ? "移しの保留は無い" : "session が無い" };
      }
      if (isRunning(sessionName)) return { applied: false, reason: "まだ動いている" };
      if (!e.plan.deferredMoves[sessionName]) {
        const { target } = aimNow(null);
        const model = e.plan.deferredModels?.[sessionName];
        e.plan.deferredMoves[sessionName] = { name: sessionName, held: heldOf(row), from: { agentId: e.agentId, kind: e.plan.removed!.kind }, to: target, at: now().toISOString(), ...(model !== undefined ? { model } : {}) };
        saveJournal(j);
      }
      await finishRemoval(j, e);
      return { applied: true };
    }
  }

  /** 最初の定義の追加の時（行が 1 件だけの時）、unassignedBy の在る session だけを新しい定義へ移す（journal を通す）。 */
  async function assignUnassigned(newAgentId: string): Promise<{ moved: string[] }> {
    return guard(async () => {
      await settleIn();
      const j = loadJournal();
      const { rows } = readAgents();
      if (rows.length !== 1 || rows[0]!.id !== newAgentId) return { moved: [] };
      const target = targetOf(rows[0])!;
      const at = now().toISOString();
      const moves = assignMoves(target, at);
      if (!moves.length) return { moved: [] };
      const e: JournalEntry = { op: "assign", agentId: `assign:${newAgentId}`, state: "planned", startedAt: at, plan: { defaultBefore: null, defaultAfter: newAgentId, target, moves, deferred: [], deferredMoves: {}, dividerFor: moves.map((m) => m.name) } };
      j.entries[`assign:${newAgentId}`] = e;
      saveJournal(j);
      await drive(j, e);
      return { moved: moves.map((m) => m.name) };
    });
  }

  /** 止まっている journal の続きを、直列の中で終える（起動の入口から）。 */
  const settle = (): Promise<void> => guard(settleIn);
  return {
    estimate, remove, removing, resume, applyDeferred, assignUnassigned, settle, readJournal: loadJournal,
    /** 移しを file に書いた直後に、書いた移しを同期で渡す先を決める（sessions が手元の行に当てる）。 */
    onWritten: (fn: (moves: readonly Move[]) => void): void => { onWritten = fn; },
  };
}
export type AgentDeleteHandover = ReturnType<typeof createAgentDeleteHandover>;

/** 移し先の要点（既定・モデル・未割当になるか）が違うか。違えば、見せた見積りのままでは実行しない。 */
export const aimChanged = (a: Pick<Estimate, "newDefaultId" | "newDefaultModelId" | "willBeUnassigned">, b: Pick<Estimate, "newDefaultId" | "newDefaultModelId" | "willBeUnassigned">): boolean =>
  a.newDefaultId !== b.newDefaultId || a.newDefaultModelId !== b.newDefaultModelId || a.willBeUnassigned !== b.willBeUnassigned;

function diffEstimate(a: Estimate, b: Estimate): string[] {
  const out: string[] = [];
  const names = (e: Estimate) => e.moves.map((m) => m.name).sort().join(",");
  if (names(a) !== names(b)) out.push(`対象の session が変わった: [${names(a)}] → [${names(b)}]`);
  if (a.deferredCount !== b.deferredCount) out.push(`実行中の数が変わった: ${a.deferredCount} → ${b.deferredCount}`);
  if (a.newDefaultId !== b.newDefaultId) out.push(`移し先の既定が変わった: ${a.newDefaultId} → ${b.newDefaultId}`);
  if (a.newDefaultModelId !== b.newDefaultModelId) out.push(`移し先のモデルが変わった: ${a.newDefaultModelId} → ${b.newDefaultModelId}`);
  if (a.willBeUnassigned !== b.willBeUnassigned) out.push(`未割当になるかが変わった: ${a.willBeUnassigned} → ${b.willBeUnassigned}`);
  return out;
}
