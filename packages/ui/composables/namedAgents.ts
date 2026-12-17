import type { AgentLoginStatus, NamedAgent, NamedAgentLogin } from "../api/center";
import { namedAgentOf } from "./agentView";

/** The kind as shown (Claude / Codex); an unknown kind as is. */
export const agentKindLabel = (kind: string): string => (kind === "claude" ? "Claude" : kind === "codex" ? "Codex" : kind);

/** The executable and its version: 「既定」 without a path; the version, or 「版は不明」 without one. */
export const agentPathLabel = (a: Pick<NamedAgent, "path" | "version"> & { versionReason?: string | null }): string =>
  `${a.path ?? "既定"} · ${a.version ?? a.versionReason ?? "版は不明"}`;

/** The login state of the old `login` field as shown (a short note after a check). No 「未確認」. */
export const loginLabel = (login: NamedAgentLogin | string): string =>
  login === "OK" ? "ログイン済み" : login === "NONE" ? "ログインが必要" : login === "IN_PROGRESS" ? "ログイン中" : "確認できない";

/** A.6: what a row shows for its login state, and its button (the button is always there, in every state). */
export interface LoginView {
  text: string;
  reason: string | null;
  tone: "ok" | "need" | "muted";
  spinner: boolean;
  /** The button's label; `primary`: the prominent one (login needed). */
  button: string;
  primary: boolean;
}
const dateText = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};
export function loginView(a: Pick<NamedAgent, "loginStatus" | "loginReason" | "loginExpiresAt">): LoginView {
  const st: AgentLoginStatus = a.loginStatus;
  switch (st) {
    case "SIGNED_IN":
      return { text: "ログイン済み（操作は不要）", reason: a.loginExpiresAt ? `${dateText(a.loginExpiresAt)}まで` : null, tone: "ok", spinner: false, button: "ログインし直す", primary: false };
    case "NEEDS_LOGIN":
      return { text: "ログインが必要", reason: a.loginReason, tone: "need", spinner: false, button: "ログイン", primary: true };
    case "IN_PROGRESS":
      return { text: "ログイン中", reason: null, tone: "muted", spinner: true, button: "続きを開く", primary: false };
    case "UNAVAILABLE":
      return { text: "確認できない", reason: a.loginReason, tone: "muted", spinner: false, button: "ログインし直す", primary: false };
    default:
      return { text: "確認中", reason: null, tone: "muted", spinner: true, button: "ログインし直す", primary: false };
  }
}

/**
 * What the list read says (A.4): `loading` not answered yet; `old` a center without `namedAgents`; `error` the read failed
 * (not the first-run screen); `empty` a read that returned 0 rows (first run); `ready` 1 or more.
 */
export type AgentsLoad = { kind: "loading" } | { kind: "old" } | { kind: "error"; message: string } | { kind: "empty" } | { kind: "ready"; rows: NamedAgent[] };
export const agentsLoadOf = (rows: NamedAgent[]): AgentsLoad => (rows.length ? { kind: "ready", rows } : { kind: "empty" });

/**
 * How long until the list is read again without the stream (null: not read). While a login is being checked or is going on: 3 s (A.5).
 * Otherwise an older center (`rejected`) is not asked again; a newer one that this browser cannot stream is asked every 15 s.
 */
export function agentPollMs(rows: Pick<NamedAgent, "loginStatus">[], s: { streaming: boolean; rejected: boolean }): number | null {
  if (s.streaming) return null;
  if (rows.some((r) => r.loginStatus === "CHECKING" || r.loginStatus === "IN_PROGRESS")) return 3_000;
  return s.rejected ? null : 15_000;
}

/** The list with the changes put in by id (null: the agent is gone; one not in the list goes to its end). */
export function mergeAgentList(list: NamedAgent[], changes: Map<string, NamedAgent | null>): NamedAgent[] {
  if (!changes.size) return list;
  const kept = list.filter((a) => changes.get(a.id) !== null).map((a) => changes.get(a.id) ?? a);
  const added = [...changes.values()].filter((a): a is NamedAgent => !!a && !list.some((x) => x.id === a.id));
  return [...kept, ...added];
}

/** The add dialog's choices: the named agents as the center lists them (all alike). `available` is the kind's availability from `agents`. */
export const namedAgentChoices = (list: NamedAgent[], available: (kind: string) => { ok: boolean; reason?: string | null }) =>
  list.map((a) => {
    const av = available(a.kind);
    return {
      label: `${a.name}（${agentKindLabel(a.kind)}）`,
      value: a.id,
      kind: a.kind,
      disabled: !av.ok,
      // one that needs a login can be chosen (its session asks for it); the login itself is in the settings
      description: !av.ok ? (av.reason ?? "この center では使えません") : a.loginStatus === "NEEDS_LOGIN" ? "ログインが必要（設定 → エージェント）" : undefined,
    };
  });

/** A session runs a named agent other than its kind's default (its name is shown). */
export const namedAgentShown = (s: { agentId?: string; agentName?: string; agent?: string | null }): boolean =>
  !!s.agentId && namedAgentOf(s) !== null;
