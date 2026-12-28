export interface SessionConfig {
  /** claude 実行ファイル。 */
  claude: string;
  /** `--permission-mode` に渡す値。 */
  permissionMode: string;
  /** 1 回の実行の打ち切り時間（ms）。 */
  timeoutMs: number;
  /** 空でなければ `--allowedTools`。 */
  allowedTools: string[];
  /** 空でなければ `--disallowedTools`。 */
  disallowedTools: string[];
  /** `--` の前にそのまま付ける追加引数。 */
  extraArgs: string[];
  /** true なら worker の `claude -p` の Bash sandbox を claude の設定のまま（有効だと、sandbox 下の Bash が起動した子は、その Bash を持つ claude の終了で消える。server が cap を起こしていた時の実測で、worker では未計測）。false（既定）は `--settings` に `{"sandbox":{"enabled":false}}` を入れて切る。どちらでも `--settings` に remember の plugin を切る enabledPlugins が入る。 */
  capBashSandbox: boolean;
  /** 同時に動かす worker の数（reply の起こし直しも数える）。効いている値（config.json の値、無ければ既定 6）。 */
  maxParallel: number;
  /** config.json の session.maxParallel（無ければ null）。 */
  maxParallelSetting?: number | null;
  /** spawn する claude に追加で渡す環境変数。自身の環境変数に上書きで合成する。 */
  env: Record<string, string>;
}

export type ExtraMcpTarget = "cap" | "worker";

/** 追加の stdio MCP の道具（手元で動く物）。鍵を要する接続は扱わない。 */
export interface ExtraMcpServer {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** 載せる側。省略は両方。 */
  targets: ExtraMcpTarget[];
}

export interface Config {
  /** workspace フォルダの絶対パス。 */
  workspace: string;
  /** 内蔵 messenger broker の設定。 */
  broker: { port: number; bind: string; discovery: "on" | "off"; token: string };
  /** worker の bash 道具の受け口（MCP over HTTP、/mcp）。 */
  mcp: { port: number; bind: string };
  /** headless 実行（claude -p）の設定。 */
  session: SessionConfig;
  /** 自己更新の設定。 */
  update: { spec: string; checkIntervalMs: number; maxWaitMs: number };
  /** agent-messenger に登録する名前の prefix。起動 option --name-prefix が優先。 */
  namePrefix?: string;
  /** worker に載せる追加の stdio MCP。name → 定義。 */
  extraMcp?: Record<string, ExtraMcpServer>;
  /** openspec-mcp の URL（http）。無ければ worker の mcp-config に openspec を足さない。 */
  openspecUrl?: string;
  /** この server が動かしてよい agent（plugin id）。既定は ["claude"]。Codex・JAI はここに書いた時だけ動く（center からは変えられない）。 */
  agents?: { allowed: string[] };
}
