// 名前つきの agent（置き場・共通物・版・login）の、codex の分の記述。本体は registry の記述表を通して使う。
import { homedir } from "node:os";
import { join } from "node:path";

/** center の AgentDescriptor の home / shared / version / login と同じ形（center の型へそのまま代入できる）。 */
export interface CodexHomeSpec { envName: string | null; defaultDir(env: NodeJS.ProcessEnv): string }
export interface CodexSharedSpec { entries: readonly string[]; former: readonly string[] }
export interface CodexVersionSpec { marker: string; parse(out: string): string | null; min: string | null }
export interface CodexLoginSpec {
  statusArgs: readonly string[];
  loginArgs: readonly string[];
  logoutArgs: readonly string[];
  readStatus(code: number | null, out: string): "OK" | "NONE" | "UNKNOWN";
  stripEnv(key: string): boolean;
  flow: "paste-code" | "device-code";
  findUrl(tail: string): string | null | undefined;
}

export const CODEX_HOME: CodexHomeSpec = {
  envName: "CODEX_HOME",
  defaultDir: (env) => env.CODEX_HOME || join(homedir(), ".codex"),
};

export const CODEX_SHARED: CodexSharedSpec = {
  entries: ["prompts", "skills", "AGENTS.md"],
  former: ["config.toml"],
};

/** 版の読み方。解析と最小の版は実行 file の解決（agents/codex/path.ts。次の回で移す）の物なので deps で受ける。 */
export const codexVersionSpec = (deps: { parseCodexVersion(out: string): string | null; minVersion: string | null }): CodexVersionSpec => ({
  marker: "codex-cli",
  parse: (out) => (out.includes("codex-cli") ? deps.parseCodexVersion(out) : null),
  min: deps.minVersion,
});

const OPENAI_URL_RE = /https:\/\/(?:[a-z0-9-]+\.)*openai\.com\/[A-Za-z0-9._~\/?=&%-]*/;

/** `codex login --device-auth` / `login status` / `logout`。 */
export const CODEX_LOGIN: CodexLoginSpec = {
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
