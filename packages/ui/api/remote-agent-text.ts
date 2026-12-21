// What the screens say about a session's remote agents (#43): one short sentence per state = what is going on + what to do next.
// Pure (the components and the unit test share it). The Center's own sentence (`message`) is written for the cap's model and the log:
// it is shown only for a state / reason this screen does not know. A tool result's body is never changed, only its folded reason.
import type { RemoteAgentSelection, RemoteAgentServer } from "./remote-agents";
import { agentKindLabel } from "../composables/namedAgents";

export type Tone = "muted" | "warning";
export type Line = { text: string; tone: Tone };

/** The Center's refusal starts with its kind (`[unreachable] …`). null: no such mark. */
export const kindOf = (text: string): string | null => /^\s*(?:Error:\s*)?(?:OPERATION_FAILED:?\s*)?\[([a-z][a-z-]*)\]/.exec(text)?.[1] ?? null;
/** The sentence without the kind mark(s). */
export const plainText = (text: string): string => text.replace(/^\s*(?:Error:\s*)?(?:OPERATION_FAILED:?\s*)?(?:\[[a-z][a-z-]*\]\s*)*/, "");

/** The center's own list of an agent's models (`agents`): the names of the choices of a server that does not answer. */
export type OwnModels = readonly { id: string; models: readonly { id: string; label: string }[] }[];
/** The names of a saved choice: from its server's list, else from any server that lists the same model, else the center's own list; the id only when nobody knows it. */
export function choiceNames(sel: Pick<RemoteAgentSelection, "server" | "pluginId" | "modelId">, servers: readonly RemoteAgentServer[], ownModels: OwnModels = []): { agent: string; model: string } {
  const labelIn = (s: RemoteAgentServer) => s.agents?.find((a) => a.pluginId === sel.pluginId)?.models.find((m) => m.modelId === sel.modelId)?.label;
  const own = servers.find((s) => s.name === sel.server);
  const here = ownModels.find((k) => k.id === sel.pluginId)?.models.find((m) => m.id === sel.modelId)?.label;
  return { agent: agentKindLabel(sel.pluginId), model: (own && labelIn(own)) ?? servers.map(labelIn).find(Boolean) ?? here ?? sel.modelId };
}

export type RowContext = {
  /** The checks gave up waiting (the section's own line says which servers). */
  stalled?: boolean;
  /** The center cannot ask for the servers at all (the section's own line says so). */
  brokerDown?: boolean;
  /** A record whose server is not readable is among the rows: until it is removed no server gets work. */
  nameless?: boolean;
};

/** A saved choice's state. */
export function rowLine(s: Pick<RemoteAgentSelection, "server" | "pluginId" | "state" | "message">, ctx: RowContext = {}): Line {
  const warn = (text: string): Line => ({ text, tone: "warning" });
  if (s.server === "") return warn("これを消すまで、どの server にも仕事を渡せません");
  switch (s.state) {
    case "usable":
      return { text: "使える", tone: "muted" };
    case "checking":
      return { text: ctx.stalled ? "まだ分かりません" : "確かめています", tone: "muted" };
    case "unreachable":
      return warn(ctx.brokerDown ? "今は使えるか分かりません" : "server の応答を確かめられません。動いているか確かめてください");
    case "unsupported-server":
      return warn("server か center が古いので、この選択を使えません。更新するか、消してください");
    case "unknown-plugin":
      return warn("このエージェントは、今この server にありません。選び直すか、消してください");
    case "unknown-model":
      return warn("このモデルは、今この server にありません。選び直すか、消してください");
    case "out-of-scope":
      return warn("下の「使う server」に入っていません。入れるか、この選択を消してください");
    case "unreadable":
      return warn(ctx.nameless ? "上の読めない設定を消すまで、使えません" : "保存した設定を読めません。選び直すか、消してください");
    default:
      return warn(s.message ? plainText(s.message) : "この画面では分からない状態です。アプリを新しくしてください");
  }
}

/**
 * The line under the list, once: the work is not given (and nothing else runs instead). Not for usable / still unknown rows; a
 * nameless row and `brokerDown` say it in their own line.
 */
export function blockedText(rows: readonly Pick<RemoteAgentSelection, "server" | "state">[], brokerDown = false): string | null {
  if (rows.some((r) => r.server === "")) return null;
  const open = ["usable", "checking", ...(brokerDown ? ["unreachable"] : [])];
  return rows.some((r) => !open.includes(r.state)) ? "使えない選択の server には、直すまで仕事を渡しません（代わりに Claude を動かす事もしません）" : null;
}

/** Under the server choice: why the agents cannot be picked (null: they can). `rowSays`: the list already says this server is being checked. */
export function serverLine(s: Pick<RemoteAgentServer, "state" | "agents" | "message">, ctx: RowContext & { rowSays?: boolean } = {}): Line | null {
  switch (s.state as string) {
    case "known":
      return !s.agents?.length ? { text: "この server に、選べるエージェントがありません", tone: "warning" } : null;
    case "checking":
      return { text: `${ctx.stalled || ctx.rowSays ? "" : "確かめています。"}答えが来ると、エージェントとモデルを選べます`, tone: "muted" };
    case "unsupported":
      return { text: "server か center が古いので、エージェントを選べません。更新すると選べます", tone: "warning" };
    case "unknown":
      return { text: ctx.brokerDown ? "今は選べません" : "server の応答を確かめられません。動いているか確かめてください", tone: "warning" };
    default:
      return { text: s.message ? plainText(s.message) : "この画面では分からない状態です。アプリを新しくしてください", tone: "warning" };
  }
}

/** No server to pick: which of the reasons it is (the 「使う server」 setting is further down in the same dialog). */
export function noServersText(total: number, range: readonly string[] | null): string {
  if (range && !range.length) return "下の「使う server」が 1 つも選ばれていません。選んで保存すると、ここで選べます";
  if (total > 0) return "下の「使う server」で選んだ server が、今つながっていません。動いているか確かめてください";
  return "つながっている server がありません。server を動かすと選べます";
}
export const BROKER_DOWN_TEXT = "server の様子が分からず、仕事を渡せません。agent-messenger が動いているか確かめてください";
/** The checks gave up: who did not answer. */
export const stalledText = (names: readonly string[]): string => `${[...new Set(names)].join("、") || "server"} から答えが来ません`;

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/**
 * No answer of the center came back: it is not known whether it took the request. The connection was cut (`つながらない: Failed to fetch`),
 * or something in between answered for it (the web backend's 502, a proxy's page: an HTTP 5xx without the center's own error code).
 */
export function isCut(e: unknown): boolean {
  const { code, status } = (e ?? {}) as { code?: unknown; status?: unknown };
  if (code !== undefined) return false;
  if (typeof status === "number" && status >= 500) return true;
  return /^(つながらない|Failed to fetch|Load failed|NetworkError|fetch failed)/.test(messageOf(e).replace(/^Error:\s*/, ""));
}

const SAVE_REFUSED: Record<string, string> = {
  unreachable: "server の応答を確かめられません。動いているか確かめて、もう一度保存してください",
  "unsupported-server": "server か center が古いので、この選択を使えません。更新してください",
  "unknown-plugin": "このエージェントは、今この server にありません。選び直してください",
  "unknown-model": "このモデルは、今この server にありません。選び直してください",
  "out-of-scope": "この session の「使う server」に入っていません。下の「使う server」に入れてください",
};
export function saveErrorText(e: unknown): string {
  if (isCut(e)) return "center につながらず、保存できたか分かりません。もう一度保存してください";
  const m = messageOf(e);
  return `保存していません。${SAVE_REFUSED[kindOf(m) ?? ""] ?? plainText(m)}`;
}
export const removeErrorText = (e: unknown): string => (isCut(e) ? "center につながらず、消せたか分かりません。もう一度消してください" : `消していません。${plainText(messageOf(e))}`);
export const loadErrorText = (e: unknown): string => (isCut(e) ? "center につながらないので、読めませんでした" : `読めませんでした。${plainText(messageOf(e))}`);

// --- the conversation: why a remote_send was refused, folded to 3 lines. What to do comes first; the server's name last. ---
const SEND_REFUSED: Record<string, string> = {
  unreachable: "server が動いているか確かめて、もう一度送ってください。応答を確かめられません",
  "unsupported-server": "server か center を更新するか、設定の「リモート実行」の選択を消してください。古くて使えません",
  "unknown-plugin": "設定の「リモート実行」で選び直してください。選んだエージェントがありません",
  "unknown-model": "設定の「リモート実行」で選び直してください。選んだモデルがありません",
  "out-of-scope": "設定の「使う server」に入れてください。この session の使う server に入っていません",
  unreadable: "設定の「リモート実行」で、読めない設定を消すか、選び直してください",
  "model-conflict": "設定の「リモート実行」の選択を消すか、モデルの指定を外して送ってください。両方が指定されています",
  "settings-changed": "もう一度送ってください。確かめている間に設定が変わりました",
};
/** Two refusals of the Center carry no kind mark: known by how their sentence starts (the unit test holds them to the Center's source). */
const UNMARKED: readonly [RegExp, string][] = [
  [/^この session の servers に無い/, "out-of-scope"],
  [/^server「[^」]*」が、center が今つないでいる broker（agent-messenger）の表に居ない/, "unreachable"],
];
/** The folded reason of a failed `remote_send` (null: not one). The body itself stays as it is in the opened call. */
export function remoteSendReason(call: { name: string; input?: unknown }, result: { isError?: boolean } | undefined, body: string): string | null {
  if (!result?.isError || !/remote_send$/.test(call.name)) return null;
  const kind = kindOf(body) ?? UNMARKED.find(([re]) => re.test(plainText(body)))?.[1];
  const server = (call.input as { server?: unknown } | null | undefined)?.server;
  const at = typeof server === "string" && server ? `（${server}）` : "";
  // it may have arrived: not "send it again" alone
  if (kind === "unreachable" && /届いている事も在る/.test(body)) return `server の様子を見てから、もう一度送ってください。届いたか分かりません${at}`;
  if (kind && SEND_REFUSED[kind]) return `${SEND_REFUSED[kind]}${at}`;
  return plainText(body).split("\n").slice(0, 3).join("\n");
}

/** One Server's row of the Center's agentPluginCatalogSync (only what the line needs). */
export interface ServerPluginSync { server: string; applied?: { revision: number } | null; plugins: ReadonlyArray<{ pluginId: string; pluginVersion: string | null; state: "ready" | "preparing" | "failed"; reason: string | null }> }

/**
 * Under the agent choice: can the picked agent be started on this Server (external-plugin-catalog §5, §6)? Information only: it never stops a launch
 * (the Server prepares the plugin itself when asked). `launchV2` false = this Server does not know the new launch (the former one is used).
 * null = nothing to say (no Server picked, the Center does not tell).
 */
export function launchReadinessLine(o: { launchV2?: boolean | null; sync: readonly ServerPluginSync[] | null; server: string; pluginId: string | null }): Line | null {
  if (o.launchV2 === false) return { text: "この server は新しい起動に未対応（従来の起動で動く）", tone: "muted" };
  if (o.sync === null || !o.pluginId) return null;
  const row = o.sync.find((x) => x.server === o.server);
  if (!row || (row.applied == null && row.plugins.length === 0)) return { text: "この server の準備はまだ同期されていません（起動を送ると server が準備してから始める）", tone: "muted" };
  const p = row.plugins.find((x) => x.pluginId === o.pluginId);
  if (!p) return { text: "この server の準備はまだ同期されていません（起動を送ると server が準備してから始める）", tone: "muted" };
  if (p.state === "ready") return { text: "この server は準備済み", tone: "muted" };
  if (p.state === "preparing") return { text: "この server は準備中（初回の取得を含む。起動を送ると server が準備してから始める）", tone: "muted" };
  return { text: `この server の準備に失敗${p.reason ? `（${plainText(p.reason)}）` : ""}。起動は止めない（server が改めて準備を試みる）`, tone: "warning" };
}
