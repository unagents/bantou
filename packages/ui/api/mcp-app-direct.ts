// The direct entry points of the connections (#261): reading the tools of each saved connection, and running the declared tool once.
// Pure: no Vue, no `~` alias, so a test can drive it with the real Host. Reading asks for the tools only; it never calls one.
import type { McpAppOpenResult, McpAppTool, McpAppToolsResult } from "./mcp-app-util";

/** `result: null` = the center does not have the API (an older center). */
export interface McpAppListState { loading: boolean; result?: McpAppToolsResult | null; error?: string }

export interface McpAppLists {
  /** Reads the tools of one connection. While a read is in progress nothing is asked again, unless `again`. */
  load(name: string, again?: boolean): Promise<void>;
  /** Reads every named connection again and forgets the ones that are no longer named. */
  loadAll(names: readonly string[]): Promise<void>;
}

/**
 * The tool lists by connection name, written into `lists` (a plain or a reactive Map). Each answer stays under the name it was
 * asked for, and the newest read of a name wins: the answer of an earlier read (the settings before a save) does not replace a later one.
 * An answer for a name that was removed from `lists` in the meantime is dropped.
 * Maps, not objects: a connection may have any saved name (`__proto__`, `constructor`), which an object would mix with its inherited keys.
 */
export function createMcpAppLists(lists: Map<string, McpAppListState>, fetchTools: (name: string) => Promise<McpAppToolsResult | null>): McpAppLists {
  const seq = new Map<string, number>();
  const next = (name: string): number => {
    const n = (seq.get(name) ?? 0) + 1;
    seq.set(name, n);
    return n;
  };
  async function load(name: string, again = false): Promise<void> {
    if (lists.get(name)?.loading && !again) return;
    const mine = next(name);
    lists.set(name, { loading: true });
    try {
      const result = await fetchTools(name);
      if (seq.get(name) === mine && lists.has(name)) lists.set(name, { loading: false, result });
    } catch (e) {
      if (seq.get(name) === mine && lists.has(name)) lists.set(name, { loading: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  async function loadAll(names: readonly string[]): Promise<void> {
    for (const k of [...lists.keys()]) {
      if (names.includes(k)) continue;
      lists.delete(k);
      // an answer still on its way for a forgotten name is dropped
      next(k);
    }
    await Promise.all(names.map((n) => load(n, true)));
  }
  return { load, loadAll };
}

/**
 * Whether the answer of this open still declares what the settings button was drawn from: the same settings of the connection
 * (configHash) and the same tool, still a direct entry point, still allowed, with the same UI resource. False = the declared tool is
 * not run by itself (the list is older than the connection).
 */
export function mcpAppDirectStillDeclared(
  listed: McpAppToolsResult | null | undefined,
  tool: Pick<McpAppTool, "name" | "uiResourceUri">,
  open: Pick<McpAppOpenResult, "configHash" | "tool">,
): boolean {
  const t = open.tool;
  if (!listed || listed.status !== "OK" || !t) return false;
  if (open.configHash !== listed.configHash) return false;
  return t.name === tool.name && t.globalEntrypoint === true && t.allowed === true && !!t.uiResourceUri && t.uiResourceUri === tool.uiResourceUri;
}

/** One run per open: the first call runs `fn`, every later one (a View that initializes again, a redraw) does nothing. */
export function mcpAppOnce(): (fn: () => void) => void {
  let ran = false;
  return (fn) => {
    if (ran) return;
    ran = true;
    fn();
  };
}
