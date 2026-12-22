/**
 * 起動の型付き option（Issue #126）。
 * 起動の組み立て（adapter.buildLaunch）が 1 回だけ解決して LaunchPlan.options に載せ、conversationLaunch の戻り → ConversationCreateInput.launch で運ぶ。
 * 会話の道・一時チャットはこれを各 CLI / SDK の入力へ変換するだけにする（argv を作ってから読み直さない）。
 * 鍵の実値は入れない（env だけ。MCP の定義は env の名前の参照のまま）。
 */
import type { CodexLaunchOptions } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import type { JaiStartParams } from "./jai/supervisor.js";

export type { CodexLaunchOptions };

/** claude の起動 option（TUI の argv と stream の argv の両方の元）。 */
export interface ClaudeLaunchOptions {
  kind: "claude";
  permissionMode: string;
  model?: string;
  /** system 指示 + 利用者の追加指示（連結済み）。 */
  appendSystemPrompt?: string;
  /** 参照フォルダの plugin の dir。 */
  pluginDirs?: string[];
  /** `--mcp-config` の中身。無ければ付けない。 */
  mcpConfig: Record<string, unknown> | null;
  /** `--settings` の中身（TUI の物。statusLine を含む。stream へは statusLine を除いて渡す）。 */
  settings: Record<string, unknown> | null;
}

/** JAI の起動 option（SDK の子へ start の frame で渡す中身）。 */
export interface JaiLaunchOptions {
  kind: "jai";
  start: JaiStartParams;
}

export type AgentLaunchOptions = ClaudeLaunchOptions | CodexLaunchOptions | JaiLaunchOptions;
