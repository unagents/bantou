/**
 * プロジェクトのリポジトリの接続の台帳（#226。契約は contract.ts の RepoConnections）。center に 1 つ。
 * 保存は状態 dir の `repo-connections.json`（mode 0600。token などの秘密の値を持つ）。書き込みは atomic-file.ts。
 * 秘密の値は `secretOf` でだけ取れる（provider が使う）。一覧・log・error の文には出さない。
 * 接続の種類ごとの実装（provider）は `register` で足す（github は #225。ここには無い）。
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
}
interface StoredFile {
  version: 1;
  connections: StoredConnection[];
}

/** 台帳の実体（契約の RepoConnections に、provider が使う口を足した物）。 */
export interface RepoConnectionStore extends RepoConnections {
  /** 種類ごとの実装を足す（同じ種類は置き換え）。 */
  register(provider: RepoProvider): void;
  /** 接続を保存する（同じ id は置き換え）。 */
  put(info: RepoConnectionInfo, secret: RepoConnectionSecret): void;
  /** 接続の秘密の値（無ければ undefined）。応答・log に出さない。 */
  secretOf(id: string): RepoConnectionSecret | undefined;
  /** 接続し直しが要る状態にして保存する（reason に秘密の値を入れない）。無い接続は何もしない。 */
  markNeedsReauth(id: string, reason: string): void;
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
  return { id, kind: kind as RepoConnectionKind, label, baseUrl, owners: [...(owners as string[])], state, ...(typeof reason === "string" ? { reason } : {}), secret };
}

/** 秘密の値を除いた形（応答・log に出してよい）。 */
const infoOf = ({ secret: _s, ...info }: StoredConnection): RepoConnectionInfo => ({ ...info, owners: [...info.owners] });

export function createRepoConnectionStore(stateDir: string, log: (m: string) => void = () => {}): RepoConnectionStore {
  const file = join(stateDir, REPO_CONNECTIONS_FILE);
  const providers = new Map<RepoConnectionKind, RepoProvider>();
  let connections: StoredConnection[] = [];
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
      if (!isRec(j) || !Array.isArray(j.connections)) problem = "形が不正";
      else {
        const parsed = j.connections.map(parseConnection);
        connections = parsed.filter((c): c is StoredConnection => c !== undefined);
        if (connections.length !== parsed.length) problem = `${parsed.length - connections.length} 件が不正`;
      }
    } catch {
      problem = "JSON として読めない";
    }
    // 権限が広がっていたら狭める（atomicWriteSync は元の mode を引き継ぐ）
    try { if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600); } catch { /* 続ける */ }
  }
  if (problem) log(`リポジトリの接続の file に問題がある: ${file} ${problem}`);

  const save = (next: StoredConnection[]): void => {
    if (problem) throw new RepoError("failed", `リポジトリの接続の file が壊れている（${problem}）。手で直すか消してから接続し直す`);
    atomicWriteSync(file, `${JSON.stringify({ version: 1, connections: next } satisfies StoredFile, null, 2)}\n`);
    try { chmodSync(file, 0o600); } catch { /* 続ける */ }
    connections = next;
  };

  return {
    list: () => connections.map(infoOf),
    get: (id) => {
      const c = connections.find((x) => x.id === id);
      return c ? infoOf(c) : undefined;
    },
    provider: (kind) => providers.get(kind),
    async remove(id) {
      if (connections.some((c) => c.id === id)) save(connections.filter((c) => c.id !== id));
    },
    register(provider) {
      providers.set(provider.kind, provider);
    },
    put(info, secret) {
      const stored: StoredConnection = { id: info.id, kind: info.kind, label: info.label, baseUrl: info.baseUrl, owners: [...info.owners], state: info.state, ...(info.reason !== undefined ? { reason: info.reason } : {}), secret: { ...secret } };
      const i = connections.findIndex((c) => c.id === info.id);
      save(i < 0 ? [...connections, stored] : connections.map((c, n) => (n === i ? stored : c)));
    },
    secretOf: (id) => {
      const c = connections.find((x) => x.id === id);
      return c ? { ...c.secret } : undefined;
    },
    markNeedsReauth(id, reason) {
      const c = connections.find((x) => x.id === id);
      if (!c || (c.state === "needs-reauth" && c.reason === reason)) return;
      save(connections.map((x) => (x.id === id ? { ...x, state: "needs-reauth", reason } : x)));
    },
  };
}
