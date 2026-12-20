import { isValidModelId, isValidPluginId } from "@agent-hand/bantou-protocol";

/**
 * session の記録の remoteAgents（リモートの Server で動かすエージェントとモデル）の読みと書き換え。
 * 読めない記録を「選択が無い」と見ない（見ると、黙って Claude が起動する）。決まりは docs/design/remote-agent-selection.md。
 */

/** 保存した、server ごとの選択（server = settings.servers と同じ識別子）。 */
export interface RemoteAgentRef {
  server: string;
  pluginId: string;
  modelId: string;
}

/** server の名前を読めた 1 件。ref が無い = その server の選択は使えない（shape = pluginId・modelId を読めない / duplicate = 同じ server の項目が 2 つ以上）。 */
export type RemoteAgentItem = { server: string; ref: RemoteAgentRef } | { server: string; ref?: undefined; why: "shape" | "duplicate" };

export interface RemoteAgentRecord {
  /** server ごとに 1 件。 */
  items: RemoteAgentItem[];
  /** どの server の物か読めない記録が在る（この session の remote の起動は全部止める）。 */
  nameless: boolean;
}

/** server の名前（と session の名前）の長さの上限（settings.servers の名前と同じ）。 */
export const NAME_MAX = 253;
const CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
/** 1〜253 文字で、制御文字を含まない。 */
export const isPlainName = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= NAME_MAX && !CONTROL.test(v);

/** 項目の server の名前。読めなければ空文字。 */
const serverOf = (entry: unknown): string => {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return "";
  const { server } = entry as { server?: unknown };
  return isPlainName(server) ? server : "";
};

/** 記録を読む（投げない）。key が無い（undefined）・空の配列だけが「選択が無い」。知らない key は見ない。 */
export function readRemoteAgents(raw: unknown): RemoteAgentRecord {
  if (raw === undefined) return { items: [], nameless: false };
  if (!Array.isArray(raw)) return { items: [], nameless: true };
  const items = new Map<string, RemoteAgentItem>();
  let nameless = false;
  for (const entry of raw as unknown[]) {
    const server = serverOf(entry);
    if (server === "") {
      nameless = true;
      continue;
    }
    const { pluginId, modelId } = entry as { pluginId?: unknown; modelId?: unknown };
    if (items.has(server)) items.set(server, { server, why: "duplicate" });
    else items.set(server, isValidPluginId(pluginId) && isValidModelId(modelId) ? { server, ref: { server, pluginId, modelId } } : { server, why: "shape" });
  }
  return { items: [...items.values()], nameless };
}

/**
 * 1 つの server の分だけを保存し直した（ref）・消した（null）記録。ほかの項目は、読めない物も知らない key も、そのまま残す。
 * server が空文字 = どの server の物か読めない記録（消すだけ）。消す物が無ければ raw をそのまま返し、空になれば undefined。
 */
export function editRemoteAgents(raw: unknown, server: string, ref: { pluginId: string; modelId: string } | null): unknown {
  // 配列でない記録は、読めない 1 項目として包んで残す（包んで読める形に変わらないように、配列に入れる）
  const list: unknown[] = raw === undefined ? [] : Array.isArray(raw) ? raw : [[raw]];
  const rest = list.filter((e) => serverOf(e) !== server);
  if (ref !== null) return [...rest, { server, pluginId: ref.pluginId, modelId: ref.modelId }];
  if (rest.length === list.length) return raw;
  return rest.length > 0 ? rest : undefined;
}

/** 渡された文字を、文・log に載せる形にする（制御文字を除き、80 文字で切る）。 */
export function brief(v: string): string {
  const s = v.slice(0, 81).replace(new RegExp(CONTROL, "g"), "?");
  return v.length > 80 ? `${s.slice(0, 80)}…（${v.length} 文字）` : s;
}
