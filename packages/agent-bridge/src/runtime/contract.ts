import type { JaiUsageReport } from "../plugins/jai/context-usage.ts";
import type { AttachmentRef, RuntimeEvent } from "./events.ts";
import type { RunErrorCode } from "./errors.ts";
import type { AgentManifest, ModelCatalog } from "./manifest.ts";

/** host に依る物は全部ここから注入する（plugin は fs・child_process・console を直接使わない）。 */
export type HostFs = {
  readFile(path: string): Promise<string>;
  writeFile(path: string, data: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** 権限の bit（`mode & 0o777`。link は辿る）。無い・見られない時は null。host が持たない時は、権限を見ない。 */
  mode?(path: string): Promise<number | null>;
};
export type CliProcess = {
  stdout: AsyncIterable<string>;
  write(data: string): Promise<void>;
  kill(): Promise<void>;
  exited: Promise<number>;
};
export type CliLauncher = { launch(cmd: string, args: string[], opts: { cwd: string; env?: Record<string, string> }): Promise<CliProcess> };
export type AgentLogger = { debug(m: string, f?: unknown): void; info(m: string, f?: unknown): void; warn(m: string, f?: unknown): void; error(m: string, f?: unknown): void };
export type CredentialAdapter = { resolve(profileRef: string): Promise<{ env: Record<string, string> } | null> };
/** 許可の問い。signal は問いの取り消し。plugin が問いごとに作り、run の終了（close・abort・終端）で abort する（plugin の責任。包みは代行できない）。mode が interactive の問いだけ host に届き、それ以外は runtime の包みが deny する。 */
export type ApprovalRequest = {
  /** 相手（provider）の側の id を元にした、一意な値。Center はそのまま問いの id に使う（`#n` を足さない）。 */
  askId: string; toolName: string; input: unknown; mode: RunMode; signal: AbortSignal;
  /** 無い = permission */
  kind?: "permission" | "question" | "plan";
  /** 今後も許可する案の元（claude の permission_suggestions） */
  suggestions?: unknown;
  /** 問いの説明（Codex の問いの説明など） */
  description?: string;
  /**
   * 問いを event と同じ順で host に渡す。plugin は呼ぶ直前に `{ kind: "ask_order", askId }` を events に流す。
   * 無い時は呼んだ所ですぐ渡るので、先に出した説明の文・道具の行より前に見える事が在る。印が届く前に signal が abort された問いは、host に渡らず deny になる。
   */
  inOrder?: true;
};
/**
 * 問いの signal の reason。run・process が終わった為に取り消した（相手が問いを取り下げたのではない）時に plugin が入れる。
 * host は、取り消した人を「相手」ではなく自分（center）と記録する。無い時は相手の取り下げと見る。
 */
export const ASK_RUN_ENDED = "run_ended";
/**
 * allow の remember = 今後も許可（今の ask-broker は来た suggestions を丸ごと返す。利用者が案を選ぶ形ではないので updatedPermissions は足さない）、updatedInput = 入力の書き換え。answer は kind が question の時だけ（問い文 → 選んだ label）。
 * worker の問いは包みが全部 deny する（answer も返させない）。
 */
export type ApprovalDecision =
  | { decision: "allow"; reason?: string; remember?: boolean; updatedInput?: Record<string, unknown> }
  | { decision: "deny"; reason?: string }
  | { decision: "answer"; answers: Record<string, string | readonly string[]> };
export type ToolApproval = (req: ApprovalRequest) => Promise<ApprovalDecision>;

export type AgentDeps = {
  fs: HostFs; cli: CliLauncher; logger: AgentLogger; credentials: CredentialAdapter; approval: ToolApproval;
  /** host が実行 file の場所を決める口。null は見つからない。無ければ plugin の今の探し方。 */
  resolveExecutable?(name: string): Promise<string | null>;
};

export type ProbeHost = { platform: string; env: Record<string, string | undefined> };
/** 使えない理由は結果の error と同じ code。 */
export type ProbeResult = { available: true; version?: string; /** 実行時に変わるモデルの一覧。在れば manifest の一覧より優先。形は validateCatalog（#4）を通す */ catalog?: ModelCatalog | null } | { available: false; code: RunErrorCode; reason: string };

export type RunMode = "interactive" | "worker";
/**
 * mode は今の permissionMode の値（"default" / "acceptEdits" / "bypassPermissions" / "plan" など）をそのまま運ぶ。
 * 値の意味は plugin が決める。sandbox: undefined = plugin の既定。
 */
export type PermissionPolicy = { mode: string; allowedTools?: string[]; disallowedTools?: string[]; sandbox?: boolean };
/** 添付。Center が保存した path を渡し、読むのは plugin。image は画像として渡せる物。 */
export type RunAttachment = { ref: AttachmentRef; path: string; image: boolean };
export type RunInput = { text: string; attachments?: RunAttachment[] };

/** provider に依らない MCP server の定義。claude の JSON・codex の TOML への変換は plugin がする。 */
export type McpServerDef =
  | { name: string; type: "stdio"; command: string; args?: string[]; env?: Record<string, string> }
  | { name: string; type: "http" | "sse"; url: string; headers?: Record<string, string> };

/** plugin ごとの型付きの追加。その provider の plugin だけが読む。 */
export type ProviderOptions = {
  claude?: {
    extraArgs?: string[]; workerArgs?: string[];
    /** 対話の起動で center が組んでいる物（今の ClaudeStreamLaunchOpts）。無い項目は RunRequest の値から plugin が決める */
    pluginDirs?: string[];
    /** --mcp-config の値（JSON 文字列または path） */
    mcpConfig?: string | null;
    /** --settings の値（JSON 文字列） */
    settings?: string | null;
    appendSystemPrompt?: string;
  };
  codex?: {
    writableRoots?: readonly string[];
    workspaceWriteNetworkAccess?: boolean;
    /** 対話の app-server の起動に足す `-c` の引数（Center が TUI の起動の引数から写す物。worker は読まない） */
    extraArgs?: readonly string[];
    /** thread/resume の答えを受けた時（前の会話の取り込み用。取り込み先 hub は Center が持つ） */
    onResumed?(thread: unknown, threadId: string): void | Promise<void>;
  };
  jai?: {
    project?: string;
    agent?: string;
    /** 直近の実測の入力の知らせ（Issue #23。対話だけ）。event の列（会話の stream・履歴）には流さず、host の使用量の経路だけへ渡す */
    onUsage?(report: JaiUsageReport): void;
  };
};

/** process の知らせ。onSpawn は plugin が子を起こすたびに呼ぶ（対話の起こし直しでは複数回。worker は 1 回。同じ pid の二重は 1 回にまとめる）。onExit はその子が終わるたびに 1 回で次の onSpawn より前、最後の子の分は終端の event より前に同期で（包みが守る）。onSpawn の無い run では呼ばれない。終端の後の onSpawn・onExit は host へ届けない（logger に残す）。 */
export type RunHooks = {
  onSpawn?(proc: { pid: number; pgid: number }): void;
  /** pid はその子の pid（省略可）。今の子と違う pid の onExit は包みが捨てる。Claude・Codex の plugin は渡す */
  onExit?(pid?: number): void;
  /** log の生の行（provider の stdout の 1 行） */
  onRawLine?(line: string): void;
};

export type RunRequest = {
  mode: RunMode;
  cwd: string;
  profileRef: string;
  /** 解決済みの provider の値。catalog とは突き合わせない。null = 古い記録で指定が無い（provider の既定に任せる） */
  modelValue: string | null;
  /** 呼ぶ側が filter 済み。plugin は足し引きしない */
  env: Record<string, string>;
  /** 追加の指示（system prompt の後ろ） */
  instructions?: string;
  mcpServers?: McpServerDef[];
  /** JSON schema（worker の構造化の結果）。 */
  outputSchema?: Record<string, unknown>;
  permissionPolicy: PermissionPolicy;
  /** 続きから始める時の provider の会話の id */
  resumeRef?: string;
  /** 新しく始める時に使う会話の id（provider が指定を受けられる時） */
  newSessionId?: string;
  timeoutMs?: number;
  closeGraceMs?: number;
  /** send の返事を待つ上限（ms）。test が短くする。既定は包みの DEFAULT_SEND_TIMEOUT_MS */
  sendTimeoutMs?: number;
  providerOptions?: ProviderOptions;
  hooks?: RunHooks;
  input: RunInput;
};

/** 能力。start の戻りで確定している（後から変えない）。 */
export type HandleCapabilities = {
  interrupt: boolean;
  /** "now" = すぐ効く、"next_turn" = 次の turn から、false = 未対応（unsupported_operation） */
  setModel: "now" | "next_turn" | false;
  setPermissionMode: "now" | "next_turn" | false;
  /** busy 中の send が今の turn に入るか（false = 列に積む） */
  steer: boolean;
  /** image の添付を画像として受けるか（false = path を文に足す） */
  images: boolean;
  /** context の event を出すか */
  contextUsage: boolean;
  resume: boolean;
};

/**
 * 発言の受け取り。「渡せた」(accepted) と「始まった」(started) を分ける。
 * accepted は、相手に渡せた所ですぐ返す（相手の仕事の始まりを待たない）。Claude = 行を書けた、Codex = turn/start を出した、JAI = 子へ書けた。
 * started は最初の発言の結末と、始まらなかった時の扱いに使う。無い = 渡せた時に始まったと見なす。plugin が上限を持ち（JAI は 30 秒）、
 * 止めた・落ちた時は必ず ok:false で決着する（宙に残さない）。始まらなかった時の notice（turn_start_failed・turn_start_timeout）と status: idle は plugin が出す。
 * 順: その発言が原因の event は accepted を返した後に出す（包みも、send の返事を待つ間の event を返事の後に渡す）。
 * accepted:false は渡せなかった（plugin が上限を持つ）。queued = 今の turn の後ろに積まれた / 割り込みで入った。
 * ref = provider の側の id（Claude の uuid、Codex の thread など。sent-log に残す）。
 */
export type SendStarted = { ok: true } | { ok: false; code: RunErrorCode; reason: string };
export type SendReceipt =
  | { accepted: true; queued: boolean; ref?: Record<string, string>; started?: Promise<SendStarted> }
  | { accepted: false; code: RunErrorCode; reason: string; /** 渡す前に中断を頼まれたので、渡さずに取りやめた */ interrupted?: true };

/**
 * plugin の責任（包みは代行しない物を含む）:
 *  - 必ず run_end を 1 回出す。close の後には何も出さない。
 *  - 終わる時に、終わりの知らせの来ていない task・tool_call を閉じる（task は notification、tool_call は tool_result）。
 *  - interactive の start は発言を受けない（input は空。空でなければ invalid_request）。起動が済んだ事は最初の `status: idle` で知らせ、それまでの send は plugin が待たせる。
 *  - 発言が無いのに相手が自分で始めた turn の status には cause: "output" を付ける。
 *  - interrupt は止める turn が無い（待機中）時、AgentRuntimeError("not_running")。発言を送った後で turn がまだ始まっていない（turn の id が決まる前）時は "turn_starting"（止める指示は届かない。呼び手は失敗として扱う）。
 */
export type AgentHandle = {
  readonly capabilities: HandleCapabilities;
  events: AsyncIterable<RuntimeEvent>;
  send(input: RunInput): Promise<SendReceipt>;
  interrupt(): Promise<void>;
  /** 使えない plugin は AgentRuntimeError("unsupported_operation") */
  setModel(modelValue: string | null): Promise<void>;
  /** mode は PermissionPolicy.mode と同じ値。使えない plugin は AgentRuntimeError("unsupported_operation") */
  setPermissionMode(mode: string): Promise<void>;
  close(): Promise<void>;
};

export type AgentInstance = {
  probe(host: ProbeHost): Promise<ProbeResult>;
  start(request: RunRequest, signal: AbortSignal): AgentHandle;
};

/** 固定 registry に載る物。`create(deps)` が実行の入口。 */
export type AgentPlugin = { manifest: AgentManifest; create(deps: AgentDeps): AgentInstance };
