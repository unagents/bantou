export const DEFAULT_BROKER = {
  port: 7901,
  bind: "127.0.0.1",
  discovery: "on",
  token: "",
} as const;

/** worker の bash 道具の受け口（MCP）。既定は固定 port（worker は server の再起動をまたいで生きうるので、変わらない値にする）。 */
export const DEFAULT_MCP = {
  port: 7902,
  bind: "127.0.0.1",
} as const;

/**
 * 自己更新。spec は取得元（{version} を版に置き換えて npx の --package に渡す）。
 * checkIntervalMs は最新版を見る間隔、maxWaitMs は動いている worker を待つ上限（越えたら残りを止めて進む。既定は claude の 1 run の上限と同じ 30 分）。
 */
export const DEFAULT_UPDATE = {
  spec: "bantou@{version}",
  checkIntervalMs: 600_000,
  maxWaitMs: 1_800_000,
} as const;

/** 名前の prefix（英小文字・数字 1〜16 文字）。 */
export const NAME_PREFIX_PATTERN = /^[a-z0-9]{1,16}$/;

/** `claude --permission-mode` の選択肢。 */
export const PERMISSION_MODES = [
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "manual",
  "dontAsk",
  "plan",
] as const;

/** 同時に動かす worker の数の既定（CPU 数に依らない固定値）。 */
export const DEFAULT_MAX_PARALLEL = 6;
/** 同時に動かす worker の数の上限（config.json と center からの指示の両方）。 */
export const MAX_PARALLEL_LIMIT = 32;

export const DEFAULT_SESSION = {
  claude: "claude",
  permissionMode: "auto",
  timeoutMs: 1_800_000,
  allowedTools: [] as string[],
  disallowedTools: [] as string[],
  extraArgs: [] as string[],
  capBashSandbox: false,
  env: {} as Record<string, string>,
};

/** server が組む MCP の名前（追加の道具は同名にできない）。 */
export const RESERVED_MCP_NAMES = ["bantou", "openspec"] as const;

export const DEFAULT_AGENTS_ALLOWED: readonly string[] = ["claude"];
