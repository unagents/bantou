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
  /** Pick files with the browser's file input (empty on cancel). Web only: the desktop picks paths natively. */
  pickFiles?(): Promise<File[]>;
  /** Write one line to the log file. */
  log(level: "info" | "warn" | "error", message: string): Promise<void>;
  /** The window this code runs in: its label and an event listener scoped to it. */
  currentWindow(): { label: string; listen(event: string, handler: () => void): Promise<UnlistenFn> };
}

const none: UnlistenFn = () => {};
/** How long after the window regains focus a file pick with no "change" counts as cancelled. */
export const PICK_FOCUS_GRACE_MS = 1000;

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
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = "image/png,image/jpeg,image/gif,image/webp";
      input.style.display = "none";
      input.dataset.testid = "attach-file-input";
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (files: File[]) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        window.removeEventListener("focus", onFocus);
        input.remove();
        resolve(files);
      };
      // A browser without the "cancel" event: the picker closing gives the window its focus back. If no "change"
      // follows shortly after, the pick was cancelled (so the input does not stay in the DOM, nor the caller waiting).
      const onFocus = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => done(Array.from(input.files ?? [])), PICK_FOCUS_GRACE_MS);
      };
      input.addEventListener("change", () => done(Array.from(input.files ?? [])));
      input.addEventListener("cancel", () => done([]));
      window.addEventListener("focus", onFocus);
      document.body.appendChild(input);
      input.click();
    }),
  log: async (level, message) => console[level](message),
  currentWindow: () => ({ label: "web", listen: async () => none }),
};

export const getPlatform = (): Platform => browserPlatform;
