// The auth view of one opened MCP App (docs/design/mcp-apps-host.md): the window of the app that shows an outside auth page.
// One window at a time, closed when the request ends; after the end nothing more is opened. A window the user closed is only
// forgotten: the request ends by the App's own answer or by closing the App, never by the window.

/** What the shell offers (Platform.authWebview): `open` answers the label of the window, `onClosed` tells every auth window that went away. */
export interface McpAppAuthWebview {
  open(href: string): Promise<string>;
  close(label: string): Promise<void>;
  onClosed(handler: (label: string) => void): Promise<() => void>;
}

export interface McpAppAuthView {
  /** Opens the auth window for href (the one before it is closed). Throws when there is no auth view or the request has ended. */
  open(href: string): Promise<void>;
  /** The request ended: the window is closed, and nothing more is opened. */
  end(): void;
}

const REFUSED = "認可用の窓を開けない";

export function createMcpAppAuthView(webview: McpAppAuthWebview | undefined): McpAppAuthView {
  let current: string | null = null;
  let ended = false;
  let unlisten: (() => void) | null = null;
  const closeView = () => {
    const label = current;
    current = null;
    unlisten?.();
    unlisten = null;
    if (label) void webview?.close(label).catch(() => {});
  };
  return {
    open: async (href) => {
      if (!webview || ended) throw new Error(REFUSED);
      closeView();
      const label = await webview.open(href);
      if (ended) {
        void webview.close(label).catch(() => {});
        throw new Error(REFUSED);
      }
      current = label;
      const un = await webview.onClosed((gone) => {
        if (gone !== label || current !== label) return;
        current = null;
        unlisten?.();
        unlisten = null;
      });
      // The request ended, the window went away or another one was opened while the listener was being set.
      if (current === label && !unlisten) unlisten = un;
      else un();
    },
    end: () => {
      ended = true;
      closeView();
    },
  };
}
