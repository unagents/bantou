/**
 * codex の会話の session の起動の中身（計画の単位 X4）。
 * 今の codex の TUI の起動（agents/codex/launch.ts の LaunchPlan）から、`codex app-server` に渡す物だけを抜き出す。
 *   渡す: 実行 file・env（CODEX_HOME・名前つきの agent の env・BANTOU_SESSION_TOKEN 等）・cwd・model（thread/start の model）・
 *         `-c` の設定（developer_instructions・mcp_servers.*・shell_environment_policy.*）。
 *   渡さない（TUI だけの物）: `resume <id>`（thread/resume で戻る）・--no-daemon・-C（thread の cwd）・-m（thread の model）・
 *         --add-dir・-s・-a（thread の approvalPolicy・sandbox）・`-c tui.*`・`-c check_for_update_on_startup`・`-- <指示>`（最初の発言）。
 * 信頼の記録: `<CODEX_HOME>/config.toml` の `[projects."<絶対 path>"]` の `trust_level = "trusted"`（祖先を含む）。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AskForApproval, SandboxMode } from "./app-server-types.js";

/**
 * permission mode → thread/start の approvalPolicy・sandbox（center の supervisor から移した）。
 * claude の default は編集もコマンドも問うので、codex では問いの多い untrusted に寄せる。acceptEdits（編集は問わない）は on-request。
 */
export const PERMISSION_MODE_TO_CODEX: Record<string, { approvalPolicy: AskForApproval; sandbox: SandboxMode }> = {
  default: { approvalPolicy: "untrusted", sandbox: "workspace-write" },
  acceptEdits: { approvalPolicy: "on-request", sandbox: "workspace-write" },
  plan: { approvalPolicy: "on-request", sandbox: "read-only" },
  bypassPermissions: { approvalPolicy: "never", sandbox: "danger-full-access" },
};

/** TUI だけの `-c` の key（app-server には渡さない） */
const TUI_ONLY_CONFIG = [/^tui\./, /^check_for_update_on_startup$/];

/** `-c` の key が TUI だけの物か（app-server には渡さない）。 */
export const isTuiOnlyCodexConfig = (key: string): boolean => TUI_ONLY_CONFIG.some((r) => r.test(key));

/**
 * codex の型付きの起動 option（Issue #126）。TUI の起動の組み立て（tui/launch.ts）が argv と同時に作る。
 * app-server の道は argv を読み直さず、これを変換する。
 */
export interface CodexLaunchOptions {
  kind: "codex";
  /** thread/start の model（TUI の `-m` と同じ値）。 */
  model?: string;
  /** app-server へ渡す `-c` の設定（`key=value`。TUI だけの key は含まない。並びは TUI の argv と同じ）。 */
  config: string[];
  /** 許可の方式（center の permission mode）。会話の道が codexPermissionOf で thread/start の approvalPolicy・sandbox に写す。TUI の argv（固定の `-s`・`-a`）には使わない。 */
  permissionMode?: string;
  /** 参照フォルダ（TUI の `--add-dir` と同じ値・同じ並び）。会話の道は writableRoots にする。 */
  addDirs?: string[];
  /** 利用者の codex の設定（config.toml の sandbox_workspace_write.network_access）が true の時だけ載せる。起動の組み立てが起動する env の CODEX_HOME から 1 回読む。会話の道は turn/start の sandboxPolicy の networkAccess に写す。 */
  workspaceWriteNetworkAccess?: boolean;
}

/** 起動 option → app-server の `-c` の引数と model。option が無い時は空。 */
export function codexAppServerOf(o: CodexLaunchOptions | undefined): { extraArgs: string[]; model?: string } {
  return { extraArgs: (o?.config ?? []).flatMap((kv) => ["-c", kv]), ...(o?.model ? { model: o.model } : {}) };
}

/** TUI の codex の既定の許可（launch.ts の `-s workspace-write -a on-request`）。 */
export const CODEX_DEFAULT_PERMISSION: { approvalPolicy: AskForApproval; sandbox: SandboxMode } = { approvalPolicy: "on-request", sandbox: "workspace-write" };

/** permission mode → thread/start の approvalPolicy・sandbox（写しに無い mode は TUI と同じ既定）。 */
export const codexPermissionOf = (mode: string | undefined): { approvalPolicy: AskForApproval; sandbox: SandboxMode } =>
  (mode ? PERMISSION_MODE_TO_CODEX[mode] : undefined) ?? CODEX_DEFAULT_PERMISSION;

/** `<codexHome>/config.toml` の信頼済みの projects の path（無い・読めなければ空）。本文は解かず、`[projects."…"]` の table の trust_level だけを見る。 */
export function readCodexTrustedProjects(codexHome: string): Set<string> {
  const out = new Set<string>();
  let text: string;
  try {
    text = readFileSync(join(codexHome, "config.toml"), "utf8");
  } catch {
    return out;
  }
  let current: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      const m = /^\[\s*projects\s*\.\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*\]$/.exec(line);
      current = m ? (m[1] !== undefined ? m[1].replace(/\\(["\\])/g, "$1") : m[2]!) : null;
      continue;
    }
    if (current === null) continue;
    const t = /^trust_level\s*=\s*["']([^"']*)["']/.exec(line);
    if (t && t[1] === "trusted") out.add(current);
  }
  return out;
}

/**
 * `<codexHome>/config.toml` の `sandbox_workspace_write.network_access`（無い・読めない・形が違えば undefined = codex の既定）。
 * readCodexTrustedProjects と同じく本文は解かず、`[sandbox_workspace_write]` の table の行と、table の外の dotted key だけを見る。
 */
export function readCodexWorkspaceWriteNetworkAccess(codexHome: string): boolean | undefined {
  let text: string;
  try {
    text = readFileSync(join(codexHome, "config.toml"), "utf8");
  } catch {
    return undefined;
  }
  let table: string | null = "";
  let out: boolean | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (line.startsWith("[")) {
      const m = /^\[\s*([A-Za-z0-9_.\s-]+?)\s*\]$/.exec(line);
      table = m ? m[1]!.replace(/\s+/g, "") : null;
      continue;
    }
    const key = table === "sandbox_workspace_write" ? /^network_access\s*=\s*(true|false)\b/ : table === "" ? /^sandbox_workspace_write\s*\.\s*network_access\s*=\s*(true|false)\b/ : null;
    const m = key?.exec(line);
    if (m) out = m[1] === "true";
  }
  return out;
}

/** codex の側の記録で信頼済みか（祖先を含む） */
/** selfAndAncestors = dir とその祖先の一覧（center の launch-gate の物を deps で受ける）。 */
export function codexTrusts(trusted: ReadonlySet<string>, dir: string, selfAndAncestors: (dir: string) => string[]): boolean {
  return selfAndAncestors(dir).some((d) => trusted.has(d));
}
