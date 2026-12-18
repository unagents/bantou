/**
 * agent の login の状態の導出と通知（docs/design/named-agents.md A.5・A.2）。
 * P0 では型と空の部品だけ。状態の導出・確認・失敗の印の実体は C2 が入れる（ここでは UNAVAILABLE を返し、通知の配り先だけ働く）。
 * 値（token・credential）はここに来ない。
 */

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProbeResult } from "./agent-login.js";

export type AgentAuthStatus = "SIGNED_IN" | "NEEDS_LOGIN" | "CHECKING" | "UNAVAILABLE" | "IN_PROGRESS";
export type AgentLoginHome = "terminal" | "own";
export type AgentLoginMethod = "browser" | "token";

/** claude: auth status --json の loggedIn・loginExpiresAt。 */
export type AgentCheck = { loggedIn: boolean; expiresAt: number | null; at: number };

export interface AgentAuthView {
  status: AgentAuthStatus;
  /** NEEDS_LOGIN・UNAVAILABLE の理由の文。秘密を含まない。 */
  reason: string | null;
  expiresAt: number | null;
  checkedAt: number | null;
  /** 置き場の settings.json の env に貼り付けの token が在る（確かめの時に見た結果。一覧を読むたびに file は読まない）。 */
  pastedToken?: boolean;
}

export interface AgentAuthState {
  statusOf(agentId: string): AgentAuthView;
  /** 覚えが無い・60 秒より古い行の確認を裏で始める（待たない。同時 3 行まで）。 */
  checkAll(why: "list" | "startup" | "login"): void;
  /** 1 行の確認。visible = true は「確認し直す」（CHECKING を見せる）。false は前の結果を返したまま裏で確かめる。 */
  check(agentId: string, visible: boolean): Promise<void>;
  /** 会話の認証失敗。agent-auth.json に書く。at = その失敗の event の時刻（既定 now）。 */
  markAuthFailed(agentId: string, at?: number): void;
  /** quiet = 通知は流さない（呼ぶ側が notify を 1 回流す時）。 */
  clearAuthFailed(agentId: string, why: "login" | "turn-ok", quiet?: boolean): void;
  /** agent を外した時: 覚え・印を消す。 */
  forget(agentId: string): void;
  /** path を変えた時など: 覚えを捨てて取り直す（前の結果は返したまま）。 */
  invalidate(agentId: string): void;
  /** 会話の event を見る（hub から。live の物だけを使う）。 */
  observe(session: string, e: { kind: string; at: number; code?: string; result?: string }): void;
  /** 1 つの agent の状態が変わった時（確認の結果・login の進み・失敗の印・追加・変更・削除）。解除関数を返す。 */
  onChange(fn: (id: string) => void): () => void;
  /** 変わった事を配る（resolver が呼ぶ。中身が同じでも流す）。 */
  notify(agentId: string): void;
}

/** agents.json version 2 の行（A.2）。home が無い行（v1 から来た名前つきの行）は "own"。 */
export interface AgentRecordV2 {
  id: string;
  name: string;
  kind: "claude" | "codex";
  path?: string;
  createdAt: string;
  home?: AgentLoginHome;
  /** 不明は null。値そのものは書かない。 */
  method?: AgentLoginMethod | null;
}
export interface AgentsFileV2 {
  version: 2;
  agents: AgentRecordV2[];
}

/** agent-auth.json（0600）。reason は固定の語だけ（会話の本文・error の文を書かない）。 */
export interface AgentAuthFile {
  version: 1;
  failed: Record<string, { at: string; reason: "authentication_failed"; /** 印を付けた時の loginExpiresAt（端末でログインし直した証拠の比べ先）。無い = 貼り付け・codex */ exp?: number }>;
}

export interface AgentAuthDeps {
  /** agent-auth.json を置く dir（center の設定 dir）。無ければ file に書かない。 */
  dir?: string;
  listIds?: () => Promise<string[]>;
  probe?: (agentId: string) => Promise<ProbeResult>;
  loginActive?: (agentId: string) => boolean;
  /** 置き場に貼り付けの token が在るか（確かめの時に 1 回見る）。 */
  pastedToken?: (agentId: string) => boolean;
  /** login の試みが終わった時の購読（成功なら印を消す）。 */
  onLoginEnd?: (fn: (agentId: string, ok: boolean) => void) => void;
  /** 会話の session（一時チャットの鍵も）の agentId。 */
  agentIdOf?: (session: string) => string | undefined;
  now?: () => number;
  /** この center が起きた時刻。これより前の event（会話の記録の読み直し）では印を付けない。 */
  bootAt?: number;
  cacheMs?: number;
  concurrency?: number;
  log?: (m: string) => void;
}

const FAILED_REASON = "会話で認証に失敗した";
const dayText = (ms: number): string => { const d = new Date(ms); return `${d.getMonth() + 1}月${d.getDate()}日`; };

export function createAgentAuthState(deps: AgentAuthDeps = {}): AgentAuthState {
  const now = deps.now ?? Date.now;
  const bootAt = deps.bootAt ?? now();
  const cacheMs = deps.cacheMs ?? 60_000;
  const limit = deps.concurrency ?? 3;
  const listeners = new Set<(id: string) => void>();
  const results = new Map<string, { r: ProbeResult; at: number }>();
  const inflight = new Map<string, Promise<void>>();
  const pasted = new Map<string, boolean>();
  const queued = new Set<string>();
  const forced = new Set<string>();
  const lastSig = new Map<string, string>();
  const floor = new Map<string, number>();
  const dividerAt = new Map<string, number>();
  const inTurnFail = new Set<string>();
  const unresolved = new Map<string, number>();
  let failed: AgentAuthFile["failed"] = {};
  const file = deps.dir ? join(deps.dir, "agent-auth.json") : null;
  if (file) {
    try {
      const j = JSON.parse(readFileSync(file, "utf8")) as Partial<AgentAuthFile>;
      if (j && typeof j.failed === "object" && j.failed) {
        for (const [id, v] of Object.entries(j.failed)) if (v && typeof v.at === "string" && Number.isFinite(Date.parse(v.at))) failed[id] = { at: v.at, reason: "authentication_failed", ...(typeof v.exp === "number" && Number.isFinite(v.exp) ? { exp: v.exp } : {}) };
      }
    } catch { /* 無い・壊れている = 印なし */ }
  }
  function save(): void {
    if (!file) return;
    try {
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, failed } satisfies AgentAuthFile, null, 2), { mode: 0o600 });
      renameSync(tmp, file);
    } catch (e) { deps.log?.(`agent-auth.json を書けない: ${e instanceof Error ? e.message : String(e)}`); }
  }

  function statusOf(id: string): AgentAuthView {
    const v = statusOfBase(id);
    return pasted.get(id) ? { ...v, pastedToken: true } : v;
  }
  function statusOfBase(id: string): AgentAuthView {
    if (deps.loginActive?.(id)) return { status: "IN_PROGRESS", reason: null, expiresAt: null, checkedAt: null };
    const c = results.get(id);
    const expiresAt = c?.r.state === "in" ? c.r.expiresAt : null;
    if (failed[id]) return { status: "NEEDS_LOGIN", reason: FAILED_REASON, expiresAt, checkedAt: c?.at ?? null };
    if (!c || forced.has(id)) return { status: "CHECKING", reason: null, expiresAt: null, checkedAt: null };
    if (c.r.state === "unavailable") return { status: "UNAVAILABLE", reason: c.r.reason, expiresAt: null, checkedAt: c.at };
    if (c.r.state === "out") return { status: "NEEDS_LOGIN", reason: "ログインしていない", expiresAt: null, checkedAt: c.at };
    if (c.r.expiresAt !== null && c.r.expiresAt <= now()) return { status: "NEEDS_LOGIN", reason: `期限が切れた（${dayText(c.r.expiresAt)}）`, expiresAt: c.r.expiresAt, checkedAt: c.at };
    return { status: "SIGNED_IN", reason: null, expiresAt: c.r.expiresAt, checkedAt: c.at };
  }
  const sig = (id: string): string => { const v = statusOf(id); return `${v.status}|${v.reason ?? ""}|${v.expiresAt ?? ""}`; };
  function fire(id: string): void {
    lastSig.set(id, sig(id));
    for (const fn of [...listeners]) { try { fn(id); } catch { /* 1 つの購読の失敗で他を止めない */ } }
  }
  /** 中身が前に流した物と同じなら流さない（画面が開くたびに全行が光らない）。 */
  function emitIfChanged(id: string): void { if (lastSig.get(id) !== sig(id)) fire(id); }

  function check(id: string, visible: boolean): Promise<void> {
    const cur = inflight.get(id);
    if (cur) { if (visible && !forced.has(id)) { forced.add(id); emitIfChanged(id); } return cur; }
    if (visible) { forced.add(id); emitIfChanged(id); }
    const probe = deps.probe;
    const p = (async () => {
      let r: ProbeResult;
      try { r = probe ? await probe(id) : { state: "unavailable", reason: "確かめられなかった" }; } catch { r = { state: "unavailable", reason: "確かめられなかった" }; }
      results.set(id, { r, at: now() });
      try { pasted.set(id, deps.pastedToken?.(id) === true); } catch { pasted.set(id, false); }
      forced.delete(id);
      // 印を付けた時より後の loginExpiresAt = ログインし直した証拠。loggedIn が true なだけでは消さない（server で無効な token でも true を返す）
      const f = failed[id];
      if (f?.exp !== undefined && r.state === "in" && r.expiresAt !== null && r.expiresAt > f.exp) clear(id, now());
      emitIfChanged(id);
    })().finally(() => { inflight.delete(id); });
    inflight.set(id, p);
    return p;
  }

  let active = 0;
  const waiting: (() => void)[] = [];
  async function throttled(id: string): Promise<void> {
    while (active >= limit) await new Promise<void>((r) => waiting.push(r));
    active++;
    try { await check(id, false); } finally { active--; queued.delete(id); waiting.shift()?.(); }
  }

  const clear = (id: string, atFloor?: number): boolean => {
    if (!failed[id]) return false;
    delete failed[id];
    if (atFloor !== undefined) floor.set(id, Math.max(floor.get(id) ?? 0, atFloor));
    save();
    return true;
  };

  const self: AgentAuthState = {
    statusOf,
    checkAll() {
      const list = deps.listIds;
      if (!list || !deps.probe) return;
      void list().then((ids) => {
        for (const id of ids) {
          if (inflight.has(id) || queued.has(id)) continue;
          const c = results.get(id);
          if (c && now() - c.at < cacheMs) continue;
          queued.add(id);
          void throttled(id);
        }
      }).catch(() => undefined);
    },
    check,
    markAuthFailed(id, at) {
      const t = at ?? now();
      floor.set(id, Math.max(floor.get(id) ?? 0, t));
      const known = results.get(id)?.r;
      const exp = known && known.state === "in" && known.expiresAt !== null ? known.expiresAt : undefined;
      failed[id] = { at: new Date(t).toISOString(), reason: "authentication_failed", ...(exp !== undefined ? { exp } : {}) };
      save();
      emitIfChanged(id);
    },
    clearAuthFailed(id, why, quiet) {
      if (!clear(id, now())) return;
      if (!quiet) emitIfChanged(id);
      if (why === "login") void check(id, false);
    },
    forget(id) {
      results.delete(id); forced.delete(id); lastSig.delete(id); floor.delete(id);
      clear(id);
    },
    invalidate(id) {
      results.delete(id);
      forced.delete(id);
      void check(id, false);
    },
    observe(session, e) {
      if (e.kind === "divider") { dividerAt.set(session, e.at); inTurnFail.delete(session); unresolved.delete(session); return; }
      if (e.at < bootAt) return;
      const id = deps.agentIdOf?.(session);
      if (!id) {
        // session がまだ行に結び付いていない間（起動の途中）の本物の失敗は、結び付いた後の最初の event で付ける（取りこぼさない）
        if (e.kind === "notice" && e.code === "auth_required") {
          const da = dividerAt.get(session);
          if (!(da !== undefined && e.at < da)) unresolved.set(session, e.at);
        }
        return;
      }
      const pend = unresolved.get(session);
      if (pend !== undefined) {
        unresolved.delete(session);
        if (pend > (floor.get(id) ?? 0)) { inTurnFail.add(session); self.markAuthFailed(id, pend); }
      }
      if (e.kind === "notice" && e.code === "auth_required") {
        const da = dividerAt.get(session);
        if (da !== undefined && e.at < da) return; // 切り替え・起こし直しの前の失敗
        if (e.at <= (floor.get(id) ?? 0)) return; // 既に扱った失敗（読み直し）
        inTurnFail.add(session);
        self.markAuthFailed(id, e.at);
        return;
      }
      if (e.kind === "turn_end") {
        if (inTurnFail.delete(session)) return; // 失敗した turn の終わりでは消さない
        const f = failed[id];
        if (e.result === "success" && f && e.at > Date.parse(f.at)) {
          clear(id, e.at);
          emitIfChanged(id);
        }
      }
    },
    onChange(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    notify: fire,
  };
  deps.onLoginEnd?.((id, ok) => {
    if (ok) { clear(id, now()); void check(id, false); }
    emitIfChanged(id);
  });
  return self;
}
