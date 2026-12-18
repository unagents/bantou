// 名前つきの agent（置き場・共通物・版・login）の、claude の分の記述。本体は registry の記述表を通して使う。
import { homedir } from "node:os";
import { join } from "node:path";
import { findAuthUrl, isAuthUrl } from "./auth-url.js";
import type { AgentDescriptor, AgentLoginSpec } from "../descriptor.js";

export function parseClaudeVersion(out: string): string | null {
  if (!out.includes("(Claude Code)")) return null;
  const m = /(\d+\.\d+\.\d+)/.exec(out);
  return m ? m[1]! : null;
}

export const CLAUDE_HOME: AgentDescriptor["home"] = {
  envName: "CLAUDE_CONFIG_DIR",
  defaultDir: (env) => env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
};

export const CLAUDE_SHARED: AgentDescriptor["shared"] = {
  entries: ["skills", "commands", "agents", "plugins", "output-styles", "CLAUDE.md", "projects", "todos"],
  former: ["settings.json"],
};

/** 最小の版は部品としては決めない（今の center には claude の最小の版の定数が無い）。 */
export const CLAUDE_VERSION: AgentDescriptor["version"] = { marker: "(Claude Code)", parse: parseClaudeVersion, min: null };

function fallbackVisitUrl(text: string): string | undefined {
  const i = text.indexOf("visit:");
  if (i < 0) return undefined;
  const m = /https:\/\/\S+/.exec(text.slice(i));
  return m && isAuthUrl(m[0]) ? m[0] : undefined;
}

/** `claude auth login --claudeai` / `auth status --json` / `auth logout`。 */
export const CLAUDE_LOGIN: AgentLoginSpec = {
  statusArgs: ["auth", "status", "--json"],
  loginArgs: ["auth", "login", "--claudeai"],
  logoutArgs: ["auth", "logout"],
  readStatus(code, out) {
    // json の loggedIn だけを読む（他の項目は保持しない）。json が読めなければ終了 code
    let logged: unknown;
    try { logged = (JSON.parse(out) as { loggedIn?: unknown }).loggedIn; } catch { logged = undefined; }
    if (logged === true) return "OK";
    if (logged === false) return "NONE";
    return code === 0 ? "OK" : code === 1 ? "NONE" : "UNKNOWN";
  },
  stripEnv: () => false,
  flow: "paste-code",
  findUrl: (tail) => findAuthUrl(tail) ?? fallbackVisitUrl(tail),
};
