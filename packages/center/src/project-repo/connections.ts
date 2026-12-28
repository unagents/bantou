/**
 * プロジェクトのリポジトリの接続の台帳（#226。契約は contract.ts の RepoConnections）。center に 1 つ。
 * 保存は状態 dir の `repo-connections.json`（mode 0600。token などの秘密の値を持つ）。書き込みは atomic-file.ts。
 * 秘密の値は `secretOf` でだけ取れる（provider が使う）。一覧・log・error の文には出さない。
 * 接続の種類ごとの実装（provider）は `register` で足す（github は #225。ここには無い）。
 *
 * 認証の持ち主（account。#225）: GitHub の token は承認した利用者の物で、更新のたびに前の物が使えなくなる。
 * 同じ利用者から足した複数の接続（org ごと）が token を 1 組だけ共有できるよう、token は接続でなく account に置き、接続は account の id を指す。
 * account が接続し直しを要る状態なら、それを指す接続は全部 needs-reauth に見える（list・get が重ねる。接続ごとに書き換えない）。
 * file の形: `{ version: 1, connections: [...], accounts?: [...] }`。accounts は 1 件以上在る時だけ書く（account の無い file = #226 の形のまま読める・書ける）。
 */
import { chmodSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteSync, sweepStaleTmp } from "../atomic-file.js";
import { RepoError, type RepoConnectionInfo, type RepoConnectionKind, type RepoConnections, type RepoProvider } from "./contract.js";

export const REPO_CONNECTIONS_FILE = "repo-connections.json";

/** 接続ごとの秘密の値（形は provider が決める。台帳は中を見ない）。 */
export type RepoConnectionSecret = Record<string, unknown>;

interface StoredConnection extends RepoConnectionInfo {
  secret: RepoConnectionSecret;
  /** 認証の持ち主（account）の id。在る接続は、token を account から引く。 */
  account?: string;
}
/** 認証の持ち主 1 件（秘密の値は含めない）。 */
export interface RepoAccountInfo {
  id: string;
  kind: RepoConnectionKind;
  /** 画面に出す名前（GitHub は承認した利用者の login）。 */
  label: string;
  state: "ok" | "needs-reauth";
  reason?: string;
}
interface StoredAccount extends RepoAccountInfo {
  secret: RepoConnectionSecret;
}
interface StoredFile {
  version: 1;
  connections: StoredConnection[];
  accounts?: StoredAccount[];
}
interface State {
  connections: StoredConnection[];
  accounts: StoredAccount[];
}

/** 台帳の実体（契約の RepoConnections に、provider が使う口を足した物）。 */
export interface RepoConnectionStore extends RepoConnections {
  /** 種類ごとの実装を足す（同じ種類は置き換え）。 */
  register(provider: RepoProvider): void;
  /** 接続を保存する（同じ id は置き換え）。account = 認証の持ち主の id（指す先を替えて、どの接続も指さなくなった account は一緒に消す）。 */
  put(info: RepoConnectionInfo, secret: RepoConnectionSecret, account?: string): void;
  /** 接続の秘密の値（無ければ undefined）。応答・log に出さない。 */
  secretOf(id: string): RepoConnectionSecret | undefined;
  /** 接続し直しが要る状態にして保存する（reason に秘密の値を入れない）。無い接続は何もしない。 */
  markNeedsReauth(id: string, reason: string): void;
  /** 認証の持ち主の一覧（秘密の値は含めない）。 */
  accounts(): RepoAccountInfo[];
  /** 接続が指す account の id（指していなければ undefined）。 */
  accountOf(connectionId: string): string | undefined;
  /** account の秘密の値（無ければ undefined）。応答・log に出さない。 */
  accountSecretOf(id: string): RepoConnectionSecret | undefined;
  /** account を保存する（同じ id は置き換え）。 */
  putAccount(info: RepoAccountInfo, secret: RepoConnectionSecret): void;
  /** account を接続し直しが要る状態にして保存する（それを指す接続は全部 needs-reauth に見える）。無い account・既にその状態の account は何もしない。 */
  markAccountNeedsReauth(id: string, reason: string): void;
  /** fn の中の書き換えを 1 回の書き込みにまとめる（fn が投げたら、何も書かずに元へ戻す）。 */
  batch<T>(fn: () => T): T;
}

const KINDS: readonly RepoConnectionKind[] = ["github", "gitea"];
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseConnection(v: unknown): StoredConnection | undefined {
  if (!isRec(v)) return undefined;
  const { id, kind, label, baseUrl, owners, state, reason, secret } = v;
  if (typeof id !== "string" || id === "" || !KINDS.includes(kind as RepoConnectionKind)) return undefined;
  if (typeof label !== "string" || typeof baseUrl !== "string") return undefined;
  if (!Array.isArray(owners) || !owners.every((o) => typeof o === "string")) return undefined;
  if (state !== "ok" && state !== "needs-reauth") return undefined;
  if (!isRec(secret)) return undefined;
  if (v.account !== undefined && (typeof v.account !== "string" || v.account === "")) return undefined;
  return { id, kind: kind as RepoConnectionKind, label, baseUrl, owners: [...(owners as string[])], state, ...(typeof reason === "string" ? { reason } : {}), secret, ...(typeof v.account === "string" ? { account: v.account } : {}) };
}

function parseAccount(v: unknown): StoredAccount | undefined {
  if (!isRec(v)) return undefined;
  const { id, kind, label, state, reason, secret } = v;
  if (typeof id !== "string" || id === "" || !KINDS.includes(kind as RepoConnectionKind) || typeof label !== "string") return undefined;
  if (state !== "ok" && state !== "needs-reauth") return undefined;
  if (!isRec(secret)) return undefined;
  return { id, kind: kind as RepoConnectionKind, label, state, ...(typeof reason === "string" ? { reason } : {}), secret };
}

/** account が無くなった接続（古い center が account を知らずに書き戻した file など）に出す理由。 */
const LOST_ACCOUNT_REASON = "認証の記録が無い。接続し直しが要る";

export function createRepoConnectionStore(stateDir: string, log: (m: string) => void = () => {}): RepoConnectionStore {
  const file = join(stateDir, REPO_CONNECTIONS_FILE);
  const providers = new Map<RepoConnectionKind, RepoProvider>();
  let state: State = { connections: [], accounts: [] };
  /** batch の中の書きかけ（外では undefined）。 */
  let draft: State | undefined;
  const cur = (): State => draft ?? state;
  /** file が読めない・壊れている時の理由（種類だけ。値は出さない）。在る間は書かない（上書きで token を失わない）。 */
  let problem: string | undefined;

  sweepStaleTmp(file);
  let raw: string | undefined;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") problem = `読めない（${(e as NodeJS.ErrnoException).code ?? "error"}）`;
  }
  if (raw !== undefined) {
    try {
      const j: unknown = JSON.parse(raw);
      if (!isRec(j) || !Array.isArray(j.connections) || (j.accounts !== undefined && !Array.isArray(j.accounts))) problem = "形が不正";
      else {
        const parsed = j.connections.map(parseConnection);
        const connections = parsed.filter((c): c is StoredConnection => c !== undefined);
        // accounts の無い file（#226 の形）は、account 0 件として読む
        const parsedAccounts = ((j.accounts as unknown[] | undefined) ?? []).map(parseAccount);
        const accounts = parsedAccounts.filter((a): a is StoredAccount => a !== undefined);
        state = { connections, accounts };
        const bad = parsed.length - connections.length + (parsedAccounts.length - accounts.length);
        if (bad > 0) problem = `${bad} 件が不正`;
      }
    } catch {
      problem = "JSON として読めない";
    }
    // 権限が広がっていたら狭める（atomicWriteSync は元の mode を引き継ぐ）
    try { if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600); } catch { /* 続ける */ }
  }
  if (problem) log(`リポジトリの接続の file に問題がある: ${file} ${problem}`);

  const write = (next: State): void => {
    if (problem) throw new RepoError("failed", `リポジトリの接続の file が壊れている（${problem}）。手で直すか消してから接続し直す`);
    const out: StoredFile = { version: 1, connections: next.connections, ...(next.accounts.length > 0 ? { accounts: next.accounts } : {}) };
    atomicWriteSync(file, `${JSON.stringify(out, null, 2)}\n`);
    try { chmodSync(file, 0o600); } catch { /* 続ける */ }
    state = next;
  };
  /** batch の中は書きかけに溜め、外は直ぐ書く。 */
  const save = (next: State): void => {
    if (draft) draft = next;
    else write(next);
  };
  /** どの接続も指さなくなった account を落とす（before で指されていた物だけ。接続より先に置いた account は消さない）。 */
  const dropUnused = (next: State, before: StoredConnection[]): State => {
    const was = new Set(before.map((c) => c.account).filter((a): a is string => a !== undefined));
    const used = new Set(next.connections.map((c) => c.account));
    const accounts = next.accounts.filter((a) => used.has(a.id) || !was.has(a.id));
    return accounts.length === next.accounts.length ? next : { ...next, accounts };
  };

  /** 秘密の値を除いた形（応答・log に出してよい）。account が接続し直しを要る・無い時は、接続もその状態で見せる。 */
  const infoOf = ({ secret: _s, account, ...info }: StoredConnection): RepoConnectionInfo => {
    const out: RepoConnectionInfo = { ...info, owners: [...info.owners] };
    if (account === undefined || out.state === "needs-reauth") return out;
    const a = cur().accounts.find((x) => x.id === account);
    if (!a) return { ...out, state: "needs-reauth", reason: LOST_ACCOUNT_REASON };
    if (a.state === "needs-reauth") return { ...out, state: "needs-reauth", ...(a.reason !== undefined ? { reason: a.reason } : {}) };
    return out;
  };
  const accountInfoOf = ({ secret: _s, ...info }: StoredAccount): RepoAccountInfo => ({ ...info });

  return {
    list: () => cur().connections.map(infoOf),
    get: (id) => {
      const c = cur().connections.find((x) => x.id === id);
      return c ? infoOf(c) : undefined;
    },
    provider: (kind) => providers.get(kind),
    async remove(id) {
      const s = cur();
      // 接続と、それだけが指していた account（token）を 1 回の書き込みで消す
      if (s.connections.some((c) => c.id === id)) save(dropUnused({ ...s, connections: s.connections.filter((c) => c.id !== id) }, s.connections));
    },
    register(provider) {
      providers.set(provider.kind, provider);
    },
    put(info, secret, account) {
      const s = cur();
      const stored: StoredConnection = { id: info.id, kind: info.kind, label: info.label, baseUrl: info.baseUrl, owners: [...info.owners], state: info.state, ...(info.reason !== undefined ? { reason: info.reason } : {}), secret: { ...secret }, ...(account !== undefined ? { account } : {}) };
      const i = s.connections.findIndex((c) => c.id === info.id);
      save(dropUnused({ ...s, connections: i < 0 ? [...s.connections, stored] : s.connections.map((c, n) => (n === i ? stored : c)) }, s.connections));
    },
    secretOf: (id) => {
      const c = cur().connections.find((x) => x.id === id);
      return c ? { ...c.secret } : undefined;
    },
    markNeedsReauth(id, reason) {
      const s = cur();
      const c = s.connections.find((x) => x.id === id);
      if (!c || (c.state === "needs-reauth" && c.reason === reason)) return;
      save({ ...s, connections: s.connections.map((x) => (x.id === id ? { ...x, state: "needs-reauth", reason } : x)) });
    },
    accounts: () => cur().accounts.map(accountInfoOf),
    accountOf: (connectionId) => cur().connections.find((x) => x.id === connectionId)?.account,
    accountSecretOf: (id) => {
      const a = cur().accounts.find((x) => x.id === id);
      return a ? { ...a.secret } : undefined;
    },
    putAccount(info, secret) {
      const s = cur();
      const stored: StoredAccount = { id: info.id, kind: info.kind, label: info.label, state: info.state, ...(info.reason !== undefined ? { reason: info.reason } : {}), secret: { ...secret } };
      const i = s.accounts.findIndex((a) => a.id === info.id);
      save({ ...s, accounts: i < 0 ? [...s.accounts, stored] : s.accounts.map((a, n) => (n === i ? stored : a)) });
    },
    markAccountNeedsReauth(id, reason) {
      const s = cur();
      const a = s.accounts.find((x) => x.id === id);
      if (!a || a.state === "needs-reauth") return;
      save({ ...s, accounts: s.accounts.map((x) => (x.id === id ? { ...x, state: "needs-reauth", reason } : x)) });
    },
    batch(fn) {
      if (draft) return fn();
      draft = state;
      let next: State;
      let r: ReturnType<typeof fn>;
      try {
        r = fn();
        next = cur();
      } finally {
        draft = undefined;
      }
      if (next !== state) write(next);
      return r;
    },
  };
}
