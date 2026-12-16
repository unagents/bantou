/**
 * 一時チャットへ送る利用者の発言の先頭の `/`（slash command）の扱い（純関数）。
 * claude は発言が `/` で始まると command と読み、skill・command の中の `` !`cmd` `` を PreToolUse の hook を通さずに走らせ得る。
 * 設定 disableSkillShellExecution（2.1.347 以上で知られる）で止める。この設定を知らない版では `/` の発言を全部断る。
 * 新しい版でも、権限・関門・設定・接続を変え得る組み込みの command は断る。
 */

/** disableSkillShellExecution を知っている最小の版（claude の CHANGELOG・--help・binary の表で確かめられなかったので、指示に従い 2.1.347 以上とする）。 */
export const SKILL_SHELL_SETTING_MIN_VERSION = "2.1.347";

const num = (v: string): number[] => v.split(".").map((x) => Number.parseInt(x, 10));
/** 版が最小以上か。分からない・読めない版は false（知らない版として扱う）。 */
export function knowsSkillShellSetting(version: string | null | undefined): boolean {
  if (!version || !/^\d+\.\d+\.\d+/.test(version)) return false;
  const a = num(version);
  const b = num(SKILL_SHELL_SETTING_MIN_VERSION);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i]!;
  }
  return true;
}

/** 一時チャットで断る組み込みの command（権限・関門・設定・接続・認証・作業 dir・外の service・file を変え得る物）。 */
const BLOCKED = new Set([
  "permissions", "allowed-tools", "hooks", "add-dir", "mcp", "plugin", "plugins", "config", "settings", "agents", "login", "logout",
  "init", "memory", "terminal-setup", "install-github-app", "install-slack-app", "ide", "sandbox", "output-style", "statusline",
  "vim", "export", "bug", "feedback", "upgrade", "remote-control", "rc", "teleport", "resume", "continue", "fork", "rewind", "checkpoint",
  "model", "fast", "effort", "reload-plugins", "doctor", "security-review", "pr-comments", "review", "release-notes", "migrate-installer",
  "bashes", "tasks", "loop", "schedule", "run", "ship", "steward", "update-config", "keybindings-help", "fewer-permission-prompts",
]);

/** 会話を変えるが、一時チャットでは意味が無い・使わせない物。 */
const CONVERSATION = new Set(["clear", "reset", "new", "compact", "cost", "context", "status", "help", "usage", "stats", "todos", "exit", "quit", "btw"]);

export type SlashVerdict = { ok: true } | { ok: false; reason: string };

/** 発言の先頭（空白・見えない文字を除く）が `/` か。 */
const LEAD = "^[\\s\\u200b-\\u200f\\u2028\\u2029\\u2060\\ufeff]*";
export const startsWithSlash = (text: string): boolean => new RegExp(`${LEAD}/`).test(text);

/** `/名前` の名前（`plugin:name` の形は plugin の前の部分も見る）。 */
export function slashName(text: string): string {
  const m = new RegExp(`${LEAD}/(\\S*)`).exec(text);
  return (m?.[1] ?? "").toLowerCase();
}

export function judgeSlash(text: string, claudeVersion: string | null | undefined): SlashVerdict {
  if (!startsWithSlash(text)) return { ok: true };
  if (!knowsSkillShellSetting(claudeVersion)) {
    return { ok: false, reason: "この claude の版は skill の中の command を止める設定（disableSkillShellExecution）を知らないので、一時チャットでは「/」で始まる発言を送れません。「/」を付けずに送ってください。" };
  }
  const name = slashName(text);
  const base = name.includes(":") ? name.slice(name.lastIndexOf(":") + 1) : name;
  if (BLOCKED.has(name) || BLOCKED.has(base)) return { ok: false, reason: `一時チャットでは「/${name}」は使えません（権限・設定・接続などを変え得る command です）。` };
  if (CONVERSATION.has(name) || CONVERSATION.has(base)) return { ok: false, reason: `一時チャットでは「/${name}」は使えません（会話の操作は画面で行います。閉じると会話は残りません）。` };
  return { ok: true };
}
