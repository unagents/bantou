import type { NamedAgent, NamedAgentLogin } from "../api/center";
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

/** The executable and its version: 「既定」 without a path; the version, or 「版は不明」 without one. */
export const agentPathLabel = (a: Pick<NamedAgent, "path" | "version"> & { versionReason?: string | null }): string =>
  `${a.path ?? "既定"} · ${a.version ?? a.versionReason ?? "版は不明"}`;

/** The login state as shown. */
export const loginLabel = (login: NamedAgentLogin | string): string =>
  login === "OK" ? "済み" : login === "NONE" ? "未ログイン" : login === "IN_PROGRESS" ? "ログイン中" : "未確認";

/** The add dialog's choices: named agents, the defaults first. `available` is the kind's availability from `agents`. */
export const namedAgentChoices = (list: NamedAgent[], available: (kind: string) => { ok: boolean; reason?: string | null }, agents?: KindLabels) =>
  list.map((a) => {
    const av = available(a.kind);
    return {
      label: a.isDefault ? `${agentKindLabel(a.kind, agents)}（既定）` : `${a.name}（${agentKindLabel(a.kind, agents)}）`,
      value: a.id,
      kind: a.kind,
      isDefault: a.isDefault,
      disabled: !av.ok,
      description: av.ok ? undefined : (av.reason ?? "この center では使えません"),
    };
  });

/** A session runs a named agent other than its kind's default (its name is shown). */
export const namedAgentShown = (s: { agentId?: string; agentName?: string; agent?: string | null }): boolean =>
  !!s.agentId && namedAgentOf(s) !== null;
