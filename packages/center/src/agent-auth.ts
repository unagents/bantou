/**
 * agent の login の状態の導出と通知（docs/design/named-agents.md A.5・A.2）。
 * P0 では型と空の部品だけ。状態の導出・確認・失敗の印の実体は C2 が入れる（ここでは UNAVAILABLE を返し、通知の配り先だけ働く）。
 * 値（token・credential）はここに来ない。
 */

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
}

export interface AgentAuthState {
  statusOf(agentId: string): AgentAuthView;
  /** 全行の確認を裏で始める（待たない）。 */
  checkAll(why: "list" | "startup" | "login"): void;
  /** 会話の認証失敗。agent-auth.json に書く。 */
  markAuthFailed(agentId: string): void;
  clearAuthFailed(agentId: string, why: "login" | "turn-ok"): void;
  /** 1 つの agent の状態が変わった時（確認の結果・login の進み・失敗の印・追加・変更・削除）。解除関数を返す。 */
  onChange(fn: (id: string) => void): () => void;
  /** 変わった事を配る（resolver・C2 の部品が呼ぶ）。 */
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
  failed: Record<string, { at: string; reason: "authentication_failed" }>;
}

export function createAgentAuthState(): AgentAuthState {
  const listeners = new Set<(id: string) => void>();
  return {
    // P0: 確認の実体は無い（C2）。
    statusOf: () => ({ status: "UNAVAILABLE", reason: "確認できない", expiresAt: null, checkedAt: null }),
    checkAll: () => undefined,
    markAuthFailed: () => undefined,
    clearAuthFailed: () => undefined,
    onChange(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    notify(agentId) {
      for (const fn of [...listeners]) {
        try { fn(agentId); } catch { /* 1 つの購読の失敗で他を止めない */ }
      }
    },
  };
}
