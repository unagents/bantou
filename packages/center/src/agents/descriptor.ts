import type { KurocoAgentChoice } from "./kuroco-conversation.js";
import type { JaiUsageReport } from "@agent-hand/bantou-agent-bridge/plugins/jai-usage";
import type { ClaudeAdapterDeps } from "./claude/adapter.js";
import type { Logger } from "../log.js";
import type { AgentWording } from "./wording.js";
import type { AgentCapabilityTable, AgentId, AgentLaunchOptions, InteractiveAgentAdapter } from "./types.js";
import type { AskBroker } from "../conversation/ask-broker.js";
import type { BufferBudget } from "../conversation/buffer-budget.js";
import type { ConversationHub } from "../conversation/conversation-hub.js";
import type { ConversationSupervisor, SupervisorState } from "../conversation/conversation-supervisor.js";
import type { InteractiveDeps as ClaudeInteractiveDeps } from "@agent-hand/bantou-agent-bridge/plugins/claude/interactive";
import type { CodexInteractiveDeps } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import type { ProcessGuard } from "../conversation/process-guard.js";
import type { JaiConversationSupervisorOptions } from "./jai/supervisor.js";

/** test 用の差し替え（sessions の opts.conversation の形のまま。部品は自分の鍵だけ読む）。 */
export interface ConversationOverrides {
  claudePath?: string;
  prefixArgs?: string[];
  driverFactory?: ClaudeInteractiveDeps["driverFactory"];
  codexPath?: string;
  codexPrefixArgs?: string[];
  codexDriverFactory?: CodexInteractiveDeps["driverFactory"];
  jaiPath?: string;
  jaiPrefixArgs?: string[];
  jaiDriverFactory?: JaiConversationSupervisorOptions["driverFactory"];
  /** Kuroco の SDK の Model で動かす時の、採用した agent 名・model の key（Issue #135。配置・設定は管理側）。在る時だけ claude・codex の会話がこの実行を使う。 */
  kuroco?: KurocoAgentChoice;
}

/** 会話の道の supervisor を作る時に本体が渡す物。部品は要る物だけ使う。 */
export interface ConversationCreateInput {
  session: string;
  askBroker: AskBroker;
  /** 起こす前の関門（B21）。 */
  preflight?: (signal: AbortSignal) => Promise<{ ok: true } | { ok: false; reason: string }>;
  guard: ProcessGuard;
  hub: ConversationHub;
  budget: BufferBudget;
  /** 起動の組み立て（conversationLaunch）の実行 file と型付きの option。無い時は部品の既定で起こす。argv は運ばない（Issue #126）。 */
  launch?: { command: string; options?: AgentLaunchOptions };
  cwd: string;
  env: NodeJS.ProcessEnv;
  permissionMode: string;
  /** center の設定の実行 file（remoteControl.claude。既定の部品だけが使う）。 */
  configuredExecutable?: string;
  /** session の置き場（<workspace>/<session>）。無ければ添付・送った発言の記録を持たない。 */
  sessionDir?: string;
  /** 参照フォルダ（TUI の `--add-dir`）。使う部品だけが呼ぶ。 */
  addDirs(): string[];
  resumeSessionId?: string;
  /** 起動後に送る最初の発言（B12）と、その結末。 */
  firstMessage?: { text: string };
  onFirstMessage?: (sent: boolean) => void;
  onStateChange: (state: SupervisorState, prev: SupervisorState, cause?: "output") => void;
  onRestart: (info: { attempt: number; sessionId: string | null }) => void;
  onSessionId: (id: string, prev: string | null) => void;
  /** JAI だけ: 使用量の知らせ（agent-bridge の実行子が取る。使用量の経路だけへ渡し、会話の hub には入れない）。 */
  onJaiUsage?: (r: JaiUsageReport) => void;
  log: (msg: string) => void;
  overrides?: ConversationOverrides;
}

/** 実行 file の確かめの結果。 */
export type AgentProbe = { ok: true; path: string; source: string } | { ok: false; reason: string };

/** adapter を作る時に本体が渡す物（今は claude の部品が要る物と同じ。他の部品は要る物だけ使う）。 */
export type AgentAdapterDeps = ClaudeAdapterDeps;

/** 画面上の login（名前つきの agent）の、種類ごとの引数と読み方。 */
export interface AgentLoginSpec {
  statusArgs: readonly string[];
  loginArgs: readonly string[];
  logoutArgs: readonly string[];
  /** status の終了 code と stdout から、login 済みかを読む。 */
  readStatus(code: number | null, out: string): "OK" | "NONE" | "UNKNOWN";
  /** 親の env から、この種類だけ追加で除く名前（共通の除外は本体が行う）。 */
  stripEnv(key: string): boolean;
  /** paste-code = 画面の URL を開き、出た code を stdin に入れる。device-code = 画面の URL と code を browser に入れる。 */
  flow: "paste-code" | "device-code";
  /** 出力の末尾から認証の URL を拾う。 */
  findUrl(tail: string): string | null | undefined;
}

/**
 * 設定画面に出す、部品ごとの項目（docs/jai-integration-design.md 4 章）。値は SavedSession.agentConfig[key] に入る。
 * choices = 選べる値（null = 選択肢を持たない。画面は自由入力にする）。applies = いつ効くか。
 */
export interface AgentOptionSpec {
  key: string;
  label: string;
  kind: "text" | "select";
  choices: readonly { value: string; label: string }[] | null;
  /** 入力欄の助けの文。無ければ null。 */
  help: string | null;
  applies: "next-launch" | "live";
}

/** どの部品も持つ項目: model（画面は専用の欄で扱う）。 */
export const MODEL_OPTION: AgentOptionSpec = { key: "model", label: "model", kind: "text", choices: null, help: null, applies: "next-launch" };

/**
 * 部品の種類ごとの記述（docs/jai-integration-design.md 2 章）。本体は種類の名前で分岐せず、この表と能力を見る。
 * 部品を足す時は registry.ts の配列に 1 件足す。
 */
export interface AgentDescriptor {
  id: AgentId;
  capabilities: AgentCapabilityTable;
  /** 画面・知らせの語。 */
  wording: AgentWording;
  createAdapter(deps: AgentAdapterDeps): InteractiveAgentAdapter;
  /**
   * 実行 file の確かめ。null = 確かめない（常に選べる。実行 file は本体が別に決めて渡す = 既定の部品）。
   * 投げてもよい（呼ぶ側が「確かめられない」の理由にする）。
   */
  probe: ((log: Logger) => Promise<AgentProbe>) | null;
  /** login の置き場。envName = 置き場を渡す env の名前（null = env で渡さない）。defaultDir = 既定の置き場。 */
  home: { envName: string | null; defaultDir(env: NodeJS.ProcessEnv): string };
  /** 名前つきの agent の置き場に、既定の置き場への symlink を張る共通物。former = 前の版が張っていた物（link だけ外す）。 */
  shared: { entries: readonly string[]; former: readonly string[] };
  /** `--version` の読み方。marker = 出力に在るはずの印（理由の文に出す）。min = 最小の版（null = 部品としては決めない）。 */
  /** read = `--version` を持たない実行 file の版の読み方（JAI の橋の hello）。在れば `--version` と parse の代わりに使う。理由に path の値は入れない。 */
  version: { marker: string; parse(out: string): string | null; min: string | null; read?(path: string): Promise<{ ok: true; version: string } | { ok: false; reason: string }> };
  /** 画面上の login。null = bantou から login を扱わない。 */
  login: AgentLoginSpec | null;
  /** 会話の道の supervisor を作る。null = 会話の表示を持たない（capabilities.conversation と揃える）。 */
  createConversation: ((input: ConversationCreateInput) => ConversationSupervisor) | null;
  /**
   * 起動前の関門で、部品が自分の記録に持つ「信頼した dir」を使う時の読み方（env は起動の env）。
   * null = center の信頼の記録だけで見る。undefined を返す = 部品の記録を使わない。
   */
  launchTrust: ((env: NodeJS.ProcessEnv) => { trusts(dir: string): boolean; label: string } | undefined) | null;
  /** 設定画面に出す項目（agentConfig の鍵）。ここに無い鍵は保存を断る。 */
  options: readonly AgentOptionSpec[];
}
