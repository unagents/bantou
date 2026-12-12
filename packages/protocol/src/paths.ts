/** Storage conventions (docs/protocol.md "Storage"). Pure string functions; no fs access. */

/** Data root relative to the home directory. */
export const DATA_ROOT_REL = ".local/share/bantou";

/** `<workspace-key>`: the workspace path with `/` replaced by `-`. */
export function workspaceKey(workspacePath: string): string {
  return workspacePath.replaceAll("/", "-");
}

function join(...parts: string[]): string {
  return parts.join("/").replace(/\/{2,}/g, "/");
}

/** `<home>/.local/share/bantou/<workspace-key>` */
export function bantouDir(home: string, workspacePath: string): string {
  return join(home, DATA_ROOT_REL, workspaceKey(workspacePath));
}

/** Registered sessions (roster). */
export function sessionsPath(home: string, workspacePath: string): string {
  return join(bantouDir(home, workspacePath), "sessions.json");
}
