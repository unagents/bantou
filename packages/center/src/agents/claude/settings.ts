import { HOOK_EVENTS, SYNC_HOOK_EVENTS } from "./hook-config.js";
import { selfCommand } from "../../status-line.js";

const shellQuote = (s: string, platform: NodeJS.Platform): string =>
  platform === "win32" ? `"${s.replace(/"/g, '\\"')}"` : `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * claude の statusLine.command に入れる文字列（claude が shell 経由で実行する）。
 * center 自身の `status-line` サブコマンド。token は argv に載せず、claude の env（BANTOU_SESSION_TOKEN）から子が読む。
 * bun / node / curl に依存しない（compiled の center 1 本で動く）。
 */
export function statusLineCommand(url: string, self: string[] = selfCommand(), platform: NodeJS.Platform = process.platform): string {
  return [...self, "status-line", "--url", url].map((a) => shellQuote(a, platform)).join(" ");
}

/** claude の hooks.command に入れる文字列。center 自身の `hook` サブコマンド（token は env から読む）。 */
export function hookCommand(url: string, self: string[] = selfCommand(), platform: NodeJS.Platform = process.platform): string {
  return [...self, "hook", "--url", url].map((a) => shellQuote(a, platform)).join(" ");
}

/**
 * `claude --settings` に渡す JSON 文字列。statusLine と（hookCmd があれば）hooks のキーだけを持つ（他の設定は上書きしない）。
 * hooks は利用者の hooks と足し合わされる（置き換えない）。async: true で claude の動作を待たせない（ただし Stop / StopFailure は同期。async のままだと、claude が Stop 直後に終了する時（-p）に hook が cancel され idle が届かない）。
 */
export const statusLineSettings = (command: string, hookCmd?: string): Record<string, unknown> => ({
  statusLine: { type: "command", command },
  ...(hookCmd
    ? { hooks: Object.fromEntries(HOOK_EVENTS.map((ev) => [ev, [{ hooks: [{ type: "command", command: hookCmd, ...(SYNC_HOOK_EVENTS.has(ev) ? {} : { async: true }), timeout: 10 }] }]])) }
    : {}),
});
export const statusLineSettingsJson = (command: string, hookCmd?: string): string => JSON.stringify(statusLineSettings(command, hookCmd));

