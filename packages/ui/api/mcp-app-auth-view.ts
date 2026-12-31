// The auth view of one opened MCP App (docs/design/mcp-apps-host.md): the window of the app that shows an outside auth page.
// One window at a time, closed when the request ends; after the end nothing more is opened. A window the user closed is only
// forgotten: the request ends by the App's own answer or by closing the App, never by the window.
// The View names each open with an id of its own (`auth-webview/open`); a close is honoured only for the id of the latest open.

/**
 * What the shell offers (Platform.authWebview): `open` answers the label of the window, `onClosed` tells every auth window that
 * went away. `owner` names the auth view that asks: the shell keeps one auth window for the whole app and refuses another owner.
 */
export interface McpAppAuthWebview {
  open(href: string, owner: string): Promise<string>;
  /** Fails when the window is still there. A label with no window is not a failure. */
  close(label: string): Promise<void>;
  onClosed(handler: (label: string) => void): Promise<() => void>;
}

export interface McpAppAuthView {
  /** The shell has an auth view. Without one every open fails. */
  readonly available: boolean;
  /**
   * Opens the auth window for href under the View's id (the one before it is closed first). Throws when there is no auth view,
   * the request has ended, a later open or a close of this id took its place, or a window before it could not be closed; a
   * window that arrives too late is closed.
   */
  open(id: string, href: string): Promise<void>;
  /** Closes the window of the latest open when id is its id, also one still being opened. Any other id: nothing is done. */
  close(id: string): void;
  /** The request ended: every window is closed, also one still being opened, and nothing more is opened. */
  end(): void;
}

const REFUSED = "認可用の窓を開けない";

interface View {
  label: string;
  unlisten: (() => void) | null;
}

/** `owner` is made once per auth view: letters, digits and `-`, at most 64 characters (what the shell accepts). */
export function createMcpAppAuthView(webview: McpAppAuthWebview | undefined, owner: string = crypto.randomUUID()): McpAppAuthView {
  let current: View | null = null;
  let ended = false;
  // Each open takes a number; only the latest one may keep its window.
  let latest = 0;
  // The id of the latest open, until it is closed by that id.
  let latestId: string | null = null;
  // The closes still under way. An open waits for them, so the old window is gone before the new one is made.
  let closing: Promise<void> = Promise.resolve();
  // Windows whose close failed: they may still be there. The next open and the end try them again.
  const leftover = new Set<string>();
  const close = (label: string) => {
    if (!webview) return;
    let done: Promise<void>;
    try {
      done = webview.close(label).then(
        () => {},
        () => {
          leftover.add(label);
        },
      );
    } catch {
      leftover.add(label);
      done = Promise.resolve();
    }
    closing = Promise.all([closing, done]).then(() => {});
  };
  const retry = () => {
    for (const label of [...leftover]) {
      leftover.delete(label);
      close(label);
    }
  };
  const drop = () => {
    const view = current;
    current = null;
    if (!view) return;
    view.unlisten?.();
    view.unlisten = null;
    close(view.label);
  };
  return {
    available: !!webview,
    open: async (id, href) => {
      if (!webview || ended) throw new Error(REFUSED);
      const mine = ++latest;
      latestId = id;
      const stale = () => ended || mine !== latest;
      drop();
      retry();
      await closing;
      if (stale()) throw new Error(REFUSED);
      // A window before this one is still there: a second one is not made.
      if (leftover.size > 0) throw new Error(REFUSED);
      const label = await webview.open(href, owner);
      // The request ended, a later open came or this open was closed while the window was being made: it is not kept.
      if (stale()) {
        close(label);
        throw new Error(REFUSED);
      }
      const view: View = { label, unlisten: null };
      current = view;
      let un: () => void;
      try {
        un = await webview.onClosed((gone) => {
          if (gone !== label) return;
          if (current === view) current = null;
          view.unlisten?.();
          view.unlisten = null;
        });
      } catch {
        // Without the listener the window is not kept. If it is no longer the current one, it was closed or went away already.
        if (current === view) {
          current = null;
          close(label);
        }
        throw new Error(REFUSED);
      }
      // The request ended, the window went away or another open came while the listener was being set.
      if (current === view) view.unlisten = un;
      else un();
    },
    close: (id) => {
      if (ended || latestId === null || id !== latestId) return;
      latestId = null;
      // An open of this id still under way is no longer the latest: its window is closed when it arrives.
      latest++;
      drop();
    },
    end: () => {
      ended = true;
      latestId = null;
      drop();
      retry();
    },
  };
}
