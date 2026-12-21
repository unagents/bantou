import type { AgentLoginStatus, NamedAgent, NamedAgentLogin } from "../api/center";
import { namedAgentOf } from "./agentView";

/** The center's kinds (`agents`: id + label). */
export type KindLabels = readonly { id: string; label: string }[];

/** The kind as shown: the center's label when `agents` has the kind; else Claude / Codex (a center without `agents`), an unknown kind as is. */
export const agentKindLabel = (kind: string, agents?: KindLabels): string =>
  agents?.find((a) => a.id === kind)?.label ?? (kind === "claude" ? "Claude" : kind === "codex" ? "Codex" : kind === "jai" ? "JAI" : kind);

/**
 * The kinds to pick from when adding a named agent: the center's `agents`. When that list is empty (it could not be read),
 * the kinds of the default agents in `namedAgents` (the center lists one default agent per kind).
 */
export const agentKindChoices = (agents: KindLabels, list: readonly Pick<NamedAgent, "kind" | "isDefault">[]): { label: string; value: string }[] =>
  agents.length ? agents.map((a) => ({ label: a.label, value: a.id })) : list.filter((a) => a.isDefault).map((a) => ({ label: agentKindLabel(a.kind), value: a.kind }));

/**
 * The executable and its version. Without a path the center looks for it by itself and does not ask its version: the reason it sends
 * then only says so again, and is left out (a reason that tells something, e.g. 「版を読めない」, is shown).
 */
export const agentPathLabel = (a: Pick<NamedAgent, "path" | "version"> & { versionReason?: string | null }): string => {
  const version = a.version ?? (a.versionReason?.startsWith("既定の探し方") ? null : a.versionReason) ?? (a.path ? "版は不明" : null);
  return [a.path ?? "実行 file は既定の場所", version].filter(Boolean).join(" · ");
};

/** The login state of the old `login` field as shown (a short note after a check). No 「未確認」. */
export const loginLabel = (login: NamedAgentLogin | string): string =>
  login === "OK" ? "ログイン済み" : login === "NONE" ? "ログインが必要" : login === "IN_PROGRESS" ? "ログイン中" : "確認できない";

/** A.6: what a row shows for its login state, and its button (the button is always there, in every state). */
export interface LoginView {
  text: string;
  reason: string | null;
  /** The two as one line. */
  line: string;
  tone: "ok" | "need" | "muted";
  icon: string | null;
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
  const view = (text: string, reason: string | null, v: Omit<LoginView, "text" | "reason" | "line">): LoginView => ({ text, reason, line: reason ? `${text}${v.tone === "ok" ? " · " : ": "}${reason}` : text, ...v });
  switch (st) {
    case "SIGNED_IN":
      return view("ログイン済み（操作は不要）", a.loginExpiresAt ? `${dateText(a.loginExpiresAt)}まで` : null, { tone: "ok", icon: "i-lucide-circle-check", spinner: false, button: "ログインし直す", primary: false });
    case "NEEDS_LOGIN":
      return view("ログインが必要", a.loginReason, { tone: "need", icon: "i-lucide-triangle-alert", spinner: false, button: "ログイン", primary: true });
    case "IN_PROGRESS":
      return view("ログイン中", null, { tone: "muted", icon: null, spinner: true, button: "続きを開く", primary: false });
    case "UNAVAILABLE":
      return view("確認できない", a.loginReason, { tone: "muted", icon: null, spinner: false, button: "ログインし直す", primary: false });
    default:
      return view("確認中", null, { tone: "muted", icon: null, spinner: true, button: "ログインし直す", primary: false });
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
 * `soon`: a login has just succeeded; the center checks it again and may still list the state before it.
 * Otherwise an older center (`rejected`) is not asked again; a newer one that this browser cannot stream is asked every 15 s.
 */
export function agentPollMs(rows: Pick<NamedAgent, "loginStatus">[], s: { streaming: boolean; rejected: boolean; soon?: boolean }): number | null {
  if (s.streaming) return null;
  if (s.soon) return 1_500;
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
export const namedAgentChoices = (list: NamedAgent[], available: (kind: string) => { ok: boolean; reason?: string | null }, agents?: KindLabels) =>
  list.map((a) => {
    const av = available(a.kind);
    return {
      label: `${a.name}（${agentKindLabel(a.kind, agents)}）`,
      value: a.id,
      kind: a.kind,
      disabled: !av.ok,
      // one that needs a login can be chosen (its session asks for it); the login itself is in the settings
      description: !av.ok ? `${av.reason ?? "この center では使えません"}${a.isNewSessionDefault ? "（新しい session の既定）" : ""}` : a.loginStatus === "NEEDS_LOGIN" ? "ログインが必要（center の設定 → エージェント）" : a.isNewSessionDefault ? "新しい session の既定" : undefined,
    };
  });

/** A session runs a named agent other than its kind's default (its name is shown). */
export const namedAgentShown = (s: { agentId?: string; agentName?: string; agent?: string | null }): boolean =>
  !!s.agentId && namedAgentOf(s) !== null;

/**
 * 種類が替わる時（会話の文章は引き継がれない）の、引継ぎの注意。引継ぎは必ず渡る形にしてあるので、出し分けは「誰が作るか」:
 * 眠っている session = 眠る時に agent が書いた引継ぎ（無ければ center が履歴から作った代替）、止まっている session = center が履歴から作った代替（agent が書いた物ではない）。
 * 動いている session は替えられない（別の文が出る）ので、ここでは扱わない（null）。
 */
export function handoffNoteOf(row: { sleeping?: boolean | null; state?: string | null } | undefined): string | null {
  if (!row) return null;
  if (row.sleeping) return "眠る時に書いた引継ぎが次に起こした時に渡る（無ければ center が履歴から作った代替が渡る）";
  if (row.state === "stopped" || row.state === "error") return "center が直近の履歴から代替の引継ぎを作り、次に起こした時に渡す（agent が書いた物ではない）。替えると眠りの状態になり、次に開いた時に起きる";
  return null;
}

/** 確認の帯の文（種類替え）。会話は新しく始まるが、引継ぎは渡る。 */
export const KIND_CHANGE_CONFIRM = "会話の文章は引き継がれず、新しい会話で始まる（引継ぎは渡る）。替える？";

/** 確認の帯の文（動いている session の種類替え、D141）。今の会話を引き継いで新しいエージェントで起動し直す。作業中ならその作業は止まる。 */
export const RUNNING_KIND_CHANGE_CONFIRM = "今の会話を引き継いで、新しいエージェントで起動し直す（作業中ならその作業は止まる）。替える？";

/** 旧い Center が動いている session の種類替えを断る文か（その時は画面が今までの断りの文を出す）。 */
export function isRunningKindChangeRefusal(message: string): boolean {
  return message.includes("動いている session の種類は替えられない");
}

/** 動いている session の種類替えを旧い Center が断った時の画面の文。 */
export function runningKindChangeRefusalText(from: string, to: string): string {
  return `種類が替わる（${from} → ${to}）入れ替えは、先に session をスリープさせてから替えられる（この center は動いている session の種類替えに対応していない）`;
}
