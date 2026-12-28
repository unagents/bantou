import { mkdir, rename, rm } from "node:fs/promises";
import { collapseSessionRows, isOldConversation, moveRow, noteOldConversation, type AgentDeleteHandover, type Move, type SessionRow } from "./agent-delete-handover.js";
import { claudeTranscriptOutputsAsync, createAttachmentMatcher, findClaudeTranscript, hubIsEmpty, importHistoryIfEmpty, latestClaudeSessionId, readTranscriptTailAsync } from "./conversation/history-import.js";
import { readSent } from "./conversation/sent-log.js";
import { AGENT_GONE, type PickResult } from "./named-agents.js";
import { turnErrorText, type NamedLaunch, type NamedResolve } from "./remote-control.js";
import { errorClassOf } from "./agents/codex/rollout.js";
import { modelRefusalTextFromToken } from "@agent-hand/bantou-agent-bridge/plugins/claude";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import { createBufferBudget, type BufferBudget } from "./conversation/buffer-budget.js";
import { createConversationHub, type ConversationHub } from "./conversation/conversation-hub.js";
import { closeOpenTurn } from "./conversation/interrupted-turn.js";
import { editRemoteAgents, readRemoteAgents, type RemoteAgentRecord, type RemoteAgentRef } from "./remote-agent-record.js";
import { createProcessGuard, lockFileIn, type ProcessGuard } from "./conversation/process-guard.js";
import { createConversationAgentEvents } from "./conversation/agent-events.js";
import type { CodexInteractiveDeps } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import { createAskBroker, type AskBroker } from "./conversation/ask-broker.js";
import { createTempChats, type TempChats } from "./temp/temp-chats.js";
import type { TempTraceStore } from "./temp/temp-registry.js";
import { isTempKey } from "./temp/types.js";
import { createTrustStore, runLaunchGate, type TrustStore } from "./conversation/launch-gate.js";
import type { AgentEvent } from "./agents/types.js";
import type { ConversationSupervisor, SupervisorState } from "./conversation/conversation-supervisor.js";
import type { NormalizedOutput } from "./conversation/normalize.js";
import { projectSchema, PERMISSION_MODES, type Config, type ProjectConfig } from "./config.js";
import { MODEL_MAX_LENGTH, MODEL_PATTERN } from "@agent-hand/bantou-agent-bridge/runtime";
import { isLegacyEntry, migrateEntry, type LegacyCtx } from "./mcp-legacy.js";
import { assertCenterOnly, CENTER_SERVERS_ERROR, composeAddDirs, composeInstructions, composeOutputStyle, composeServers, mergeSettings, projectSettingsPatchSchema, readCenterSettings, readCoordinator, readSettings, settingsIssues, type CenterSettingsPatch, type ProjectSettings, type ProjectSettingsPatch } from "./project-settings.js";
import { connectionsFromSettings, emptyConnections, serverEntryIssues, type ConnectionsData } from "./mcp-connections.js";
import type { McpSource } from "./mcp-source.js";
import { memoryDefOf, validMemoryDef, type McpServerDef } from "./mcp-server-def.js";
import type { MemoryFile, MemoryFileData, MemorySetting } from "./memory-settings.js";
import type { Logger } from "./log.js";
import type { StartupInput, StartupRun } from "./startup-input.js";
import type { RcStatus, RemoteControlSupervisor } from "./remote-control.js";
import type { EventHub } from "./events.js";
import type { JsonListStore, JsonObjectStore } from "./store.js";
import { jaiKeyField, type ContextUsage } from "./context-usage.js";
import type { SessionActivityView, SessionBackground } from "./session-activity.js";
import type { RemoteSummary } from "./remotes.js";
import { STAND_IN_STOP_TIMEOUT_MS } from "./stand-in.js";
import { createLoadGate } from "./load-gate.js";
import type { ConversationOverrides } from "./agents/descriptor.js";
import { agentAvailability, agentOf, conversationFactoryFor, descriptorOf, isClaudeKind, probeAgentsFresh, defaultCapabilities } from "./agents/registry.js";
import type { AgentCapabilities } from "./agents/types.js";
import { SessionModelError, resolveExplicit, describeStored, launchRefusal, pinStoredModel } from "./session-model.js";
import { INPUT_LOCKED_SLEEP_REASON, restartBlockReason } from "./restart-safety.js";
import { REPO_DIR, RepoError, type ProjectRepository, type RepoConnections, type RepoLayout, type RepositoryChoice } from "./project-repo/contract.js";
import { sessionCwd } from "./project-repo/cwd.js";
import { MIGRATED_REPOSITORY, prepareRepositoryMigration, type RepositoryMigration } from "./project-repo/migrate.js";
import { createRepoLayout, type RepoLayoutTools } from "./project-repo/layout.js";
import { planRepository } from "./project-repo/provision.js";

export const SESSION_NAME = /^[A-Za-z0-9_-]+$/;

/** 保存の agent の能力（知らない id は null）。本体は種類の名前でなく、これを見て分岐する。 */
const agentCaps = (agent: string | undefined): AgentCapabilities | null => agentAvailability(agentOf(agent)).capabilities;

/** center が自前で保存する session（config の projects には書かない）。 */
/** 起動の組み立て中に、使う定義が削除で無くなった（保留。止まった今から移せる）。 */
export const GONE_WHILE_STARTING_REASON = "起動の途中で、この session のエージェントが削除された。もう一度起こすか発言すると、新しいエージェントへ移る";
export const UNASSIGNED_REASON = "エージェントが割り当てられていない（設定 → エージェントで追加すると割り当て直される）";
export interface SavedSession {
  name: string;
  /** 会話の表示（stream）で動かす session の印（create で付ける。conversationView の設定が後で替わっても、この session は会話の session のまま）。 */
  conversation?: true;
  path: string;
  permissionMode: ProjectConfig["permissionMode"];
  /** プロジェクトごとの設定（instructions など。未知の項目も保持）。無ければ未設定。 */
  settings?: ProjectSettings;
  createdAt: string;
  /** スリープ中（claude の process を止めてある。会話・設定は残る）。起こすのは wake()。center 再起動でも眠ったまま。 */
  sleeping?: boolean;
  /**
   * 眠らせた時に渡された引継ぎの参照（保存先 stored と id）。起こす時（wake）は `--continue` でなく新しい会話で起動し、最初の入力で center がこれを取り出して渡す。
   * 渡し終えたら外す（clearSleepHandoff）。無い記録（この仕組みの前に眠った session）は今までどおり `--continue` で元の会話を起こす。
   * 眠りは center の再起動をまたぐので、リセッションの印（process 内）と違い、保存した記録に持つ。
   */
  sleepHandoff?: SleepHandoffRef;
  /**
   * エージェントの種類（無い = claude。claude の記録には書かない）。claude 以外の session は sessions.json でなく agent-sessions.json に置く
   * （前の版の center は sessions.json の全件を claude として起こすので、claude 以外をそこに置くと前の版に戻した時に誤って起こされる）。
   */
  agent?: string;
  /** 名前つきの agent の id（docs/design/named-agents.md 3 章）。無い = 種類の既定の agent（古い記録はそのまま読む）。 */
  agentId?: string;
  /** エージェントごとの設定（中身は部品が決める。本体は解釈しない）。 */
  agentConfig?: Record<string, unknown>;
  /** 会話の id（部品が知らせた物。無ければ「その dir の直近」）。 */
  conversationId?: string;
  /** 削除の引き継ぎで移した前の会話の id（履歴専用。再開の引数には入れない）。 */
  previousSessions?: { agentId: string; kind: string; providerSessionId: string; at: string }[];
  /** 定義の削除で未割当になった印（agentId は残す）。wasSleeping = その前の sleeping。 */
  unassignedBy?: { agentId: string; at: string; wasSleeping?: boolean };
  /** モデルの一覧の id（agentConfig.model は実行に渡す値）。 */
  modelId?: string;
  /** モデルを session で選んだ（真）。無い = 定義の既定。同じ定義の中では保ち、別の定義へ替えたら外して新しい既定に戻す。前の版は無視する。 */
  modelOverride?: true;
  /**
   * 引継ぎつきで起こしたが、まだ渡ったと分からない（確認の画面で止まっている等）。渡し終えた・渡せたか分からない・眠りに戻した時に外す。
   * これが残ったまま center が終わった時は、次の center が同じ引継ぎで起こし直す（restore）。
   */
  waking?: boolean;
  /**
   * 利用者が止めた印（AP-STOP9）。立てるのは stop、見るのは wake・toRestore・rewake・身代わり（notifySleep）・一覧の state、消すのは restartSession（と明示の start）だけ。
   * center の再起動をまたぐ。印が在る間は message・身代わり・眠りの門・復帰のどれでも起こさない。
   */
  userStopped?: true;
  /**
   * E6: center が正しく止まった時（終わり・更新）に、会話が turn の途中（busy）だった印。次の起き直しで読み、在れば transcript 由来でも
   * 「assistant の text で終わっていれば正常」の判定を外して interrupted を足し、使ったら消す。無ければ今の判定。古い版の center は未知の項目として無視する。
   */
  turnCut?: true;
  /**
   * リモートの Server で動かすエージェントとモデル（server ごとに 1 件まで）。ローカルの agent / agentConfig とは別の項目で、互いに影響しない。
   * 無ければ今までの動き。前の版は未知の項目として保持するだけ。動いている worker には効かず、次の起動から効く。
   * 手で書いた file では形が違い得るので、読む時は必ず readRemoteAgents を通す。
   */
  remoteAgents?: RemoteAgentRef[];
  /**
   * プロジェクトのリポジトリの定義（#223・#224）。在る記録の起点（cap の cwd）は <path>/repo。path はプロジェクトのパスのまま。
   * 無い記録 = この仕組みの前の session（起点は今まで通り path。移行は #228）。前の版は未知の項目として保持するだけ。
   */
  repository?: ProjectRepository;
  /**
   * 既存の session を新しい配置へ移す途中の状態（#228。project-repo/migrate.ts）。repository の無い記録にだけ在る。
   * prepared = <path>/repo は用意済みで、起点はまだ path（次のリセッション・引継ぎつきの起床で替える）。blocked = 用意できなかった（reason）。
   * center の起動のたびに確かめ直す。前の版は未知の項目として保持するだけ。
   */
  repositoryMigration?: RepositoryMigration;
}

/** スリープの引継ぎの参照。stored = memory は外部記憶（id で読む）、file は center の引継ぎの file（session ごと。id 一致を確かめて読む）。 */
export interface SleepHandoffRef {
  id: string;
  stored: "memory" | "file";
  /** 引継ぎを書いた時の session の名前（置き場の鍵）。眠ったまま改名しても、起こす時はこの名前で取り出す。無ければ今の名前。 */
  session?: string;
  /** 真 = agent が書いた引継ぎでなく、center が履歴から作った代替。起こす時の最初の発言に、その旨の 1 文が入る。 */
  fallback?: true;
  /** 真 = 起点を新しい配置へ替えた起動で渡す引継ぎ（#228）。渡す時の最初の指示に、旧環境の後始末の指示を足す。渡し終えると参照ごと消える。 */
  migration?: true;
}

export interface SessionInfo {
  name: string;
  path: string;
  state: RcStatus["state"];
  /** スリープ中か（claude の process は止まっていて state は stopped。開く・messenger の宛先になる・wake で、新しい会話で起き直し、眠る時に書かせた引継ぎが最初の入力で渡される）。 */
  sleeping: boolean;
  pid: number | null;
  sessionUrl: string | null;
  startedAt: string | null;
  /** config = config の projects、session = session_create で作ったもの。 */
  source: "config" | "session";
  lastError?: string;
  /** claude のコンテキスト使用状況。まだ分からない（transcript が無い等）時は null。 */
  contextUsage: ContextUsage | null;
  /**
   * cap（claude 本体）の状態。working = 本体が turn を実行中で入力に反応できない / needs-input = 利用者の返答待ち（permission・AskUserQuestion・plan 承認）/ idle = 待機（作業の進行の有無に左右されない。subagent や background が動いていても idle）/ unknown = 不明（停止中・起動し直し直後・center 再起動直後）。
   * unknown の時、desktop は何も表示しない。thread の ask（waiting）は center の知らない desktop 側の情報なので、ここには含まない。
   */
  activity: SessionActivityView["activity"];
  /** activity が最後に変わった時刻（ISO）。unknown の時は null。 */
  activityAt: string | null;
  /** cap（claude 本体）とは別に session の中で続いている作業（subagent・background の実行）の数。activity が idle でも 0 でなければ作業は進んでいる。 */
  background: SessionBackground;
  /** background の数が分かっているか（false = 分からない。数は 0 / 0 だが、本当に無いとは限らない）。足しただけの項目で、background の値は変えない。 */
  backgroundKnown: boolean;
  /** その session の cap（remote）の集計。running = 未完了の指示がある server の数、waitingReply = worker_reply が未返答の ask / approve の数。cap が無ければ 0 / 0。 */
  remote: RemoteSummary;
  /** 起動直後の入力の停止中か（true = 利用者の入力を受け付けない。center の memory だけの状態）。 */
  inputLocked: boolean;
  /** 起動の途中で止まっている（利用者の確認の画面に返事が要る。add-startup-waiting-status）。true の間は activity が needs-input になり、端末へ書く依頼は断る。 */
  startupStalled?: boolean;
  /** 起動時に追加指示（instructions）を付けたか。本文は出さない。 */
  instructions: boolean;
  /** claude の認証状態（RcStatus と同じ）。 */
  auth: RcStatus["auth"];
  loginUrl: string | null;
  loginError: string | null;
  /** エージェントの種類（claude など）。 */
  agent: string;
  /** 名前つきの agent の id（記録に agentId が無い = 種類の既定の agent の id = 種類）。 */
  agentId: string;
  /** 名前つきの agent の名前（引けない時は id）。 */
  agentName: string;
  /** session ごとに選んだ model（agentConfig.model）。null = 既定（claude は center 共通の remoteControl.model、無ければ部品の既定）。 */
  model: string | null;
  /** 次の起動で実際に使う model（session の model > center 共通の model（claude だけ）> null = 部品の既定。W38）。 */
  effectiveModel?: string | null;
  /** 使っているモデルの一覧の id・表示名・この版の一覧に在るか（null = 分からない）・上書きか既定か。モデルが決まっていない session は全部 null。 */
  modelId?: string | null;
  modelLabel?: string | null;
  modelListed?: boolean | null;
  modelSource?: "OVERRIDE" | "DEFAULT" | null;
  /** model 以外の、エージェントごとの設定の今の値（記述表 options に在る鍵で、値の在る物だけ）。 */
  agentOptions?: { key: string; value: string }[];
  /** そのエージェントのできる事。この版の center が使えないエージェントの session は null。 */
  capabilities: AgentCapabilities | null;
  /** プロジェクトのリポジトリの定義。null = この仕組みの前の session（起点は path そのまま）。在る時の起点は <path>/repo。 */
  repository?: ProjectRepository | null;
  /** 新しい配置への移行の途中の状態（#228）。null = 途中でない（移行済み・新しい session・config 由来）。prepared = 用意済みで切り替え待ち、blocked = 用意できず旧い配置のまま（reason に理由）。 */
  repositoryMigration?: RepositoryMigration | null;
}

/** 作成の口が受ける、リポジトリの選び方（contract.ts の RepositoryChoice と同じ形）。 */
export const repositoryChoiceSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("local") }),
  z.object({ mode: z.literal("existing"), connection: z.string().min(1), owner: z.string().min(1), name: z.string().min(1) }),
  z.object({ mode: z.literal("new"), connection: z.string().min(1), owner: z.string().min(1), name: z.string().min(1), private: z.boolean().optional() }),
]);

export const sessionCreateSchema = {
  name: z.string().regex(SESSION_NAME, "英数字と _ - のみ"),
  path: z.string().min(1).optional().describe("絶対パス。省略時は <workspace>/<name>（無ければ作る）"),
  repository: repositoryChoiceSchema.optional().describe("プロジェクトのリポジトリの選び方。省略時は { mode: \"local\" }（ローカル git を作る）。{ mode: \"existing\", connection, owner, name } = 接続の先の既存のリポジトリを取得、{ mode: \"new\", connection, owner, name, private? } = 接続の先に新規に作って取得（private 省略 = true）。置き場は <path>/repo で、session の起点（cwd）は <path>/repo になる"),
  permissionMode: z.enum(PERMISSION_MODES).optional().describe("省略時 auto"),
  start: z.boolean().optional().describe("false = 作って保存するだけで起動しない。省略時は起動する"),
  agent: z.string().optional().describe("エージェントの種類（claude・codex）。省略時は種類と同じ id の行、無ければ行が 1 件だけの時その行"),
  agentId: z.string().optional().describe("全体設定のエージェントの id。在ればその行"),
  model: z.string().max(200).optional().describe("モデルの一覧の id（そのエージェントの種類の一覧で照らす。一覧に無い・別の種類の物は断る）。省略時はそのエージェントの定義の既定モデル"),
  agentName: z.string().optional().describe("全体設定のエージェントの名前（統括の道具から）。coordinator = true と使う"),
  coordinator: z.boolean().optional().describe("統括の道具から: 名前が無い時、行が 1 件ならその行・複数は断る（claude の行を黙って選ばない）"),
  settings: projectSettingsPatchSchema.optional().describe("プロジェクトごとの設定（{ instructions?: string, addDirs?: string[], outputStyle?: string, servers?: string[], … }）。instructions は --append-system-prompt、addDirs（参照フォルダ。絶対パス）は --settings の permissions.additionalDirectories で渡し（中の .claude の skill・command・agent も使える）、outputStyle（claude の output style の markdown 本文）は session のフォルダの .claude/output-styles/bantou.md に書いて --settings で選ぶ（再起動・--continue でも付く）。servers（server の名前）はこの session が使う server の範囲（未設定 = 全部、空配列 = 使わない）。mcpServers（追加の MCP の server。Claude Code の mcp.json の mcpServers と同じ形）と memory（外部記憶の MCP の server）は center を起動した所からだけ書ける（他からは error）"),
};

/** 付け替えの口（GraphQL の publishSessionRepository）の入力。秘密の値は受けない。 */
export const sessionRepositoryPublishSchema = {
  name: z.string().regex(SESSION_NAME, "英数字と _ - のみ").describe("session の名前"),
  connection: z.string().min(1).max(100).describe("接続の id（repo_connection_list の id）"),
  owner: z.string().min(1).max(100).describe("新しく作るリポジトリの owner（接続の owners のどれか）"),
  repoName: z.string().min(1).max(100).describe("新しく作るリポジトリの名前"),
  private: z.boolean().optional().describe("省略時 true（非公開）"),
};

export const sessionUpdateSchema = {
  name: z.string().regex(SESSION_NAME, "英数字と _ - のみ"),
  newName: z.string().regex(SESSION_NAME, "英数字と _ - のみ").optional().describe("新しい名前。省略時は名前を変えない"),
  path: z.string().min(1).optional().describe("新しい path（絶対パス）。省略時は path を変えない"),
  move: z.boolean().optional().describe("path 指定時のみ有効。true = 今のフォルダを新しい path へ移動（rename。失敗したら何も変えない。コピーはしない）。省略・false = 新しい path を作るだけで今のフォルダは残す"),
};

export interface SessionUpdateInput {
  name: string;
  newName?: string;
  path?: string;
  move?: boolean;
}

export interface SessionManager {
  /** 会話の表示（conversationView）で起こした session の supervisor と、center の hub（無効・無ければ undefined）。 */
  /** まだ終わっていない保存（会話の id の persist 等）を、上限 timeoutMs まで待つ（center の終わる道。待ち切れなければ戻る）。 */
  flushPersists?(timeoutMs: number): Promise<void>;
  /** 一時チャット（sub）。鍵 `<session>#temp` は conversationOf でも引ける。claude の会話の session だけ開ける。 */
  temp?: TempChats;
  conversationOf?(name: string): { supervisor?: ConversationSupervisor; hub: ConversationHub; budget: BufferBudget; askBroker?: AskBroker } | undefined;
  /** 印の在る claude の session（会話の session。起動の指示を最初の発言で渡す）か（B12）。 */
  isConversationSession?(name: string): boolean;
  /**
   * 会話の session の入力の lock（B12）。最初の turn が始まるまで true（client の sendMessage を locked で断る口。resolver から引く）。
   * 会話の session でない・supervisor が無ければ false。
   */
  conversationInputLocked?(name: string): boolean;
  /** B13: 会話の session に center の発言（from は center）を入れる（スリープの依頼）。入れたら true。会話の session でない・supervisor が無ければ false。 */
  conversationSend?(name: string, text: string): Promise<boolean>;
  /**
   * B13: 会話の session に center の依頼を入れられない理由（supervisor の状態で見る。画面の読み取りの代わり）。
   * 起動中（関門の答え待ちを含む）・失敗・止まっている・起動の指示の lock の間は理由、入れられるなら null。会話の session でなければ null。
   */
  conversationBlock?(name: string): string | null;
  /**
   * 保存済みの session を supervisor に載せて --continue で復帰させる（失敗時は素の起動へ fallback）。
   * 順は before（止まった削除の続きなど。記録の file を書き換え得る物）→ 記録を読む → 全部を一覧に並べる（ここで「読み込み中」が終わる）→ 1 つずつ起こす。
   */
  restore(before?: () => Promise<void>): Promise<void>;
  /** 記録を読み終えるまで待つ（読み終えていれば待たない）。上限（省略 = 既定。Infinity = 無し）を過ぎた・center が終わる時は、理由つきで投げる。 */
  whenLoaded(limitMs?: number): Promise<void>;
  /** center が終わる: 読み終えるのを待っている操作を断り、まだ起こしていない session を起こさない。 */
  stopRestore(why: string): void;
  /** 今の接続の設定（center 共通 + 各 session の mcpServers から呼ぶたびに作る。割り当ての判定と --mcp-config が使う。書く経路は無い）。 */
  mcpConnections(): { data: ConnectionsData; problems: string[] };
  create(input: { name: string; path?: string; /** プロジェクトのリポジトリの選び方。省略 = { mode: "local" }。 */ repository?: RepositoryChoice; /** 省略 = claude。center が使えないエージェントは理由つきで断る。 */ agent?: string; /** 統括の道具から: エージェントの名前（全体設定で付けた名前。在る時はこの名前の行、無ければ行が 1 件ならその行・複数は断る）。 */ agentName?: string; coordinator?: boolean; /** 名前つきの agent の id。省く = 種類の既定。在る時は種類をその agent に合わせ、食い違う agent の指定・無い id は断る。 */ agentId?: string; /** モデルの一覧の id。省略 = 定義の既定モデル。 */ model?: string; permissionMode?: ProjectConfig["permissionMode"]; settings?: ProjectSettingsPatch; /** false = 作って保存するだけで起動しない。省略 = 起動する。 */ start?: boolean }): Promise<SessionInfo>;
  /**
   * ローカル git のプロジェクトのリポジトリを、接続の先に新規に作ったリポジトリへ付け替える（#227。向きはこれだけ）。
   * 接続の先に作る → 全部の branch と tag を送る → 置き場に remote（origin）を付ける → 記録の定義を替えて保存。session は動いたまま（名前・path・起点・会話は変わらない）。
   * 断り（RepoError）: 記録がローカル git でない・既に remote が付いている = layout_conflict、接続が無い = no_connection、接続し直しが要る = needs_reauth、同じ名前が在る = exists 等。
   * 接続の先に作った後の失敗は、記録をローカル git のまま残し、文に「作成済みで残っている」事を入れる（接続の先から消す口は無い）。
   */
  publishRepository(input: { name: string; connection: string; owner: string; repoName: string; private?: boolean }): Promise<SessionInfo>;
  /** session の settings を返す（未設定・config 由来の project は `{}`。未定義の name は例外）。 */
  getSettings(name: string): { name: string; settings: ProjectSettings };
  /**
   * settings を項目ごとにマージして保存し、更新後の全体を返す（null = 項目を削除、未知の項目は保持）。
   * session_create で作った session のみ。動いている session には効かず、次の起動から効く。
   */
  updateSettings(name: string, patch: ProjectSettingsPatch): Promise<{ name: string; settings: ProjectSettings }>;
  /** center 共通の設定（全 session に効く。instructions は各 session の追加指示の前に付く）。未設定は `{}`。 */
  getCenterSettings(): { settings: ProjectSettings };
  /** session が使ってよい server の指定（session の servers だけ。center 共通の設定には無い）。undefined = 全部。 */
  serversOf(name: string): string[] | undefined;
  /** その session の外部記憶（session の値、無ければ共通の値。普通の MCP の設定の形）。無ければ undefined。 */
  memoryOf(name: string): McpServerDef | undefined;
  /** center 共通の設定を項目ごとにマージして保存し、全 session の次の起動に反映する。更新後の全体を返す。servers（null 以外）は error。 */
  updateCenterSettings(patch: CenterSettingsPatch): Promise<{ settings: ProjectSettings }>;
  /**
   * session の名前（newName）と path を変える（session_create で作ったものだけ）。停止 → フォルダの移動 / 作成 → 記録の更新 → 新しい名前で起動し直す（resume）。
   * path を変えた時は --continue が「会話が無い」で落ち、素の起動へ fallback する。cap_id は変えない。失敗時は記録と名前を元に戻して起動し直す（best effort）。
   */
  update(input: SessionUpdateInput): Promise<SessionInfo>;
  /**
   * session ごとの model を保存する（null・空 = 既定に戻す。W32）。保存して次の起動から効く。起こし直しはしない（呼び出し側が restart で行う）。
   * 眠っている session は起こさない。他の session の値は変えない。
   */
  setModel(name: string, model: string | null, opts?: { restart?: boolean; /** 作業中（working）の session も中断して起こし直す（利用者が確認した時だけ true。R20 M-a）。 */ interrupt?: boolean }): Promise<SessionModelResult>;
  /**
   * エージェントごとの設定の 1 項目を保存する（key は記述表 options の鍵。value が null・空 = 既定に戻す）。次の起動から効く。起こし直さない。
   * model はここでは扱わない（setModel）。その session の部品に無い鍵・選択肢に無い値は断る。
   */
  setAgentOption(name: string, key: string, value: string | null): Promise<SessionInfo>;
  /** session の remoteAgents の読み（読めない記録も「無し」にせず、在る事を返す）。起動・表示の判断はこれを使う。 */
  remoteAgentRecordOf(name: string): RemoteAgentRecord;
  /** その中の、読めた選択だけ。 */
  remoteAgentsOf(name: string): RemoteAgentRef[];
  /**
   * server の選択を保存（ref）・消す（ref が null。server が空文字 = どの server の物か読めない記録を消す）。ほかの server の項目と読めない項目はそのまま残す。ローカルの設定は変えない。
   * 変更は session の updated event で知らせる（消す物が無ければ、保存も event も無い）。
   */
  setRemoteAgent(name: string, server: string, ref: { pluginId: string; modelId: string } | null): Promise<RemoteAgentRef[]>;
  delete(name: string): Promise<{ name: string; deleted: true }>;
  /**
   * session を止めて眠らせる primitive（claude の process を止める。設定・remote の記録は残す）。session_create で作った session のみ。眠っている session には何もしない。
   * handoff を渡すと、その参照を保存した記録に載せる（先に persist。止められなければ戻す）。起こすのは wake()。center の再起動後も眠ったまま。
   * 引継ぎを書かせる入口は resession.requestSleep（session_sleep はそこへ行く）。handoff 無しは、引継ぎの無い眠り（起こす時は `--continue`）。
   */
  sleep(name: string, opts?: { handoff?: SleepHandoffRef }): Promise<SessionInfo>;
  /**
   * スリープ中の session を起こす。記録に sleepHandoff があれば新しい会話（`--continue` 無し）で起動し、起動の前に wakeStartup で引継ぎを取り出して起動の指示にし、入力を止めて prompt で渡す。
   * 無ければ（この仕組みの前に眠った session）`--continue` で元の会話を起こす。眠っていなければ何もしない（今の状態を返す）。
   */
  wake(name: string): Promise<SessionInfo>;
  /** 引継ぎを渡し終えた（取り出せなかった時も含む）ので、記録の sleepHandoff を外す（id が一致する時だけ。二度目の起こしで古い引継ぎを渡さない）。 */
  clearSleepHandoff(name: string, id: string): Promise<void>;
  /**
   * リセッションの再起動: claude を止め、`--continue` 無し（新しい会話）で起動し直す。session_create で作った session のみ。眠っている session は不可。
   * 止めてから新しい claude が接続するまでの間は、スリープと同じ messenger の身代わりを置く（取りこぼしを防ぐ。設計 U6 の A）。
   * 起動に失敗したら、元の会話（`--continue`）での起動を試みてから投げる（その起動には引継ぎを渡さず、入力も止めない。身代わりは外す。それも失敗したら停止のままだが、次の起動（restore・wake）は `--continue` で元の会話に戻る）。
   */
  restartFresh(name: string, startup?: StartupRun): Promise<SessionInfo>;
  /** 利用者の停止（止めに掛かる所で知らせの受け渡しを止める。起こす時は markStopping(name,false)）。 */
  stop(name: string): Promise<RcStatus>;
  markStopping(name: string, stopping: boolean): void;
  /** 部品が会話の id を知らせた（conversation event）。記録に残し、center の再起動で同じ会話の続きを指せるようにする。新しい会話の起動で古い id は捨てる。 */
  noteConversation(name: string, conversationId: string): Promise<void>;
  list(): SessionInfo[];
  /** 会話の道を含む起動の入口（rc_start・autostart）。auto: true は自動の道（autostart）。利用者が止めた session は起こさず、印も消さない（D149）。省略は明示の start（印を消して起こす）。会話の session は会話の supervisor を起こし、状態は SessionInfo で返す。 */
  start(name: string, o?: { resume?: boolean; auto?: boolean }): Promise<SessionInfo>;
  /** 起こす釦（AP-STOP9）: 止めた印を消して起こす。引継ぎ（sleepHandoff）が残っていれば wake の道（引継ぎで新しい会話）、無ければ start(resume)。 */
  restartSession(name: string): Promise<SessionInfo>;
  /** 引き継ぎが file を書き換える操作（削除・再割り当て）を、ほかの操作・保存と同じ直列の中で行う。手元の行は、書いた直後に handover.onWritten で替わる。 */
  runHandover<T>(fn: () => Promise<T>): Promise<T>;
  /** session の記録をまだ読み終えていない・起動の時に読めなかった理由（読めていれば null）。all = 一覧全体が信用できない（読み込み中か、sessions.json を読めない）。この間、「一覧に無い」を理由に session の物を捨てない事。 */
  recordsProblem(): { reason: string; all: boolean } | null;
  /** その session が今、エージェントの定義（実行 file・置き場）を使っているか。動いている・起動の組み立て中・一時チャットが開いている。 */
  inUse(name: string): boolean;
  /** 起動の入口。その session が止まった削除の journal に関わる時、続きを終えてから進む（失敗したら理由つきで断る）。 */
  settleFor(name: string): Promise<void>;
  /** 未割当なら断る理由（無ければ null）。 */
  unassignedReason(name: string): string | null;
  /** 実行中だった session の保留の切り替えを、送信の前に行う（移ったら applied。新しい会話から送る）。 */
  applyDeferred(name: string): Promise<{ applied: boolean; reason?: string }>;
  /**
   * 送信の入口の共通の前処理（GraphQL sendMessage・messenger の知らせ・身代わりの受け口が通る）。
   * 未割当 → 断る。保留（旧 turn が終わった）→ 新しい定義へ移し、新しい会話を始めてから ok を返す（発言はその後に 1 回だけ渡す）。
   * 移せない・起こし直せない時は ok:false（発言は渡っていない）。
   */
  beforeSend(name: string): Promise<{ ok: true; switched: boolean } | { ok: false; reason: string }>;
  /** この名前つきの agent を使う session の名前（sessions.json・agent-sessions.json の両方の記録から）。 */
  sessionsUsingAgent(agentId: string): string[];
  /** この行を使う session の作業 dir と参照の dir（起動の関門が問う dir）。 */
  launchDirsUsingAgent(agentId: string): string[];
  /**
   * session の agent を入れ替える（docs/design/named-agents.md 6 章。setSessionAgent）。serial の中で行う。
   * refusal = 動いている session を止めてよいかの判定（resession.switchRefusal。理由 = 断る）。断る時は何も変えずに投げる。
   * restarted = 動いていた session を止めて resume で起こし直したか。
   */
  setAgent(name: string, agentId: string, o: { acknowledgeNewConversation?: boolean; refusal: (name: string) => string | null }): Promise<{ info: SessionInfo; restarted: boolean; changed: boolean }>;
}

/** session ごとの model の名前の上限（W38 L2）と形。値は agent-bridge の runtime が 1 つだけ持つ（再 export）。 */
export { MODEL_MAX_LENGTH, MODEL_PATTERN };
/** エージェントごとの設定（model 以外）の値の長さの上限。 */
export const AGENT_OPTION_MAX_LENGTH = 200;

/** setModel の答え（W38）。restart を頼んだ時だけ modelRestarted / modelRestartReason が入る（頼まない時は null）。 */
export type SessionModelResult = SessionInfo & { modelRestarted: boolean | null; modelRestartReason: string | null };

/**
 * session（center 上の master-cap）の起動・削除・一覧。実体は pty wrapper 経由の対話型 `claude --remote-control <name>` を path で動かす supervisor の entry。
 * 保存先は center 自前の状態ファイル（config とは別）。
 */
export function createSessionManager(opts: {
  config: Config;
  /** test 用の差し替え: 保存の列（persist）を受け取る（直列の外からの保存を起こす test の為。本番は渡さない）。 */
  testPersistProbe?: (persist: () => Promise<void>) => void;
  /** 名前つきの agent の起動の差分（agentId から）。無い・既定の agent は undefined = 今と同じ起動。 */
  namedLaunch?: (agentId: string) => NamedLaunch | { error: string } | undefined;
  /** 削除の引き継ぎ（agent-delete-handover）。restore / persist で 2 つの file の重なりを畳み、送信の前に保留の切り替えを行う。 */
  handover?: Pick<AgentDeleteHandover, "readJournal" | "applyDeferred" | "settle" | "onWritten">;
  /** 名前つきの agent を引く（無い id は null）。createSession の agentId の検査と、Session の agentName に使う。 */
  namedAgentInfo?: (agentId: string) => { kind: string; name: string; defaultModelId?: string } | null;
  /** session の記録（agentId・agent）→ 使う行（named-agents.ts の pickAgentRow。唯一の引き方）。無い時は旧来（agentId の無い記録は暗黙の既定）。 */
  pickAgent?: (rec: { agentId?: string | undefined; agent?: string | undefined; anyIfSingle?: boolean; coordinator?: { agentName?: string | undefined } }) => PickResult;
  supervisor: RemoteControlSupervisor;
  store: JsonListStore<SavedSession>;
  /** claude 以外の session の保存先（agent-sessions.json）。省略時は読まない。この版の center が使えないエージェントの記録は起こさず、書き換えもしない。 */
  agentStore?: JsonListStore<SavedSession>;
  /** center 共通の設定の保存先（center-settings.json）。省略時は共通の設定なし（更新は保存されない）。 */
  centerStore?: JsonObjectStore<ProjectSettings>;
  /**
   * 旧設定の外部記憶の file（memory-settings.json。0.1.56 までの CLI が書いた物）。あれば起動時に普通の設定（memory）へ移し、移せたら retire() で退ける。
   * 省略時は移行しない。
   */
  memoryFile?: MemoryFile & { exists(): boolean; retire(): void };
  /**
   * 旧設定 mcp-connections.json（M1 の CLI が書いていた接続の file）。あれば起動時に普通の設定（mcpServers）へ移し、移せたら retire() で退ける。
   * 省略時は mcp-connections.json の移行をしない。
   */
  legacyConnections?: { load(): { data: ConnectionsData; exists: boolean; problem?: string }; retire(): void };
  /**
   * 追加の MCP の server（mcpServers）と外部記憶（memory）を設定 file から今の値で読む元（mcp-source.ts）。mcpConnections() / memoryOf() はこれを呼ぶたびに読む
   * （運用者が file を直接書き換えた内容が、再起動なしで次の判定・起動から効く）。保存の前にも、この値を設定の記録へ写す（center の保存が運用者の書き換えを巻き戻さない）。
   * 省略時はメモリ上の値。
   */
  mcpSource?: () => McpSource | undefined;
  /** 旧設定の接続（builtin・auth.env）を普通の書き方へ移す時の材料（mcp-legacy.ts）。省略時は旧設定の接続を移さない。 */
  legacyMcp?: LegacyCtx;
  /** プロジェクトのリポジトリの置き場を作る物（省略時は本物の git。test 用に差し替える）。hasRemote・repairMoved（契約の外の手入れ）は、在れば使い、無ければ本物の git。 */
  repoLayout?: RepoLayout & Partial<Pick<RepoLayoutTools, "hasRemote" | "repairMoved" | "removeOrigin">>;
  /** 既存の session の移行（#228）で、center の起動の時に 1 件の置き場の用意を待つ上限（ms）。省略時は migrate.ts の既定。過ぎた記録は blocked にして起動を進める。 */
  repoMigrationTimeoutMs?: number;
  /** リポジトリの接続の台帳（GitHub・Gitea。#225・#226）。省略時は、接続の要る選び方（existing・new）を no_connection で断る。 */
  repoConnections?: RepoConnections;
  log: Logger;
  /** 記録を読み終えるのを操作が待つ上限（ms）。既定は load-gate.ts の LOAD_WAIT_MS。 */
  loadWaitMs?: number;
  /** create 後、接続（URL 取得）か失敗を待つ上限。0 で待たない。既定 15 秒。 */
  waitMs?: number;
  /** session の増減を通知する先（GET /events）。省略時は通知しない。 */
  events?: EventHub;
  /** session ごとのコンテキスト使用状況の取得元。省略時は常に null。 */
  contextUsage?: (name: string, now: { startedAt: string | null; freshStart: boolean; key?: string }) => ContextUsage | null;
  /** JAI の使用量: 起動・モデル変更の世代を進める（旧い run の答えを捨てる為）。省略時は何もしない。 */
  onUsageEpoch?: (name: string) => void;
  /** session ごとの作業状態の取得元（startedAt = 今回の起動時刻、running = 起動中か）。省略時は常に unknown。 */
  activity?: (name: string, startedAt: string | null, running: boolean) => SessionActivityView;
  /** session ごとの remote 集計の取得元。省略時は常に 0 / 0。 */
  remote?: (name: string) => RemoteSummary;
  /** 起動直後の入力の停止中か（input-lock の isLocked）。省略時は false。 */
  inputLocked?: (name: string) => boolean;
  /** update で名前を変えた時に remotes の記録（session / pending の owner）を付け替える先。省略時は何もしない。 */
  renameRemoteSession?: (oldName: string, newName: string) => Promise<unknown> | unknown;
  /** name が remote の記録と衝突する理由（無ければ null）。create / update の newName の検証に使う。省略時は検査しない。 */
  remoteNameConflict?: (name: string, mode: "create" | "rename", oldName?: string) => string | null;
  /** session の使う server の範囲（settings.servers）が変わった時に、その session の master-cap へ知らせる先（messenger の message。pull）。省略時は知らせない。失敗しても更新は成功にする。 */
  notifyServersChanged?: (name: string, text: string) => Promise<{ ok: boolean; reason?: string }>;
  /** update で名前を変えた後に呼ぶ（承認の台帳の件を新しい名前へ付け替える。設計書 8.1）。失敗は log に残すだけ（改名は成功のまま。残った件は、元の名前で create する時の onDeleted で消された印が付く）。 */
  onRenamed?: (oldName: string, newName: string) => Promise<unknown> | unknown;
  /** session を削除した後と、session を作る前に呼ぶ（承認の台帳に「session が消えた」印を付ける。冪等。設計書 8.1）。失敗は削除・作成の失敗として返す。 */
  onDeleted?: (name: string) => Promise<unknown> | unknown;
  /**
   * スリープ状態が変わった時（sleeping = 今眠っているか。restore で眠ったままの session にも呼ぶ）。messenger の身代わり peer の登録・解除に使う。失敗しても本体は成功にする。
   * Promise を返すと、wake・名前や path の変更・restartFresh は、sleeping=false の Promise（身代わりを外し終える）を待ってから claude を起動する
   * （broker に同じ名前を重ねて登録しない。上限は standInTimeoutMs）。restartFresh は sleeping=true の Promise（身代わりの最初の登録の試み）も待つ。
   */
  onSleepChange?: (name: string, sleeping: boolean) => void | Promise<void>;
  /** 止めに掛かる時（true）と、起き直した時・止められなかった時（false）に呼ぶ。知らせの受け渡しを止める印（失敗しても進む）。 */
  onStopping?: (name: string, stopping: boolean) => void;
  /** onSleepChange の Promise を待つ上限。既定は身代わりの stop の上限（STAND_IN_STOP_TIMEOUT_MS。過ぎると SIGKILL）+ 1 秒。過ぎたら log に残して先へ進む。 */
  standInTimeoutMs?: number;
  /**
   * session の peer 名（capSessionName）の登録が broker に在るか（center 自身の peer は除く）。調べられない時は null。
   * sleep・restartFresh で claude を止めた後、古い登録が消えるのを待つのに使う。省略時は待たない。
   */
  peerPresent?: (name: string) => Promise<boolean | null>;
  /** 止めた claude の古い登録が broker から消えるのを待つ上限（既定 20 秒。過ぎたら先へ進む）と、調べ直す間隔（既定 1 秒）。 */
  /** 身代わりが常に登録されている session か（省略時は capabilities.messenger = stand-in）。test 用に差し替える。 */
  isStandIn?: (name: string) => boolean;
  peerGoneTimeoutMs?: number;
  peerGonePollMs?: number;
  /** 止める直前に、name の登録宛ての未読を引き取って file に残す（確認はしない）。返す物は deliverKept / unadopt に渡す。省略時は何もしない。投げない。 */
  takeUnread?: (name: string, to: string, ctx?: unknown) => Promise<unknown[]>;
  /** 改名の前に控える物（渡す先の印と、止める claude の登録）。takeUnread の ctx に渡す。投げない。 */
  prepareTake?: (name: string, to: string) => Promise<unknown>;
  /** 止めた後に、引き取った物を to へ渡す（眠っていれば起こす）。 */
  deliverKept?: (to: string, taken: unknown[]) => Promise<void>;
  /** 止めに失敗した時、引き取った物を file から消す。 */
  undoTaken?: (to: string, taken: unknown[]) => void;
  /** 起動の指示（引数で渡す）と入力の停止の結果の受け手（startup-input）。無ければ 3 つの場面でも指示を渡さず、入力も止めない。 */
  startup?: StartupInput;
  /** restore() が非スリープの session を supervisor.start(resume:true) で起こす直前に呼ぶ: app 再起動後の起動の指示（無ければ undefined = 付けない）。スリープ中・wake・自動再起動・restartFresh・新規では呼ばない。投げたら指示なしで起こす。 */
  restoreStartup?: (name: string) => StartupRun | undefined;
  /** 引継ぎつきの眠りを新しい会話で起こす時（起動の前）に呼ぶ: 引継ぎを取り出して起動の指示にする（投げない）。 */
  wakeStartup?: (name: string, handoff: SleepHandoffRef) => Promise<StartupRun>;
  /**
   * agent が引継ぎを書けない・書いていない時に、center が履歴から作った代替の引継ぎを保存して参照を返す（resession.makeFallbackHandoff）。保存できなければ投げる。
   * 使う場面: 引継ぎ無し・会話の id 無しで起こす時（wake）、止まっている・眠っていて引継ぎの無い session の種類替え（setAgent）。
   */
  fallbackHandoff?: (name: string, reason: string) => Promise<SleepHandoffRef>;
  /** 止める前に会話の id を待つ上限（ms。既定 3000）。 */
  conversationIdWaitMs?: number;
  /** スリープ・リセッションの途中か（引継ぎを頼んだ後）。真なら setModel は起こし直さない（R20 M-a）。 */
  resessionPending?: (name: string) => boolean;
  /** 起動の確認の画面で止まっているか。真なら setModel は起こし直さない（R20 M-a）。 */
  startupPending?: (name: string) => boolean;
  /**
   * 会話の表示（config.conversationView が true の時だけ使う）。hub・budget・guard を渡せば使い、無ければ center に 1 つずつ作る。
   * claudePath は省略時 config.remoteControl.claude ?? "claude"。prefixArgs・driverFactory は test 用。
   */
  conversation?: Pick<ConversationOverrides, "claudePath" | "prefixArgs" | "driverFactory"> & {
    env?: NodeJS.ProcessEnv;
    hub?: ConversationHub;
    budget?: BufferBudget;
    guard?: ProcessGuard;
    /** 起動前の関門（B21）の信頼の記録の file（daemon は <center の状態の dir>/conversation-trust.json）。trustStore が在ればそちら。どちらも無ければ関門を通さない。 */
    trustFile?: string;
    trustStore?: TrustStore;
    /** X4: codex の会話の session の実行 file（省略時は conversationLaunch の実行 file か "codex"）。prefixArgs・driverFactory は test 用。 */
    codexPath?: string;
    codexPrefixArgs?: string[];
    codexDriverFactory?: CodexInteractiveDeps["driverFactory"];
  };
  /** 一時チャットの関門（POST /temp-gate）の URL（この center の loopback の port。待ち受ける前は undefined）。無ければ一時チャットは開けない。 */
  tempGateUrl?: () => string | undefined;
  /** 一時チャットの claude の記録（孤児掃除の手がかり。daemon は <state dir>/temp-procs.json）。 */
  tempTrace?: TempTraceStore;
  /** center の state dir。一時チャットの道具の判定と TMPDIR の置き場に使う。 */
  tempStateDir?: string;
  /** 利用者の MCP の道具が readOnlyHint === true か（分からなければ undefined）。 */
  tempMcpReadOnly?: (server: string, tool: string) => boolean | undefined;
  /** 会話の表示の session の AgentEvent（B15。daemon は agentEvents.publish に流す）。conversationView が false なら呼ばない。 */
  onConversationAgentEvents?: (name: string, events: AgentEvent[]) => void;
}): SessionManager {
  const { config, supervisor: tui, store, log } = opts;
  const waitMs = opts.waitMs ?? 15_000;
  const realRepoLayout = createRepoLayout();
  const repoLayout: RepoLayoutTools = { hasRemote: realRepoLayout.hasRemote, repairMoved: realRepoLayout.repairMoved, removeOrigin: realRepoLayout.removeOrigin, ...(opts.repoLayout ?? realRepoLayout) };
  /**
   * 会話の表示（B11）。hub・buffer-budget・process-guard は center に 1 つずつ（この manager が center に 1 つ）。
   * lock は session の置き場の dir（記録の path）の conversation.lock。conversations は session 名 → supervisor。
   */
  // 印の在る session（会話の session）は設定が後で替わっても stream で動かすので、hub・budget・guard は設定に依らず作る（新しく会話の session を作るかは config.conversationView で決める）
  const conv = (() => {
        const budget = opts.conversation?.budget ?? createBufferBudget();
        const hub = opts.conversation?.hub ?? createConversationHub({ budget });
        const guard =
          opts.conversation?.guard ??
          createProcessGuard({
            lockPath: (s) => {
              const path = saved.get(s)?.path;
              if (!path) throw new Error(`session の場所が分からない: ${s}`);
              return lockFileIn(path);
            },
            log: (m) => log(m),
          });
        const trust = opts.conversation?.trustStore ?? (opts.conversation?.trustFile ? createTrustStore(opts.conversation.trustFile) : undefined);
        return { budget, hub, guard, trust, brokers: new Map<string, AskBroker>(), tokens: new Set<string>(), sessions: new Map<string, ConversationSupervisor>(), startedAt: new Map<string, string>(), unsub: new Map<string, () => void>() };
      })();
  /** 会話の起動に失敗した session の原因（TUI の起動の失敗と同じく state を error、lastError に原因を出す。止める・消す・次の起動で消す）。 */
  const convError = new Map<string, string>();
  /** 会話の turn が error で終わった理由の種類（次の user_message で消す。一覧の lastError に出す）。 */
  const convTurnError = new Map<string, string>();
  /**
   * B12: 起動の指示（startWith の run）を最初の発言で渡している途中の会話の supervisor（session 名 → supervisor）。
   * 結末は supervisor の onFirstMessage で決める（送った = released、送れなかった = failed）。別の supervisor に替わった後の結末は捨てる。
   */
  const firstPending = new Map<string, ConversationSupervisor>();
  /**
   * R35 L3: 引継ぎの無い wake で起こしている会話の session。関門（preflight）の答えは wake の返りの後に来るので、
   * 拒まれた・起こせなかった時は、引継ぎの有る wake（undelivered）と同じく眠りに戻す（error で残さない）。startConversation が取り出す。
   */
  const plainWakes = new Set<string>();
  /** R35 L3: 引継ぎの無い wake の後で起動に失敗した会話の session を眠りに戻す（新しい supervisor が入った・眠り直した・消えた時は触らない）。 */
  const plainWakeBackToSleep = (name: string): Promise<void> =>
    serial(async () => {
      const rec = saved.get(name);
      if (!rec || rec.sleeping === true || conv?.sessions.has(name)) return;
      rec.sleeping = true;
      delete rec.waking;
      convBackToSleep(name);
      await persist().catch((e) => log(`起床の取り消しを保存できない: ${name} ${(e as Error).message}`));
      void notifySleep(name, true);
      opts.events?.publish({ reason: "sleep", name });
      log(`session 起床失敗（関門・起動の失敗。眠ったままに戻した）: ${name}`);
    });
  /** 会話の stop の世代（stopConversation で進む。起動の組み立ての await の後に替わっていたら起こさない） */
  const convStopSeq = new Map<string, number>();
  /** E1i low: 会話の起動が失敗した理由の種類（supervisor の start の reason。resume の失敗の判定に文言でなくこれを使う）。 */
  const convFailKind = new Map<string, string>();
  /** center が会話の process を止めている間の session（その間に切れた turn は、agent・利用者の中断と分けて知らせる） */
  const convStopping = new Set<string>();
  /** 続きから起こし直す為に止めている session（モデルの変更・動いている session の起動し直し） */
  const convRestarting = new Set<string>();
  /** 新しい claude の session を supervisor で起こす（会話の session だけ。resumeSessionId が在れば --resume でその会話に戻る）。 */
  /** 一時チャット（sub）。rec・一覧・保存・通知・activity には出ない（center の memory 内だけ）。 */
  const tempChats: TempChats = createTempChats({
    hub: conv.hub,
    budget: conv.budget,
    launch: async (session, key) => {
      if (!tui.conversationLaunch) return { ok: false, error: "会話の起動を組めない" };
      return tui.conversationLaunch(session, key);
    },
    revoke: (key) => tui.conversationRevokeSub?.(key),
    canOpen: (name) => {
      const rec = saved.get(name);
      if (!rec) return gate.loading ? gate.reason : `session が無い: ${name}`;
      if (agentCaps(rec.agent)?.tempChat === false) return `${agentOf(rec.agent)} の session では一時チャットは使えない（claude の session だけ）`;
      if (rec.conversation !== true || !conv.sessions.get(name)) return `会話の表示で動いている claude の session でない: ${name}`;
      // main の次の起動と同じ判定（今の記録の写しに pinModel → launchRefusal。値の無い記録は今の定義の既定で見る。D136）
      return modelRefusalNow(name);
    },
    mainSend: async (name, text, from) => {
      // 削除の引き継ぎ: 通常の送信と同じ入口を通す（保留の適用・新しい会話・断り）
      const pre = await manager.beforeSend(name);
      if (!pre.ok) return { ok: false, reason: pre.reason };
      const s = conv.sessions.get(name);
      if (!s || s.state === "stopped" || s.state === "failed" || s.state === "starting") return { ok: false, reason: "main が動いていない（眠り・停止・起動中）" };
      const queued = s.state === "busy";
      return (await s.send(text, from)) ? { ok: true, queued } : { ok: false, reason: "main へ入れられなかった" };
    },
    ...(opts.conversation?.claudePath ? { claudePath: opts.conversation.claudePath } : {}),
    ...(opts.conversation?.prefixArgs ? { prefixArgs: opts.conversation.prefixArgs } : {}),
    ...(opts.conversation?.driverFactory ? { driverFactory: opts.conversation.driverFactory } : {}),
    ...(opts.conversation?.env ? { env: opts.conversation.env } : {}),
    ...(opts.tempGateUrl ? { gateUrl: opts.tempGateUrl } : {}),
    ...(opts.tempTrace ? { trace: opts.tempTrace } : {}),
    ...(opts.tempStateDir ? { stateDir: opts.tempStateDir } : {}),
    ...(opts.tempMcpReadOnly ? { mcpReadOnly: opts.tempMcpReadOnly } : {}),
    log: (m) => log(m),
  });
  /**
   * 起動の組み立て中の session（名前 → 重なりの数）。会話の登録（conv.sessions）に入る前は一覧で「止まっている」に見えるが、もう定義と会話の id を読んでいる。
   * この間の定義の削除を保留に回す為の印。付け外しは whileStarting だけで行う（途中で投げても外れる）。
   */
  const starting = new Map<string, number>();
  /**
   * center の起動で、一覧には並べたがまだ起こし終えていない session（waiting = 順番待ち、starting = 今起こしている）。一覧では「起動中」と見せる。
   * 順番が来る前に利用者が起こした・止めた・眠らせた・消した・改名した物は、起動の入口（下の supervisor）がここから外す（後から起こさない）。
   */
  const toRestore = new Map<string, "waiting" | "starting">();
  /** 組み立て中に眠らせた session。残りの組み立てが済む（起こさずに捨てる）のを待たずに「眠り」と見せる。定義はその間もまだ使っている（starting は外さない）。 */
  const sleptWhileStarting = new Set<string>();
  const whileStarting = async <T,>(name: string, fn: () => Promise<T>): Promise<T> => {
    starting.set(name, (starting.get(name) ?? 0) + 1);
    sleptWhileStarting.delete(name);
    try {
      return await fn();
    } finally {
      const n = (starting.get(name) ?? 1) - 1;
      if (n > 0) starting.set(name, n);
      else {
        starting.delete(name);
        sleptWhileStarting.delete(name);
        // 起きずに終わった: 一覧の「起動中」を見た画面に、元の状態を知らせる
        if (!conv.sessions.has(name)) opts.events?.publish({ reason: "changed", name });
      }
    }
  };
  const startConversation = (...a: Parameters<typeof startConversationNow>): Promise<void> => whileStarting(a[0].name, () => startConversationNow(...a));
  const startConversationNow = async (rec: SavedSession, resumeSessionId?: string, firstText?: string, migratedLaunch = false, preSpec?: Awaited<ReturnType<NonNullable<typeof opts.supervisor.conversationLaunch>>>, gen?: number): Promise<void> => {
    if (!conv) throw new Error("conversationView が無効");
    const c = opts.conversation;
    // E1i M2: 呼び元（プロキシの start）が入口で取った世代が在ればそれ。無ければ今の世代
    const stopSeq = gen ?? convStopSeq.get(rec.name) ?? 0;
    const backToSleepOnFail = plainWakes.delete(rec.name);
    convError.delete(rec.name);
    convFailKind.delete(rec.name);
    convTurnError.delete(rec.name);
    // 今の TUI の起動と同じ中身（実行 file・model・MCP・--settings・指示・plugin・env・名前つきの agent）を supervisor から引く（B11b）
    const spec = preSpec ?? (supervisor.conversationLaunch ? await supervisor.conversationLaunch(rec.name) : undefined);
    // 組み立ての await の間に stop・remove・sleep が来た（世代が替わった）なら起こさない（端末の道の stopSeq と同じ考え）
    if ((convStopSeq.get(rec.name) ?? 0) !== stopSeq) {
      log(`会話の起動中止（組み立ての間に停止要求あり）: ${rec.name}`);
      if (spec?.ok) supervisor.conversationRevoke?.(rec.name);
      if (firstText !== undefined) opts.startup?.abort(rec.name);
      return;
    }
    if (spec && !spec.ok) {
      // TUI の起動の失敗と同じ扱い（remote-control.ts の launch: state を error・lastError を「起動失敗: …」にし、記録は残し、create は成功で返す）
      log(`会話の起動を組めない: ${rec.name} ${spec.error}`);
      convError.set(rec.name, `起動失敗: ${spec.error}`);
      // B12: 起動の指示は渡らなかった（引継ぎは残す）
      if (firstText !== undefined) opts.startup?.abort(rec.name);
      return;
    }
    // L1: conversationLaunch が出した BANTOU_SESSION_TOKEN（止める時に revoke する）
    if (spec) conv.tokens.add(rec.name);
    // Issue #126: 許可の方式と参照フォルダは、起動の組み立て（resolveCapLaunchOptions）が決めた値をここで 1 回だけ採る。組み立てを通らない道は記録の値
    const launchPermissionMode = spec?.permissionMode ?? rec.permissionMode;
    const launchAddDirs = spec?.addDirs ?? composeAddDirs(common, rec.settings);
    // B15: supervisor の状態と hub の event から今の AgentEvent を作り、daemon の購読者へ流す
    const bridge = createConversationAgentEvents({ publish: (evs) => opts.onConversationAgentEvents?.(rec.name, convStopping.has(rec.name) ? evs.map((e) => (e.type === "turn-ended" && e.outcome === "aborted" ? { ...e, stopped: true as const } : e)) : evs) });
    conv.unsub.get(rec.name)?.();
    conv.startedAt.set(rec.name, new Date().toISOString());
    opts.onUsageEpoch?.(rec.name);
    conv.unsub.set(
      rec.name,
      conv.hub.subscribe(rec.name, conv.hub.page(rec.name, { latest: true }, 1).headSeq, conv.hub.epoch, (item) => {
        if (item.kind === "user_message" || (item.kind === "turn_end" && item.result === "success")) {
          // 次の turn が user_message 無しで成功した時（turn_end の success）も前の error を消す
          if (convTurnError.delete(rec.name)) opts.events?.publish({ reason: "changed", name: rec.name });
        } else if (item.kind === "turn_end" && item.result === "error" && item.reason) {
          // 種類の名前（token の形の時）。モデルの断りの文は、提供元の文を出さず、決まった文だけにする（D118。それ以外は今のまま）
          const kind = /^[A-Za-z0-9_.-]{1,60}(:\d{3}|:[a-z_]{1,30})?$/.test(item.reason) ? item.reason : undefined;
          const cls = errorClassOf(item.reason);
          // D122: 提供元の文は reason に来ない（normalize が種類の token にする）。model_refused:* は決まった文にする
          const refusal = kind !== undefined && cls === "other" ? modelRefusalTextFromToken(kind, typeof rec.agentConfig?.model === "string" ? rec.agentConfig.model : null) : undefined;
          convTurnError.set(rec.name, refusal ?? turnErrorText(cls, kind));
          opts.events?.publish({ reason: "changed", name: rec.name });
        }
        if (item.kind !== "partial") bridge.onEvent(item);
      }),
    );
    // C2: session ごとの AskBroker（can_use_tool と関門の問いを client に出し、最初の返事で確定）
    conv.brokers.get(rec.name)?.cancelAll();
    const askBroker = createAskBroker({ session: rec.name, hub: conv.hub, log: (m) => log(m) });
    conv.brokers.set(rec.name, askBroker);
    const env = spec ? { ...spec.env, ...c?.env } : { ...process.env, ...config.remoteControl.env, ...c?.env };
    const cwd = spec ? spec.cwd : sessionCwd(rec);
    const trust = conv.trust;
    // 部品が自分の記録に持つ「信頼した dir」（X4: codex は config.toml の projects。持ち主は確かめない）。読み方は記述表が持つ
    const launchTrust = descriptorOf(agentOf(rec.agent))?.launchTrust ?? null;
    // B21: 起動前の関門（作業フォルダ・参照フォルダの信頼、resume する会話の持ち主）
    // E1d MED-1: 引き継ぎの session は cwd を center の信頼の記録に足して問わない（端末の道ではその dir で動いていた）
    if (migratedLaunch && trust) await trust.add(rec.agentId ?? rec.agent ?? "claude", resolve(cwd)).catch((e) => log(`信頼の記録に足せない: ${rec.name} ${(e as Error).message}`));
    const preflight = trust
      ? async (signal: AbortSignal): Promise<{ ok: true } | { ok: false; reason: string }> => {
          const own = launchTrust?.(env);
          const g = await runLaunchGate({
            agent: rec.agentId ?? rec.agent ?? "claude",
            ...(own ? { agentTrusts: own.trusts, checkOwner: false, agentLabel: own.label } : {}),
            configDir: env.CLAUDE_CONFIG_DIR || env.HOME || process.env.HOME || "",
            cwd,
            ...(migratedLaunch ? { trustAddDirsWithCwd: true, skipOwnerCheck: true } : {}),
            configDirIsHome: !env.CLAUDE_CONFIG_DIR,
            addDirs: launchAddDirs,
            ...(resumeSessionId ? { resumeSessionId } : {}),
            store: trust,
            broker: askBroker,
            signal,
            log: (m) => log(m),
          });
          return g.ok ? g : { ok: false, reason: `${g.reason}${g.dir ? ` ${g.dir}` : ""}` };
        }
      : undefined;
    const onFirstMessage = (sent: boolean): void => {
      if (firstPending.get(rec.name) !== s) return;
      firstPending.delete(rec.name);
      if (sent) opts.startup?.release(rec.name);
      else opts.startup?.abort(rec.name);
    };
    const onStateChange = (state: SupervisorState, prev: SupervisorState, cause?: "output"): void => {
      bridge.onStateChange(state, prev, cause);
      opts.events?.publish({ reason: "changed", name: rec.name });
    };
    const onRestart = (info: { attempt: number; sessionId: string | null }): void => {
      conv.startedAt.set(rec.name, new Date().toISOString());
      bridge.onRestart(info);
    };
    // この起動が使った定義（会話の id は、この定義・この起動の物だけを再開用に書く）
    const launchAgentId = agentIdent(rec).agentId;
    const launchKind = agentOf(rec.agent);
    const applyConvId = (id: string): void => {
      const r = saved.get(rec.name);
      const cur = conv.sessions.get(rec.name);
      if (!r || (cur && cur !== s)) return;
      // 定義が替わった・未割当になった後に届いた、旧い起動の会話の id は、再開用に書かず履歴にだけ残す
      if (r.unassignedBy || agentIdent(r).agentId !== launchAgentId) {
        if (!noteOldConversation(r as never, { agentId: launchAgentId, kind: launchKind, providerSessionId: id, at: new Date().toISOString() })) return;
      } else if (r.conversationId !== id) r.conversationId = id;
      else return;
      trackPersist(persist().catch((e) => log(`会話の id を保存できない: ${rec.name} ${(e as Error).message}`)));
    };
    const onSessionId = (id: string, prev: string | null): void => {
      bridge.onSessionId(id, prev);
      applyConvId(id);
    };
    const s: ConversationSupervisor = conversationFactoryFor(agentOf(rec.agent))({
      session: rec.name,
      askBroker,
      ...(preflight ? { preflight } : {}),
      guard: conv.guard,
      hub: conv.hub,
      budget: conv.budget,
      // 今の TUI の起動と同じ中身（B11b）。起動の組み立てが解決した型付きの option を運ぶ（argv は運ばない。Issue #126）
      ...(spec ? { launch: { command: spec.command, ...(spec.options ? { options: spec.options } : {}) } } : {}),
      cwd,
      env,
      permissionMode: launchPermissionMode,
      ...(config.remoteControl.claude != null ? { configuredExecutable: config.remoteControl.claude } : {}),
      ...(config.workspace ? { sessionDir: join(config.workspace, rec.name) } : {}),
      addDirs: () => [...launchAddDirs],
      ...(resumeSessionId ? { resumeSessionId } : {}),
      // B12: 起動の指示（リセッション・起床の引継ぎ、app 再起動の確認、承認の知らせの足し）は最初の発言（from は center）
      ...(firstText !== undefined ? { firstMessage: { text: firstText }, onFirstMessage } : {}),
      onStateChange,
      onRestart,
      onSessionId,
      onJaiUsage: (r) => bridge.jaiUsage(r),
      log: (m) => log(m),
      ...(c ? { overrides: c } : {}),
    });
    conv.sessions.set(rec.name, s);
    if (firstText !== undefined) firstPending.set(rec.name, s);
    conv.budget.setState(rec.name, "running");
    const run = async (): Promise<void> => {
      const r = await s.start();
      // 待ちの間に止められた・起こし直された（別の supervisor に替わった）なら触らない
      if (!r.ok && conv.sessions.get(rec.name) === s) {
        const msg = `会話の supervisor を起こせない: ${rec.name} ${r.reason}${r.message ? ` ${r.message}` : ""}`;
        log(msg);
        // 起きなかった supervisor は残さない。TUI の起動の失敗と同じく、記録は残し、state を error・lastError に原因を出して create は成功で返す
        convFailKind.set(rec.name, r.reason);
        await stopConversation(rec.name, "stop", `起動失敗: ${r.reason}${r.message ? ` ${r.message}` : ""}`);
        if (backToSleepOnFail && preflight) await plainWakeBackToSleep(rec.name);
      }
    };
    // 関門が在る時は、答えを待つ間 create などを止めない（起動の失敗は今と同じく state を error・lastError に出す）
    // E1d HIGH-2: 引き継ぎは問いが出ない（上で信頼に足した）ので起動の結果まで待ち、resume の失敗を呼び元が見て fallback できるようにする
    if (preflight && !migratedLaunch) void run().catch((e) => log(`会話の起動に失敗: ${rec.name} ${(e as Error).message}`));
    else await run();
  };
  /** 会話の supervisor を止める（在れば）。remove なら buffer も捨て、sleep なら buffer を sleeping に。 */
  const stopConversation = async (name: string, mode: "stop" | "remove" | "sleep", error?: string): Promise<void> => {
    if (!conv) return;
    // 一時チャットは main と一緒に閉じる（process・token・hub の buffer）
    await tempChats.closeForMain(name, mode === "remove" ? "main-delete" : "main-stop").catch((e) => log(`一時チャットを閉じられない: ${name} ${(e as Error).message}`));
    convStopSeq.set(name, (convStopSeq.get(name) ?? 0) + 1);
    convError.delete(name);
    convTurnError.delete(name);
    // B13: 起動の失敗で止める時は、原因を止める前に置く（止める間に走る起床の後始末が失敗と見分けられるように）
    if (error !== undefined) convError.set(name, error);
    const s = conv.sessions.get(name);
    // B12: 最初の発言を送る前に止めた = 起動の指示は渡らなかった（supervisor の onFirstMessage(false) でも来るが、stop の前に外して二重にしない）
    if (s && firstPending.get(name) === s) {
      firstPending.delete(name);
      opts.startup?.abort(name);
    }
    conv.brokers.get(name)?.cancelAll();
    conv.brokers.delete(name);
    if (s) {
      convStopping.add(name);
      try { await s.stop(convRestarting.has(name) ? { restarting: true } : undefined); } finally { convStopping.delete(name); }
      // R35 L1: 止めている間に新しい supervisor が入った（直列化された start の restartFresh・wake）なら、名前の entry・token・購読・broker・原因は新しい方の物。
      // 名前だけで消すと新しい process が追跡から外れる（止められない）。ここで置いた原因だけを外して戻る
      if (conv.sessions.get(name) !== s) {
        if (error !== undefined && convError.get(name) === error) convError.delete(name);
        return;
      }
      conv.sessions.delete(name);
    }
    conv.unsub.get(name)?.();
    conv.unsub.delete(name);
    conv.startedAt.delete(name);
    // L1: 会話の起動で出した token を止める時に revoke する（起動ごとに出し直す）。印の無い session の token には触らない
    if (conv.tokens.delete(name)) tui.conversationRevoke?.(name);
    if (mode === "remove") {
      // M1: hub の index・partials・購読者も捨てる（同じ名前で作り直した時に古い seq・対の鍵が残らない）
      conv.hub.remove(name);
      conv.budget.remove(name);
    } else if (conv.budget.state(name) !== undefined || s) conv.budget.setState(name, mode === "sleep" ? "sleeping" : "stopped");
  };
  /** B13: 会話の起動が失敗しているなら、その理由（convError・supervisor の failed）。会話の session でない・失敗していなければ undefined。 */
  const convFailure = (name: string): string | undefined => {
    if (!conv || !isConversation(name)) return undefined;
    const ce = convError.get(name);
    if (ce !== undefined) return ce;
    return conv.sessions.get(name)?.state === "failed" ? "起動失敗: 会話の claude が動かない（failed）" : undefined;
  };
  /** B13: 起こせなかった会話の session を眠りに戻す（supervisor は止め済み。原因を消し、buffer を sleeping に。次に起こした時の区切りが wake になる）。 */
  const convBackToSleep = (name: string): void => {
    if (!conv || !isConversation(name)) return;
    convError.delete(name);
    if (conv.budget.state(name) !== undefined) conv.budget.setState(name, "sleeping");
  };
  /** 改名: 会話の buffer（budget）と hub の状態を新しい名前へ移す（購読者には resync が 1 つ届く） */
  const renameConversationBuffer = (oldName: string, newName: string): void => {
    if (!conv || oldName === newName) return;
    // E1i low: 一覧の lastError の元・停止の世代・失敗の種類も新しい名前へ移す
    for (const m of [convTurnError, convStopSeq, convFailKind] as Map<string, unknown>[]) {
      if (m.has(oldName)) {
        m.set(newName, m.get(oldName));
        m.delete(oldName);
      }
    }
    conv.budget.rename(oldName, newName);
    conv.hub.rename(oldName, newName);
  };
  /** 印の在る session（会話の session）か（X4: claude も codex も。supervisor は agent の種類で startConversation が分ける）。 */
  const isConversation = (name: string): boolean => saved.get(name)?.conversation === true;
  /**
   * TUI の supervisor の入口（H1・M2）。会話の session では TUI の claude を起こさず、stream の supervisor を止める・起こす。
   * rename・restartFresh・setModel(restart)・setSessionAgent・start・wake・restore は全部ここを通る。印の無い session は今のまま TUI へ渡す。
   */
  const migStats = { n: 0, fresh: 0, err: 0 };
  const supervisor: typeof tui = new Proxy(tui, {
    get(t, k) {
      if (k === "start") {
        type StartOpts = { resume?: boolean; conversationId?: string; prompt?: string };
        const begin = async (name: string, o: StartOpts, gen: number): Promise<RcStatus> => {
          let migrated = false;
          const cancelled = (): boolean => (convStopSeq.get(name) ?? 0) !== gen;
          const abortStart = (where: string): RcStatus => {
            log(`会話の起動中止（${where}の間に停止要求あり）: ${name}`);
            if (o.prompt !== undefined) opts.startup?.abort(name);
            if (specCache?.ok) t.conversationRevoke?.(name);
            return t.status(name);
          };
          // MED-3: 起動の spec は 1 回だけ組んで、最新の id の探しと transcript の取り込みで使い回す（token を発行し直さない）
          let specCache: Awaited<ReturnType<NonNullable<typeof t.conversationLaunch>>> | undefined;
          if (cancelled()) return abortStart("削除の引き継ぎ");
          const unassigned = unassignedReason(name);
          if (unassigned) {
            if (o.prompt !== undefined) opts.startup?.abort(name);
            return { ...t.status(name), state: "error", lastError: unassigned };
          }
          // 呼ぶ側が id を読んだ後に移っていた: 旧い定義の会話は再開しない
          if (o.conversationId !== undefined && saved.has(name) && isOldConversation(saved.get(name) as never, o.conversationId)) o = freshOf(o);
          if (!isConversation(name)) {
            // E1: 印の無い claude・codex の端末の session は、次に起こす時に会話の道へ引き継ぐ。動いている端末の session は止めず、今のまま渡す
            const r0 = saved.get(name);
            const st0 = t.status(name).state;
            const termLive = st0 === "starting" || st0 === "connected";
            if (!conv || !r0 || termLive || agentCaps(r0.agent)?.conversation !== true) return t.start(name, o);
            // R39 M1: 起動の spec を先に組んで確かめる。組めなければ印を付けず、今の道（端末）へ渡す
            if (t.conversationLaunch) {
              const sp = await t.conversationLaunch(name).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
              if (!sp.ok) {
                // E2-2: 端末の道へ渡さない。印も付けず、error の状態と理由を返す
                log(`会話の起動を組めないので error にする（端末の道へは渡さない）: ${name} ${sp.error}`);
                return { ...t.status(name), state: "error", lastError: holdsRemoved(name) ? GONE_WHILE_STARTING_REASON : `会話の起動を組めない: ${sp.error}` };
              }
              specCache = sp;
              if (cancelled()) return abortStart("起動の組み立て");
            }
            r0.conversation = true;
            migrated = true;
            migStats.n++;
            await persist().catch((e) => log(`会話の印を保存できない: ${name} ${(e as Error).message}`));
            log(`session を会話の道へ引き継ぐ: ${name}`);
          }
          const rec = saved.get(name) as SavedSession;
          const wasSleeping = conv.budget.state(name) === "sleeping";
          // B12: 起動の指示は最初の発言で渡す（本文は log に出さない）。前の起動の指示は startWith の begin が片付け済み（古い supervisor の結末で新しい指示を落とさない）
          if (o.prompt !== undefined) firstPending.delete(name);
          if (cancelled()) return abortStart("引き継ぎの準備");
          if (o.resume === true) convRestarting.add(name);
          try { await stopConversation(name, "stop"); } finally { convRestarting.delete(name); }
          // 自分の stop で進んだ世代を取り直す（以降の await の間に来た外からの stop だけを見張る）
          gen = convStopSeq.get(name) ?? 0;
          let resumeId = o.resume === true ? (o.conversationId ?? rec.conversationId) : undefined;
          // E1d HIGH-1: 前の center が残した端末の claude・codex（孤児）を、会話の道で起こす前に回収する（同じ会話 id の二重起動を避ける）
          if (migrated) {
            try {
              await t.reapOrphans?.(name);
            } catch (e) {
              log(`孤児回収に失敗（引き継ぎは続行）: ${name} ${(e as Error).message}`);
            }
          }
          if (cancelled()) return abortStart("孤児の回収");
          // E2-3g4b: 前の center が SIGKILL 等で残した会話の道の claude（lock に pid が残る）を、起こす前に止める（止めないと claim が locked で断られる）
          try {
            await conv.guard.reapStale(name);
          } catch (e) {
            log(`残った claude の回収に失敗（起動は続行）: ${name} ${(e as Error).message}`);
          }
          if (cancelled()) return abortStart("残った claude の回収");
          // E1d MED-2: id が無い claude は、端末の道の --continue と同じ選び方（cwd の project dir の最新の jsonl）で戻る。codex は新しい会話
          const specOnce = async () => {
            if (specCache === undefined && t.conversationLaunch) specCache = await t.conversationLaunch(name).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
            return specCache;
          };
          const dirsOf = async (): Promise<{ home: string; cwd: string }> => {
            const sp = await specOnce();
            const env = sp && sp.ok ? { ...sp.env, ...opts.conversation?.env } : { ...process.env, ...config.remoteControl.env, ...opts.conversation?.env };
            return { home: env.CLAUDE_CONFIG_DIR || env.HOME || process.env.HOME || "", cwd: sp && sp.ok ? sp.cwd : sessionCwd(rec) };
          };
          // E1d MED-2: id が無い claude は、端末の道の --continue と同じ選び方（cwd の project dir の最新の jsonl）で戻る。codex は新しい会話
          if (migrated && o.resume === true && !resumeId && agentCaps(rec.agent)?.history !== "self") {
            try {
              const d = await dirsOf();
              resumeId = latestClaudeSessionId(d.home, d.cwd);
              if (resumeId) {
                log(`会話の id が無いので cwd の最新の会話で引き継ぐ: ${name}`);
                rec.conversationId = resumeId;
                await persist().catch((e) => log(`会話の id を保存できない: ${name} ${(e as Error).message}`));
              }
            } catch (e) {
              log(`最新の会話を探せない（新しい会話で起こす）: ${name} ${(e as Error).message}`);
            }
          }
          // E1b: 会話の道で resume する時、hub に前の会話が無ければ transcript（claude の jsonl）から取り込む（codex は supervisor が thread/resume の turns から）
          // MED-3: 読みも解釈も非同期（chunk・一定の行ごとに loop へ譲る）。上限 16 MiB は保つ。探しは cwd の project dir だけ
          const hubWasEmpty = hubIsEmpty(conv.hub, name);
          if (resumeId && agentCaps(rec.agent)?.history !== "self" && hubWasEmpty) {
            try {
              const d = await dirsOf();
              const file = await findClaudeTranscript(d.home, d.cwd, resumeId);
              const text = file ? await readTranscriptTailAsync(file) : undefined;
              // 写真: 発言の画像を、保存済みの添付（<workspace>/<session>/attachments。写真を読む URL の元）と突き合わせて id にする
              const matcher = text && config.workspace ? await createAttachmentMatcher(join(config.workspace, name, "attachments")) : undefined;
              const outs = text ? await claudeTranscriptOutputsAsync(text, resumeId, Date.now, matcher, config.workspace ? readSent(join(config.workspace, name, "sent-messages.jsonl")) : undefined) : [];
              const n = outs.length ? importHistoryIfEmpty(conv.hub, name, outs) : 0;
              if (n > 0) log(`前の会話を transcript から取り込んだ: ${name} ${n} 件`);
            } catch (e) {
              log(`前の会話の取り込みに失敗（会話は新しく始まる）: ${name} ${(e as Error).message}`);
            }
          }
          if (cancelled()) return abortStart("会話の取り込み");
          // E3-A: 起き直し（restore・更新・起床）で、最後の turn が turn_end なしで切れていれば interrupted を 1 回足す。取り込んだだけの会話は切れた形が確かな時だけ
          const stoppedBusy = rec.turnCut === true;
          if (stoppedBusy) {
            // 使ったら（リセッション等で使わない時も）消す。2 回目の起き直しでは付けない
            delete rec.turnCut;
            await persist(false).catch((e) => log(`turn の印を消せない: ${name} ${(e as Error).message}`));
          }
          if (resumeId && !migrated && agentCaps(rec.agent)?.history !== "self") closeOpenTurn(conv.hub, name, { sessionId: resumeId, imported: hubWasEmpty, stoppedBusy });
          // 残した buffer が在れば、区切りを入れる（新しい会話 = resession、眠りから起こした = wake）
          // B13: 区切りはここで 1 つだけ入れる（resession.ts は会話の session に core.push しない）。眠りからの起こしは、引継ぎつき（新しい会話）でも wake
          if (migrated) {
            // E1d LOW-2・E1f: 移った session の表示に 1 回だけ区切りを入れる（前の会話はここより上）。reason は migrated
            conv.hub.push(name, { type: "event", event: { kind: "divider", reason: "migrated", at: Date.now(), sessionId: resumeId ?? "" } } as NormalizedOutput);
          } else if (conv.budget.state(name) !== undefined && (o.resume !== true || wasSleeping)) {
            conv.hub.push(name, { type: "event", event: { kind: "divider", reason: wasSleeping ? "wake" : "resession", at: Date.now(), sessionId: resumeId ?? "" } } as NormalizedOutput);
          }
          if (migrated && o.resume === true && !resumeId) log(`引き継ぐ会話の id が無い。新しい会話で起こす: ${name}`);
          await startConversation(rec, resumeId, o.prompt, migrated, specCache, gen);
          let failed = convFailure(name);
          if (migrated && resumeId && failed !== undefined && convFailKind.get(name) === "initialize") {
            // E1: 引き継げなかった（resume が失敗）。新しい会話で起こし直す
            log(`会話の引き継ぎに失敗。新しい会話で起こす: ${name} ${failed}`);
            await stopConversation(name, "stop");
            gen = convStopSeq.get(name) ?? 0;
            delete rec.conversationId;
            conv.hub.push(name, { type: "event", event: { kind: "divider", reason: "resession", at: Date.now(), sessionId: "" } } as NormalizedOutput);
            await startConversation(rec, undefined, o.prompt, migrated, undefined, gen);
            failed = convFailure(name);
            migStats.fresh++;
          }
          if (migrated && failed !== undefined) {
            migStats.err++;
            log(`会話の道への引き継ぎで起動に失敗（会話の id は残す）: ${name} ${failed}`);
          }
          // 定義を引く前に、その定義が削除で無くなっていた。理由を出し、次の送信・起動で移す
          if (failed !== undefined && holdsRemoved(name)) {
            failed = GONE_WHILE_STARTING_REASON;
            convError.set(name, failed);
          }
          // B13: 会話の起動の失敗（組めない・supervisor の start が ok:false・failed）は state=error で返す（wake が TUI と同じく眠りに戻す）
          return failed !== undefined ? { ...t.status(name), state: "error", lastError: failed } : t.status(name);
        };
        const freshOf = (o: StartOpts): StartOpts => (o.prompt !== undefined ? { prompt: o.prompt } : {});
        return async (name: string, o: StartOpts = {}): Promise<RcStatus> => {
          if (toRestore.get(name) === "waiting") toRestore.delete(name);
          // E1i M2: 入口で stop の世代を取る。reap・取り込み・id の探し・組み立ての各 await の後で、替わっていたら（stop・remove・sleep が来た）起こさない
          const gen = convStopSeq.get(name) ?? 0;
          // 消した定義を指したままの session（動いていたので保留した物）は、起こす前に移す。移したら旧い会話は再開しない。ここから先の削除は保留になる
          const moved = await moveHeld(name);
          return whileStarting(name, () => begin(name, moved ? freshOf(o) : o, gen));
        };
      }
      if (k === "stop" || k === "remove") {
        return async (name: string): Promise<unknown> => {
          toRestore.delete(name);
          if (conv.sessions.has(name)) await stopConversation(name, "stop");
          // E1i M2: supervisor が未だ無い（移行の途中）でも世代を進め、途中の start が claude を起こさないようにする
          else convStopSeq.set(name, (convStopSeq.get(name) ?? 0) + 1);
          return k === "stop" ? t.stop(name) : t.remove(name);
        };
      }
      const v = Reflect.get(t, k) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
  /** 起動の指示の準備で積んだ区切りを取り除く（巻き戻す筋。投げても握る）。 */
  const retractRun = (run: StartupRun | undefined): void => {
    try {
      run?.retract?.();
    } catch (e) {
      log(`積んだ区切りを取り除けない: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const stopping = (name: string, v: boolean): void => {
    try {
      opts.onStopping?.(name, v);
    } catch (e) {
      log(`停止の印を渡せない: ${name} ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  /**
   * 利用者の stop の回数（session ごと）。進行中の操作は入口で控え、await の後に変わっていれば「利用者に止められた」と見て、起動に進まず抜ける。
   * 操作ごとの stopping の値と分ける: 操作の最後の stopping(false) が利用者の stop の印を消さない。印が消えるのは、新しい操作（restartSession の起こし）が入口で控え直す時だけ。
   */
  const userStops = new Map<string, number>();
  const stopsOf = (name: string): number => userStops.get(name) ?? 0;
  /** 控えた時から利用者に止められたか。 */
  const userStoppedSince = (name: string, seq: number): boolean => stopsOf(name) !== seq;
  /** 操作の終わりの stopping(false)。利用者に止められた後は印を残す。 */
  const clearStopping = (name: string, seq: number): void => {
    if (!userStoppedSince(name, seq)) stopping(name, false);
  };
  /** 起動の世代（session ごと）。stop の後に start・restartSession で起こした新しい起動を、古い操作が取り消さないための番号。 */
  const startGens = new Map<string, number>();
  const genOf = (name: string): number => startGens.get(name) ?? 0;
  const bumpGen = (name: string): void => void startGens.set(name, genOf(name) + 1);
  /** 操作が始めた起動を取り消す（世代が変わっていたら、新しい起動なので触らない）。 */
  const cancelOwnStart = async (name: string, gen: number, why: string): Promise<void> => {
    if (genOf(name) !== gen) return;
    await supervisor.stop(name).catch((se) => log(`${why}で停止できない: ${name} ${(se as Error).message}`));
    if (genOf(name) === gen) opts.startup?.abort(name);
  };
  const saved = new Map<string, SavedSession>();
  const idWaitMs = opts.conversationIdWaitMs ?? 3_000;
  /** 改名の直後に、前の名前で届いた会話の id を新しい名前へ回す（serial の列で改名の後ろに並んだ物）。 */
  const renamedTo = new Map<string, string>();
  /**
   * 止める前に会話の id を待つ（codex: 最初の turn が始まっていて id が未着の時だけ。上限 idWaitMs）。
   * turn が始まった印 = 記録の turn・端末の作業中・起動の指示を渡した・利用者の入力。どれも無ければ会話が無いので待たない。待っても来なければ、そのまま進む（直近の会話に戻る）。
   */
  const awaitConversationId = async (name: string, agent: string | undefined): Promise<string | undefined> => {
    // 会話の道の codex: thread/start の応答（id）が出るまで会話が無い。応答を待ってから進める（noteConversation は serial の後ろなので、supervisor の sessionId を直接見る）
    const convSup = (): ConversationSupervisor | undefined => (isConversation(name) ? conv?.sessions.get(name) : undefined);
    const convId = (): string | undefined => convSup()?.sessionId || undefined;
    const known = supervisor.status(name).conversationId || convId();
    if (agentAvailability(agentOf(agent)).capabilities?.conversationId !== "agent-assigned") return known;
    // 利用者が Enter を送った後、その発言が記録に出る（turn が始まる）までは止めに掛からない（上限 idWaitMs）。id が分かっていても待つ
    const pending = (): boolean => {
      const at = supervisor.noticeProbe?.(name)?.enterPendingAt ?? 0;
      return at > 0 && Date.now() - at < idWaitMs;
    };
    const needsId = (): boolean => {
      const cs = convSup();
      if (cs) return cs.state === "starting";
      const probe = supervisor.noticeProbe?.(name);
      return probe?.firstTurnStarted === true || probe?.turnBegun === true;
    };
    const end = Date.now() + idWaitMs;
    while (Date.now() < end) {
      const id = supervisor.status(name).conversationId || convId();
      if (!pending() && (id || !needsId())) return id || undefined;
      await new Promise((r) => setTimeout(r, 50));
    }
    const id = supervisor.status(name).conversationId || convId();
    if (!id && needsId()) log(`会話の id が分からないまま進む（${idWaitMs} ms 待った）: ${name}`);
    return id || undefined;
  };
  /** この版の center が使えないエージェントの session の記録（起こさない・消さない。一覧には出す）。mainFile = sessions.json にあった物（保存の時はそこへ戻す）。 */
  const foreign = new Map<string, SavedSession>();
  const foreignInMain = new Set<string>();
  /** 復帰に失敗して持ち続けている記録の理由（使えないエージェントの記録は agentAvailability の理由を使う）。 */
  const foreignReason = new Map<string, string>();
  /** center 共通の設定（restore で読む）。 */
  let common: ProjectSettings = {};
  /** 同時の create / delete を直列にする（重複判定と保存を競合させない）。 */
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };

  /** memory-settings.json を退けなかった（移し切れなかった）起動の間だけ使う旧い値（file は残し、次の起動で移し直す）。設定の値が優先。 */
  let memoryFallback: { common?: MemorySetting; sessions: Record<string, MemorySetting> } | undefined;
  /** config の projects 由来の session の名前（sessions.json に記録が無い。外部記憶は center 共通の設定の projectMemory に持つ）。 */
  const configProjects = new Set(config.projects.map((p) => p.name));
  /** 割り当てへ移せなかった旧設定の coordinator（元の値のまま）。次の起動で移し直せるよう、保存のたびに書き戻す。 */
  let pendingCoordinator: unknown;
  const withLegacyCommon = (s: ProjectSettings): ProjectSettings => (pendingCoordinator !== undefined ? { ...s, coordinator: pendingCoordinator } : s);

  /** 改名の保存の間だけ持つ「記録の名前 → disk 上の名前」。adoptMcpFromDisk が disk の mcpServers を引くのに使う。 */
  const diskAlias = new Map<string, string>();

  /**
   * 設定 file の mcpServers と memory（運用者が直接書いた物を含む）を記録へ写す。保存が運用者の書き換えを巻き戻さないように、保存・読みの前に呼ぶ。
   * 読めなければ何もしない。
   */
  const adoptMcpFromDisk = (): void => {
    const src = opts.mcpSource?.();
    if (!src) return;
    const put = (st: Record<string, unknown>, key: string, v: unknown): void => {
      if (v === undefined) delete st[key];
      else st[key] = v;
    };
    for (const rec of saved.values()) {
      // agent-sessions.json が読めない間は、claude 以外の session の記録を（読めない file の値で）書き換えない
      if (src.agentFileUnreadable && !isClaudeKind(rec.agent)) continue;
      // 改名の保存中は disk がまだ旧い名前（巻き戻しの保存中は新しい名前）なので、diskAlias の名前でも引く（引けないと割り当てが消える）
      const alias = diskAlias.get(rec.name);
      const pick = (m: Map<string, unknown>): unknown => (m.has(rec.name) ? m.get(rec.name) : alias !== undefined ? m.get(alias) : undefined);
      const st: Record<string, unknown> = { ...(rec.settings ?? {}) };
      put(st, "mcpServers", pick(src.sessions));
      put(st, "memory", pick(src.sessionMemory));
      if (Object.keys(st).length) rec.settings = st as ProjectSettings;
      else delete rec.settings;
    }
    put(common, "mcpServers", src.common);
    put(common, "memory", src.memory);
    put(common, "projectMemory", src.projectMemory);
  };

  /** 起動の入口の検査（一覧に無いモデルを断る）。起動の順（bringUp）で起こす session も同じ物を通す（後ろの guardModel で入る）。 */
  const guardModelRef: { fn: (name: string) => void } = { fn: () => {} };
  /** 記録を読み終えるまでの門。manager を作った時から閉じている（HTTP が開いてから restore が呼ばれるまでの間に届いた操作も、空の一覧で書かない）。 */
  const gate = createLoadGate("session の記録", opts.loadWaitMs);
  /** center が終わる（まだ起こしていない session を起こさない）。 */
  let halted = false;
  /** agent-sessions.json に使える agent の記録を書いた事があるか（全部消えた時も書き直す）。 */
  let agentDirty = false;
  /** 待たずに投げた保存（会話の id）。center の終わりで flushPersists が待つ。 */
  const pendingPersists = new Set<Promise<void>>();
  let persistChain: Promise<unknown> = Promise.resolve();
  let persistQueued = 0;
  let persistHolds = 0;
  const persistWaiters: Array<() => void> = [];
  /** 起動の時に読めなかった記録の file と理由。在る間は、その file を手元の一覧（空）で上書きしない。 */
  const unreadable: { main?: string; others?: string } = {};
  /** center 共通の設定の file を読めなかった理由。在る間は、共通の設定を保存しない（読めなかった設定を、今の更新だけで上書きしない）。 */
  let commonUnreadable: string | undefined;
  const saveCommon = async (value: ProjectSettings): Promise<void> => {
    if (commonUnreadable !== undefined) throw new Error(`起動の時に読めなかったので、上書きしない（file を直して center を起動し直す）: ${commonUnreadable}`);
    await opts.centerStore?.save(value);
  };
  const recordsProblem = (): { reason: string; all: boolean } | null => {
    if (gate.loading) return { reason: gate.reason, all: true };
    const why = unreadable.main ?? unreadable.others;
    return why === undefined ? null : { reason: `session の記録を読めていない（直して center を起動し直す）: ${why}`, all: unreadable.main !== undefined };
  };
  /** 新しい名前を使う操作（作成・改名）の前: 読めていない記録に同じ名前の session が在るかも知れない間は断る（前の session の承認・預かり・引継ぎを消さない）。 */
  const refuseNewName = (what: string): void => {
    const p = recordsProblem();
    if (p) throw new Error(`記録を読めていないので、session を${what}できない（同じ名前の session が在るか分からない）。${p.reason}`);
  };
  const trackPersist = (p: Promise<void>): void => {
    pendingPersists.add(p);
    void p.finally(() => pendingPersists.delete(p));
  };
  /** 記録を保存する。adopt = 先に設定 file の mcpServers / memory を写す（更新の保存では、更新の前に写してから false で呼ぶ）。 */
  const persist = (adopt = true): Promise<void> => {
    // 保存はすべて 1 本の列で行う（待たずに投げる物も同じ。書く時に手元の最新を読む）。serial とは別の列で、serial の中から待っても入れ子で固まらない
    persistQueued++;
    const run = persistChain.then(async () => {
      // 読み終える前の一覧（空か一部）では書かない
      if (gate.loading) await gate.wait(Infinity);
      while (persistHolds > 0) await new Promise<void>((r) => persistWaiters.push(r));
      return persistNow(adopt);
    });
    persistChain = run.catch(() => undefined);
    void persistChain.then(() => void persistQueued--);
    return run;
  };
  /** 保存の列を止めて fn を行う（引き継ぎ。file を直に書く）。始める前に、投げ済みの保存が済むのを待つ。fn は保存を待たない事（固まる）。 */
  const holdPersists = async <T,>(fn: () => Promise<T>): Promise<T> => {
    if (gate.loading) await gate.wait();
    while (persistQueued > 0) await persistChain;
    persistHolds++;
    try {
      return await fn();
    } finally {
      persistHolds--;
      if (persistHolds === 0) {
        for (const w of persistWaiters.splice(0)) w();
      }
    }
  };
  opts.testPersistProbe?.(() => persist());
  const persistNow = (adopt: boolean): Promise<void> => {
    if (adopt) adoptMcpFromDisk();
    // claude の記録は sessions.json、それ以外（使える物）は agent-sessions.json（前の版の center が claude として起こさない為）
    const isClaude = (r: SavedSession): boolean => isClaudeKind(r.agent);
    const mainItems = (): SavedSession[] => {
      return collapsedPair().main;
    };
    const rawMain = (): SavedSession[] => [...[...saved.values()].filter(isClaude), ...[...foreign.values()].filter((r) => foreignInMain.has(r.name))];
    const rawOthers = (): SavedSession[] => [...[...saved.values()].filter((r) => !isClaude(r)), ...[...foreign.values()].filter((r) => !foreignInMain.has(r.name))];
    /** 移しの途中の名前が 2 つの file に重なる時は、journal の移し先の行だけを書く（collapseSessionRows。読む側と同じ）。 */
    const collapsedPair = (): { main: SavedSession[]; others: SavedSession[] } => {
      const m = rawMain();
      const o = rawOthers();
      if (!opts.handover) return { main: m, others: o };
      try { const c = collapseSessionRows(m as never, o as never, opts.handover.readJournal()); return { main: c.main as never, others: c.others as never }; } catch { return { main: m, others: o }; }
    };
    const othersItems = (): SavedSession[] => collapsedPair().others;
    // E2-3g3: 書く直前にもう一度、設定 file の外からの変更を取り込む（取り込みと書き込みの間の窓を狭める）。書く側が関数を受ける store だけ
    const lazy = <T,>(st: { lazy?: boolean } | undefined, build: () => T[]): T[] | (() => T[]) =>
      st?.lazy === true && adopt
        ? () => {
            adoptMcpFromDisk();
            return build();
          }
        : build();
    const others = [...saved.values()].filter((r) => !isClaude(r));
    const writeOthers = opts.agentStore !== undefined && (others.length > 0 || agentDirty);
    const unread = unreadable.main ?? (writeOthers ? unreadable.others : undefined);
    if (unread) return Promise.reject(new Error(`起動の時に session の記録を読めなかったので、上書きしない（file を直して center を起動し直す）: ${unread}`));
    const main = store.save(lazy(store, mainItems) as never);
    if (writeOthers) {
      agentDirty = others.length > 0;
      return main.then(() => opts.agentStore?.save(lazy(opts.agentStore, othersItems) as never));
    }
    return main;
  };

  /** 設定の更新の memory・mcpServers の検査（誤りなら投げる。値は出さない）。 */
  const checkSettings = (patch: object | undefined, scope: "common" | "session"): void => {
    assertCenterOnly(patch, { launcher: true });
    const issues = settingsIssues(patch, scope, serverEntryIssues);
    if (issues.length) throw new Error(`設定が不正: ${issues.join(" / ")}`);
  };

  /** 記録が agentId の行を使うか（agentId の無い記録は pickAgent で引く。決まらない時は同じ種類の行を使う物として数える = 外せない側）。 */
  const usesAgent = (r: SavedSession, agentId: string): boolean => {
    if (r.agentId) return r.agentId === agentId;
    if (!opts.pickAgent) return (r.agent ?? "claude") === agentId;
    const p = opts.pickAgent({ agent: r.agent });
    if (p?.ok) return p.row.id === agentId;
    const kind = opts.namedAgentInfo?.(agentId)?.kind;
    return (kind ?? agentId) === agentOf(r.agent);
  };
  /** 記録の agentId と、画面に出す名前。agentId の無い記録は種類の既定の agent（id = 名前 = 種類）。 */
  const agentIdent = (r: SavedSession | undefined): { agentId: string; agentName: string } => {
    if (!r?.agentId) {
      const k = agentOf(r?.agent);
      const p = opts.pickAgent?.({ agent: r?.agent });
      if (p?.ok) return { agentId: p.row.id, agentName: p.row.name };
      return { agentId: k, agentName: k };
    }
    return { agentId: r.agentId, agentName: opts.namedAgentInfo?.(r.agentId)?.name ?? r.agentId };
  };
  /** 会話の表示の session は、一覧の状態を supervisor の実態から出す（B15。TUI の RemoteControlSupervisor は stopped のまま）。 */
  const convState = (st: SupervisorState): RcStatus["state"] => (st === "starting" ? "starting" : st === "ready" || st === "busy" ? "connected" : st === "failed" ? "error" : "stopped");
  /** 会話の supervisor の実態を重ねた状態（起動の組み立て中・起動の順番待ちは入れない）。 */
  const statusOf = (raw: RcStatus): RcStatus => {
    const sup = conv?.sessions.get(raw.project);
    const ce = convError.get(raw.project);
    return sup ? { ...raw, state: convState(sup.state), pid: sup.pid ?? raw.pid, startedAt: conv?.startedAt.get(raw.project) ?? raw.startedAt, ...(sup.state === "failed" ? { lastError: ce ?? convFailure(raw.project) ?? raw.lastError } : convTurnError.has(raw.project) ? { lastError: convTurnError.get(raw.project) } : {}) } : ce && raw.state === "stopped" ? { ...raw, state: "error", lastError: ce } : raw;
  };
  const info = (raw: RcStatus): SessionInfo => {
    const sup = conv?.sessions.get(raw.project);
    const s0 = statusOf(raw);
    const booting = s0.state === "stopped" && saved.get(raw.project)?.userStopped !== true && !sleptWhileStarting.has(raw.project) && (starting.has(raw.project) || toRestore.has(raw.project));
    const s: RcStatus = booting ? { ...s0, state: "starting" } : s0;
    const base0 = infoOfStatus(s);
    const rec0 = saved.get(raw.project);
    const unavail = rec0 && !isClaudeKind(rec0.agent) && s.state === "stopped" ? agentAvailability(agentOf(rec0.agent)) : null;
    const base = unavail && !unavail.available && !base0.lastError ? { ...base0, lastError: unavail.reason ?? `使えないエージェント: ${unavail.id}` } : base0;
    if (!sup) return base;
    // 会話の session の「作業中・入力待ち・入力ロック」は会話の道の状態で見る（端末の旗は会話の session では動かない）
    const asking = (conv.brokers.get(raw.project)?.pending().length ?? 0) > 0;
    const live = sup.state === "starting" || sup.state === "ready" || sup.state === "busy";
    return {
      ...base,
      inputLocked: live && sup.inputLocked,
      ...(live && asking ? { activity: "needs-input" as const } : live && sup.state === "busy" && base.activity !== "needs-input" ? { activity: "working" as const } : {}),
    };
  };
  const infoOfStatus = (s: RcStatus): SessionInfo => ({
    name: s.project,
    path: s.path,
    state: s.state,
    sleeping: s.state === "stopped" && saved.get(s.project)?.sleeping === true && saved.get(s.project)?.userStopped !== true,
    pid: s.pid,
    sessionUrl: s.sessionUrl,
    startedAt: s.startedAt,
    source: saved.has(s.project) ? "session" : "config",
    ...(s.lastError ? { lastError: s.lastError } : s.state === "stopped" ? (() => { const why = modelRefusalNow(s.project); return why ? { lastError: why } : {}; })() : {}),
    contextUsage: opts.contextUsage?.(s.project, { startedAt: s.startedAt, freshStart: !isClaudeKind(saved.get(s.project)?.agent), ...jaiKeyField(agentOf(saved.get(s.project)?.agent), modelOf(saved.get(s.project))) }) ?? null,
    ...(opts.activity?.(s.project, s.startedAt, s.state === "starting" || s.state === "connected") ?? { activity: "unknown" as const, activityAt: null, background: { subagents: 0, tasks: 0 }, backgroundKnown: true }),
    // 起動の途中で止まった印は、SessionStart で待機中になる所より優先する（新しい状態の値は足さない）
    ...(s.startupStall && (s.state === "starting" || s.state === "connected") ? { activity: "needs-input" as const, activityAt: s.startupStall.at, startupStalled: true } : {}),
    remote: opts.remote?.(s.project) ?? { running: 0, waitingReply: 0 },
    inputLocked: opts.inputLocked?.(s.project) ?? false,
    instructions: s.instructions,
    auth: s.auth,
    loginUrl: s.loginUrl,
    loginError: s.loginError,
    agent: agentOf(saved.get(s.project)?.agent),
    ...agentIdent(saved.get(s.project)),
    model: modelOf(saved.get(s.project)),
    effectiveModel: supervisor.effectiveModel?.(s.project) ?? modelOf(saved.get(s.project)),
    ...modelView(saved.get(s.project)),
    agentOptions: optionValuesOf(saved.get(s.project)),
    capabilities: agentAvailability(agentOf(saved.get(s.project)?.agent)).capabilities ?? defaultCapabilities(),
    repository: saved.get(s.project)?.repository ?? null,
    repositoryMigration: saved.get(s.project)?.repositoryMigration ?? null,
  });

  /** 使えないエージェントの session の一覧用の形（起動していない。理由を lastError に入れる）。 */
  const foreignInfo = (r: SavedSession): SessionInfo => ({
    name: r.name,
    path: r.path,
    state: "stopped",
    sleeping: r.sleeping === true,
    pid: null,
    sessionUrl: null,
    startedAt: null,
    source: "session",
    lastError: foreignReason.get(r.name) ?? agentAvailability(agentOf(r.agent)).reason ?? `使えないエージェント: ${r.agent}`,
    contextUsage: null,
    activity: "unknown",
    activityAt: null,
    background: { subagents: 0, tasks: 0 },
    backgroundKnown: true,
    remote: { running: 0, waitingReply: 0 },
    inputLocked: false,
    instructions: false,
    auth: "ok",
    loginUrl: null,
    loginError: null,
    agent: agentOf(r.agent),
    ...agentIdent(r),
    model: modelOf(r),
    effectiveModel: modelOf(r),
    ...modelView(r),
    agentOptions: optionValuesOf(r),
    capabilities: null,
    repository: r.repository ?? null,
    repositoryMigration: r.repositoryMigration ?? null,
  });

  /** 定義の既定モデルの id（無い = 旧い定義。今までどおり CLI の既定）。 */
  const defaultModelOf = (agentId: string | undefined): string | undefined => (agentId ? opts.namedAgentInfo?.(agentId)?.defaultModelId || undefined : undefined);
  /** 記録に、使うモデルを書く（上書きの無い所は定義の既定。同じ記録に既に在れば触らない）。変えたら true。 */
  const applyModelDefault = (r: SavedSession): boolean => {
    const def = defaultModelOf(agentIdent(r).agentId);
    if (!def) return false;
    const d = describeStored(agentOf(r.agent), def, null);
    if (!d) return false;
    const cfg = { ...(r.agentConfig ?? {}) };
    r.modelId = def;
    delete r.modelOverride;
    if (d.listed !== false) cfg.model = d.value;
    else delete cfg.model;
    r.agentConfig = cfg;
    return true;
  };
  /** 起動の時: 旧い記録（モデルの記録なし）に解決した値を書いて固定する。前の版が agentConfig.model を替えて食い違えば agentConfig.model を正とする。変えたら true。 */
  const pinModel = (r: SavedSession): boolean => {
    const kind = agentOf(r.agent);
    const val = typeof r.agentConfig?.model === "string" && r.agentConfig.model !== "" ? r.agentConfig.model : undefined;
    if (r.modelId && val === undefined) return applyModelDefault(r);
    if (r.modelId || val !== undefined) return pinStoredModel(kind, r);
    return pinCenterModel(r) || applyModelDefault(r);
  };
  /**
   * model の無い claude の記録（公開版は center 共通の remoteControl.model で起動していた）: 今まで起動していた値を引き継いで固定する（D112）。
   * 定義の既定と同じならその既定として、違えば「このセッションだけの指定」として（一覧に無い値も残す）。共通の設定が無ければ何もしない（定義の既定へ）。
   * 固定した後の共通の設定の変更は波及しない。新しく作る session は applyModelDefault（定義の既定）で作るので、ここへ来ない。
   */
  const pinCenterModel = (r: SavedSession): boolean => {
    const rc = config.remoteControl.model;
    const kind = agentOf(r.agent);
    if (!rc || kind !== "claude") return false;
    const f = describeStored(kind, null, rc);
    if (f?.listed && f.id === defaultModelOf(agentIdent(r).agentId)) return applyModelDefault(r);
    if (f?.listed) r.modelId = f.id; else delete r.modelId;
    r.modelOverride = true;
    r.agentConfig = { ...(r.agentConfig ?? {}), model: rc };
    return true;
  };
  /**
   * 止まっている session を今の記録で起動した時に、モデルで断られる理由（無ければ undefined）。一覧の lastError に使う（D129）。
   * guardModel と同じ判定を、記録の写しに pinModel をかけて行う（記録は変えない・保存も setAgentConfig もしない）。
   * 同期の I/O はする: 値の無い記録は定義の既定を namedAgentInfo で引き、agentId の無い記録は pickAgent で行を引く（daemon ではどちらも agents.json を同期で読む）。
   */
  const modelRefusalNow = (name: string): string | undefined => {
    const rec = saved.get(name);
    if (!rec) return undefined;
    const c: SavedSession = { ...rec, ...(rec.agentConfig ? { agentConfig: { ...rec.agentConfig } } : {}) };
    pinModel(c);
    return launchRefusal(agentOf(c.agent), c.modelId, typeof c.agentConfig?.model === "string" ? c.agentConfig.model : null) ?? undefined;
  };
  /**
   * この manager の supervisor.start は、ここ 1 か所を通す（D134）。起動の前のモデルの門（guardModel）を通してから起こす。断られたら投げる（起動しない）。
   * 入口の門（manager.start 等）を通った直後でも、巻き戻し・起こし直しは止める・失敗する間に記録が変わり得るので、起動のたびに通す（通れば 2 回目も通る。理由は断った 1 回だけ）。
   * 例外（直に supervisor.start を呼ぶ所）: create（何かを作る前に、新しい記録を同じ launchRefusal で検査済み。断られる物は作らない。D136）。
   */
  const startGuarded = async (name: string, startOpts?: Parameters<typeof supervisor.start>[1]): Promise<RcStatus> => {
    guardModelRef.fn(name);
    return supervisor.start(name, startOpts);
  };
  /**
   * 改名の道で起こす前の門（D131）。断られたら true（log に理由を残す）。guardModel と同じ判定・固定。
   * rollback: 改名に失敗して、元の名前で起こし直す時（巻き戻し。D117 と同じく、断られる記録は起動せず止まったまま）。
   */
  const refuseOnRename = (name: string, rollback = false): boolean => {
    try {
      guardModelRef.fn(name);
      return false;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      log(rollback ? `session 更新の巻き戻し: 元の名前の起動をモデルで断った（止まったまま）: ${name} ${why}` : `改名したが、モデルで起動を断った: ${name} ${why}`);
      return true;
    }
  };
  const modelView = (r: SavedSession | undefined): Pick<SessionInfo, "modelId" | "modelLabel" | "modelListed" | "modelSource"> => {
    const none = { modelId: null, modelLabel: null, modelListed: null, modelSource: null };
    if (!r) return none;
    const val = typeof r.agentConfig?.model === "string" && r.agentConfig.model !== "" ? r.agentConfig.model : null;
    // 値が無い時は id が残っていても値を正とする（起動の引数に載らない id を画面に出さない）。pinModel と同じく既定へ解決する
    const id = (val ? r.modelId : defaultModelOf(agentIdent(r).agentId)) ?? null;
    const d = describeStored(agentOf(r.agent), id, val);
    if (!d) return none;
    return { modelId: r.modelId || (id ?? (d.listed ? d.id : null)), modelLabel: d.label, modelListed: d.listed, modelSource: r.modelOverride === true || (!r.modelId && val) ? "OVERRIDE" as const : "DEFAULT" as const };
  };
  const modelOf = (r: SavedSession | undefined): string | null => (typeof r?.agentConfig?.model === "string" && r.agentConfig.model !== "" ? r.agentConfig.model : null);

  /** model 以外の、エージェントごとの設定の値（その部品の記述表 options に在る鍵で、値の在る物だけ）。 */
  const optionValuesOf = (r: SavedSession | undefined): { key: string; value: string }[] => {
    if (!r?.agentConfig) return [];
    const cfg = r.agentConfig;
    return agentAvailability(agentOf(r.agent)).options.flatMap((o) => {
      const v = cfg[o.key];
      return o.key !== "model" && typeof v === "string" && v !== "" ? [{ key: o.key, value: v }] : [];
    });
  };

  const toProject = (s: SavedSession): ProjectConfig =>
    projectSchema.parse({ name: s.name, path: s.path, permissionMode: s.permissionMode });

  /** 共通 + session の settings から supervisor に渡す instructions / addDirs / outputStyle（あれば）。 */
  const instrOpt = (s: ProjectSettings | undefined, agentId?: string): { instructions?: string; addDirs?: string[]; outputStyle?: string } => {
    const i = composeInstructions(common, s, agentId);
    const d = composeAddDirs(common, s);
    const o = composeOutputStyle(common, s);
    return { ...(i ? { instructions: i } : {}), ...(d.length ? { addDirs: d } : {}), ...(o ? { outputStyle: o } : {}) };
  };

  /** supervisor.add に渡す物を 1 か所で組む（agent・agentConfig・instructions 等。項目が増えてもここだけ直す）。 */
  const namedOpt = (s: SavedSession): { named?: NamedLaunch; namedResolve?: NamedResolve } => {
    if (!opts.namedLaunch) return {};
    const launch = opts.namedLaunch;
    const pick = opts.pickAgent;
    if (!pick) {
      if (!s.agentId) return {};
      const id = s.agentId;
      return { namedResolve: () => launch(id) };
    }
    // 実行 file と置き場・使う行は起動のたびに引き直す（start の直前）。0 件・決まらない・行が無い時は理由つきで断る（記録は触らない）
    return {
      namedResolve: () => {
        const p = pick({ agentId: s.agentId, agent: s.agent });
        return p.ok ? launch(p.row.id) : { error: p.reason };
      },
    };
  };
  const addOpts = (s: SavedSession) => (pinModel(s), { wrapper: true as const, agent: agentOf(s.agent), ...(s.agentConfig ? { agentConfig: s.agentConfig } : {}), ...instrOpt(s.settings, agentIdent(s).agentId), ...namedOpt(s), ...(s.repository ? { cwd: sessionCwd(s) } : {}) });
  /**
   * 移行（#228）: 新しい置き場を確かめ直す（無ければ作る。path を変えた・消された時）。用意できなければ記録を blocked にして理由を返す。用意できたら null。
   */
  const ensureMigrationRepo = async (rec: SavedSession): Promise<string | null> => {
    const r = await prepareRepositoryMigration(rec.path, repoLayout);
    if (r.state === "prepared") return null;
    rec.repositoryMigration = r;
    await persist().catch((e) => log(`移行の状態を保存できない: ${rec.name} ${(e as Error).message}`));
    opts.events?.publish({ reason: "updated", name: rec.name });
    log(`session の移行を見送る（旧い配置のまま）: ${rec.name} ${r.reason ?? ""}`);
    return r.reason ?? "新しい置き場を用意できない";
  };
  /**
   * 移行（#228）: 記録と起動の登録の起点を <path>/repo に替える（保存は呼び手）。引継ぎの参照と waking を同じ保存に載せる
   * （渡る前に center が終わっても、restore が同じ引継ぎで新しい起点に起こし直す）。返すのは元に戻す関数（新しい起点で起動できなかった時）。
   */
  const switchToRepo = (rec: SavedSession, handoff: SleepHandoffRef): (() => void) => {
    const prev = { handoff: rec.sleepHandoff, waking: rec.waking, settings: rec.settings };
    // 旧環境（今までの起点 = プロジェクトのパス）を、この session の参照フォルダに足す。新しい起点は <path>/repo なので、足さないと cap は親フォルダを読み書きできず、
    // 後始末の指示（作業 file を repo/main へ移す）を実行できない。利用者は後始末の後に、設定の参照フォルダから外せる。上限（20）に達している時は足さない
    const ownDirs = readSettings(rec.settings).addDirs ?? [];
    const addOld = !ownDirs.includes(rec.path) && ownDirs.length < 20;
    if (addOld) rec.settings = mergeSettings(readSettings(rec.settings), { addDirs: [...ownDirs, rec.path] });
    rec.repository = { layout: MIGRATED_REPOSITORY.layout, ref: { ...MIGRATED_REPOSITORY.ref } };
    delete rec.repositoryMigration;
    rec.sleepHandoff = { ...handoff, migration: true };
    rec.waking = true;
    supervisor.setCwd?.(rec.name, sessionCwd(rec));
    if (addOld) supervisor.setAddDirs(rec.name, composeAddDirs(common, rec.settings));
    return () => {
      const cur = saved.get(rec.name) ?? rec;
      delete cur.repository;
      cur.repositoryMigration = { state: "prepared" };
      if (prev.handoff) cur.sleepHandoff = prev.handoff;
      else delete cur.sleepHandoff;
      if (prev.waking === true) cur.waking = true;
      else delete cur.waking;
      if (addOld) {
        if (prev.settings) cur.settings = prev.settings;
        else delete cur.settings;
        supervisor.setAddDirs(rec.name, composeAddDirs(common, cur.settings));
      }
      supervisor.setCwd?.(rec.name, undefined);
    };
  };
  /** 元の会話で起こす start の引数（claude は --continue、codex は会話の id を渡す）。 */
  const resumeOpts = (s: Pick<SavedSession, "conversationId">, conversationId: string | undefined = s.conversationId): { resume: true; conversationId?: string } => ({ resume: true, ...(conversationId ? { conversationId } : {}) });

  /** 接続（URL 取得）か失敗までを少し待つ。待ちきれなければ starting のまま返す。 */
  const settle = async (name: string, first: RcStatus): Promise<RcStatus> => {
    // 会話の session は TUI の接続を待たない（状態は info が stream の supervisor から出す）
    if (isConversation(name)) return first;
    let st = first;
    const deadline = Date.now() + waitMs;
    // 一度でも終了したら（trust 未承認などの即死）待たずに、原因（lastError）付きで返す
    // 遠隔の URL を持たない部品は、URL を待たず、準備完了（starting でなくなる）まで待つ
    const needsUrl = agentAvailability(agentOf(saved.get(name)?.agent)).capabilities?.remoteUrl !== false;
    // 起動の途中で止まった印（信頼の画面など）が付いたら、準備完了を待たずに返す（利用者の操作を待つ状態。待っても進まない）
    while (Date.now() < deadline && !st.startupStall && (st.state === "starting" || (needsUrl && st.state === "connected")) && (!needsUrl || !st.sessionUrl) && !st.lastExit) {
      await sleep(200);
      st = supervisor.status(name);
    }
    return st;
  };

  /** saved の順を保ったまま name の記録を差し替える（改名で並びを変えない）。 */
  const replaceSaved = (oldName: string, rec: SavedSession): void => {
    const next = [...saved.entries()].map(([k, v]): [string, SavedSession] => (k === oldName ? [rec.name, rec] : [k, v]));
    saved.clear();
    for (const [k, v] of next) saved.set(k, v);
  };

  /**
   * 旧設定の外部記憶を普通の設定（center 共通の設定 / session の設定の memory）へ移す。冪等。値は log に出さない。
   * - 設定の memory の旧形式 `{ url, token?, agentId? }` は普通の MCP の設定の形 `{ type: "http", url, headers }` に書き換える。
   * - memory-settings.json（0.1.56 までの CLI が書いた物）は、設定に memory が無い範囲へ移し（設定にある物が勝つ）、保存できたら .migrated に退ける。
   *   config の projects 由来の session（sessions.json に記録が無い）の値は center 共通の設定の `projectMemory` へ移す。
   *   どちらでもない session の値は移さず、file にはその session の分だけを残す（値を失わない。移せた分は file から除くので、
   *   画面などで消した値が次の起動で戻らない）。名前を log に出し、その session にだけ file の値を使う。全部移せたら .migrated に退ける。
   * 保存できなければ file を残し、この起動の間は file の値も使う（次の起動で移し直す）。rawCommon（書き換えた後）と、session の設定を変えたかを返す。
   */
  const migrateLegacyMemory = async (rawCommon: unknown, list: SavedSession[]): Promise<{ raw: unknown; changed: boolean }> => {
    const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
    const isOld = (m: unknown): boolean => isRec(m) && m.type === undefined && m.command === undefined && typeof m.url === "string";
    let raw: unknown = rawCommon;
    let commonChanged = false;
    let sessionsChanged = false;
    if (isRec(raw) && isOld(raw.memory)) {
      raw = { ...raw, memory: memoryDefOf(raw.memory) };
      commonChanged = true;
    }
    for (const s of list) {
      if (isRec(s.settings) && isOld(s.settings.memory)) {
        s.settings = { ...s.settings, memory: memoryDefOf(s.settings.memory) };
        sessionsChanged = true;
      }
    }
    const f = opts.memoryFile;
    const fromFile = f?.exists() ? f.read() : undefined;
    const orphans: string[] = [];
    if (fromFile) {
      if (fromFile.common && !(isRec(raw) && raw.memory !== undefined)) {
        raw = { ...(isRec(raw) ? raw : {}), memory: memoryDefOf(fromFile.common) };
        commonChanged = true;
      }
      for (const [name, m] of Object.entries(fromFile.sessions)) {
        const rec = list.find((r) => r.name === name);
        if (!rec) {
          if (!configProjects.has(name)) {
            orphans.push(name);
            continue;
          }
          // config の projects 由来: 共通の設定の projectMemory へ（そこにあれば設定が勝つ）
          const base: Record<string, unknown> = isRec(raw) ? raw : {};
          const pm: Record<string, unknown> = isRec(base.projectMemory) ? { ...base.projectMemory } : {};
          if (Object.hasOwn(pm, name)) continue;
          pm[name] = memoryDefOf(m);
          raw = { ...base, projectMemory: pm };
          commonChanged = true;
          continue;
        }
        if (isRec(rec.settings) && rec.settings.memory !== undefined) continue;
        rec.settings = { ...(rec.settings ?? {}), memory: memoryDefOf(m) } as ProjectSettings;
        sessionsChanged = true;
      }
    }
    let ok = true;
    if (sessionsChanged) {
      try {
        await store.save(list);
      } catch (e) {
        ok = false;
        log(`移行失敗: 外部記憶の設定を session の設定へ保存できない（次の起動でやり直す）: ${(e as Error).message}`);
      }
    }
    if (commonChanged && opts.centerStore) {
      try {
        await saveCommon(raw as ProjectSettings);
      } catch (e) {
        ok = false;
        log(`移行失敗: 外部記憶の設定を center 共通の設定へ保存できない（次の起動でやり直す）: ${(e as Error).message}`);
      }
    }
    if (fromFile && f) {
      /** 移す先の無い session の分（file に残す・その session にだけ使う）。 */
      const rest: MemoryFileData = { sessions: Object.fromEntries(orphans.map((n) => [n, fromFile.sessions[n]])) };
      /** 移せた分を file から除く（残りだけを書く）。書けなければ false。 */
      const shrink = (): boolean => {
        try {
          f.write(rest);
          return true;
        } catch (e) {
          log(`移行失敗: memory-settings.json から移せた分を除けない（次の起動で設定に無い範囲へまた移す）: ${(e as Error).message}`);
          return false;
        }
      };
      if (!ok) {
        // 設定へ保存できなかった: file はそのまま残し、この起動の間は file の値も使う（設定の値が優先。次の起動で移し直す）
        memoryFallback = fromFile;
      } else if (orphans.length === 0) {
        try {
          f.retire();
          log(`memory-settings.json の外部記憶の設定を普通の設定（memory）へ移した（共通 ${fromFile.common ? 1 : 0} 件、session ${Object.keys(fromFile.sessions).length} 件。値は出さない。file は .migrated に退けた）`);
        } catch (e) {
          log(`移行失敗: memory-settings.json を退けられない: ${(e as Error).message}`);
          shrink();
        }
      } else {
        log(`移行失敗: 外部記憶の設定の移す先が無い session（session_create で作った物にも config の projects にも無い）。memory-settings.json にはその分だけを残す: ${orphans.join(",")}`);
        shrink();
        memoryFallback = rest;
      }
    } else if (commonChanged || sessionsChanged) log("外部記憶の設定の旧形式（url・token・agentId）を普通の MCP の設定の形へ書き換えた（値は出さない）");
    return { raw, changed: sessionsChanged && ok };
  };

  /**
   * 旧設定の統括の指定（center-settings.json の coordinator.session）を割り当てへ移す。冪等。
   * 割り当てを保存できた時だけ旧設定を消す（保存できなければ残して log。その間は統括の口は割り当て無し = 道具は出ない）。
   */
  const migrateLegacyMcp = async (rawCommon: unknown, list: SavedSession[]): Promise<unknown> => {
    const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
    const hasCoord = opts.centerStore !== undefined && isRec(rawCommon) && Object.hasOwn(rawCommon, "coordinator");
    const legacyFile = opts.legacyConnections?.load();
    if (legacyFile?.exists && legacyFile.problem)
      log(`移行失敗: mcp-connections.json を読めないので移さずに残す（${legacyFile.problem}）。直すか、中身を center-settings.json / sessions.json の mcpServers へ手で移す`);
    const fileData = legacyFile?.exists && !legacyFile.problem ? legacyFile.data : undefined;
    const legacyCtx = opts.legacyMcp;
    const entriesOf = (st: unknown): [string, unknown][] => (isRec(st) && isRec(st.mcpServers) ? Object.entries(st.mcpServers) : []);
    const hasLegacyEntries =
      legacyCtx !== undefined && (entriesOf(rawCommon).some(([, v]) => isLegacyEntry(v)) || list.some((r) => entriesOf(r.settings).some(([, v]) => isLegacyEntry(v))));
    if (!hasCoord && fileData === undefined && !hasLegacyEntries) return rawCommon;
    const raw: Record<string, unknown> = isRec(rawCommon) ? { ...rawCommon } : {};
    /** target.mcpServers に name が無ければ足す（設定にある物が勝つ = 冪等）。足したら true。 */
    const addTo = (target: Record<string, unknown>, name: string, v: unknown): boolean => {
      const cur = isRec(target.mcpServers) ? { ...target.mcpServers } : {};
      if (Object.hasOwn(cur, name)) return false;
      Object.defineProperty(cur, name, { value: v, enumerable: true, writable: true, configurable: true });
      target.mcpServers = cur;
      return true;
    };
    let sessionsChanged = false;
    let commonChanged = false;
    let ok = true;
    const touched = new Set<string>();
    /** session_create で作った session の設定へ足す。その session が無ければ false。 */
    const addSession = (name: string, conn: string, v: unknown): boolean => {
      const rec = list.find((r) => r.name === name);
      if (!rec) return false;
      const st: Record<string, unknown> = { ...(rec.settings ?? {}) };
      if (addTo(st, conn, v)) {
        rec.settings = st as ProjectSettings;
        sessionsChanged = true;
        touched.add(name);
      }
      return true;
    };
    /** 旧設定の 1 項目を普通の書き方へ。移せない物は元のまま返し、名前と理由だけを log に出す（値は出さない）。 */
    const conv = (where: string, name: string, v: unknown, session?: string): unknown => {
      if (!legacyCtx || !isLegacyEntry(v)) return v;
      const r = migrateEntry(v, legacyCtx, session !== undefined ? { session } : {});
      if (r.kind === "moved") {
        if (r.dropped.length) log(`移行: 旧設定の接続の一部の項目は普通の書き方に無いので移さなかった（名前だけ）: ${where}/${name}: ${r.dropped.join(", ")}`);
        return r.value;
      }
      if (r.kind === "fail") log(`移行失敗: 旧設定の接続を普通の書き方へ移せない（そのまま残す）: ${where}/${name}: ${r.reason}`);
      return v;
    };
    // 設定に既に在る旧設定の接続（builtin・auth.env）を普通の書き方へ
    if (legacyCtx) {
      const convMap = (st: Record<string, unknown>, where: string, session?: string): boolean => {
        let changed = false;
        const next: Record<string, unknown> = {};
        for (const [n, v] of entriesOf(st)) {
          const nv = conv(where, n, v, session);
          if (nv !== v) changed = true;
          Object.defineProperty(next, n, { value: nv, enumerable: true, writable: true, configurable: true });
        }
        if (changed) st.mcpServers = next;
        return changed;
      };
      if (convMap(raw, "共通")) {
        commonChanged = true;
        log("設定の旧設定の接続を普通の書き方へ移した（center 共通）");
      }
      for (const rec of list) {
        const st: Record<string, unknown> = { ...(rec.settings ?? {}) };
        if (convMap(st, rec.name, rec.name)) {
          rec.settings = st as ProjectSettings;
          sessionsChanged = true;
          touched.add(rec.name);
        }
      }
    }
    let coordinatorRaw: unknown;
    if (hasCoord) {
      coordinatorRaw = raw.coordinator;
      const legacy = readCoordinator(coordinatorRaw);
      const entry = legacyCtx?.coordinatorEntry() ?? null;
      if (legacy === null) {
        log("旧設定の統括の指定（center-settings.json の coordinator）が壊れているので捨てた");
        delete raw.coordinator;
        commonChanged = true;
        coordinatorRaw = undefined;
      } else if (entry === null) {
        ok = false;
        log(`移行失敗: 旧設定の統括の指定を移せない（統括の MCP の server の設定 coordinator-mcp.json が無い）。center-settings.json の coordinator は残す: session=${legacy}`);
      } else if (addSession(legacy, "bantou-coordinator", entry)) {
        delete raw.coordinator;
        commonChanged = true;
        log(`旧設定の統括の指定を session の設定（mcpServers の bantou-coordinator。type: http の 1 項目）へ移した: session=${legacy}`);
      } else {
        ok = false;
        log(`移行失敗: 旧設定の統括の指定の session が session_create で作った物の中に無い（${legacy}）。center-settings.json の coordinator は残す。その session の設定の mcpServers に統括の MCP の server の 1 項目を書く（README）`);
      }
    }
    if (fileData !== undefined) {
      for (const [name, c] of Object.entries(fileData.common)) if (addTo(raw, name, conv("mcp-connections.json 共通", name, c))) commonChanged = true;
      for (const [session, per] of Object.entries(fileData.sessions)) {
        for (const [name, ov] of Object.entries(per)) {
          if (!addSession(session, name, conv(`mcp-connections.json ${session}`, name, ov, session))) {
            ok = false;
            log(`移行失敗: mcp-connections.json の session が session_create で作った物の中に無い（${session}）。file は残す`);
            break;
          }
        }
      }
    }
    let saveOk = true;
    if (sessionsChanged) {
      try {
        await store.save(list);
      } catch (e) {
        saveOk = false;
        log(`移行失敗: session の設定を保存できない（次の起動でやり直す）: ${(e as Error).message}`);
      }
    }
    if (commonChanged && opts.centerStore) {
      try {
        await saveCommon(raw as ProjectSettings);
      } catch (e) {
        saveOk = false;
        log(`移行失敗: center 共通の設定を保存できない（次の起動でやり直す）: ${(e as Error).message}`);
      }
    }
    // 旧設定の coordinator が disk に残る時は、以後の保存で消えないよう書き戻す（移せた起動でも保存に失敗した時、移せなかった時）
    if (coordinatorRaw !== undefined && (!ok || !saveOk)) pendingCoordinator = coordinatorRaw;
    if (fileData !== undefined) {
      if (ok && saveOk) {
        try {
          opts.legacyConnections?.retire();
          log("mcp-connections.json の内容を普通の設定（mcpServers）へ移した（file は .migrated に退けた）");
        } catch (e) {
          log(`移行失敗: mcp-connections.json を退けられない（次の起動でも移すが、設定にある物が勝つので重複しない）: ${(e as Error).message}`);
        }
      } else log("mcp-connections.json は移し切れなかったので残す");
    }
    if (touched.size) log(`旧設定から mcpServers を設定へ移した session: ${[...touched].join(",")}`);
    return raw;
  };

  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  const notifySleep = (name: string, sleeping: boolean): Promise<void> => {
    // 利用者が止めた session には身代わりを立てない（外す側に倒す）
    if (sleeping && saved.get(name)?.userStopped === true) sleeping = false;
    const fail = (e: unknown): void => log(`スリープ状態の通知に失敗: ${name} ${e instanceof Error ? e.message : String(e)}`);
    try {
      return Promise.resolve(opts.onSleepChange?.(name, sleeping)).then(() => {}, fail);
    } catch (e) {
      fail(e);
      return Promise.resolve();
    }
  };

  const standInTimeoutMs = opts.standInTimeoutMs ?? STAND_IN_STOP_TIMEOUT_MS + 1_000;
  const peerGoneTimeoutMs = opts.peerGoneTimeoutMs ?? 20_000;
  const peerGonePollMs = opts.peerGonePollMs ?? 1_000;

  /** p を ms まで待つ。済んだら true、上限を過ぎたら false（p は投げない前提）。 */
  const within = async (p: Promise<unknown>, ms: number): Promise<boolean> => {
    let t: NodeJS.Timeout | undefined;
    const r = await Promise.race([p.then(() => true), new Promise<boolean>((res) => (t = setTimeout(() => res(false), ms)))]);
    clearTimeout(t);
    return r;
  };

  /** 身代わりを外し終えるまで待つ（上限つき）。claude を起動する前に呼ぶ（message が届いて起こす道 sleep-gate と同じ順）。 */
  const releaseStandIn = async (name: string): Promise<void> => {
    if (!(await within(notifySleep(name, false), standInTimeoutMs))) log(`身代わりを外し終えるのを待ち切れない（${standInTimeoutMs} ms）。そのまま起動する: ${name}`);
  };

  /**
   * 止めた claude の古い登録が broker から消えるのを待つ（上限つき。消えなくても先へ進む）。
   * supervisor.stop は wrapper の exit だけを待ち、孫の messenger MCP が登録を外すのは待たない。
   */
  const standInOf = (n: string, as?: SavedSession): boolean => (opts.isStandIn ?? ((x: string) => agentAvailability(agentOf((as ?? saved.get(x))?.agent)).capabilities?.messenger === "stand-in"))(n);
  /** 止める直前の未読の引き取り。身代わりが常に受ける session（codex 等）は引き取らない（身代わりが受けた物は身代わりの側で預かる。2 度渡さない）。投げない。 */
  const takeUnreadOf = async (name: string, to: string, ctx?: unknown, as?: SavedSession): Promise<unknown[]> => (standInOf(name, as) ? [] : ((await opts.takeUnread?.(name, to, ctx).catch(() => [])) ?? []));
  /** taken を渡すと、古い登録が残っている間も見る度に未読を引き取って（to 宛てに）足す（古い登録が受けた物を登録と一緒に消さない）。 */
  const waitPeerGone = async (name: string, take?: { to: string; taken: unknown[]; ctx?: unknown; as?: SavedSession }): Promise<void> => {
    const present = opts.peerPresent;
    if (!present) return;
    // 身代わりが常に登録されている session（messenger = stand-in）は、古い登録が消えても身代わりの登録が在り続ける。待っても必ず時間切れになるので待たない
    if (standInOf(name, take?.as)) return;
    const deadline = Date.now() + peerGoneTimeoutMs;
    for (;;) {
      const left = deadline - Date.now();
      let r: boolean | null | "timeout" = "timeout";
      if (left > 0) {
        let t: NodeJS.Timeout | undefined;
        r = await Promise.race([present(name).catch(() => null), new Promise<"timeout">((res) => (t = setTimeout(() => res("timeout"), left)))]);
        clearTimeout(t);
      }
      if (r === false) return;
      if (r === true && take) take.taken.push(...(await takeUnreadOf(name, take.to, take.ctx, take.as)));
      if (r === null) return; // 調べられない（broker に繋がらない等）。待っても分からないので先へ進む
      if (r === "timeout" || Date.now() >= deadline) {
        log(`止めた claude の古い登録が broker から消えない（${peerGoneTimeoutMs} ms 待った）。そのまま進む: ${name}`);
        return;
      }
      await sleep(Math.min(peerGonePollMs, Math.max(0, deadline - Date.now())));
    }
  };

  /**
   * 起動の指示（run）があれば、入力を止めて prompt つきで start する。start が投げた・起動しなかった時は解く（指示は渡らなかった扱い）。
   * run が無ければ今までの start（指示も入力の停止も無い）。
   */
  /** 移した session の会話 log に divider{migrated} を 1 回だけ入れる（dividerFor の一覧。log に同じ印が在れば入れない = 再起動で 2 重にならない）。 */
  const pushMigratedDivider = (name: string, applied = false): void => {
    try {
      const j = opts.handover?.readJournal();
      if (!j) return;
      // applied: 保留を今適用した（journal の項目は適用で消えているので、一覧を引かない）
      const listed = applied || Object.values(j.entries).some((e) => e.plan.dividerFor.includes(name) || e.plan.deferred.includes(name) || name in e.plan.deferredMoves);
      if (!listed) return;
      const marker = `handover:${saved.get(name)?.agentId ?? ""}`;
      const page = conv.hub.page(name, { latest: true }, 200).events as Array<{ event?: { kind?: string; reason?: string; sessionId?: string } }>;
      if (page.some((x) => x.event?.kind === "divider" && x.event.reason === "migrated" && x.event.sessionId === marker)) return;
      conv.hub.push(name, { type: "event", event: { kind: "divider", reason: "migrated", at: Date.now(), sessionId: marker } } as NormalizedOutput);
    } catch (e) { log(`区切りを入れられない: ${name} ${e instanceof Error ? e.message : String(e)}`); }
  };
  /**
   * 引き継ぎが file に書いた移しを、手元の行に当てる（file は読み直さない。書いた直後に同期で呼ばれるので、間に保存も操作も挟まらない）。
   * 当てる規則は file の側と同じ moveRow。対象は手元の全部の行（saved・使えない種類の foreign）。同じ object を直す（動いている起動・操作の参照を保つ）。
   */
  const applyMoves = (moves: readonly Move[]): void => {
    const movedNames = new Set<string>();
    for (const m of moves) {
      // 改名の保存を待っている間は、file はまだ旧い名前
      const alias = [...diskAlias].find(([, disk]) => disk === m.name)?.[0];
      const recs = [...saved.values(), ...foreign.values()].filter((r) => r.name === m.name || (alias !== undefined && r.name === alias));
      for (const rec of new Set(recs)) {
        const next = moveRow(rec as unknown as SessionRow, m);
        if (!next) continue;
        const { agent, sleeping } = rec;
        for (const k of Object.keys(rec)) if (!(k in next)) delete (rec as unknown as Record<string, unknown>)[k];
        Object.assign(rec, next);
        if (agentOf(agent) !== agentOf(rec.agent)) agentDirty = true;
        try {
          if (foreign.get(rec.name) === rec) rehome(rec);
          else {
            // 登録は起動のたびに引くので、種類・設定・指示（定義ごとの部分を含む）を今の行に合わせる
            supervisor.setAgent?.(rec.name, agentOf(rec.agent), rec.agentConfig);
            supervisor.setInstructions(rec.name, composeInstructions(common, rec.settings, agentIdent(rec).agentId));
            // 使えない種類の行（この manager が持つ）が使える種類へ移った: 復帰（rehome）と同じく、渡していない引継ぎは眠りの形で持ち、眠りは身代わりを置く
            const wasUnusable = !isClaudeKind(agent) && !agentAvailability(agentOf(agent)).available && agentOf(agent) !== agentOf(rec.agent);
            if (wasUnusable && rec.waking === true) {
              delete rec.waking;
              if (rec.sleepHandoff) rec.sleeping = true;
            }
            if ((sleeping === true) !== (rec.sleeping === true) || (wasUnusable && rec.sleeping === true)) void notifySleep(rec.name, rec.sleeping === true);
          }
          opts.onUsageEpoch?.(rec.name);
        } catch (e) { log(`移した session の登録を替えられない（記録は移した）: ${rec.name} ${e instanceof Error ? e.message : String(e)}`); }
        movedNames.add(rec.name);
      }
    }
    // 移った session ごとに、変更の知らせを 1 回だけ出す（原因つき）
    for (const name of movedNames) opts.events?.publish({ reason: "updated", name: name, cause: "agent-deleted" });
  };
  /** 使えない種類として持っていた行が移った: 保存する file を新しい種類に合わせ、使える種類になったら普通の session にする（起こさない）。 */
  const rehome = (rec: SavedSession): void => {
    const claude = isClaudeKind(rec.agent);
    if (claude) foreignInMain.add(rec.name);
    else foreignInMain.delete(rec.name);
    const taken = saved.has(rec.name) || supervisor.list().some((s) => s.project === rec.name);
    if (taken || !(claude || agentAvailability(agentOf(rec.agent)).available)) return;
    supervisor.add(toProject(rec), addOpts(rec));
    foreign.delete(rec.name);
    foreignInMain.delete(rec.name);
    foreignReason.delete(rec.name);
    saved.set(rec.name, rec);
    // 渡していない引継ぎは、復帰の時と同じく眠りの形で持つ（次に起こす時に渡る）
    if (rec.waking === true) {
      delete rec.waking;
      if (rec.sleepHandoff) rec.sleeping = true;
    }
    if (rec.sleeping === true) void notifySleep(rec.name, true);
    void mkdir(rec.path, { recursive: true }).catch((e) => log(`作業フォルダを作れない: ${rec.name} ${(e as Error).message}`));
  };
  opts.handover?.onWritten(applyMoves);
  /** 未割当（削除で定義が無くなった）session は Claude として起動せず断る。 */
  const unassignedReason = (name: string): string | null => {
    const r = saved.get(name) ?? foreign.get(name);
    return r?.unassignedBy ? UNASSIGNED_REASON : null;
  };
  /** 本体の process が在るか（一時チャットは数えない）。 */
  const mainLive = (name: string): boolean => {
    const i = supervisor.list().find((x) => x.project === name);
    const st = i ? statusOf(i).state : "stopped";
    return st !== "stopped" && st !== "error";
  };
  const inUse = (name: string): boolean => starting.has(name) || mainLive(name) || tempChats.get(name) !== undefined;
  /** 保留の移しを今行う（直列の中から呼ぶ）。 */
  const applyDeferredNow = async (name: string): Promise<{ applied: boolean; reason?: string }> => {
    // 本体が止まっていれば、残った一時チャットは閉じてから移す（本体を起こし直すので、どのみち閉じる）
    if (!starting.has(name) && !mainLive(name)) await tempChats.closeForMain(name, "main-stop").catch((e) => log(`一時チャットを閉じられない: ${name} ${(e as Error).message}`));
    return holdPersists(() => opts.handover!.applyDeferred(name));
  };
  /** 消した定義を指したまま（保留）の session か。journal を読めない時は false（送信・start の入口は applyDeferred が断る）。 */
  const holdsRemoved = (name: string): boolean => {
    const r = saved.get(name);
    if (!opts.handover || !r) return false;
    try { return Object.values(opts.handover.readJournal().entries).some((e) => e.op === "remove" && e.state === "agent_removed" && r.unassignedBy?.agentId !== e.agentId && (r.agentId ? r.agentId === e.agentId : e.plan.deferred.includes(name))); } catch { return false; }
  };
  /** 保留なら今移す。移したら true。 */
  const moveHeld = async (name: string): Promise<boolean> => holdsRemoved(name) && (await applyDeferredNow(name)).applied;
  const startWith = async (name: string, startOpts: { resume?: boolean; conversationId?: string }, run?: StartupRun): Promise<RcStatus> => {
    await manager.settleFor(name);
    await moveHeld(name); // 下で会話の id を捨てる前に（旧い id を履歴に残す）
    const unassigned = unassignedReason(name);
    if (unassigned) throw new Error(unassigned);
    // 起動の前のモデルの門は、会話の id を捨てる前に見る（断られたら記録の会話の id を残す。下の startGuarded も同じ判定でもう一度見る）
    guardModelRef.fn(name);
    // 新しい会話の起動では、前の会話の id を記録から捨てる（center が再起動しても前の会話を指さない）
    const old = saved.get(name);
    if (startOpts.resume !== true && old?.conversationId !== undefined) {
      delete old.conversationId;
      // 新しい id が分かる前に center が落ちても、古い会話を指さないよう、すぐ記録から消す
      await persist(false).catch((e) => log(`古い会話の id を記録から消せない: ${name} ${e instanceof Error ? e.message : String(e)}`));
    }
    if (!run || !opts.startup) return startGuarded(name, startOpts);
    // 起動を始めたかは起動の番号（startSeq）の変化で見分ける（既に動いている・閉じている途中・止める要求と重なった時は変わらない。時刻は同じ ms に 2 度付き得る）
    const startedBefore = supervisor.status(name).startSeq;
    opts.startup.begin(name, run);
    let st: RcStatus;
    try {
      st = await startGuarded(name, { ...startOpts, prompt: run.prompt });
    } catch (e) {
      opts.startup.abort(name);
      throw e;
    }
    // B12: 会話の session は最初の発言の結末（onFirstMessage・止めた時）で解く・決める（TUI の状態を見ない）
    if (isConversation(name)) return st;
    // 起動しなかった返り（停止をすぐ解く。受け手には failed = 引継ぎの参照は残る）。起動した後の error・停止も解く
    if ((st.state !== "starting" && st.state !== "connected") || st.startSeq === startedBefore) opts.startup.abort(name);
    return st;
  };

  /** session ごとの、引継ぎつきの起床の番号（前の起床の結果が遅れて来ても、次の起床の印を触らない）。 */
  const wakeNos = new Map<string, number>();
  /**
   * 起こした session の引継ぎが渡らないまま、claude が動かなくなった（failed）。
   * 再起動の上限・起動の失敗（state=error）なら、眠りに戻して引継ぎの参照を残す（次に起こす時に、また渡る）。手で止めた時は、止めたまま参照だけ残す。
   */
  const undelivered = (name: string, wakeNo: number): Promise<void> =>
    serial(async () => {
      const rec = saved.get(name);
      // 眠り直した・消えた・次の起床が始まっている・wake の失敗の道が先に戻した時は、何もしない
      if (!rec || rec.waking !== true || wakeNos.get(name) !== wakeNo) return;
      delete rec.waking;
      // B13: 会話の session は supervisor の失敗（convFailure）で見る（Proxy は status を TUI から引くので error にならない）
      const back = supervisor.status(name).state === "error" || convFailure(name) !== undefined;
      if (back) {
        rec.sleeping = true;
        // 眠りの判定（state=stopped）に合わせる
        await supervisor.stop(name).catch((e) => log(`眠りに戻す時に停止できない: ${name} ${(e as Error).message}`));
        convBackToSleep(name);
      }
      await persist().catch((e) => log(`引継ぎが渡らなかった事を保存できない: ${name} ${(e as Error).message}`));
      if (!back) return;
      void notifySleep(name, true);
      opts.events?.publish({ reason: "sleep", name });
      log(`引継ぎが渡らないまま claude が終わったので、眠りに戻した（引継ぎは残す）: ${name}`);
    });

  /** 読めない remoteAgents を log に出した session（1 回だけ出す）。 */
  const badRemoteAgents = new Set<string>();
  const remoteAgentRecord = (rec: SavedSession | undefined): RemoteAgentRecord => {
    const r = readRemoteAgents(rec?.remoteAgents);
    const bad = r.items.filter((i) => i.ref === undefined).length;
    if (rec !== undefined && (r.nameless || bad > 0) && !badRemoteAgents.has(rec.name)) {
      badRemoteAgents.add(rec.name);
      log(`session の remote の agent の記録に読めない物が在る（${r.nameless ? "どの server の物か読めないので、この session の remote の起動は全部断る" : `${bad} 件の server への起動を断る`}）: ${rec.name}`);
    }
    return r;
  };
  const remoteAgentRefs = (rec: SavedSession | undefined): RemoteAgentRef[] => remoteAgentRecord(rec).items.flatMap((i) => (i.ref ? [i.ref] : []));

  const savedOrThrow = (name: string): SavedSession => {
    const rec = saved.get(name);
    if (rec) return rec;
    const fr = foreign.get(name);
    if (fr) throw new Error(`使えないエージェントの session のため変更できない（消すだけ可能）: ${name} ${foreignInfo(fr).lastError ?? ""}`.trim());
    const known = supervisor.list().some((s) => s.project === name);
    throw new Error(known ? `session_create で作ったものではない（config 由来）: ${name}` : `未定義の session: ${name}`);
  };

  /** 復帰の前半: 記録を読み、全部を一覧に並べる（起こさない）。並べる所は途中で待たないので、一部だけ並んだ一覧は外から見えない。止まったら null。 */
  const load = async (before?: () => Promise<void>): Promise<{ names: string[]; migrated: boolean; rewake: string[] } | null> => {
    await before?.();
    if (halted) return null;
    const readCommon = async (st: JsonObjectStore<ProjectSettings>): Promise<unknown> => {
      try { return await (st.loadStrict ? st.loadStrict() : st.load()); } catch (e) {
        commonUnreadable = e instanceof Error ? e.message : String(e);
        log(`center 共通の設定を読めない（この file には保存しない）: ${commonUnreadable}`);
        return undefined;
      }
    };
    let rawCommon: unknown = opts.centerStore ? await readCommon(opts.centerStore) : undefined;
    // 読めない・壊れた file は空と見なさない（unreadable が在る間は上書きしない）。片方だけ読めない時は、読めた側の session は起こす
    const read = async (st: JsonListStore<SavedSession>, which: "main" | "others"): Promise<SavedSession[]> => {
      try { return await (st.loadStrict ? st.loadStrict() : st.load()); } catch (e) {
        unreadable[which] = e instanceof Error ? e.message : String(e);
        log(`session の記録を読めない（この file には保存しない）: ${unreadable[which]}`);
        return [];
      }
    };
    let list = await read(store, "main");
    let agentList = opts.agentStore ? await read(opts.agentStore, "others") : [];
    if (opts.handover) {
      try {
        const c = collapseSessionRows(list as never, agentList as never, opts.handover.readJournal());
        list = c.main as never;
        agentList = c.others as never;
      } catch (e) { log(`journal を読めないので記録の重なりを畳まない: ${e instanceof Error ? e.message : String(e)}`); }
    }
    // codex の記録は agent-sessions.json に在る。どちらかに claude 以外の記録が在る時だけ、実行 file を確かめる（claude だけの host は待たない）
    if ([...list, ...agentList].some((r) => r.agent !== undefined && !isClaudeKind(r.agent))) await probeAgentsFresh();
    if (halted) return null;
    rawCommon = await migrateLegacyMcp(rawCommon, list);
    const mem = await migrateLegacyMemory(rawCommon, list);
    rawCommon = mem.raw;
    if (halted) return null;
    // 移行（#228・D11）: repository の無い記録に、session を起こす前に新しい置き場（<path>/repo）を用意する。起点はここでは替えない（旧い配置のまま起こす）。
    // 用意できない記録は blocked と理由を持つだけで、起動は止めない。状態は起動のたびに置き場から確かめ直すので、ここでは保存しない
    // （復帰だけで記録の file を書き換えない。次に記録を保存する時に一緒に書かれる）
    for (const s of [...list, ...agentList]) {
      if (halted) return null;
      // 設定で止めてある時（migrateSessions: false）は用意せず、前の起動が残した途中の状態も外す（依頼のきっかけにしない）
      if (config.migrateSessions === false) {
        if (s !== null && typeof s === "object") delete s.repositoryMigration;
        continue;
      }
      if (s === null || typeof s !== "object" || s.repository || typeof s.name !== "string" || !SESSION_NAME.test(s.name) || typeof s.path !== "string" || !isAbsolute(s.path)) continue;
      const before = s.repositoryMigration;
      const now = await prepareRepositoryMigration(s.path, repoLayout, opts.repoMigrationTimeoutMs);
      if (before?.state !== now.state || before?.reason !== now.reason) {
        s.repositoryMigration = now;
        log(now.state === "prepared" ? `session の移行の用意: 新しい置き場を置いた（起点はまだ替えない）: ${s.name} (${join(s.path, REPO_DIR)})` : `session の移行を見送る（旧い配置のまま）: ${s.name} ${now.reason ?? ""}`);
      }
    }
    if (halted) return null;
    // ---- ここから戻るまで待たない ----
    migStats.n = 0;
    migStats.fresh = 0;
    migStats.err = 0;
    if (opts.centerStore) {
      common = readCenterSettings(rawCommon);
      if (Object.keys(common).length) log(`center 共通の設定を読んだ (項目: ${Object.keys(common).join(",")})`);
    }
    // claude 以外の記録: この版で使えない物は起こさず、消さず、一覧に出す（使える物はまだ無い）
    const holdForeign = (s: SavedSession, inMain: boolean): boolean => {
      const agent = agentOf(s.agent);
      if (inMain && isClaudeKind(agent)) return false;
      // 使える agent の記録は起こす（agent-sessions.json にあっても、sessions.json にあっても）
      // 知っている種類（SDK・実行 file が今は無いだけ）は、普通の session として持つ。設定は変えられ、起動だけが理由つきで断られる（起こさない）
      if (!isClaudeKind(agent) && agentAvailability(agent).capabilities !== null) {
        agentDirty = true;
        return false;
      }
      if (typeof s.name !== "string" || foreign.has(s.name)) return true;
      foreign.set(s.name, s);
      if (inMain) foreignInMain.add(s.name);
      log(`session は使えないエージェントのまま保持（起こさない）: ${s.name} (${agent})`);
      return true;
    };
    const usable = agentList.filter((s) => !holdForeign(s, false));
    /** 起こした後、引継ぎが渡る前に center が終わった session（眠りに戻してから、同じ引継ぎで起こす）。 */
    const rewake: string[] = [];
    const names: string[] = [];
    // claude の記録（sessions.json）を先に起こす（0.1.81 と同じ順。codex の起動が遅くても claude を待たせない）
    for (const s of [...list.filter((s) => !holdForeign(s, true)), ...usable]) {
      try {
        if (!SESSION_NAME.test(s.name) || !isAbsolute(s.path)) throw new Error("保存内容が不正");
        supervisor.add(toProject(s), addOpts(s));
        saved.set(s.name, s);
        names.push(s.name);
        if (s.waking === true) {
          delete s.waking;
          // 使えない種類は起こせない: 渡していない引継ぎは眠りの形で持つ（使える種類へ替えた後、次に起こす時に渡る）
          if (!isClaudeKind(s.agent) && !agentAvailability(agentOf(s.agent)).available) {
            if (s.sleepHandoff) s.sleeping = true;
          } else if (s.userStopped !== true && s.sleeping !== true && s.sleepHandoff && opts.wakeStartup) {
            s.sleeping = true;
            rewake.push(s.name);
            log(`引継ぎが渡る前に center が終わっていた。同じ引継ぎで起こし直す: ${s.name}`);
          }
        }
        if (s.sleeping !== true && s.userStopped !== true && (isClaudeKind(s.agent) || agentAvailability(agentOf(s.agent)).available)) toRestore.set(s.name, "waiting");
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        log(`session 復帰失敗: ${s.name} ${why}`);
        // 復帰できなかった記録は捨てない（次の保存で消えてしまう）。持ち続けて、使えない session と同じ形で一覧に出す。
        // （名前・path が不正な記録は従来どおり飛ばす）。同じ名前の起きた session が在る時は、一覧に出さず（foreign の一覧は名前の重なりを省く）、log と保存だけ残す（版を前に戻した間に同じ名前を作った時）
        if (typeof s.name === "string" && SESSION_NAME.test(s.name) && typeof s.path === "string" && isAbsolute(s.path) && saved.get(s.name) !== s && !foreign.has(s.name)) {
          foreign.set(s.name, s);
          foreignReason.set(s.name, `復帰できない: ${why}`);
          if (list.includes(s)) foreignInMain.add(s.name);
          log(`復帰に失敗した記録を保持（保存からは消さない）: ${s.name}`);
        }
      }
    }
    return { names, migrated: mem.changed, rewake };
  };
  /** 復帰の後半: 並べた session を 1 つずつ起こす。順番を待つ間も利用者の操作は効くので、毎回今の記録を見る。 */
  const bringUp = async (o: { names: string[]; migrated: boolean; rewake: string[] }): Promise<void> => {
    // 眠っていた session は起こさない（messenger の宛先になるか、開かれたら起きる）
    for (const name of o.names) if (saved.get(name)?.sleeping === true) void notifySleep(name, true);
    for (const name of o.names) {
      if (halted) break;
      const s = saved.get(name);
      if (!s) continue;
      try {
        await mkdir(s.path, { recursive: true });
        if (s.sleeping === true) log(`session スリープのまま復帰: ${name} (${s.path})`);
        if (halted || toRestore.get(name) !== "waiting") continue;
        const rec = saved.get(name);
        if (!rec || rec.sleeping === true || rec.userStopped === true) { toRestore.delete(name); continue; }
        toRestore.set(name, "starting");
        let run: StartupRun | undefined;
        try {
          run = opts.restoreStartup?.(name);
        } catch (e) {
          log(`app 再起動の起動の指示を作れない（指示なしで起こす）: ${name} ${e instanceof Error ? e.message : String(e)}`);
        }
        try { guardModelRef.fn(name); } catch (e) {
          // モデルの断り: 理由は一覧を作る時に今の記録から出す（modelRefusalNow）。changed は下の catch が 1 回出す
          throw e;
        }
        await startWith(name, resumeOpts(rec), run);
        log(`session 復帰: ${name} (${rec.path})`);
      } catch (e) {
        log(`session 復帰失敗: ${name} ${e instanceof Error ? e.message : String(e)}`);
        if (toRestore.get(name) === "waiting") {
          toRestore.delete(name);
          // 起こす前に失敗した（作業 dir を作れない等）: 読み終えた時に「起動中」を見た画面に、止まっている事を知らせる
          if (!mainLive(name)) opts.events?.publish({ reason: "changed", name });
        }
      } finally {
        if (toRestore.get(name) === "starting") {
          toRestore.delete(name);
          // 起きずに終わった: 「起動中」を見た画面に、元の状態を知らせる
          if (!mainLive(name)) opts.events?.publish({ reason: "changed", name });
        }
      }
    }
    if (halted) return;
    if (migStats.n > 0) log(`会話の道へ移した ${migStats.n} 件（新しい会話 ${migStats.fresh} 件・error ${migStats.err} 件）`);
    if (o.migrated) await persist();
    for (const name of o.rewake) void manager.wake(name).catch((e) => log(`引継ぎを渡せていない session を起こし直せない（眠ったまま）: ${name} ${e instanceof Error ? e.message : String(e)}`));
  };

  const manager: SessionManager = {
    async flushPersists(timeoutMs) {
      // E6: 正しく止まる時、turn の途中（busy）だった会話の印を控えに残す（flush の前に投げ、一緒に待つ）
      let marked = false;
      for (const [n, r] of saved) {
        if (r.sleeping !== true && r.turnCut !== true && conv.sessions.get(n)?.state === "busy") {
          r.turnCut = true;
          marked = true;
        }
      }
      if (marked) trackPersist(persist(false).catch((e) => log(`turn の印を保存できない: ${(e as Error).message}`)));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<void>((r) => (timer = setTimeout(r, timeoutMs)));
      try {
        // 待つ間に増えた保存も待つ
        while (pendingPersists.size > 0) {
          let timedOut = true;
          await Promise.race([Promise.allSettled([...pendingPersists]).then(() => void (timedOut = false)), limit]);
          if (timedOut) {
            log(`終わりの保存待ちが上限（${timeoutMs}ms）に達した`);
            break;
          }
        }
      } finally {
        clearTimeout(timer);
      }
    },
    async restore(before) {
      const order = await load(before).catch((e: unknown) => {
        // 思わぬ失敗: 一覧は空のまま。file を空で上書きしない（待っている操作は、下で進んで断られる）
        unreadable.main ??= e instanceof Error ? e.message : String(e);
        log(`session の記録を読み込めない: ${unreadable.main}`);
        return null;
      });
      gate.open();
      // 画面が一覧を取り直す（session が 1 つも無い・読めなかった時も、「読み込み中」が終わった事を知らせる）
      for (const n of order?.names ?? []) opts.events?.publish({ reason: "restored", name: n });
      if (!gate.loading) opts.events?.publish({ reason: "changed", name: "" });
      if (order) await bringUp(order);
    },

    create: (input) =>
      serial(async () => {
        const { name } = input;
        if (!SESSION_NAME.test(name)) throw new Error("name は英数字と _ - のみ");
        refuseNewName("作成");
        let agentId: string | undefined;
        let kind = input.agent;
        if (input.agentId !== undefined) {
          const na = opts.namedAgentInfo?.(input.agentId) ?? null;
          if (!na) throw new SessionModelError("unknown_agent", AGENT_GONE);
          if (input.agent !== undefined && agentOf(input.agent) !== agentOf(na.kind)) throw new Error(`agent の種類が食い違う: 指定 ${input.agent}、agent「${na.name}」は ${na.kind}`);
          kind = na.kind;
          // 新しく作る session には常に agentId を書く
          agentId = input.agentId;
        } else if (opts.pickAgent) {
          // agentId の無い指定（古い画面）も同じ引き方。0 件・決まらないは理由つきで断る
          const p = opts.pickAgent(input.coordinator || input.agentName !== undefined ? { coordinator: { agentName: input.agentName } } : { agent: kind, anyIfSingle: true });
          if (!p.ok) throw new Error(p.reason);
          agentId = p.row.id;
          kind = p.row.kind;
        } else if (opts.namedAgentInfo) {
          const k = agentOf(kind);
          if (opts.namedAgentInfo(k)) agentId = k;
        }
        const agent = agentOf(kind);
        // モデル: 明示 → 定義の既定。一覧に無い・別の種類は Center の側で断る（別の物に替えない）
        const explicitModel = input.model !== undefined && input.model !== "" ? resolveExplicit(agent, input.model) : undefined;
        if (!isClaudeKind(agent)) await probeAgentsFresh();
        const av = agentAvailability(agent);
        if (!av.available) throw new Error(`エージェント ${agent} は使えない: ${av.reason ?? "理由不明"}`);
        if (foreign.has(name)) throw new Error(`name が既に使われている（使えないエージェントの session）: ${name}`);
        const existing = supervisor.list();
        if (existing.some((s) => s.project === name)) throw new Error(`name が既に使われている: ${name}`);
        let path = input.path;
        if (path === undefined) {
          if (!config.workspace) throw new Error("path を省略できない: config に workspace が無い（path を指定する）");
          path = join(config.workspace, name);
        }
        if (!isAbsolute(path)) throw new Error("path は絶対パスで指定する");
        path = resolve(path);
        const clash = existing.find((s) => resolve(s.path) === path);
        if (clash) throw new Error(`path が既に使われている: ${path}（${clash.project}）`);
        const rc = opts.remoteNameConflict?.(name, "create");
        if (rc) throw new Error(rc);
        checkSettings(input.settings, "session");
        // リポジトリの選び方（省略 = ローカル git）。接続が無い等は、何かを作る前に理由つきで断る
        const repoPlan = planRepository(input.repository, opts.repoConnections);
        const settings = input.settings ? mergeSettings(undefined, input.settings) : undefined;
        const rec: SavedSession = {
          name,
          path,
          permissionMode: input.permissionMode ?? "auto",
          ...(!isClaudeKind(agent) ? { agent } : {}),
          ...(agentId ? { agentId } : {}),
          ...(settings && Object.keys(settings).length ? { settings } : {}),
          ...(agentCaps(agent)?.conversation === true ? { conversation: true as const } : {}),
          createdAt: new Date().toISOString(),
          repository: repoPlan.repository,
        };
        if (explicitModel) {
          rec.modelId = explicitModel.id;
          rec.modelOverride = true;
          rec.agentConfig = { ...(rec.agentConfig ?? {}), model: explicitModel.value };
        } else applyModelDefault(rec);
        // 起動の前のモデルの門（D136）: 起動の道と同じ launchRefusal を、何かを作る前（承認の台帳・作業 dir・記録・event の前）に見る。
        // 定義の既定が一覧に無く起動の値が決まらない物は、start: false でも作らずに理由つきで断る（画面の明示の一覧に無い物と同じ unknown_model。作る時は session がまだ無いので、直し方の文は「エージェントの設定」「作る時に選ぶ」にする）
        const refused = launchRefusal(agent, rec.modelId, typeof rec.agentConfig?.model === "string" ? rec.agentConfig.model : null);
        if (refused) throw typeof rec.agentConfig?.model === "string" && rec.agentConfig.model !== "" ? new Error(refused) : new SessionModelError("unknown_model", refused.replace(/session の設定でモデルを選び直す$/, "エージェントの設定で既定のモデルを選び直すか、作る時にモデルを選ぶ"));
        // この名前の残りの承認の件（印を書けずに残った件・config から外して消えた session の件）を、新しい session に届かせない（冪等。dir を作る前に呼ぶ: 失敗しても空の dir が残らない）
        if (opts.onDeleted) {
          try {
            await opts.onDeleted(name);
          } catch (e) {
            throw new Error(`承認の台帳に印を書けない: ${name} ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        await mkdir(path, { recursive: true });
        // リポジトリの置き場（<path>/repo）を作る。失敗したら作りかけは残らず、記録も足さない（ここで投げる）
        const placed = await repoPlan.place(repoLayout, path);
        // 既に在った置き場をそのまま使った（削除の後に同じ path で作り直した時など）。中身にも remote にも触らない。記録はローカル git のまま
        if (placed === "reused") log(`session 作成: 既に在るリポジトリの置き場をそのまま使う: ${name} (${join(path, REPO_DIR)})${(await repoLayout.hasRemote(path)) ? "。remote が付いているが、記録はローカル git のまま（remote には触らない）" : ""}`);
        /** この作成で作った置き場を消す（記録を足せなかった時）。在った物を使った時は消さない。 */
        const dropRepo = (): Promise<void> => placed === "reused" ? Promise.resolve() : rm(join(path, REPO_DIR), { recursive: true, force: true }).catch((e) => log(`リポジトリの置き場を消せない: ${name} ${(e as Error).message}`));
        try {
          supervisor.add(toProject(rec), addOpts(rec));
        } catch (e) {
          await dropRepo();
          throw e;
        }
        // 設定 file の値を記録へ写してから足す（新しい記録の mcpServers / memory は disk に無いので、写した後に入れる）
        adoptMcpFromDisk();
        saved.set(name, rec);
        try {
          await persist(false);
        } catch (e) {
          saved.delete(name);
          await supervisor.remove(name);
          await dropRepo();
          throw new Error(`状態ファイルに保存できない: ${(e as Error).message}`);
        }
        opts.events?.publish({ reason: "created", name });
        if (input.start === false) {
          log(`session 作成（起動しない）: ${name} (${path})`);
          return info(supervisor.status(name));
        }
        if (rec.conversation === true) {
          // 会話の表示（B11・X4）: claude・codex の新しい session は TUI でなく会話の supervisor（claude は stream、codex は app-server）で起こす
          await startConversation(rec);
          log(`session 作成（会話の表示）: ${name} (${path})`);
          return info(supervisor.status(name));
        }
        const st = await supervisor.start(name);
        log(`session 作成: ${name} (${path})`);
        return info(await settle(name, st));
      }),

    publishRepository: (input) =>
      serial(async () => {
        const { name } = input;
        const rec = saved.get(name);
        if (!rec) {
          const known = supervisor.list().some((p) => p.project === name);
          throw new Error(known ? `session_create で作ったものではない（config 由来）: ${name}` : gate.loading ? gate.reason : `未定義の session: ${name}`);
        }
        // 向きはローカル git → 新規の先だけ。何かを作る前に断る
        if (!rec.repository) throw new RepoError("layout_conflict", `リポジトリの定義が無い session（新しい起点へ移す前）: ${name}`);
        if (rec.repository.ref.kind !== "local") throw new RepoError("layout_conflict", `リポジトリは既に ${rec.repository.ref.kind} に在る: ${name}`);
        const conn = opts.repoConnections?.get(input.connection);
        if (!conn) throw new RepoError("no_connection", `接続が無い: ${input.connection}`);
        if (conn.state === "needs-reauth") throw new RepoError("needs_reauth", `接続し直しが要る: ${conn.label}`);
        const provider = opts.repoConnections?.provider(conn.kind);
        if (!provider) throw new RepoError("no_connection", `接続の種類が使えない: ${conn.kind}`);
        if (await repoLayout.hasRemote(rec.path)) throw new RepoError("layout_conflict", `置き場に既に remote が付いている: ${name}`);
        const target = { owner: input.owner, name: input.repoName };
        await provider.createRepo(conn.id, { ...target, private: input.private ?? true });
        // ここから先の失敗は、接続の先に作った物が残る（消す口は無い）。記録はローカル git のまま
        const remains = `接続の先のリポジトリ ${target.owner}/${target.name} は作成済みで、残っている（要らなければ接続の先で消す）`;
        try {
          // 認証は使い終わりに publishTo が片付ける（失敗しても）
          await repoLayout.publishTo(rec.path, await provider.gitAuth(conn.id, target));
        } catch (e) {
          // 想定外の Error の文は出さない（何が入っているか分からない）
          throw new RepoError(e instanceof RepoError ? e.code : "failed", `${e instanceof RepoError ? e.message : "付け替えに失敗した"}。${remains}`);
        }
        const prev = rec.repository;
        rec.repository = { layout: 1, ref: { kind: conn.kind, connection: conn.id, ...target } };
        try {
          await persist();
        } catch (e) {
          rec.repository = prev;
          // 記録（ローカル git）と置き場を揃える: 付けた remote を外す
          const undone = await repoLayout.removeOrigin(rec.path).then(() => true, (x: unknown) => (log(`付け替えの取り消し: 置き場の remote を外せない: ${name} ${x instanceof Error ? x.message : String(x)}`), false));
          throw new RepoError("failed", `状態ファイルに保存できない: ${(e as Error).message}。${undone ? "置き場の remote は外した" : "置き場の remote を外せなかった（置き場に origin が残っている）"}。${remains}`);
        }
        opts.events?.publish({ reason: "updated", name });
        log(`session のリポジトリを付け替え: ${name} → ${conn.kind} ${target.owner}/${target.name}`);
        return info(supervisor.status(name));
      }),

    getSettings: (name) => {
      const known = supervisor.list().some((p) => p.project === name);
      if (!known) throw new Error(gate.loading ? gate.reason : `未定義の session: ${name}`);
      adoptMcpFromDisk();
      return { name, settings: readSettings(saved.get(name)?.settings) };
    },

    updateSettings: (name, patch) =>
      serial(async () => {
        checkSettings(patch, "session");
        const rec = saved.get(name);
        if (!rec) {
          const known = supervisor.list().some((p) => p.project === name);
          throw new Error(known ? `session_create で作ったものではない（config 由来）: ${name}` : `未定義の session: ${name}`);
        }
        // 設定 file の今の値（運用者の直接の書き換えを含む）に重ねる。保存では写し直さない（写すと今の更新が file の古い値で巻き戻る）
        adoptMcpFromDisk();
        const prev = rec.settings;
        const next = mergeSettings(readSettings(prev), patch);
        if (Object.keys(next).length) rec.settings = next;
        else delete rec.settings;
        try {
          await persist(false);
        } catch (e) {
          if (prev === undefined) delete rec.settings;
          else rec.settings = prev;
          throw new Error(`状態ファイルに保存できない: ${(e as Error).message}`);
        }
        supervisor.setInstructions(name, composeInstructions(common, next, agentIdent(rec).agentId));
        supervisor.setAddDirs(name, composeAddDirs(common, next));
        supervisor.setOutputStyle(name, composeOutputStyle(common, next));
        log(`session の設定を更新: ${name} (項目: ${Object.keys(next).join(",") || "なし"})`);
        const before = composeServers(prev);
        const after = composeServers(next);
        if (JSON.stringify(before) !== JSON.stringify(after) && opts.notifyServersChanged) {
          const fmt = (s: string[] | undefined): string => (s === undefined ? "指定なし（全部）" : s.length === 0 ? "なし（どの server も使わない）" : s.join(", "));
          const text = `[使う server の範囲が変わった] ${fmt(before)} → ${fmt(after)}。remote_send・worker_reply・remote_list の既定はこの範囲に従う。範囲外になった自分の古い cap は server を指して remote_stop で片付けられる。（session の設定 settings.servers。起動時の指示文には次の起動で反映される）`;
          void Promise.resolve(opts.notifyServersChanged(name, text)).then(
            (r) => { if (!r.ok) log(`範囲の変更を知らせられない: ${name} ${r.reason ?? ""}`); },
            (e: unknown) => log(`範囲の変更を知らせられない: ${name} ${e instanceof Error ? e.message : String(e)}`),
          );
        }
        return { name, settings: next };
      }),

    getCenterSettings: () => {
      adoptMcpFromDisk();
      return { settings: readCenterSettings(common) };
    },

    serversOf: (name) => composeServers(saved.get(name)?.settings),

    memoryOf: (name) => {
      // 設定 file の今の値（file を読めなければメモリ上の値）。順に session の値（sessions.json の記録の settings.memory、
      // 記録の無い config の projects 由来の session は共通の設定の projectMemory）、移し切れていない旧 file の session の値、共通の値
      const src = opts.mcpSource?.();
      const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
      const own = src ? src.sessionMemory.get(name) : saved.get(name)?.settings?.memory;
      const pm = src ? src.projectMemory : common.projectMemory;
      const proj = !saved.has(name) && isRec(pm) && Object.hasOwn(pm, name) ? pm[name] : undefined;
      const com = src ? src.memory : common.memory;
      return validMemoryDef(own ?? proj ?? memoryFallback?.sessions[name] ?? com ?? memoryFallback?.common);
    },

    mcpConnections: () => {
      if (opts.mcpSource) {
        const src = opts.mcpSource();
        // 設定 file を読めない時は割り当て無し（fail closed）
        if (!src) return { data: emptyConnections(), problems: ["設定 file を読めない"] };
        return connectionsFromSettings({ mcpServers: src.common }, [...src.sessions].map(([n, m]): [string, { mcpServers: unknown }] => [n, { mcpServers: m }]));
      }
      return connectionsFromSettings(common, [...saved.values()].map((r): [string, ProjectSettings | undefined] => [r.name, r.settings]));
    },

    updateCenterSettings: (patch) =>
      serial(async () => {
        checkSettings(patch, "common");
        // servers は session の設定だけ。null（削除）は無害なので通し、それ以外は黙って捨てずに error にする
        if (patch.servers !== undefined && patch.servers !== null) throw new Error(CENTER_SERVERS_ERROR);
        adoptMcpFromDisk();
        const prev = common;
        const next = readCenterSettings(mergeSettings(prev, patch as ProjectSettingsPatch));
        if (opts.centerStore) {
          try {
            await saveCommon(withLegacyCommon(next));
          } catch (e) {
            throw new Error(`設定ファイルに保存できない: ${(e as Error).message}`);
          }
        }
        common = next;
        // 全 session の次の起動から効く（動いている session は起動し直さない）
        for (const rec of saved.values()) {
          supervisor.setInstructions(rec.name, composeInstructions(common, rec.settings, agentIdent(rec).agentId));
          supervisor.setAddDirs(rec.name, composeAddDirs(common, rec.settings));
          supervisor.setOutputStyle(rec.name, composeOutputStyle(common, rec.settings));
        }
        log(`center 共通の設定を更新 (項目: ${Object.keys(next).join(",") || "なし"})`);
        return { settings: next };
      }),

    update: (input) =>
      serial(async () => {
        const { name } = input;
        const rec = saved.get(name);
        if (!rec) {
          const fr = foreign.get(name);
          if (fr) throw new Error(`使えないエージェントの session のため変更できない（消すだけ可能）: ${name} ${foreignInfo(fr).lastError ?? ""}`.trim());
          const known = supervisor.list().some((s) => s.project === name);
          throw new Error(known ? `session_create で作ったものではない（config 由来）: ${name}` : `未定義の session: ${name}`);
        }
        const existing = supervisor.list();
        const newName = input.newName ?? name;
        if (!SESSION_NAME.test(newName)) throw new Error("name は英数字と _ - のみ");
        const renaming = newName !== name;
        if (renaming) refuseNewName("改名");
        if (renaming && existing.some((s) => s.project === newName)) throw new Error(`name が既に使われている: ${newName}`);
        if (renaming) {
          const rc = opts.remoteNameConflict?.(newName, "rename", name);
          if (rc) throw new Error(rc);
        }
        let newPath = rec.path;
        if (input.path !== undefined) {
          if (!isAbsolute(input.path)) throw new Error("path は絶対パスで指定する");
          newPath = resolve(input.path);
        }
        const moving = resolve(newPath) !== resolve(rec.path);
        if (moving) {
          const clash = existing.find((s) => s.project !== name && resolve(s.path) === newPath);
          if (clash) throw new Error(`path が既に使われている: ${newPath}（${clash.project}）`);
          // 移動は今のフォルダの中へはできない（親 dir を作ってから rename が失敗し、空 dir が残る）
          const rel = relative(resolve(rec.path), newPath);
          if (input.move === true && rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) throw new Error(`今のフォルダの配下へは移動できない: ${newPath}（${rec.path}）`);
          // リポジトリを持つ session は、新しい path を作るだけの変更を断る（新しい path に repo/ が無く、黙ってリポジトリとの対応が切れる）
          if (rec.repository && input.move !== true) throw new Error("リポジトリを持つ session の path は、移動（move）でだけ変えられる");
        }
        if (!renaming && !moving) throw new Error("変更が無い: newName か今と違う path を指定する");

        const oldRec = rec;
        // 名前・path の変更は止めて起動し直す操作なので、眠っていた session も起きる
        const wasSleeping = rec.sleeping === true;
        // 眠ったまま付け替えるのは claude 以外（0.1.81 の claude は、改名で起きて元の会話で起動し直す。その動きは変えない）
        // 未割当の session は起こせない（起動を断る）ので、種類に依らず眠ったまま
        let keepSleep = wasSleeping && (!isClaudeKind(rec.agent) || rec.unassignedBy !== undefined);
        // 起きている session は前の会話の続き（codex は会話の id を渡す）。眠っている session は眠ったまま、引継ぎの参照も持ち越す（起こすと渡る）
        let liveConversationId = wasSleeping ? undefined : await awaitConversationId(name, rec.agent);
        const renamed = (): SavedSession => {
          const newRec: SavedSession = { ...rec, name: newName, path: newPath };
          if (liveConversationId) newRec.conversationId = liveConversationId;
          // 引継ぎの置き場の鍵は、書いた時の名前（改名しても起こす時に取り出せるよう、元の名前を控える）
          if (keepSleep && rec.sleepHandoff) newRec.sleepHandoff = { ...rec.sleepHandoff, session: rec.sleepHandoff.session ?? name };
          if (!keepSleep) {
            delete newRec.sleeping;
            // 起きる時は元の会話（resume）で起動する。渡さない引継ぎの参照は持ち越さない
            delete newRec.sleepHandoff;
          }
          delete newRec.waking;
          return newRec;
        };
        let newRec = renamed();
        const doMove = moving && input.move === true;
        let renamedRemotes = false;
        let moved = false;
        let swapped = false;
        let added = false;
        stopping(name, true);
        const ctx = wasSleeping || standInOf(name) ? undefined : await opts.prepareTake?.(name, newName).catch(() => undefined);
        const taken = wasSleeping ? [] : await takeUnreadOf(name, newName, ctx);
        await supervisor.remove(name).catch((e) => {
          opts.undoTaken?.(newName, taken);
          stopping(name, false);
          throw e;
        });
        void opts.deliverKept?.(newName, taken);
        // 止めた claude の古い登録が残る間に、古い名前へ届いた物も引き取って新しい名前へ渡す（改名は待たない。起動と並べて行う）
        if (!wasSleeping && ctx !== undefined) {
          void (async () => {
            const late: unknown[] = [];
            await waitPeerGone(name, { to: newName, taken: late, ctx });
            if (late.length > 0) await opts.deliverKept?.(newName, late);
          })().catch(() => {});
        }
        try {
          // 動いていた為に保留していた削除の引き継ぎは、止めた今、旧い名前のうちに適用する（改名の後は、消した定義を指したまま起こす事になる）
          if (await moveHeld(name)) {
            liveConversationId = undefined;
            if (rec.unassignedBy) keepSleep = true;
            newRec = renamed();
          }
          if (moving) {
            if (doMove) {
              await mkdir(dirname(newPath), { recursive: true });
              await rename(oldRec.path, newPath);
              moved = true;
              // git の作業ツリーは絶対 path で繋がるので、移した後に全部の繋ぎを直す（直せなければ下で移動を戻す）
              if (oldRec.repository) await repoLayout.repairMoved(newPath, oldRec.path);
              // 移行の用意だけ済んだ置き場（#228）も一緒に移るので、繋ぎを直す（直せなくても移動は止めない。切り替える時に確かめ直す）
              else if (oldRec.repositoryMigration?.state === "prepared") await repoLayout.repairMoved(newPath, oldRec.path).catch((e) => log(`用意済みの置き場の繋ぎを直せない: ${name} ${(e as Error).message}`));
            } else {
              await mkdir(newPath, { recursive: true });
            }
          }
          replaceSaved(name, newRec);
          swapped = true;
          // 会話の buffer・hub の状態は session の名前で引くので、新しい名前へ移す（W100 の残り）
          if (renaming) renameConversationBuffer(name, newName);
          try {
            if (renaming) diskAlias.set(newName, name);
            await persist();
          } catch (e) {
            throw new Error(`状態ファイルに保存できない: ${(e as Error).message}`);
          } finally {
            diskAlias.delete(newName);
          }
          if (renaming && opts.renameRemoteSession) {
            // 呼び出し中に例外（persist 失敗など）でも remotes のメモリは付け替わりうるので、先に印を立てて戻す
            renamedRemotes = true;
            await opts.renameRemoteSession(name, newName);
          }
          supervisor.add(toProject(newRec), addOpts(newRec));
          added = true;
          // 身代わりを外し終えてから起動する（broker に同じ名前を重ねて登録しない）
          let st: RcStatus;
          if (wasSleeping) await releaseStandIn(name);
          if (keepSleep) {
            // 眠ったまま付け替える: 古い名前の身代わりを外し、新しい名前で身代わりを置く（起動しない）
            void notifySleep(newName, true);
            st = supervisor.status(newName);
          } else if (refuseOnRename(newName)) {
            // 改名は済ませ、起動だけ断る（D131）。止まったまま。理由は一覧の lastError（今の記録から出し直す・D129）と、この返事に 1 回出る
            st = supervisor.status(newName);
          } else {
            st = await startGuarded(newName, resumeOpts(newRec));
            // 会話の道: 同期で分かった起動の失敗（組めない・spawn・initialize）は、端末の道と同じく失敗として巻き戻す。
            // 関門が在る時の起動は非同期（答え待ち）なので、ここでは待たず、後からの失敗は一覧の error と理由で出る
            const startFailed = convFailure(newName);
            if (startFailed !== undefined) throw new Error(startFailed);
          }
          stopping(name, false);
          stopping(newName, false);
          opts.events?.publish({ reason: "updated", name: newName });
          const updated = info(await settle(newName, st));
          // 改名が確定した後（失敗して巻き戻る道が無くなってから）台帳の件を付け替える
          if (renaming && opts.onRenamed) {
            try {
              await opts.onRenamed(name, newName);
            } catch (e) {
              log(`改名したが、承認の台帳の件を付け替えられない: ${name} -> ${newName} ${e instanceof Error ? e.message : String(e)}`);
            }
          }
          if (renaming) {
            renamedTo.set(name, newName);
            setTimeout(() => renamedTo.delete(name), 10_000).unref?.();
          }
          log(`session 更新: ${name} -> ${newName} (${oldRec.path} -> ${newPath}${doMove ? ", フォルダ移動" : ""})`);
          return updated;
        } catch (e) {
          const why = e instanceof Error ? e.message : String(e);
          log(`session 更新失敗、元に戻す: ${name} ${why}`);
          stopping(name, false);
          stopping(newName, false);
          const undo = async (what: string, fn: () => Promise<unknown> | unknown): Promise<void> => {
            try {
              await fn();
            } catch (e2) {
              log(`session 更新の巻き戻し失敗 (${what}): ${name} ${e2 instanceof Error ? e2.message : String(e2)}`);
            }
          };
          if (added) await undo("新しい名前の停止", () => supervisor.remove(newName));
          if (added && keepSleep) await undo("新しい名前の身代わりを外す", () => notifySleep(newName, false));
          if (renamedRemotes) await undo("remotes の付け替え", () => opts.renameRemoteSession?.(newName, name));
          if (swapped) {
            replaceSaved(newName, oldRec);
            if (renaming) renameConversationBuffer(newName, name);
            // 保存が済んでいれば disk は新しい名前。旧い名前の mcpServers を新しい名前から引く
            diskAlias.set(name, newName);
            await undo("状態ファイルの復元", persist);
            diskAlias.delete(name);
          }
          if (moved) await undo("フォルダの移動を戻す", () => rename(newPath, oldRec.path));
          if (moved && (oldRec.repository || oldRec.repositoryMigration?.state === "prepared")) await undo("作業ツリーの繋ぎを戻す", () => repoLayout.repairMoved(oldRec.path, newPath));
          await undo("元の名前で起動", async () => {
            supervisor.add(toProject(oldRec), addOpts(oldRec));
            if (oldRec.sleeping === true) void notifySleep(name, true);
            // 元の名前で起こし直す時も、起動の前のモデルの門を通す（D117・D131）。断られたら止まったまま。理由は一覧の lastError（D129）
            else if (!refuseOnRename(name, true)) await startGuarded(name, resumeOpts(oldRec, liveConversationId ?? oldRec.conversationId));
          });
          throw new Error(`session を更新できない（元に戻した）: ${why}`);
        }
      }),

    delete: (name) =>
      serial(async () => {
        if (!saved.has(name)) {
          // 使えないエージェントの session（起動していない。記録だけ）は消せる
          if (foreign.has(name) && !supervisor.list().some((s) => s.project === name)) {
            const wasSleeping = foreign.get(name)?.sleeping === true;
            // agent-sessions.json に在った記録は、全部消えた時も書き直す
            if (!foreignInMain.has(name)) agentDirty = true;
            foreign.delete(name);
            foreignInMain.delete(name);
            foreignReason.delete(name);
            await persist();
            if (wasSleeping) void notifySleep(name, false);
            opts.events?.publish({ reason: "deleted", name });
            log(`session 削除（使えないエージェントの記録）: ${name}`);
            if (opts.onDeleted) {
              try {
                await opts.onDeleted(name);
              } catch (e) {
                throw new Error(`session は削除したが、承認の台帳に印を書けない: ${name} ${e instanceof Error ? e.message : String(e)}`);
              }
            }
            return { name, deleted: true as const };
          }
          const known = supervisor.list().some((s) => s.project === name);
          throw new Error(known ? `session_create で作ったものではない（config 由来）: ${name}` : `未定義の session: ${name}`);
        }
        stopping(name, true);
        try {
          await stopConversation(name, "remove");
          // convStopSeq は消さない（途中の start が世代 0 で取っていると、消した 0 と一致して起きてしまう）
          convFailKind.delete(name);
          await supervisor.remove(name);
        } catch (e) {
          stopping(name, false);
          throw e;
        }
        const wasSleeping = saved.get(name)?.sleeping === true;
        saved.delete(name);
        await persist();
        if (wasSleeping) void notifySleep(name, false);
        opts.events?.publish({ reason: "deleted", name });
        log(`session 削除: ${name}`);
        if (opts.onDeleted) {
          try {
            await opts.onDeleted(name);
          } catch (e) {
            throw new Error(`session は削除したが、承認の台帳に印を書けない: ${name} ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        return { name, deleted: true as const };
      }),

    sleep: (name, sleepOpts) =>
      serial(async () => {
        const rec = savedOrThrow(name);
        const stops = stopsOf(name);
        // 起動の組み立て中は「もう眠っている」と見なさない（組み立てを止めないと、この後に起きる）
        if (rec.sleeping === true && supervisor.status(name).state === "stopped" && !starting.has(name)) return info(supervisor.status(name));
        // 会話の id が未着のまま止めると、起こす時に直近の会話へ戻る。先に待って記録に入れる
        if (rec.sleeping !== true) {
          const id = await awaitConversationId(name, rec.agent);
          if (id && rec.conversationId !== id) rec.conversationId = id;
        }
        // 先にフラグと引継ぎの参照を保存する（止めている途中で center が落ちても、次の起動で眠ったまま復帰し、起こす時に引継ぎを取り出せる）
        // 引継ぎ無しの眠りは、前の（渡し終えていない）参照を引き継がない
        const prevHandoff = rec.sleepHandoff;
        delete rec.waking;
        if (sleepOpts?.handoff) rec.sleepHandoff = { id: sleepOpts.handoff.id, stored: sleepOpts.handoff.stored, ...(sleepOpts.handoff.session ? { session: sleepOpts.handoff.session } : {}), ...(sleepOpts.handoff.fallback ? { fallback: true as const } : {}) };
        else delete rec.sleepHandoff;
        const undo = (): void => {
          sleptWhileStarting.delete(name);
          delete rec.sleeping;
          if (prevHandoff) rec.sleepHandoff = prevHandoff;
          else delete rec.sleepHandoff;
        };
        rec.sleeping = true;
        if (starting.has(name)) sleptWhileStarting.add(name);
        stopping(name, true);
        try {
          await persist();
        } catch (e) {
          clearStopping(name, stops);
          undo();
          throw new Error(`状態ファイルに保存できない: ${(e as Error).message}`);
        }
        let st: RcStatus;
        const taken = await takeUnreadOf(name, name);
        try {
          await stopConversation(name, "sleep");
          st = await supervisor.stop(name);
        } catch (e) {
          opts.undoTaken?.(name, taken);
          // 止められなかった（claude が残っているかもしれない）。眠った事にしない: フラグと参照を戻し、身代わりは立てない（フラグと身代わりを食い違わせない）
          clearStopping(name, stops);
          undo();
          await persist().catch((pe) => log(`スリープの取り消しを保存できない: ${name} ${(pe as Error).message}`));
          log(`session スリープ失敗（停止できない）: ${name} ${(e as Error).message}`);
          throw e;
        }
        // 止めた claude の登録が broker から消えてから身代わりを置く（同じ名前を重ねて登録しない。上限つき）
        await waitPeerGone(name, { to: name, taken });
        // 未読が無ければ今までどおり身代わりの登録を待たない。在れば身代わりを置いてから渡す（起こす経路に乗せる）
        if (taken.length > 0) {
          await notifySleep(name, true);
          void opts.deliverKept?.(name, taken);
        } else void notifySleep(name, true);
        opts.events?.publish({ reason: "sleep", name });
        log(`session スリープ: ${name}`);
        return info(st);
      }),

    setModel: (name, model, setOpts) =>
      serial(async (): Promise<SessionModelResult> => {
        const rec = saved.get(name);
        if (!rec) {
          const known = supervisor.list().some((p) => p.project === name);
          throw new Error(known ? `session_create で作ったものではない（config 由来）: ${name}` : `未定義の session: ${name}`);
        }
        const wanted = model === null || model === "" ? undefined : model;
        if (wanted !== undefined && !MODEL_PATTERN.test(wanted)) throw new Error("model は英数字と . _ [ ] - のみ（先頭は - 不可）");
        if (wanted !== undefined && wanted.length > MODEL_MAX_LENGTH) throw new Error(`model の名前が長すぎる（${MODEL_MAX_LENGTH} 文字まで）`);
        // 一覧の id で選ぶ。一覧に無い・別の種類は断る（保存しない）。一覧の無い種類は値のまま通す（CLI に判定させる）
        const picked = wanted !== undefined ? resolveExplicit(agentOf(rec.agent), wanted) : undefined;
        const prevConfig = rec.agentConfig;
        const prevModelId = rec.modelId;
        const prevOverride = rec.modelOverride;
        const cfg: Record<string, unknown> = { ...(prevConfig ?? {}) };
        const next = picked?.value;
        if (picked) {
          cfg.model = picked.value;
          rec.modelId = picked.id;
          rec.modelOverride = true;
          rec.agentConfig = cfg;
        } else {
          // 既定へ戻す: 定義の既定モデル（無ければ消して今までどおり）
          delete cfg.model;
          delete rec.modelId;
          delete rec.modelOverride;
          rec.agentConfig = cfg;
          applyModelDefault(rec);
          if (Object.keys(rec.agentConfig ?? {}).length === 0) delete rec.agentConfig;
          // 起こし直す時は、ほかの起動の入口と同じ検査（定義の既定が一覧に無ければ断る。保存しない）
          const why = setOpts?.restart === true ? launchRefusal(agentOf(rec.agent), rec.modelId, typeof rec.agentConfig?.model === "string" ? rec.agentConfig.model : null) : null;
          if (why) {
            if (prevConfig) rec.agentConfig = prevConfig; else delete rec.agentConfig;
            if (prevModelId) rec.modelId = prevModelId; else delete rec.modelId;
            if (prevOverride) rec.modelOverride = prevOverride; else delete rec.modelOverride;
            throw new Error(why);
          }
        }
        const agentConfig = rec.agentConfig;
        try {
          await persist();
        } catch (e) {
          if (prevConfig) rec.agentConfig = prevConfig;
          else delete rec.agentConfig;
          if (prevModelId) rec.modelId = prevModelId; else delete rec.modelId;
          if (prevOverride) rec.modelOverride = prevOverride; else delete rec.modelOverride;
          throw new Error(`状態ファイルに保存できない: ${(e as Error).message}`);
        }
        supervisor.setAgentConfig?.(name, agentConfig);
        opts.onUsageEpoch?.(name);
        opts.events?.publish({ reason: "updated", name });
        log(`session の model: ${name} ${next ?? "（既定）"}`);
        const current = (): SessionInfo => {
          const st = supervisor.list().find((p) => p.project === name);
          return st ? info(st) : foreignInfo(rec);
        };
        const saved1 = current();
        if (setOpts?.restart !== true) return { ...saved1, modelRestarted: null, modelRestartReason: null };
        // 起こし直す前の安全確認（resession と同じ check。W38）。断る時も保存は済んでいる。sleeping はこの serial の中で取り直した値
        const skip = (reason: string): SessionModelResult => {
          log(`session の model: ${name} 起こし直さない（${reason}）。次の起動から反映`);
          return { ...saved1, modelRestarted: false, modelRestartReason: reason };
        };
        if (saved1.sleeping) return skip("眠っている（次に起こす時から反映）");
        if (saved1.state === "stopped") return skip("止まっている（次の起動から反映）");
        if (rec.waking === true) return skip("引継ぎが渡ったか未確認（起こしている途中）");
        // state が error の session は restartSession と同じく起こし直す（L3）。動いている時だけ入力・remote の状態を見る
        if (saved1.state === "starting" || saved1.state === "connected") {
          // 頼んだ引継ぎの turn・起動の確認を切らない（R20 M-a）
          if (opts.resessionPending?.(name) === true) return skip("スリープ・リセッションの途中（次の起動から反映）");
          if (opts.startupPending?.(name) === true) return skip("起動の確認の画面で止まっている（次の起動から反映）");
          const blocked = restartBlockReason(saved1, { purpose: "model" });
          if (blocked !== null) return skip(blocked);
          if (saved1.activity === "working" && setOpts?.interrupt !== true) return skip("作業中。中断して反映するには確認が要る");
        }
        try {
          convRestarting.add(name);
          const stopsBefore = stopsOf(name);
          try { await supervisor.stop(name); } finally { convRestarting.delete(name); }
          // 止める間に利用者に止められた。起こさない（止めた印を尊重する）
          if (userStoppedSince(name, stopsBefore)) return { ...current(), modelRestarted: false, modelRestartReason: "利用者が止めた" };
          await startGuarded(name, { resume: true });
        } catch (e) {
          const reason = `保存は済み、起こし直しに失敗: ${(e as Error).message}`;
          log(`session の model: ${name} ${reason}`);
          return { ...current(), modelRestarted: false, modelRestartReason: reason };
        }
        return { ...current(), modelRestarted: true, modelRestartReason: null };
      }),

    // 読めていない記録の session は「選択が無い」のではなく「読めない」（黙って Claude を起動しない）
    remoteAgentRecordOf: (name) => (!saved.has(name) && recordsProblem() ? { items: [], nameless: true } : remoteAgentRecord(saved.get(name))),
    remoteAgentsOf: (name) => remoteAgentRefs(saved.get(name)),

    setRemoteAgent: (name, server, ref) =>
      serial(async () => {
        const rec = savedOrThrow(name);
        const prev: unknown = rec.remoteAgents;
        const next = editRemoteAgents(prev, server, ref);
        if (next === prev) return remoteAgentRefs(rec);
        const put = (v: unknown): void => {
          if (v === undefined) delete rec.remoteAgents;
          else rec.remoteAgents = v as RemoteAgentRef[];
        };
        put(next);
        try {
          await persist();
        } catch (e) {
          put(prev);
          throw new Error(`状態ファイルに保存できない: ${(e as Error).message}`);
        }
        opts.events?.publish({ reason: "updated", name });
        log(`session の remote の agent: ${name} server=${server === "" ? "（読めない記録）" : server} ${ref === null ? "を消した" : "を保存"}`);
        return remoteAgentRefs(rec);
      }),

    setAgentOption: (name, key, value) =>
      serial(async (): Promise<SessionInfo> => {
        const rec = saved.get(name);
        if (!rec) {
          const known = supervisor.list().some((p) => p.project === name);
          throw new Error(known ? `session_create で作ったものではない（config 由来）: ${name}` : `未定義の session: ${name}`);
        }
        if (key === "model") throw new Error("model は setSessionModel で保存する");
        const spec = agentAvailability(agentOf(rec.agent)).options.find((o) => o.key === key);
        if (!spec) throw new Error(`このエージェントに無い設定: ${key.slice(0, 64)}`);
        const trimmed = value === null ? "" : value.trim();
        const next = trimmed === "" ? undefined : trimmed;
        if (next !== undefined) {
          if (next.length > AGENT_OPTION_MAX_LENGTH) throw new Error(`${spec.label} が長すぎる（${AGENT_OPTION_MAX_LENGTH} 文字まで）`);
          const control = [...next].some((ch) => {
            const c = ch.charCodeAt(0);
            return c < 0x20 || c === 0x7f;
          });
          if (control) throw new Error(`${spec.label} に制御文字は使えない`);
          if (spec.choices && !spec.choices.some((c) => c.value === next)) throw new Error(`${spec.label} に選べない値`);
        }
        const prevConfig = rec.agentConfig;
        const cfg: Record<string, unknown> = { ...(prevConfig ?? {}) };
        if (next === undefined) delete cfg[key];
        else cfg[key] = next;
        const agentConfig = Object.keys(cfg).length > 0 ? cfg : undefined;
        if (agentConfig) rec.agentConfig = agentConfig;
        else delete rec.agentConfig;
        try {
          await persist();
        } catch (e) {
          if (prevConfig) rec.agentConfig = prevConfig;
          else delete rec.agentConfig;
          throw new Error(`状態ファイルに保存できない: ${(e as Error).message}`);
        }
        supervisor.setAgentConfig?.(name, agentConfig);
        opts.events?.publish({ reason: "updated", name });
        // 値は log に出さない（鍵の名前と、既定に戻したかだけ）
        log(`session の設定: ${name} ${key} ${next === undefined ? "（既定）" : "を保存"}`);
        const st = supervisor.list().find((p) => p.project === name);
        return st ? info(st) : foreignInfo(rec);
      }),

    wake: (name) =>
      serial(async () => {
        const rec = savedOrThrow(name);
        if (rec.userStopped === true) return info(supervisor.status(name)); // 利用者が止めた session は起こさない（起こすのは restartSession だけ）
        if (rec.sleeping !== true) return info(supervisor.status(name));
        const stops = stopsOf(name);
        const gen = genOf(name);
        let handoff = rec.sleepHandoff;
        // 引継ぎが無く、続きの会話の id も無い（種類を替えた・id が未着のまま眠った）時は、何も渡さず（直近の会話へ繋ぐ恐れ・jai は resume 不可）に起こさず、代替の引継ぎを渡す
        if (!handoff && !rec.conversationId && opts.fallbackHandoff) {
          try {
            handoff = await opts.fallbackHandoff(name, "引継ぎ無しで起こす");
            rec.sleepHandoff = handoff;
          } catch (e) {
            log(`代替の引継ぎを作れない（引継ぎ無しで起こす）: ${name} ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        // 移行（#228）: 引継ぎつきの眠りは、この起床で起点を新しい配置へ替える（新しい会話で起きるので、失う会話が無い）。
        // 引継ぎの無い眠りは旧い配置のまま元の会話で起こす（起きた後に、移行の依頼で移す）。置き場を用意できなければ替えない（blocked）
        const migrate = !!handoff && !!opts.wakeStartup && !rec.repository && rec.repositoryMigration?.state === "prepared" && (await ensureMigrationRepo(rec)) === null;
        // 引継ぎを取り出して起動の指示にする（身代わりを外す前に。取り出しの間も身代わりが message を預かる。取り出しの上限は memory の読み口が持つ）
        let run: StartupRun | undefined;
        if (handoff && opts.wakeStartup) {
          try {
            const made = await opts.wakeStartup(name, migrate ? { ...handoff, migration: true } : handoff);
            const wakeNo = (wakeNos.get(name) ?? 0) + 1;
            wakeNos.set(name, wakeNo);
            run = {
              prompt: made.prompt,
              retract: made.retract,
              settle: async (outcome) => {
                await made.settle(outcome);
                if (outcome === "failed") await undelivered(name, wakeNo);
              },
            };
          } catch (e) {
            log(`起床の引継ぎの指示を作れない（指示なしで起こす）: ${name} ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        // 利用者に止められた（引継ぎの用意の間に stop が来た）。起こさず眠ったまま抜ける
        if (userStoppedSince(name, stops)) {
          retractRun(run);
          delete rec.sleeping; // 止めた session は眠りにも身代わりにもしない（引継ぎは残す）
          await persist().catch((pe) => log(`起床の取り消しを保存できない: ${name} ${(pe as Error).message}`));
          log(`session 起床をやめた（利用者が止めた）: ${name}`);
          return info(supervisor.status(name));
        }
        delete rec.sleeping;
        if (run) rec.waking = true;
        // 移行（#228）: 起点を替えた記録を、waking・引継ぎの参照と同じ保存に載せる（指示を作れなかった時は替えない）
        const undoSwitch = migrate && run && handoff ? switchToRepo(rec, handoff) : undefined;
        try {
          await persist();
        } catch (e) {
          undoSwitch?.();
          rec.sleeping = true;
          delete rec.waking;
          throw new Error(`状態ファイルに保存できない: ${(e as Error).message}`);
        }
        if (undoSwitch) log(`session の移行: 起点を新しい配置へ替えて起こす: ${name} (${sessionCwd(rec)})`);
        /** 利用者に止められた後の戻し: waking を消し、眠りにも身代わりにも戻さない（止めた印は stop が立てた。引継ぎは残す）。 */
        const backToSleepStopped = async (): Promise<void> => {
          retractRun(run);
          const cur = saved.get(name) ?? rec;
          delete cur.waking;
          plainWakes.delete(name);
          convBackToSleep(name);
          await persist().catch((pe) => log(`起床の取り消しを保存できない: ${name} ${(pe as Error).message}`));
          opts.events?.publish({ reason: "updated", name });
          log(`session 起床をやめた（利用者が止めた。止めたまま）: ${name}`);
        };
        // 身代わりを先に外し、外し終えてから起動する（外さないと、起きた claude の peer と broker に同じ名前を重ねて登録する）
        await releaseStandIn(name);
        if (userStoppedSince(name, stops)) {
          await backToSleepStopped();
          return info(supervisor.status(name));
        }
        // 引継ぎつきの眠りは、新しい会話で起動する（`--continue` を付けない）。引継ぎは起動の指示（引数）で渡す
        let st: RcStatus;
        // R35 L3: 引継ぎの無い会話の session の wake は、関門で後から拒まれても眠りに戻す（startConversation が取り出す）
        if (!handoff && isConversation(name)) plainWakes.add(name);
        try {
          st = await (handoff ? startWith(name, {}, run) : startGuarded(name, resumeOpts(rec)));
          plainWakes.delete(name);
          // 起動の途中で止められた: 起動し切った物を止めて、眠ったまま抜ける
          if (userStoppedSince(name, stops)) {
            await cancelOwnStart(name, gen, "起床の取り消し");
            await backToSleepStopped();
            return info(supervisor.status(name));
          }
          // start は失敗を throw せず state=error で返すことがある（指示が長すぎる・spawn の失敗など）。throw と同じ道で眠りに戻す
          if (st.state === "error") throw new Error(st.lastError ?? "起動に失敗");
        } catch (e) {
          plainWakes.delete(name);
          // 移行（#228）: 新しい起点で起こせなかった。旧い配置に戻す（引継ぎは残る。次に起こす時にもう一度試す）
          if (undoSwitch) {
            undoSwitch();
            log(`session の移行を戻した（新しい起点で起こせなかった。旧い配置のまま）: ${name}`);
          }
          // 起こせなかった。眠ったままに戻す（フラグと身代わりを元に戻す。引継ぎの参照は記録に残る。身代わりが預かった message を引き継げるように）。止められていれば眠りに戻さない
          if (rec.userStopped !== true) rec.sleeping = true;
          delete rec.waking;
          // state=error で返った時は、眠りの判定（state=stopped）に合わせて止めた状態に戻す
          if (supervisor.status(name).state === "error") await supervisor.stop(name).catch((se) => log(`起床の失敗の後始末で停止できない: ${name} ${(se as Error).message}`));
          convBackToSleep(name);
          await persist().catch((pe) => log(`起床の取り消しを保存できない: ${name} ${(pe as Error).message}`));
          void notifySleep(name, true);
          opts.events?.publish({ reason: "sleep", name });
          log(`session 起床失敗（眠ったままに戻した）: ${name} ${(e as Error).message}`);
          throw e;
        }
        opts.events?.publish({ reason: "sleep", name });
        log(`session 起床: ${name}${handoff ? "（新しい会話。引継ぎを起動の指示で渡す）" : ""}`);
        return info(await settle(name, st));
      }),

    clearSleepHandoff: (name, id) =>
      serial(async () => {
        const rec = saved.get(name);
        if (!rec || rec.sleepHandoff?.id !== id) return;
        delete rec.sleepHandoff;
        delete rec.waking;
        await persist().catch((e) => log(`スリープの引継ぎの参照を外せない: ${name} ${(e as Error).message}`));
      }),

    // 利用者の止める操作は serial に並べない（前の操作が詰まっても止められる）。進行中の操作は userStops の変化を見て、起動に進まず抜ける
    stop: async (name) => {
      userStops.set(name, stopsOf(name) + 1);
      stopping(name, true);
      try {
        // 止めた印を記録に残す（center の再起動・message・身代わりでも起こさない）。起こしの途中の waking は消し、身代わりは外す
        const rec = saved.get(name);
        if (rec) {
          rec.userStopped = true;
          delete rec.waking;
          await persist().catch((pe) => log(`止めた印を保存できない: ${name} ${(pe as Error).message}`));
          await releaseStandIn(name);
        }
        await stopConversation(name, "stop");
        const st = await supervisor.stop(name);
        // 起動の途中（start の await 中）でも効かせる。起動の指示が残っていれば取り消す
        opts.startup?.abort(name);
        return st;
      } catch (e) {
        stopping(name, false);
        throw e;
      }
    },
    markStopping: (name, v) => stopping(name, v),
    isConversationSession: (name) => isConversation(name),
    conversationInputLocked: (name) => (isConversation(name) ? conv.sessions.get(name)?.inputLocked === true : false),
    conversationSend: async (name, text) => {
      if (!isConversation(name)) return false;
      const s = conv.sessions.get(name);
      return s ? await s.send(text) : false;
    },
    conversationBlock: (name) => {
      if (!isConversation(name)) return null;
      const un = unassignedReason(name);
      if (un) return un;
      const s = conv.sessions.get(name);
      const failed = convFailure(name);
      if (failed !== undefined) return `会話の claude の起動に失敗している（${failed}）`;
      if (!s || s.state === "stopped") return "session が実行中でない";
      if (s.state === "starting") return "起動の途中（関門の答え待ちを含む）なので、エージェントが動き始めてからもう一度";
      if (s.inputLocked) return INPUT_LOCKED_SLEEP_REASON;
      return null;
    },
    temp: tempChats,
    conversationOf: (name) => {
      if (isTempKey(name)) return tempChats.conversationOf(name);
      const sup = conv.sessions.get(name);
      const askBroker = conv.brokers.get(name);
      if (sup && askBroker) return { supervisor: sup, hub: conv.hub, budget: conv.budget, askBroker };
      // 止めた・眠った会話の session も hub・budget を返す（残した buffer を頁で見せる。発言・interrupt は not_running）
      return isConversation(name) || conv.budget.state(name) !== undefined ? { hub: conv.hub, budget: conv.budget } : undefined;
    },
    restartFresh: (name, startup) =>
      serial(async () => {
        const rec = savedOrThrow(name);
        // 移行（#228）: 指示が旧環境の後始末の文つきで作られている時だけ、この起動で起点を新しい配置へ替える。
        // 止める前に置き場を確かめ直し、用意できなければ止めずに断る（元の会話は動いたまま。記録は blocked）。確かめの間に利用者が止めた時は、下の検査が見る
        const migrate = startup?.handoff?.migration === true ? startup.handoff : undefined;
        if (migrate) {
          const why = rec.repository || rec.repositoryMigration?.state !== "prepared" ? "移行の用意が無い" : await ensureMigrationRepo(rec);
          if (why !== null) {
            retractRun(startup);
            throw new Error(`新しい配置へ移せないので起動し直さない（旧い配置のまま動かす）: ${why}`);
          }
        }
        if (rec.sleeping === true) throw new Error(`眠っている session は再起動しない: ${name}`);
        if (rec.userStopped === true) {
          // 利用者が止めた session は起こさない（起こすのは restartSession・明示の start）。起動の準備で積んだ区切りは取り除く
          retractRun(startup);
          return info(supervisor.status(name));
        }
        // 新しい会話に切り替える前の会話の id（起動に失敗して元の会話へ戻る時に指す）
        const prevConversationId = supervisor.status(name).conversationId ?? rec.conversationId;
        const prevAgentId = rec.agentId;
        const stops = stopsOf(name);
        const gen = genOf(name);
        stopping(name, true);
        const taken = await takeUnreadOf(name, name);
        try {
          await supervisor.stop(name);
        } catch (e) {
          opts.undoTaken?.(name, taken);
          clearStopping(name, stops);
          throw e;
        }
        void opts.deliverKept?.(name, taken);
        // 止めた claude の登録が broker から消えてから身代わりを置く（上限つき）。待つ間に古い登録が受けた物も引き取る
        const late: unknown[] = [];
        await waitPeerGone(name, { to: name, taken: late });
        if (late.length > 0) void opts.deliverKept?.(name, late);
        // 止めてから新しい claude の start までの間の message を身代わりが預かる。最初の登録の試みが済むのを待つ（登録の途中で止めて、broker に残さない）
        if (!(await within(notifySleep(name, true), standInTimeoutMs))) log(`身代わりの登録を待ち切れない（${standInTimeoutMs} ms）。外して進む: ${name}`);
        // 新しい claude を start する前に身代わりを外し終える（broker に同じ名前を重ねて登録しない。預かった message は外した後に新しい claude へ渡る）
        await releaseStandIn(name);
        // 利用者に止められた（ここまでの間に stop が来た）。起動に進まず止めたまま抜ける
        if (userStoppedSince(name, stops)) {
          retractRun(startup);
          log(`session リセッション再起動をやめた（利用者が止めた）: ${name}`);
          return info(supervisor.status(name));
        }
        let st: RcStatus;
        /** 移行（#228）で起点を替えた時の、元に戻す関数。 */
        let undoSwitch: (() => void) | undefined;
        try {
          let run = startup;
          if (migrate && startup) {
            // 起点を替えた記録を、引継ぎの参照・waking と同じ保存に載せてから起動する（渡る前に center が終わっても、restore が同じ引継ぎで新しい起点に起こし直す）
            undoSwitch = switchToRepo(rec, migrate);
            await persist();
            const wakeNo = (wakeNos.get(name) ?? 0) + 1;
            wakeNos.set(name, wakeNo);
            run = {
              ...startup,
              settle: async (outcome) => {
                await startup.settle(outcome);
                // 渡らないまま動かなくなった: 引継ぎを残して眠りに戻す（起床と同じ）。渡った・分からない: 参照を外す（二重に渡さない）
                if (outcome === "failed") await undelivered(name, wakeNo);
                else await manager.clearSleepHandoff(name, migrate.id);
              },
            };
            log(`session の移行: 起点を新しい配置へ替えて起動し直す: ${name} (${sessionCwd(rec)})`);
          }
          st = await startWith(name, {}, run);
          // 移行: 投げずに失敗で返る起動（state=error・会話の起動の失敗）も、起点を戻して元の会話で起こし直す
          if (undoSwitch) {
            const failed = st.state === "error" ? (st.lastError ?? "起動に失敗") : convFailure(name);
            if (failed !== undefined) throw new Error(failed);
          }
        } catch (e) {
          if (undoSwitch) {
            // 新しい起点で起動できなかった。記録と起動の登録を旧い配置に戻してから、元の会話で起こし直す（引継ぎは置き場に残る。移行は次のリセッションでもう一度試す）
            undoSwitch();
            await persist().catch((pe) => log(`移行の取り消しを保存できない: ${name} ${(pe as Error).message}`));
            log(`session の移行を戻した（新しい起点で起動できなかった。旧い配置のまま）: ${name}`);
          }
          // 新しい会話で起動できなかった（startWith が入力の停止を解いている）。止めたままにせず、元の会話（--continue。restore・自動の再起動と同じ起動）で起こし直してから失敗を返す
          log(`session リセッション再起動失敗（元の会話で起動し直す）: ${name} ${(e as Error).message}`);
          if (userStoppedSince(name, stops)) throw e; // 止められた後は元の会話でも起こさない
          stopping(name, false);
          try {
            // 起こす前に別の定義へ移っていたら、旧い定義の会話は再開しない
            await startGuarded(name, resumeOpts(rec, rec.agentId === prevAgentId ? prevConversationId : undefined));
            log(`session 元の会話で再起動した: ${name}`);
          } catch (re) {
            log(`session 元の会話での再起動も失敗（停止のまま。次の起動は --continue で元の会話に戻る）: ${name} ${(re as Error).message}`);
          }
          throw e;
        }
        if (userStoppedSince(name, stops)) {
          // 起動の途中で止められた。起動し切った物を止めて抜ける（止めた印は消さない）
          await cancelOwnStart(name, gen, "再起動の取り消し");
          return info(supervisor.status(name));
        }
        stopping(name, false);
        opts.events?.publish({ reason: "restarted", name });
        log(`session リセッション再起動（新しい会話）: ${name}`);
        return info(await settle(name, st));
      }),

    noteConversation: (name, conversationId) =>
      serial(async () => {
        if (!saved.has(name) && renamedTo.has(name)) name = renamedTo.get(name) as string;
        const rec = saved.get(name);
        if (!rec || rec.conversationId === conversationId) return;
        if (agentAvailability(agentOf(rec.agent)).capabilities?.conversationId !== "agent-assigned") return;
        rec.conversationId = conversationId;
        await persist(false);
      }),
    setAgent: (name, agentId, o) =>
      serial(async () => {
        const rec = savedOrThrow(name);
        const stops = stopsOf(name);
        const gen = genOf(name);
        const na = opts.namedAgentInfo?.(agentId) ?? null;
        if (!na) throw new SessionModelError("unknown_agent", AGENT_GONE);
        const curId = rec.agentId ?? agentOf(rec.agent);
        const cur = (): SessionInfo => {
          const st = supervisor.list().find((p) => p.project === name);
          return st ? info(st) : foreignInfo(rec);
        };
        // 今と同じ定義でも、未割当の印が残っていれば選び直しとして外す（前の版で別の定義を選ぶと、印だけが残って断られ続ける）
        if (curId === agentId && !rec.unassignedBy) return { info: cur(), restarted: false, changed: false };
        const fromKind = agentOf(rec.agent);
        const toKind = na.kind;
        const avail = agentAvailability(agentOf(toKind));
        if (!avail.available) throw new Error(avail.reason ?? `この center では使えない agent の種類: ${toKind}`);
        const kindChange = toKind !== fromKind;
        if (rec.waking === true) throw new Error("起こしている途中なので入れ替えられない（起き終わってから）");
        // 動いているか: 会話の session は会話の supervisor の状態、端末の session は端末の supervisor の状態
        const convSup = isConversation(name) ? conv.sessions.get(name) : undefined;
        const running = convSup ? rec.sleeping !== true && (convSup.state === "starting" || convSup.state === "ready" || convSup.state === "busy") : rec.sleeping !== true && supervisor.status(name).state !== "stopped" && supervisor.status(name).state !== "error";
        if (kindChange && o.acknowledgeNewConversation !== true) throw new Error(`${fromKind} から ${toKind} に替えると会話は新しく始まる。確認が要る（acknowledgeNewConversation）`);
        if (running) {
          // D141: 種類替えは眠りを経ず、代替の引継ぎを起動の指示で渡して新しいエージェントで起こし直す（引継ぎを作れなければ替えない）
          if (kindChange && !opts.fallbackHandoff) throw new Error("動いている session の種類は替えられない。先にスリープさせてから替える");
          const why = o.refusal(name);
          if (why) throw new Error(why);
        }
        const prev: SavedSession = { ...rec };
        const next: SavedSession = { ...rec };
        /** 巻き戻しで記録を prev に戻す。利用者に止められた後は、止めた印を立て waking・sleeping を消した記録で戻す（prev は stop の前の写しで印を持たない。印が消えると次の Center の再起動で起きる）。 */
        const rollback = (): void => {
          if (!userStoppedSince(name, stops)) { replaceSaved(name, prev); return; }
          const back: SavedSession = { ...prev, userStopped: true };
          delete back.waking;
          delete back.sleeping;
          replaceSaved(name, back);
        };
        let swapRun: StartupRun | undefined;
        // 巻き戻しで元の会話を指すための、その時点で分かっている会話の id（種類替えでは live の id を next に入れないので、ここで控える）
        let knownConversationId: string | undefined;
        if (running && kindChange && opts.fallbackHandoff) {
          try {
            // 会話の id が未着だと代替の本文が空になるので、先に待つ
            knownConversationId = await awaitConversationId(name, rec.agent);
            next.sleepHandoff = await opts.fallbackHandoff(name, "動いている session の種類替え");
          } catch (e) {
            throw new Error(`代替の引継ぎを作れないので替えない: ${e instanceof Error ? e.message : String(e)}`);
          }
          // 引継ぎの指示（起動の最初の発言）を作れなければ替えない（指示なしで起こすと waking が残り、以後替えも眠りも跳ねる）
          if (!opts.wakeStartup) throw new Error("引継ぎの指示を作れないので替えない（この center は起動の指示を渡せない）");
        }
        next.agentId = agentId;
        if (next.unassignedBy) { if (next.unassignedBy.wasSleeping !== true) delete next.sleeping; delete next.unassignedBy; }
        // 種類を替える止まっている・眠っている session: 会話の文章は渡らないので、引継ぎ（agent が書いた物が在ればそれ、無ければ center の代替）を用意してから替える。
        // 止まっている session は眠りの形にして、次に起こした時に引継ぎが最初の発言で渡る
        if (kindChange && !running && !next.sleepHandoff && opts.fallbackHandoff) {
          try {
            next.sleepHandoff = await opts.fallbackHandoff(name, rec.sleeping === true ? "引継ぎの無い眠りの session の種類替え" : "止まっている session の種類替え");
          } catch (e) {
            throw new Error(`代替の引継ぎを作れないので替えない: ${e instanceof Error ? e.message : String(e)}`);
          }
          // 利用者が止めた session は止まったまま（引継ぎだけ残す。起こす時の restartSession が眠りの形にして引継ぎで起こす）
          if (next.userStopped !== true) next.sleeping = true;
        }
        // 別の定義へ替えたら（同じ種類でも）モデルの上書きを消し、新しい定義の既定に戻す
        {
          delete next.modelId;
          delete next.modelOverride;
          if (next.agentConfig) {
            const cfg = { ...next.agentConfig };
            delete cfg.model;
            if (Object.keys(cfg).length) next.agentConfig = cfg;
            else delete next.agentConfig;
          }
          const kindOfNext = toKind;
          const def = na.defaultModelId || undefined;
          if (def) {
            const d = describeStored(agentOf(kindOfNext), def, null);
            if (d) {
              next.modelId = def;
              next.agentConfig = { ...(next.agentConfig ?? {}), ...(d.listed !== false ? { model: d.value } : {}) };
            }
          }
        }
        // 動いている session は、新しい定義の既定で起こし直す。ほかの起動の入口と同じ検査（一覧に無ければ断る。保存しない）
        if (running) {
          const why = launchRefusal(agentOf(toKind), next.modelId, typeof next.agentConfig?.model === "string" ? next.agentConfig.model : null);
          if (why) throw new Error(why);
        }
        if (kindChange) {
          if (isClaudeKind(toKind)) delete next.agent;
          else next.agent = toKind;
          delete next.conversationId;
        }
        // 動いている session は今の会話の id を控えて resume する（会話は続く）
        const liveConversationId = running && !(kindChange && next.sleepHandoff) ? await awaitConversationId(name, rec.agent) : undefined;
        if (liveConversationId) next.conversationId = liveConversationId;
        // 動いている session の種類替え: waking を最初の保存に載せる（引継ぎの取り出しの前に center が落ちても、restore が「渡る前に終わった」と見て同じ引継ぎで起こし直す）
        const wakingSwap = running && kindChange && !!opts.fallbackHandoff && !!next.sleepHandoff;
        if (wakingSwap) next.waking = true;
        // 準備の await の間に利用者に止められた。替えない（止めた session を触らない）
        if (userStoppedSince(name, stops)) throw new Error("利用者が止めたので替えない");
        replaceSaved(name, next);
        try {
          await persist();
        } catch (e) {
          rollback();
          throw new Error(`状態ファイルに保存できない: ${(e as Error).message}`);
        }
        opts.onUsageEpoch?.(name);
        const label = `${opts.namedAgentInfo?.(curId)?.name ?? curId} -> ${na.name}`;
        if (!running) {
          // 眠っている・止まっている session は記録と起動の登録だけ替える（起こさない）。引継ぎの参照・未読は記録・身代わりに残る
          // center の起動で順番を待っている session は、替えた後も順番が来たら起こす（登録の付け替えで列から外れる）
          const queued = toRestore.get(name) === "waiting";
          try {
            await supervisor.remove(name);
          } catch (e) {
            // 登録を外せなければ記録を巻き戻す（記録と supervisor の登録を食い違わせない）
            rollback();
            await persist().catch((pe) => log(`入れ替えの取り消しを保存できない: ${name} ${(pe as Error).message}`));
            throw new Error(`session の登録を外せない（入れ替えない）: ${(e as Error).message}`);
          }
          supervisor.add(toProject(next), addOpts(next));
          if (queued && next.sleeping !== true) toRestore.set(name, "waiting");
          // 身代わりは種類に従う（眠っていれば置き直し、止まっている session は外す。codex の常駐の身代わりは updated の知らせで置かれる）
          if (kindChange) await notifySleep(name, next.sleeping === true);
          opts.events?.publish({ reason: "updated", name });
          log(`session の agent を入れ替えた（起こさない）: ${name} ${label}`);
          return { info: cur(), restarted: false, changed: true };
        }
        // 動いている session の種類替え: 引継ぎの指示は、断る筋（モデルの門・保存の失敗）を全部通った後に作る（断った時に端末へ区切りを積まない・引継ぎを取り出さない）
        if (wakingSwap && next.sleepHandoff) {
          const handoffRef = next.sleepHandoff;
          try {
            const made = await opts.wakeStartup!(name, handoffRef);
            const wakeNo = (wakeNos.get(name) ?? 0) + 1;
            wakeNos.set(name, wakeNo);
            swapRun = {
              prompt: made.prompt,
              retract: made.retract,
              settle: async (outcome) => {
                await made.settle(outcome);
                if (outcome === "failed") await undelivered(name, wakeNo);
              },
            };
          } catch (e) {
            rollback();
            await persist().catch((pe) => log(`入れ替えの取り消しを保存できない: ${name} ${(pe as Error).message}`));
            throw new Error(`引継ぎの指示を作れないので替えない: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        // 動いている session: 止めて、新しい実行 file・置き場で元の会話を resume する
        if (userStoppedSince(name, stops)) {
          retractRun(swapRun);
          rollback();
          await persist().catch((pe) => log(`入れ替えの取り消しを保存できない: ${name} ${(pe as Error).message}`));
          log(`session の agent の入れ替えをやめた（利用者が止めた）: ${name}`);
          return { info: cur(), restarted: false, changed: false };
        }
        stopping(name, true);
        // 止める claude の登録が持つ未読は、替える前の種類で引き取る（新しい種類が身代わりでも、止める側の未読は身代わりに無い）
        const taken = await takeUnreadOf(name, name, undefined, prev);
        try {
          await supervisor.remove(name);
        } catch (e) {
          opts.undoTaken?.(name, taken);
          clearStopping(name, stops);
          retractRun(swapRun);
          rollback();
          await persist().catch((pe) => log(`入れ替えの取り消しを保存できない: ${name} ${(pe as Error).message}`));
          throw new Error(`session を止められない（入れ替えない）: ${(e as Error).message}`);
        }
        void opts.deliverKept?.(name, taken);
        // 止めた claude の登録が broker から消えてから起こす（上限つき。restartFresh と同じ）。待つ間に古い登録が受けた物も引き取る
        const late: unknown[] = [];
        await waitPeerGone(name, { to: name, taken: late, as: prev });
        if (late.length > 0) void opts.deliverKept?.(name, late);
        supervisor.add(toProject(next), addOpts(next));
        /** 利用者に止められた後の始末: 替えた記録は残し、起こさず止めたままにする。waking を残さず、引継ぎは眠りの形で次の起こしに渡す。 */
        const stoppedAfterSwap = async (): Promise<{ info: SessionInfo; restarted: boolean; changed: boolean }> => {
          retractRun(swapRun);
          // 書くのは saved の今の記録（next）。waking を消し、眠りにも身代わりにもせず、止めた印を立てる（引継ぎは restartSession のために残す）
          const now = saved.get(name) ?? next;
          delete now.waking;
          delete now.sleeping;
          now.userStopped = true;
          await persist().catch((pe) => log(`入れ替えの取り消しを保存できない: ${name} ${(pe as Error).message}`));
          void notifySleep(name, false);
          opts.events?.publish({ reason: "updated", name });
          log(`session の agent を入れ替えたが、利用者が止めたので起こさない: ${name} ${label}`);
          return { info: cur(), restarted: false, changed: true };
        };
        if (userStoppedSince(name, stops)) return stoppedAfterSwap();
        let st: RcStatus;
        try {
          st = kindChange && next.sleepHandoff ? await startWith(name, {}, swapRun) : await startGuarded(name, resumeOpts(next));
          // 入れ替えた agent が引けない・実行 file を使えない時は start が error の状態で返る（起こさない）。元に戻す
          if (st.state === "error" && st.lastError) throw new Error(st.lastError);
          if (userStoppedSince(name, stops)) {
            // 起動の途中で止められた。起動し切った物を止めて抜ける
            await cancelOwnStart(name, gen, "入れ替えの取り消し");
            return stoppedAfterSwap();
          }
        } catch (e) {
          log(`入れ替えた agent で起動できない。元の agent で起こし直す: ${name} ${(e as Error).message}`);
          retractRun(swapRun);
          rollback();
          await persist().catch((pe) => log(`入れ替えの取り消しを保存できない: ${name} ${(pe as Error).message}`));
          await supervisor.remove(name).catch(() => {});
          supervisor.add(toProject(prev), addOpts(prev));
          // 利用者に止められた後は、元の agent でも起こさない（止めた印を残す）
          if (!userStoppedSince(name, stops)) await startGuarded(name, resumeOpts(prev, liveConversationId ?? knownConversationId ?? prev.conversationId)).catch((re) => log(`元の agent での起動も失敗: ${name} ${(re as Error).message}`));
          clearStopping(name, stops);
          throw new Error(`入れ替えた agent で起動できない（元に戻した）: ${(e as Error).message}`);
        }
        clearStopping(name, stops);
        opts.events?.publish({ reason: "updated", name });
        log(`session の agent を入れ替えた（resume で起こし直した）: ${name} ${label}`);
        return { info: info(await settle(name, st)), restarted: true, changed: true };
      }),

    unassignedReason,
    recordsProblem,
    whenLoaded: (limitMs) => gate.wait(limitMs),
    stopRestore: (why) => {
      halted = true;
      gate.stop(why);
      toRestore.clear();
    },
    inUse,
    runHandover: (fn) => serial(() => holdPersists(fn)),
    /** その session が止まった journal に関わる時、続きを終えてから進む。続きが失敗したら理由を投げる。 */
    settleFor: async (name: string): Promise<void> => {
      const h = opts.handover;
      if (!h) return;
      let involved = false;
      try { involved = Object.values(h.readJournal().entries).some((e) => e.plan.moves.some((m) => m.name === name) || e.plan.deferred.includes(name) || e.plan.dividerFor.includes(name)); } catch { return; }
      if (!involved) return;
      await holdPersists(() => h.settle()).catch((e: unknown) => {
        throw new Error(`この session は、止まっている削除の続きを終えるまで起動しない: ${e instanceof Error ? e.message : String(e)}`);
      });
    },
    async beforeSend(name) {
      const un = unassignedReason(name);
      if (un) return { ok: false, reason: un };
      if (!opts.handover) return { ok: true, switched: false };
      let r: { applied: boolean; reason?: string };
      try {
        r = await manager.applyDeferred(name);
      } catch (e) {
        return { ok: false, reason: `新しい定義へ移せなかった（発言は送っていない）: ${e instanceof Error ? e.message : String(e)}` };
      }
      if (!r.applied) return { ok: true, switched: false };
      if (unassignedReason(name)) return { ok: false, reason: UNASSIGNED_REASON };
      // 新しい会話を始める（旧い providerSessionId は再開に使わない）。眠っている session は起こさない
      if (saved.get(name)?.sleeping) return { ok: true, switched: true };
      // 利用者が止めた session は起こさない（移しは済んだ。起こすのは restartSession・明示の start）
      if (saved.get(name)?.userStopped === true) return { ok: true, switched: true };
      try {
        await manager.restartFresh(name);
      } catch (e) {
        return { ok: false, reason: `新しい会話を始められなかった（発言は送っていない）: ${e instanceof Error ? e.message : String(e)}` };
      }
      pushMigratedDivider(name, true);
      return { ok: true, switched: true };
    },
    async applyDeferred(name) {
      const none = { applied: false, reason: "移しの保留は無い" };
      if (!opts.handover) return none;
      // この session に関わる引き継ぎが無い時（普段）は、ほかの操作の終わりを待たせない。journal を読めない時は、下の applyDeferred が理由つきで投げる
      try {
        const held = saved.get(name)?.agentId;
        if (!Object.values(opts.handover.readJournal().entries).some((e) => e.plan.deferred.includes(name) || e.agentId === held)) return none;
      } catch { /* 下で投げる */ }
      return serial(() => applyDeferredNow(name));
    },
    sessionsUsingAgent: (agentId: string) => [...new Set([...saved.values(), ...foreign.values()].filter((r) => usesAgent(r, agentId)).map((r) => r.name))],
    launchDirsUsingAgent: (agentId: string) => [...new Set([...saved.values(), ...foreign.values()].filter((r) => usesAgent(r, agentId)).flatMap((r) => [resolve(sessionCwd(r)), ...composeAddDirs(common, r.settings)]))],
    start: async (name, o = {}) => {
      // 自動の道（autostart）は、利用者が止めた session を起こさず、印も消さない（D149。起こすのは明示の start か restartSession だけ）
      if (o.auto === true && saved.get(name)?.userStopped === true) return info(supervisor.status(name));
      // 明示の start（rc_start・起こす釦）は止めた印を消す。新しい起動の世代を進め、止める前から続く古い操作が新しい起動を取り消さないようにする
      bumpGen(name);
      const rec = saved.get(name);
      if (rec?.userStopped === true) {
        delete rec.userStopped;
        await persist().catch((pe) => log(`止めた印を消せない: ${name} ${(pe as Error).message}`));
      }
      return info(await startGuarded(name, o.resume ? { resume: true } : {}));
    },
    restartSession: async (name) => {
      bumpGen(name);
      const rec = savedOrThrow(name);
      if (rec.userStopped === true) {
        delete rec.userStopped;
        // 引継ぎが残っていれば wake の道（引継ぎで新しい会話）。眠りの形に戻して起こす
        if (rec.sleepHandoff) rec.sleeping = true;
        await persist().catch((pe) => log(`止めた印を消せない: ${name} ${(pe as Error).message}`));
      }
      if (rec.sleeping === true) return manager.wake(name);
      return manager.start(name, { resume: true });
    },
    list: () => [...supervisor.list().map(info), ...[...foreign.values()].filter((r) => !supervisor.list().some((s) => s.project === r.name)).map(foreignInfo)],
  };
  // 削除の保留が残っていれば、眠りからの起こし・手での再起動・model 変更の起こし直しの前に適用する（旧い定義で起こさない）
  if (opts.handover) {
    const applyFirst = async (name: string): Promise<void> => {
      try { await manager.applyDeferred(name); } catch (e) { log(`保留の移しに失敗（そのまま続ける）: ${name} ${e instanceof Error ? e.message : String(e)}`); }
    };
    const { wake, restartFresh, setModel, start } = manager;
    // start の入口（rc_start・autostart）: 保留を適用してから起動する。適用できない時は断る（旧い資格情報で新しい turn を走らせない）
    manager.start = async (name, o) => {
      let r: { applied: boolean; reason?: string };
      try { r = await manager.applyDeferred(name); } catch (e) { throw new Error(`削除の保留を適用できないので起動しない: ${e instanceof Error ? e.message : String(e)}`); }
      if (!r.applied && r.reason && r.reason !== "移しの保留は無い" && r.reason !== "まだ動いている" && r.reason !== "session が無い") throw new Error(`削除の保留を適用できないので起動しない: ${r.reason}`);
      return start(name, o);
    };
    manager.wake = async (name) => { await applyFirst(name); return wake(name); };
    manager.restartFresh = async (name, startup) => { await applyFirst(name); return restartFresh(name, startup); };
    manager.setModel = async (name, model, o) => { if (o?.restart) await applyFirst(name); return setModel(name, model, o); };
  }
  // 起動の入口（start・wake・restartFresh・モデル変更の起こし直し）: 旧い記録にモデルを書いて固定し、一覧に無いと分かった物は理由つきで断る（一覧を取れない・旧い記録専用の値は断らない）
  {
    const guardModel = (name: string): void => {
      const rec = saved.get(name);
      if (!rec) return;
      if (pinModel(rec)) {
        supervisor.setAgentConfig?.(name, rec.agentConfig);
        void persist().catch((e) => log(`モデルの固定を保存できない: ${name} ${(e as Error).message}`));
      }
      // 使えない種類（SDK・実行 file が無い）の起動は、理由つきで断る（設定の保存・他のエージェントへの切り替えは通す）
      if (!isClaudeKind(rec.agent)) {
        const av = agentAvailability(agentOf(rec.agent));
        if (!av.available) throw new Error(`エージェント ${av.id} は使えない: ${av.reason ?? "理由不明"}`);
      }
      const why = launchRefusal(agentOf(rec.agent), rec.modelId, typeof rec.agentConfig?.model === "string" ? rec.agentConfig.model : null);
      if (why) throw new Error(why);
    };
    guardModelRef.fn = guardModel;
    const { wake, restartFresh, start } = manager;
    // 使えない種類は、断る前に実行 file を確かめ直す（SDK・実行 file を後から置いた host で、center を再起動せず起動できる）
    const recheck = async (name: string): Promise<void> => {
      const rec = saved.get(name);
      if (rec && !isClaudeKind(rec.agent) && !agentAvailability(agentOf(rec.agent)).available) await probeAgentsFresh().catch(() => undefined);
    };
    manager.start = async (name, o) => { await recheck(name); guardModel(name); return start(name, o); };
    manager.wake = async (name) => { await recheck(name); guardModel(name); return wake(name); };
    manager.restartFresh = async (name, startup) => { await recheck(name); guardModel(name); return restartFresh(name, startup); };
  }
  // 記録を読み終える前に届いた操作は、読み終えるのを待ってから行う（空の一覧で「無い」と断らない・書かない）。一覧を見て書く・断る操作は、ここに並べる
  const afterLoad = <K extends "restartSession" | "create" | "update" | "delete" | "updateSettings" | "updateCenterSettings" | "setModel" | "setAgent" | "setAgentOption" | "setRemoteAgent" | "sleep" | "wake" | "clearSleepHandoff" | "restartFresh" | "start" | "stop" | "noteConversation" | "runHandover" | "settleFor" | "applyDeferred">(...keys: K[]): void => {
    for (const k of keys) {
      const f = manager[k] as (...a: unknown[]) => Promise<unknown>;
      (manager as unknown as Record<string, unknown>)[k] = (...a: unknown[]): Promise<unknown> => (gate.loading ? gate.wait().then(() => f(...a)) : f(...a));
    }
  };
  afterLoad("restartSession", "create", "update", "delete", "updateSettings", "updateCenterSettings", "setModel", "setAgent", "setAgentOption", "setRemoteAgent", "sleep", "wake", "clearSleepHandoff", "restartFresh", "start", "stop", "noteConversation", "runHandover", "settleFor", "applyDeferred");
  const { beforeSend } = manager;
  manager.beforeSend = async (name) => {
    try { if (gate.loading) await gate.wait(); } catch (e) { return { ok: false, reason: (e as Error).message }; }
    return beforeSend(name);
  };
  return manager;
}
