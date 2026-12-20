// エージェント定義の削除の引き継ぎ（#11 前半。docs/design の agent の center 側の設計書 5 章）。
// 定義（agents.json）の削除と、その定義を使う session の記録の更新を、journal を通る「回復できる 1 つの手順」にする。
// 保存の手順だけ（会話の supervisor・GraphQL・画面へのつなぎは次の回）。sessions.ts・remote-control.ts・conversation/ は読むだけ。
import { existsSync, lstatSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, sep } from "node:path";
import { atomicWriteSync } from "./atomic-file.js";
import { isClaudeKind } from "./agents/registry.js";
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

export interface Move { name: string; before: SessionRow; after: SessionRow }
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
    /** deferred を移し始めた物（書き終えるまでの印。落ちても続きで完了する）。 */
    deferredMoves: Record<string, Move>;
    /** 移した session に「migrated」の区切りを 1 回入れる要の一覧（会話 log へ書くのは次の回）。 */
    dividerFor: string[];
  };
}
export interface Journal { version: 1; entries: Record<string, JournalEntry> }

export class HandoverBlockedError extends Error {
  readonly code = "journal_blocked" as const;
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
  removed: boolean;
  estimate: Estimate;
  /** 見積りと実行の時の違い（見積りを渡した時だけ。空 = 同じ）。 */
  differences: string[];
  deferred: string[];
  credentials: CredentialResult | "deferred";
}

export interface HandoverDeps {
  /** center の設定 dir（agents.json・sessions.json・agent-sessions.json・agent-homes/・journal）。 */
  dir: string;
  now?: () => Date;
  log?: (m: string) => void;
  /** その session が今動いている（turn の途中・process が在る）か。眠っている・止まっている物は false。 */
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
}

const MAIN = "sessions.json";
const OTHERS = "agent-sessions.json";
const fileFor = (row: SessionRow): string => (isClaudeKind(row.agent as never) ? MAIN : OTHERS);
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
  delete after.turnCut;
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

/**
 * 2 つの file の記録を 1 つに畳む（読む側。journal に移しの途中の名前が在れば、移し先の file の行を優先して 1 件にする）。
 * journal が無い・知らない名前の重なりは、そのまま両方返す（勝手に消さない）。
 */
export function collapseSessionRows(main: SessionRow[], others: SessionRow[], journal: Journal | null): { main: SessionRow[]; others: SessionRow[] } {
  if (!journal) return { main, others };
  const dest = new Map<string, string>();
  for (const e of Object.values(journal.entries)) {
    for (const m of e.plan.moves) dest.set(m.name, fileFor(m.after));
    for (const m of Object.values(e.plan.deferredMoves)) dest.set(m.name, fileFor(m.after));
  }
  const inOthers = new Set(others.map((r) => r.name));
  const inMain = new Set(main.map((r) => r.name));
  return {
    main: main.filter((r) => !(inOthers.has(r.name) && dest.get(r.name) === OTHERS)),
    others: others.filter((r) => !(inMain.has(r.name) && dest.get(r.name) === MAIN)),
  };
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

  // ---- file ----
  const put = (name: string, value: unknown): void => {
    fault(`write:${name}`);
    atomicWriteSync(join(dir, name), JSON.stringify(value, null, 2) + "\n");
    fault(`wrote:${name}`);
  };
  const readJson = (name: string): { exists: boolean; value: unknown } => {
    let raw: string;
    try { raw = readFileSync(join(dir, name), "utf8"); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { exists: false, value: undefined };
      throw new HandoverBlockedError(`${name} を読めない: ${(e as Error).message}`);
    }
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
      const ok = e && (e.op === "remove" || e.op === "assign") && e.agentId === k && STATES.includes(e.state) && e.plan && Array.isArray(e.plan.moves) && Array.isArray(e.plan.deferred) && e.plan.deferredMoves && typeof e.plan.deferredMoves === "object";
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

  async function buildPlan(agentId: string, withHandoff: boolean): Promise<{ plan: JournalEntry["plan"]; est: Estimate }> {
    const { raw, rows } = readAgents();
    const removed = rows.find((r) => r.id === agentId);
    if (!removed) throw new Error(AGENT_GONE);
    const eff = resolveDefaultId(rows, raw.defaultAgentId);
    const defaultAfter = defaultAfterRemoval(rows, agentId, eff);
    const rest = rows.filter((r) => r.id !== agentId);
    const target = targetOf(rest.find((r) => r.id === defaultAfter));
    const at = now().toISOString();
    const moves: Move[] = [];
    const deferred: string[] = [];
    const estMoves: MoveEstimate[] = [];
    for (const row of allRows()) {
      if (!usesRemoved(row, rows, rest, agentId) || (row.unassignedBy as UnassignedBy | undefined)?.agentId === agentId) continue;
      const running = row.sleeping !== true && isRunning(row.name);
      const fromKind = removed.kind;
      const kindChange = target ? target.kind !== fromKind : false;
      estMoves.push({ name: row.name, running, sleeping: row.sleeping === true, fromAgentId: agentId, fromKind, toAgentId: target?.agentId ?? null, toKind: target?.kind ?? null, toModelId: target?.defaultModelId ?? null, kindChange, deferred: running });
      if (running) { deferred.push(row.name); continue; }
      let before = row;
      if (withHandoff && target && kindChange && !row.sleepHandoff && deps.makeHandoff) {
        try {
          const h = await deps.makeHandoff(row.name, row);
          if (h) before = { ...row, sleepHandoff: h, sleeping: true };
        } catch (e) { log(`引継ぎを作れないので無しで移す: ${row.name} ${(e as Error).message}`); }
      }
      moves.push({ name: row.name, before: row, after: migrateRow(before, { agentId, kind: fromKind }, target, at) });
    }
    const est: Estimate = {
      agentId, moves: estMoves, movingCount: moves.length, deferredCount: deferred.length,
      willBeUnassigned: !target && estMoves.length > 0, newDefaultId: defaultAfter, newDefaultModelId: target?.defaultModelId ?? null, defaultChanges: defaultAfter !== eff,
    };
    return { plan: { removed: snapshot(removed), defaultBefore: eff, defaultAfter, target, moves, deferred, deferredMoves: {}, dividerFor: moves.filter((m) => !!target && m.before.conversationId !== undefined).map((m) => m.name) }, est };
  }

  // ---- 各段（どれも何度実行しても同じ結果） ----
  const upsert = (rows: SessionRow[], row: SessionRow): SessionRow[] => {
    const i = rows.findIndex((r) => r.name === row.name);
    if (i < 0) return [...rows, row];
    const out = [...rows];
    out[i] = row;
    return out;
  };
  /** 2: 移し先の file に新しい形を書く（同じ名前の行は置き換える）。 */
  function writeDest(moves: Move[]): void {
    for (const file of [MAIN, OTHERS]) {
      const mine = moves.filter((m) => fileFor(m.after) === file);
      if (!mine.length) continue;
      let rows = readRows(file);
      let changed = false;
      for (const m of mine) {
        const cur = rows.find((r) => r.name === m.name);
        if (cur && JSON.stringify(cur) === JSON.stringify(m.after)) continue;
        rows = upsert(rows, m.after);
        changed = true;
      }
      if (changed) put(file, rows);
    }
  }
  /** 3: 移し元の file から行を消す（移し先と同じ file の物は残す）。 */
  function removeSource(moves: Move[]): void {
    for (const file of [MAIN, OTHERS]) {
      const gone = new Set(moves.filter((m) => fileFor(m.before) === file && fileFor(m.after) !== file).map((m) => m.name));
      if (!gone.size) continue;
      const rows = readRows(file);
      if (!rows.some((r) => gone.has(r.name))) continue;
      put(file, rows.filter((r) => !gone.has(r.name)));
    }
  }
  /** 4: agents.json から定義を消し、既定を付け替える。 */
  function removeDefinition(e: JournalEntry): void {
    const { raw, rows } = readAgents();
    const id = e.agentId;
    if (!rows.some((r) => r.id === id)) return;
    const next = { ...raw, agents: (raw.agents as NamedAgentRecord[]).filter((r) => r.id !== id), defaultAgentId: e.plan.defaultAfter };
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
    if (e.state === "planned") { writeDest(e.plan.moves); e.state = "sessions_written"; save(); }
    if (e.state === "sessions_written") { removeSource(e.plan.moves); e.state = "source_removed"; save(); }
    if (e.op === "assign") { delete j.entries[e.agentId]; save(); return null; }
    if (e.state === "source_removed") { removeDefinition(e); e.state = "agent_removed"; save(); }
    return finishRemoval(j, e);
  }
  /** deferredMoves の続き → deferred が空なら資格情報 → journal の entry を消す。 */
  async function finishRemoval(j: Journal, e: JournalEntry): Promise<CredentialResult | "deferred"> {
    for (const m of Object.values(e.plan.deferredMoves)) {
      writeDest([m]);
      removeSource([m]);
      delete e.plan.deferredMoves[m.name];
      e.plan.deferred = e.plan.deferred.filter((n) => n !== m.name);
      saveJournal(j);
    }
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

  /** 削除を実行する。expected を渡すと、見積りとの違いを differences に返す（実行の時の状態で行う）。 */
  async function remove(agentId: string, expected?: Estimate): Promise<RemoveResult> {
    return guard(async () => {
      await settleIn();
      const j = loadJournal();
      if (j.entries[agentId]) throw new Error(`この削除は途中（journal に在る）。resume で続ける: ${agentId}`);
      const { plan, est } = await buildPlan(agentId, true);
      const e: JournalEntry = { op: "remove", agentId, state: "planned", startedAt: now().toISOString(), plan };
      j.entries[agentId] = e;
      saveJournal(j);
      const differences = expected ? diffEstimate(expected, est) : [];
      const credentials = (await drive(j, e)) as CredentialResult | "deferred";
      return { removed: true, estimate: est, differences, deferred: [...e.plan.deferred], credentials };
    });
  }

  /** 起動時の続き。journal の各 entry を次の段から進める。壊れている・知らない版なら、理由を log に残して止まる（消さない）。 */
  async function resume(): Promise<{ resumed: string[]; blocked: string | null }> {
    return serial(async () => {
      let j: Journal;
      try { j = loadJournal(); } catch (e) {
        if (!(e instanceof HandoverBlockedError)) throw e;
        log(`削除の journal を読めないので進めない（消さずに残す）: ${e.message}`);
        return { resumed: [], blocked: e.message };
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
      if (e instanceof HandoverBlockedError) return { resumed: [], blocked: e.message };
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
      const e = Object.values(j.entries).find((x) => x.op === "remove" && x.plan.deferred.includes(sessionName));
      if (!e) return { applied: false, reason: "移しの保留は無い" };
      if (e.state !== "agent_removed") return { applied: false, reason: "削除の途中（resume が先）" };
      if (isRunning(sessionName)) return { applied: false, reason: "まだ動いている" };
      if (!e.plan.deferredMoves[sessionName]) {
        const { raw, rows } = readAgents();
        const eff = resolveDefaultId(rows, raw.defaultAgentId);
        const target = targetOf(rows.find((r) => r.id === eff));
        const row = allRows().find((r) => r.name === sessionName);
        if (!row) { e.plan.deferred = e.plan.deferred.filter((n) => n !== sessionName); saveJournal(j); return { applied: false, reason: "session が無い" }; }
        e.plan.deferredMoves[sessionName] = { name: sessionName, before: row, after: migrateRow(row, { agentId: e.agentId, kind: e.plan.removed!.kind }, target, now().toISOString()) };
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
      const moves: Move[] = allRows().filter((r) => (r.unassignedBy as UnassignedBy | undefined)?.agentId).map((r) => {
        const by = r.unassignedBy as UnassignedBy;
        return { name: r.name, before: r, after: migrateRow(r, { agentId: by.agentId, kind: kindOfRow(r) }, target, at) };
      });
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
  return { estimate, remove, resume, applyDeferred, assignUnassigned, settle, readJournal: loadJournal };
}
export type AgentDeleteHandover = ReturnType<typeof createAgentDeleteHandover>;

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
