// 名前つきの agent（置き場・共通物・版・login）の、codex の分の記述。本体は registry の記述表を通して使う。
import { homedir } from "node:os";
import { join } from "node:path";
import { CODEX_MIN_VERSION, parseCodexVersion } from "./path.js";
import type { AgentDescriptor, AgentLoginSpec } from "../descriptor.js";

export const CODEX_HOME: AgentDescriptor["home"] = {
  envName: "CODEX_HOME",
  defaultDir: (env) => env.CODEX_HOME || join(homedir(), ".codex"),
};

export const CODEX_SHARED: AgentDescriptor["shared"] = {
  entries: ["prompts", "skills", "AGENTS.md"],
  former: ["config.toml"],
};

export const CODEX_VERSION: AgentDescriptor["version"] = {
  marker: "codex-cli",
  parse: (out) => (out.includes("codex-cli") ? parseCodexVersion(out) : null),
  min: CODEX_MIN_VERSION,
};

const OPENAI_URL_RE = /https:\/\/(?:[a-z0-9-]+\.)*openai\.com\/[A-Za-z0-9._~\/?=&%-]*/;

/** `codex login --device-auth` / `login status` / `logout`。 */
export const CODEX_LOGIN: AgentLoginSpec = {
  statusArgs: ["login", "status"],
  loginArgs: ["login", "--device-auth"],
  logoutArgs: ["logout"],
  readStatus: (code) => (code === 0 ? "OK" : code === 1 ? "NONE" : "UNKNOWN"),
  stripEnv: (k) => /^CODEX_/.test(k) || k === "OPENAI_API_KEY",
  flow: "device-code",
  findUrl(tail) {
    const m = OPENAI_URL_RE.exec(tail);
    return m ? m[0].replace(/[.,)]+$/, "") : undefined;
  },
};
