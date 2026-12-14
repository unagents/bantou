import type { NamedAgent, NamedAgentLogin } from "../api/center";
import { namedAgentOf } from "./agentView";

/** The kind as shown (Claude / Codex); an unknown kind as is. */
export const agentKindLabel = (kind: string): string => (kind === "claude" ? "Claude" : kind === "codex" ? "Codex" : kind);

/** The executable and its version: 「既定」 without a path; the version, or 「版は不明」 without one. */
export const agentPathLabel = (a: Pick<NamedAgent, "path" | "version"> & { versionReason?: string | null }): string =>
  `${a.path ?? "既定"} · ${a.version ?? a.versionReason ?? "版は不明"}`;

/** The login state as shown. */
export const loginLabel = (login: NamedAgentLogin | string): string =>
  login === "OK" ? "済み" : login === "NONE" ? "未ログイン" : login === "IN_PROGRESS" ? "ログイン中" : "未確認";

/** The add dialog's choices: named agents, the defaults first. `available` is the kind's availability from `agents`. */
export const namedAgentChoices = (list: NamedAgent[], available: (kind: string) => { ok: boolean; reason?: string | null }) =>
  list.map((a) => {
    const av = available(a.kind);
    return {
      label: a.isDefault ? `${agentKindLabel(a.kind)}（既定）` : `${a.name}（${agentKindLabel(a.kind)}）`,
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
