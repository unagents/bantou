// The direct entry points of the connections (#261): reading the tools of each saved connection, and running the declared tool once.
// Pure: no Vue, no `~` alias, so a test can drive it with the real Host. Reading asks for the tools only; it never calls one.
import type { McpAppToolsResult } from "./mcp-app-util";

/** `result: null` = the center does not have the API (an older center). */
export interface McpAppListState { loading: boolean; result?: McpAppToolsResult | null; error?: string }

export interface McpAppLists {
  /** Reads the tools of one connection. While a read is in progress nothing is asked again, unless `again`. */
  load(name: string, again?: boolean): Promise<void>;
  /** Reads every named connection again and forgets the ones that are no longer named. */
  loadAll(names: readonly string[]): Promise<void>;
}

/**
 * The tool lists by connection name, written into `lists` (a plain or a reactive object). Each answer stays under the name it was
 * asked for, and the newest read of a name wins: the answer of an earlier read (the settings before a save) does not replace a later one.
 * An answer for a name that was removed from `lists` in the meantime is dropped.
 */
export function createMcpAppLists(lists: Record<string, McpAppListState>, fetchTools: (name: string) => Promise<McpAppToolsResult | null>): McpAppLists {
  const seq: Record<string, number> = {};
  async function load(name: string, again = false): Promise<void> {
    if (lists[name]?.loading && !again) return;
    const mine = (seq[name] = (seq[name] ?? 0) + 1);
    lists[name] = { loading: true };
    try {
      const result = await fetchTools(name);
      if (seq[name] === mine && lists[name]) lists[name] = { loading: false, result };
    } catch (e) {
      if (seq[name] === mine && lists[name]) lists[name] = { loading: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
  async function loadAll(names: readonly string[]): Promise<void> {
    for (const k of Object.keys(lists)) {
      if (names.includes(k)) continue;
      delete lists[k];
      // an answer still on its way for a forgotten name is dropped
      seq[k] = (seq[k] ?? 0) + 1;
    }
    await Promise.all(names.map((n) => load(n, true)));
  }
  return { load, loadAll };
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
