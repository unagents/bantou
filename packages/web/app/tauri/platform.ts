import type { UnlistenFn } from "./transport";

// Browser side of the platform seam (desktop: packages/desktop/src/tauri/platform.ts). Capabilities that belong to the
// desktop shell (updater, file drop, file watching) are absent here, not emulated.

/** The shape the shared code reads from a desktop update; the web never finds one. */
export interface Update {
  version: string;
  downloadAndInstall(onProgress?: (event: DownloadProgress) => void): Promise<void>;
}

export type DownloadProgress =
  | { event: "Started"; data: { contentLength?: number } }
  | { event: "Progress"; data: { chunkLength: number } }
  | { event: "Finished" };

export interface Platform {
  /** Whether this shell can run a center of its own (the settings dialog's start switch, port, IP, status). The web cannot. */
  readonly centerSidecar?: boolean;
  checkForUpdate(): Promise<Update | null>;
  downloadAndInstall(update: Update, onProgress?: (event: DownloadProgress) => void): Promise<void>;
  relaunch(): Promise<void>;
  /** Open an http(s) URL (already checked by the caller) in the default browser. */
  openExternal(href: string): Promise<void>;
  /** Files dropped on the window: `position` is in physical pixels. */
  onFilesDropped(handler: (paths: string[], position: { x: number; y: number }) => void): Promise<UnlistenFn>;
  /** Pick files with the browser's file input (empty on cancel; may stay pending when the browser has no cancel event). Web only: the desktop picks paths natively. */
  pickFiles?(): Promise<File[]>;
  /** Write one line to the log file. */
  log(level: "info" | "warn" | "error", message: string): Promise<void>;
  /** The window this code runs in: its label and an event listener scoped to it. */
  currentWindow(): { label: string; listen(event: string, handler: () => void): Promise<UnlistenFn> };
  /** The auth view of the desktop shell (see the desktop's platform.ts). The web has none: an auth request's link is an error. */
  readonly authWebview?: {
    open(href: string, owner: string): Promise<string>;
    close(label: string): Promise<void>;
    onClosed(handler: (label: string) => void): Promise<UnlistenFn>;
  };
  /** The URL of the MCP Apps sandbox proxy: a host name of its own (docs/design/mcp-apps-web-settings.md). null: this Web has none, and no App is shown. */
  mcpAppSandboxUrl?(): string | null | Promise<string | null>;
}

const none: UnlistenFn = () => {};
const browserPlatform: Platform = {
  // The web backend only connects to a center that runs elsewhere (design 5.5).
  centerSidecar: false,
  // The web app is updated by the server, not by itself.
  checkForUpdate: async () => null,
  downloadAndInstall: async () => {},
  relaunch: async () => location.reload(),
  openExternal: async (href) => {
    window.open(href, "_blank", "noopener,noreferrer");
  },
  // A dropped file has no path in a browser: the terminal pane takes the File objects from the DOM drop instead.
  onFilesDropped: async () => none,
  pickFiles: () =>
    new Promise<File[]>((resolve) => {
      // Each pick keeps its own hidden input until its "change" or "cancel": a late "change" of an earlier pick still
      // brings its files (to the session it was started for), even after another pick has begun.
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = "image/png,image/jpeg,image/gif,image/webp";
      input.style.display = "none";
      input.dataset.testid = "attach-file-input";
      let settled = false;
      const done = (files: File[]) => {
        if (settled) return;
        settled = true;
        input.remove();
        resolve(files);
      };
      // A chosen file is never dropped: "change" may come seconds after the picker closes (a phone fetching or
      // converting a photo), so nothing here ends the pick on focus or on a timer.
      input.addEventListener("change", () => done(Array.from(input.files ?? [])));
      input.addEventListener("cancel", () => done([]));
      document.body.appendChild(input);
      input.click();
    }),
  log: async (level, message) => console[level](message),
  currentWindow: () => ({ label: "web", listen: async () => none }),
  mcpAppSandboxUrl: async () => {
    const r = await fetch("/api/mcp-app-sandbox", { credentials: "same-origin" });
    if (!r.ok) throw new Error("UI を隔離する origin を確かめられない");
    const { url } = (await r.json()) as { url: string | null };
    return url;
  },
};

export const getPlatform = (): Platform => browserPlatform;
