/** claude の hooks の設定（部品の中だけで使う。本体は hook の名前を知らない）。 */

/** hook の stdin JSON に hook サブコマンドが足す、発火時刻（epoch ms）。到着順の入れ替わりで古い event が勝たないように使う。 */
export const HOOK_TS_FIELD = "bantou_ts";

/** claude の hooks に登録する event（center の `--settings` に入れる）。 */
export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "PermissionDenied",
  "Notification",
  "Stop",
  "StopFailure",
  "SubagentStart",
  "SubagentStop",
] as const;

/** async にしない event（turn の終わりは取りこぼしたくない。hook は常に exit 0 で POST も 2 秒で打ち切るので claude を長く止めない）。 */
export const SYNC_HOOK_EVENTS: ReadonlySet<string> = new Set(["Stop", "StopFailure"]);
