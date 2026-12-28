import { wrapperStopHow } from "./agents/stop.js";
import { agentOf, descriptorOf, wordingFor, createAdapters, isClaudeKind, defaultClaudeExecutable, executableFor } from "./agents/registry.js";
import type { AgentEvent, AgentId, InteractiveAgentAdapter, LaunchPlan, NoticeResult, StopStrategy } from "./agents/types.js";

/** 名前つきの agent の起動の差分。executable = 実行 file の path（無ければ今の解決結果）。env = 置き場の env（CLAUDE_CONFIG_DIR / CODEX_HOME）。既定の agent では渡さない。 */
export interface NamedLaunch {
  executable?: string;
  env?: Record<string, string>;
}
/** 起動の直前に名前つきの agent を引き直す口。error = 引けない・実行 file を使えない（起こさずに理由を出す）。 */
export type NamedResolve = () => NamedLaunch | { error: string } | undefined;
import type { SessionActivity } from "./session-activity.js";
import type { AgentSignals } from "./agents/types.js";
import { spawn as nodeSpawn } from "node:child_process";
import { statSync, type WriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import type { Readable, Writable } from "node:stream";
import type { ResolvedClaude } from "./agents/registry.js";
import { loadConfigSync, type Config, type ProjectConfig } from "./config.js";
import type { InputLock } from "./input-lock.js";
import type { Logger } from "./log.js";
import { type Core, type SubmitTracker } from "./core.js";
import type { SessionTokens } from "./session-auth.js";
import { BANTOU_SERVER_KEY, DEFAULT_COLS, DEFAULT_ROWS, encodeStop, MEMORY_SERVER_KEY } from "./wrapper.js";
import { startupStallReason, type StartupOutcome } from "./startup-input.js";
import type { ReferencePlugins } from "./agents/registry.js";
import { MCP_KEY_ENV_PREFIX, memoryEntry, type SessionMcp } from "./mcp-session.js";
import type { McpServerDef } from "./mcp-server-def.js";
import { LAUNCHER_KEY_ENV } from "./launcher.js";
import { classifyPastNotice, type PastNoticeTurn } from "./agents/codex/past-notice.js";
import type { PastNoticeVerdict } from "./notice-delivery.js";
/** 外部記憶の設定（普通の MCP の設定の形。Claude Code の mcp.json の mcpServers の値）。 */
type MemorySetting = McpServerDef;

/**
 * session の state。`connected` = 準備完了（入力を受けて働ける）。遠隔の URL が在る事ではない（URL は sessionUrl、無ければ null）。
 * 値の名前は GraphQL・保存と同じまま（段 1 では変えない）。
 */
export type RcState = "stopped" | "starting" | "connected" | "error";

/** 準備完了を知らせた元。screen = 画面の読み取り（claude の「接続」）、event = 部品の event `ready`（遠隔の URL が無い部品）。 */
export type ReadyVia = "screen" | "event";

/** 準備完了までの上限（起動直後の入力の停止と同じ）。 */
export const READY_TIMEOUT_MS = 60_000;

/** 準備完了が上限までに来なかった印（center の中だけ。画面には出さない）。 */
export interface StartupStall {
  at: string;
  /** 部品が screen-block を出していた時のその種類。 */
  block?: string;
  /** 印の原因。screen = 確認の画面の文に当たった、timeout = 上限の時間が過ぎた（断る理由の文が違う）。 */
  cause: "screen" | "timeout";
}

/**
 * claude の認証状態（wrapper 経由の pty 出力から判定）。
 * ok = 問題なし / login_required = `Please run /login` が出た（OAuth token 切れ等）/
 * keychain_locked = ログイン保存に失敗（`Couldn't save your login`。macOS の keychain がロックされている時）。
 */
export type AuthState = "ok" | "login_required" | "keychain_locked";

export interface RcStatus {
  project: string;
  path: string;
  state: RcState;
  pid: number | null;
  sessionUrl: string | null;
  environmentUrl: string | null;
  restarts: number;
  lastExit: { code: number | null; signal: string | null; at: string } | null;
  lastError?: string;
  startedAt: string | null;
  /** 起動を始めた回数（started の度に増える。startedAt が同じ ms でも起動の有無を見分ける。memory だけ）。 */
  startSeq?: number;
  /** 準備完了か（state が connected になった起動か）。起動ごとに false から始まる。 */
  ready?: boolean;
  /** 準備完了が来ないまま上限を過ぎた印。準備完了か次の起動で消える。 */
  startupStall?: StartupStall;
  /** 部品が会話の id を決める時の、今の会話の id（無ければ出さない）。 */
  conversationId?: string;
  args: string[] | null;
  /** この起動で利用者の追加指示（center 共通・session の instructions）を付けたか。本文は持たない。システム埋め込み指示は数えない。 */
  instructions: boolean;
  /** この起動で付けたシステム埋め込み指示（`<id>@<version>`）。wrapper 起動のみ。 */
  systemInstructions?: string[];
  /** 起動に使う claude 実行ファイルとその決定元。 */
  claude: ResolvedClaude;
  /** 認証状態。起動ごとに ok へ戻る。 */
  auth: AuthState;
  /** `/login` が表示した認証 URL（表示されてから `Login successful` か次の起動まで）。 */
  loginUrl: string | null;
  /** `/login` の失敗理由（`Invalid code` / `Couldn't save your login`）。resetLogin か成功で消える。 */
  loginError: string | null;
}

/** supervisor が子プロセスに要求する最小の形（テストで偽物に差し替える）。 */
export interface ChildLike {
  pid?: number;
  stdin: Writable | null;
  stdout: Readable | null;
  stderr: Readable | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: "exit", cb: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: "error", cb: (err: Error) => void): unknown;
  /** exit 後、stdout / stderr も閉じてから 1 回だけ来る。 */
  on(event: "close", cb: () => void): unknown;
}

export type SpawnImpl = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; stdio: ["pipe", "pipe", "pipe"]; detached: boolean },
) => ChildLike;

/** wrapper が pty を閉じて待つ猶予（5 秒）+ SIGTERM の猶予（3 秒）。close-pty の時、center の SIGKILL はこの後に送る。 */
export const WRAPPER_CLOSE_FALLBACK_MS = 8000;
const SWEEP_GRACE_MS = 2000;
/** login の流れ（resetLogin から）の上限。これを過ぎると端末に流れた認証 URL を loginUrl に載せない。 */
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

/** 子へ signal を送る。既定は process group ごと（孫まで止める）。 */
export type KillImpl = (child: ChildLike, signal: NodeJS.Signals) => void;

/**
 * 実 spawn（detached: true = setsid、pgid = 子の pid）用の kill。
 * process group 全体へ送り、group が無い / 権限が無い場合は子 1 本へ送る。
 */
export const groupKill: KillImpl = (child, signal) => {
  if (child.pid !== undefined && child.pid > 1) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ESRCH" && code !== "EPERM") throw err;
    }
  }
  child.kill(signal);
};

export interface RemoteControlSupervisor {
  /**
   * 起動する。resume: true なら `--continue` で前回の会話に復帰を試み、接続前に早期終了したら素の起動へ fallback する
   * （claude は約 4 時間以内の記録が無いと --continue で error exit する）。
   * prompt: この起動で渡す指示（wrapper 起動のみ。claude の引数の最後に `-- <指示文>`）。transcript に書かれるまで有効で、
   * 書かれる前に claude が終わった時の自動の再起動と、--continue の失敗で素の起動へ切り替わる時は、同じ指示を引き継ぐ（同じ会話の指定で起こす）。
   * 書かれた後の再起動・止めた後の start には付かない。
   * 本文は status・log・error に出さない。引数で渡せない長さ（canPassPromptAsArg）の時は起動せず error にする。
   * 渡した指示が送られた（transcript に書かれた）と知ると、inputLock を "released" で解く。渡ったかの結果は onPromptOutcome で 1 回だけ知らせる。
   */
  start(project: string, opts?: { resume?: boolean; prompt?: string; /** 会話の id を部品が決める部品（codex）の、続きの起動で指す会話。無ければ直近の会話（部品が決める）。 */ conversationId?: string }): Promise<RcStatus>;
  /**
   * 実行中に project を足す（起動はしない）。同名は拒否。remove で外せるのはこの add で足したものだけ。
   * wrapper: true なら pty wrapper 経由の対話型（`claude --remote-control`）で起動する。省略は従来の `claude remote-control`。
   */
  add(project: ProjectConfig, opts?: { wrapper?: boolean; instructions?: string; addDirs?: string[]; outputStyle?: string; memory?: MemorySetting; stop?: StopStrategy; agent?: AgentId; agentConfig?: Record<string, unknown>; named?: NamedLaunch; namedResolve?: NamedResolve; /** 起点（cap の cwd）。省略時は project.path。プロジェクトのリポジトリを持つ session は <path>/repo。 */ cwd?: string }): void;
  /** add で足した project を停止して外す。config 由来の project は外せない。 */
  remove(name: string): Promise<void>;
  /** 追加指示（`--append-system-prompt` の値）を差し替える。次の起動から効く（動いている session は起動し直さない）。空で無し。 */
  setInstructions(name: string, instructions: string): void;
  /** 参照フォルダを差し替える。次の起動から効く。空配列で無し。 */
  setAddDirs(name: string, addDirs: string[]): void;
  /** 出力スタイルの本文を差し替える（次の起動から効く。空で解除）。 */
  setOutputStyle(name: string, outputStyle: string): void;
  /** 外部記憶を差し替える（次の起動から効く。undefined で無し）。 */
  setMemory(name: string, memory: MemorySetting | undefined): void;
  /** エージェントごとの設定（agentConfig。model など）を差し替える（次の起動から効く。動いている session は起動し直さない）。 */
  setAgentConfig?(name: string, agentConfig: Record<string, unknown> | undefined): void;
  /** 起点（cap の cwd）を替える（次の起動から。undefined = project.path に戻す）。既存 session の移行（#228）が、起動し直す前に呼ぶ。 */
  setCwd?(name: string, cwd: string | undefined): void;
  /** 動いていない登録のエージェントの種類と設定を替える（定義の削除の引き継ぎ。次の起動から効く）。 */
  setAgent?(name: string, agent: AgentId, agentConfig: Record<string, unknown> | undefined): void;
  /**
   * 会話の表示（B11b）: claude の session を stream で起こす時の、今の TUI の起動と同じ中身（実行 file・claude の引数・env・作業 dir）。
   * 名前つきの agent（実行 file・CLAUDE_CONFIG_DIR 等）、model、MCP、--settings、指示、参照の plugin、env の除外を TUI の launch と同じに組む。
   * 起動はしない（TUI の state も変えない）。引けない時は error。
   */
  conversationLaunch?(name: string, tempKey?: string): Promise<{ ok: true; command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string; options?: LaunchPlan["options"]; permissionMode?: ProjectConfig["permissionMode"]; addDirs?: string[] } | { ok: false; error: string }>;
  /** E1d: 前の center が残した同名の孤児（端末の claude・codex）を回収する（会話の道へ移る前に呼ぶ） */
  reapOrphans?(name: string): Promise<unknown>;
  /** 会話の起動（conversationLaunch）で出した BANTOU_SESSION_TOKEN を revoke する（会話を止める・消す・眠らせる時） */
  conversationRevoke?(name: string): void;
  /** 一時チャット（sub）の token を無効にする（鍵 = `<session>#temp`） */
  conversationRevokeSub?(key: string): void;
  /** 次の起動で部品へ渡す model（modelFor の結果。W38）。部品の既定に任せる時は null。未登録は undefined。 */
  effectiveModel?(name: string): string | null | undefined;
  stop(project: string): Promise<RcStatus>;
  status(project: string): RcStatus;
  list(): RcStatus[];
  /** `/login` を始める前に loginUrl / loginError を消す（auth は変えない）。 */
  resetLogin(project: string): void;
  /** resetLogin の後に `/login` が code の入力を待つ文を出したか（URL を拾えない時の目印）。 */
  loginCodePrompted?(project: string): boolean;
  /** login の流れを終える（時間切れ・取り消し）。以後、端末に流れた認証 URL を loginUrl に載せない。 */
  endLogin?(project: string): void;
  shutdown(): Promise<void>;
  /**
   * 準備完了を知らせる（部品の event `ready` など、画面の読み取り以外の元）。starting の時だけ state を connected にする。遠隔の URL は要らない。
   * claude は使わない（画面の読み取りが先に決める。hook の ready は state を変えない）。
   */
  markReady(project: string, via: ReadyVia): void;
  /** hook など、本体の外から来た event を見る（指示が記録に出た・turn が始まった = 起動の途中の印を消す）。 */
  noteEvents(project: string, events: readonly AgentEvent[]): void;
  /** 部品が screen-block を出した事を控える（準備完了が来ない時の印に、その種類を入れる）。 */
  noteScreenBlock(project: string, kind: string): void;
  /** 端末の道で知らせを会話へ入れる道が在るか（部品が enqueueNotice を持つか）。 */
  hasNoticePath?(project: string): boolean;
  /**
   * 知らせを会話へ入れる（部品の enqueueNotice。持たない部品・wrapper でない起動は queued: false）。state = 本体の作業状態（部品が読み手を最新にした後に読み直す）。
   * 端末へ書く時は pty wrapper の入力口を使う。投げない。
   */
  enqueueNotice(project: string, text: string, state: () => SessionActivity, o?: { route?: "queue" | "terminal"; nudge?: boolean; enterOnly?: boolean }): Promise<NoticeResult>;
  /** 知らせの配送が見る session の今の様子。 */
  noticeProbe(project: string): { running: boolean; conversationId?: string; afterAbort: boolean; firstTurnStarted: boolean; turnBegun?: boolean; busyStartup: boolean; ready: boolean; /** 利用者が Enter を送った時刻で、その後まだ turn が始まっていない物（無ければ 0 / 省略）。 */ enterPendingAt?: number; leftover?: boolean; /** 今の process の起動の時刻。 */ launchedAt?: number } | undefined;
  /** この本文が会話の記録に既に在るか（会話の id・読み手が無ければ undefined）。入れない。 */
  hasNotice(project: string, text: string, conversationId?: string, since?: number, sentAt?: number): Promise<boolean | undefined>;
  /** 渡す前の、その会話の記録に在る同じ本文の行の数（hasNotice の since に使う）。 */
  beginNotice(project: string, text: string, conversationId?: string): Promise<number | undefined>;
  /**
   * 別の会話で起き直した時: 前の会話（conversationId）の記録で、sentAt 以後に渡した知らせの行と、その turn の終わり方を見る。
   * delivered = 行が在り turn が終わった・利用者が中断した。resend = 行は在るが center の停止で切れた（新しい会話に 1 回入れる）。
   * missing = 行・file が無い。unknown = 読めない・読み手が無い。stoppedAt = 配送の側が控えた停止の時刻（無ければ、ここで控えた時刻）。投げない。
   */
  pastNotice(project: string, text: string, conversationId: string, sentAt: number, stoppedAt?: number): Promise<PastNoticeVerdict>;
  /** 生きている子全てへ同期で signal を送る（exit handler / 強制終了タイマー用。待たない）。 */
  killAllSync(signal: NodeJS.Signals): void;
}

/** 指示の各行を伏せる時の、行の最短の長さ（文字）。これより短い行は普通の文と区別できないので伏せない。 */
export const PROMPT_LINE_SCRUB_MIN_CHARS = 8;
/**
 * 入力の停止が解けた後（60 秒・login・確認の画面に返事をした後）、指示が書かれるのを待つ期限（ms）。claude が動き続けていてこの間書かれなければ、渡ったか分からない（unknown）とする。
 * 確認の画面（SETUP_SCREENS）で止まっている間は数えない（指示がまだ送られていない事が分かっている）。
 */
export const PROMPT_WATCH_GRACE_MS = 10 * 60_000;

/** --continue の起動がこの時間内に接続前で終了したら「復帰できなかった」とみなし、素の起動へ fallback する。 */
export const CONTINUE_FALLBACK_WINDOW_MS = 30_000;

/** exit 後に close が来ない（孫プロセスが pipe を握っている等）場合にログを閉じるまでの待ち。 */


interface Entry {
  /** resetLogin の後に code 待ちの文が出た。 */
  loginCodePrompt?: boolean;
  /** login の流れの最中（resetLogin から成功・失敗・終わりまで）の期限（epoch ms）。この間だけ認証 URL を loginUrl に載せる。 */
  loginUntil?: number;
  project: ProjectConfig;
  /** 起点（cap の cwd）。無ければ project.path。 */
  cwd?: string;
  status: RcStatus;
  child: ChildLike | null;
  timer: NodeJS.Timeout | null;
  stopRequested: boolean;
  /** stop() を呼んだ回数（start の await 中に stop された検出用）。 */
  stopSeq: number;
  /** launch ごとの世代。古い child のイベントが現在の状態を触らないための印。 */
  gen: number;
  /** 現在の child が終了済みか。 */
  exited: Promise<void> | null;
  logStream: WriteStream | null;
  /** pty wrapper 経由で起動する entry か。 */
  wrapper: boolean;
  /** この session のエージェント（保存されている物。部品は registry で選ぶ）。 */
  agent: AgentId;
  /** 今の起動の読み手（起動していなければ null）。 */
  signals: AgentSignals | null;
  /** 今の process の起動の時刻（知らせの turn がこれより後に始まっていれば、停止で切れた物と見ない）。起動していなければ undefined。 */
  launchedAt?: number;
  /** 今の起動で最初の turn が始まったか・直近が中断でその後の turn が終わっていないか（知らせを会話へ入れる口が見る）。起動のたびに戻す。 */
  firstTurnStarted: boolean;
  /** 今の起動で、起動の指示を渡した（会話の最初の turn はこの指示で始まる。会話の id の待ちの判断に使う）。 */
  launchedWithPrompt: boolean;
  afterAbort: boolean;
  /** 最後の turn の開始（起動）の時点の、利用者の入力の通し番号（core.userInputCount）。これより増えていれば、端末に書きかけが在る。 */
  draftBase: number;
  /** 端末に貼った文が入力欄に残っている（Enter を送らなかった）。次の turn の開始で消す。 */
  draftLeft: boolean;
  /** 記録の発言が center の物か利用者の物かを本文で決め、書きかけの数えを戻す。 */
  submits: SubmitTracker | null;
  /** 最後の turn の開始の時刻（記録または画面）。利用者の Enter の後に始まったかの判断に使う。 */
  turnStartedAt: number;
  /** 取りやめて入力欄に残った知らせの文と、その時の記録の通し番号。次の利用者の発言が「残った文 + 利用者の文」で始まったら、その知らせは渡った物。 */
  leftover?: { text: string; mark: number };
  /** 部品が会話の id を決める時（conversationId: "agent-assigned"）の、今の会話の id。続きの起動（自動の再起動・center の再起動）はこの会話を指す。 */
  conversationId: string | undefined;
  /** 今の起動の止め方と、pty wrapper 経由か（起動のたびに部品の plan から決める）。 */
  liveStop: StopStrategy | undefined;
  livePty: boolean;
  /** lastError が「turn の error の理由」か（次の turn の始まりで消す）。 */
  turnErrorShown?: boolean;
  /** このエージェントごとの設定（保存した値。model など）。 */
  agentConfig: Record<string, unknown> | undefined;
  /** 利用者の追加指示。空なら付けない。再起動・続きの起動でも同じ値を使う。 */
  instructions: string;
  /** 参照フォルダ。空なら付けない。再起動・続きの起動でも同じ値を使う。 */
  addDirs: string[];
  /** 出力スタイルの本文（使える部品だけ）。空なら使わない。 */
  outputStyle: string;
  /** 外部記憶（session の値か共通の値）。あれば起動のたびに部品へ渡す。 */
  memory: MemorySetting | null;
  /** add で指定された止め方（部品の plan.stop が無い時に使う）。省略 = signal。 */
  stop?: StopStrategy;
  /** 名前つきの agent の起動の差分（実行 file・置き場の env）。既定の agent では無し = 今と同じ起動。 */
  named?: NamedLaunch;
  /** 起動の直前に named を引き直す口（agentId の在る session だけ）。path の変更が次の起動から効く。 */
  namedResolve?: NamedResolve;
  /** 今の起動の準備完了の口（起動していなければ null）。 */
  markReady: ((via: ReadyVia) => void) | null;
  /** 一覧に出る起動の状態（state・sessionUrl・lastError）を最後に知らせた（または呼び手の知らせで足りるとした）時の値。 */
  shownKey: string;
  /** 今の起動の進み具合の読み取り口（起動していなければ null）。 */
  progress: ((events: readonly AgentEvent[]) => void) | null;
  /** 今の起動で部品が出した screen-block の種類。 */
  screenBlock: string | null;
  /** 起動の組み立て（部品の await）の最中の世代。0 = 最中でない。この間も「起動している」と見なし、二重の起動を避ける。 */
  pendingGen: number;
  /** まだ渡ったと分からない起動の指示。結果（released / failed / unknown）が決まったら null。process が終わって起こし直す間も持つ。 */
  prompt: PendingPrompt | null;
}

/** 起動の指示と、それを渡した起動の形（起こし直す時に同じ形を使う）。 */
interface PendingPrompt {
  text: string;
  /** 続きの起動で渡したか（引継ぎは新しい会話、app 再起動の確認は元の会話）。 */
  useContinue: boolean;
  fallback: boolean;
  /** 記録にもう書かれているか（部品が持つ。終わった後も使う）。 */
  delivered: () => boolean;
}

/** wrapper 経由の起動に必要なもの。 */
export interface WrapperDeps {
  core: Core;
  tokens: SessionTokens;
  /** wrapper の実行ファイル。省略時は resolveWrapperPath()。 */
  path?: string;
  /** session 向け MCP 窓口の URL。http で待ち受けていない（stdio）時は null で、その時は --mcp-config を付けない。 */
  mcpUrl: () => string | null;
  /** statusLine のサブコマンドが center 自身を再実行する argv。省略時は実行中の center 自身（テスト用の差し替え）。 */
  statusLineSelf?: string[];
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * 部品へ渡す model。center 共通の remoteControl.model は、それを使う部品（claude。capabilities.centerModel が false でない）にだけ効く。
 * 使わない部品（codex）は、その session のエージェントごとの設定（agentConfig.model）がある時だけ渡し、無ければ部品の既定に任せる。
 */
export function modelFor(caps: { centerModel?: false }, agentConfig: Record<string, unknown> | undefined, centerModel: string | undefined): string | undefined {
  // session ごとに選んだ model（agentConfig.model）が在れば、どの部品でもそれを使う（W32）
  if (typeof agentConfig?.model === "string" && agentConfig.model !== "") return agentConfig.model;
  if (caps.centerModel === false) return undefined;
  return centerModel || undefined;
}

/** turn が error で終わった時の lastError の文。種類の名前と、あれば短い理由（detail。呼ぶ側が決めた文）。 */
export function turnErrorText(errorClass: string, errorKind: string | undefined, detail?: string): string {
  const kind = (errorKind ?? "").replace(/[^A-Za-z0-9_:.-]/g, "").slice(0, 60);
  return `turn が error で終わった: ${errorClass}${kind ? `（${kind}）` : ""}${detail ? `: ${detail}` : ""}`;
}

export function createRemoteControlSupervisor(opts: {
  config: Config;
  /**
   * 指定すると、session を起動するたび（新規・再起動・--continue・resume 失敗後の素の起動）にこの config ファイルを読み直し、
   * remoteControl の項目のうち model / env / autoConsent / maxRestarts / restartDelayMs / continueOnRestart をその時点の値にする。
   * 読めない・不正な時は直前に読めた値（初回は config）で起動し、理由を log に残す。
   */
  configPath?: string;
  log: Logger;
  spawnImpl?: SpawnImpl;
  /** 子への signal 送信。省略時は、実 spawn なら process group 宛て、spawnImpl 注入時は child.kill。 */
  killImpl?: KillImpl;
  /** start 前に同じ project の孤児を回収する処理。省略時は reapOrphans（ps 照合）。spawnImpl 注入時は何もしない。 */
  reap?: (project: string) => Promise<unknown>;
  /** 既定のエージェントの解決済みの実行 file。省略時は config 指定、なければ PATH 任せ。 */
  claude?: ResolvedClaude;
  /** claude の実行 file を起動のたびに解く（見つかった結果だけ覚える。center を起こし直さず後から入れた claude を使う）。省略時は claude を使う。remote の worker の起動には使わない。 */
  resolveClaude?: () => Promise<ResolvedClaude>;
  /** 既定以外のエージェントの部品と実行 file（registry に無い部品を渡す。test が使う）。 */
  adapters?: Record<AgentId, InteractiveAgentAdapter>;
  executables?: Record<AgentId, { path: string; source: string }>;
  /** 部品の event のうち、作業状態に関わる物（本体が使い切らない物）の配り先。 */
  onAgentEvents?: (project: string, events: readonly AgentEvent[]) => void;
  /** wrapper 経由で起動する entry（add の wrapper: true）に必要なもの。 */
  wrapper?: WrapperDeps;
  /**
   * システム埋め込み指示（wrapper 起動のみ）。起動のたびに session 名で文面を作り、`--append-system-prompt` の先頭に付ける
   * （利用者の追加指示は空行を挟んでその後ろ）。省略時は付けない。
   */
  systemInstructions?: {
    build: (ctx: { session: string; memory?: boolean; coordinator?: boolean; resession?: boolean }) => string;
    /** 付けた部品の `<id>@<version>`。関数なら起動ごとの文脈（memory の有無）で決める。 */
    labels: string[] | ((ctx: { session: string; memory?: boolean; coordinator?: boolean; resession?: boolean }) => string[]);
  };
  /**
   * 外部記憶の取得元。あれば起動のたびに（add / setMemory で渡した値でなく）これを呼んで使う。
   * center は設定 file（center-settings.json / sessions.json の memory）を読む（画面や CLI で変えた設定が次の起動から効く）。
   */
  memoryOf?: (name: string) => MemorySetting | undefined;
  /**
   * 保存した MCP の接続（共通 + その session の追加）を起動の --mcp-config に載せる元。起動のたびに呼ぶ（割り当ての変更が次の起動から効く）。
   * 鍵の実値は env（子だけ）に渡し、argv・status・log には出さない。取れなければ付けずに起動する。
   */
  mcpOf?: (name: string, mcpUrl: string | null) => SessionMcp;
  /** 参照フォルダの skill・command・agent を渡す plugin の置き場。起動のたびに作り直し、remove で片付ける。省略時は file の読み書きだけ。 */
  referencePlugins?: ReferencePlugins;
  /** session が使える server の範囲（session 設定 settings.servers）。undefined = 全部。起動のたびに指示文へ出す。 */
  serversOf?: (name: string) => string[] | undefined;
  /** 認証状態（auth / loginUrl / loginError）が変わった時の通知。 */
  onAuthChange?: (project: string, status: RcStatus) => void;
  /** 「起動の途中で止まった」印が付いた・消えた（add-startup-waiting-status）。 */
  onStartupStallChange?: (project: string, status: RcStatus) => void;
  /**
   * 一覧に出る起動の状態（state・sessionUrl・lastError）が、呼び手の操作の外で変わった（starting → connected、異常終了、起こし直しの予約、
   * 遠隔の URL が来た など）。値が変わった時だけ 1 回呼ぶ。作成・起こし直し・停止など呼び手が自分で知らせる変化では呼ばない。
   */
  onStateChange?: (project: string, status: RcStatus) => void;
  /**
   * 起動直後の入力の停止（input-lock）。claude の終了・error・停止・削除・login が要る状態・起動の指示が送られた（released）・
   * 信頼の確認・参照フォルダの確認の画面が出た（trust）で解く。--continue の失敗で素の起動へ切り替える時と、指示が書かれる前に終わって
   * 同じ指示で起こし直す時は解かず、60 秒を数え直す（確認の画面で解けていた時は、起こし直す時に止め直す）。省略時は何もしない。
   */
  inputLock?: Pick<InputLock, "lock" | "unlock" | "rearm" | "isLocked">;
  /** 準備完了が来ない印を付けるまでの時間（既定 READY_TIMEOUT_MS。検証用に短くできる）。 */
  readyTimeoutMs?: number;
  /**
   * 起動の指示（start の prompt）が渡ったかの結果。1 つの指示に 1 回だけ。
   * released = transcript に書かれた / failed = 書かれないまま claude が動かなくなった（起動の失敗・再起動の上限・停止・削除）/ unknown = 動き続けているのに PROMPT_WATCH_GRACE_MS の間書かれない。
   * center の終了（shutdown）で止める時の failed は知らせない（次の center が、保存した記録から続ける）。
   */
  onPromptOutcome?: (project: string, outcome: StartupOutcome) => void;
}): RemoteControlSupervisor {
  const { config, log } = opts;
  const spawnImpl: SpawnImpl = opts.spawnImpl ?? ((c, a, o) => nodeSpawn(c, a, o) as unknown as ChildLike);
  const killImpl: KillImpl = opts.killImpl ?? (opts.spawnImpl ? (c, sig) => void c.kill(sig) : groupKill);
  const reap = (project: string): Promise<unknown> => (opts.reap ? opts.reap(project) : opts.spawnImpl ? Promise.resolve() : (adapterOf(agentOf(entries.get(project)?.agent))?.reapOrphans?.(project, log) ?? Promise.resolve()));
  const rc = config.remoteControl;
  const claude: ResolvedClaude =
    opts.claude ?? defaultClaudeExecutable(rc.claude);
  const adapters = createAdapters({
    log,
    mcpUrl: () => opts.wrapper?.mcpUrl() ?? null,
    ...(opts.wrapper?.statusLineSelf ? { statusLineSelf: opts.wrapper.statusLineSelf } : {}),
    ...(opts.mcpOf ? { mcpOf: opts.mcpOf } : {}),
    ...(opts.serversOf ? { serversOf: opts.serversOf } : {}),
    ...(opts.systemInstructions ? { systemInstructions: opts.systemInstructions } : {}),
    ...(opts.referencePlugins ? { referencePlugins: opts.referencePlugins } : {}),
  });
  for (const [id, a] of Object.entries(opts.adapters ?? {})) adapters.set(id, a);
  const adapterOf = (id: AgentId): InteractiveAgentAdapter | undefined => adapters.get(id);
  const exeOf = (id: AgentId): { path: string; source: string } => opts.executables?.[id] ?? executableFor(id, claude);
  /** 保存した MCP の接続（部品に渡す物）。取れなければ付けない。 */
  const safeMcp = (name: string, mcpUrl: string | null): SessionMcp | undefined => {
    try {
      return opts.mcpOf?.(name, mcpUrl);
    } catch (err) {
      log(`MCP の接続を取れない（付けずに起動）: project=${name} ${err instanceof Error ? err.name : "error"}`);
      return undefined;
    }
  };
  const entries = new Map<string, Entry>();
  const stopRequestedAt = new Map<string, number>(); // center が停止を依頼した時刻（前の会話の turn_aborted が停止で切れた物かを分ける）
  /** add() で足した project の名前（remove できるのはこれだけ）。 */
  const dynamic = new Set<string>();
  const newEntry = (p: ProjectConfig, wrapper = false, instructions = "", addDirs: string[] = [], outputStyle = "", memory: MemorySetting | null = null, stop?: StopStrategy, agent: AgentId = agentOf(undefined), agentConfig?: Record<string, unknown>): Entry => ({
      project: p,
      status: {
        project: p.name,
        path: p.path,
        state: "stopped",
        pid: null,
        sessionUrl: null,
        environmentUrl: null,
        restarts: 0,
        lastExit: null,
        startedAt: null,
        args: null,
        instructions: false,
        claude: exeOf(agent) as ResolvedClaude,
        auth: "ok",
        loginUrl: null,
        loginError: null,
      },
      child: null,
      timer: null,
      stopRequested: false,
      stopSeq: 0,
      gen: 0,
      exited: null,
      logStream: null,
      wrapper,
      agentConfig,
      instructions,
      addDirs,
      outputStyle,
      memory,
      stop,
      agent,
      signals: null,
      firstTurnStarted: false,
      launchedWithPrompt: false,
      afterAbort: false,
      draftBase: 0,
      turnStartedAt: 0,
      draftLeft: false,
      submits: null,
      conversationId: undefined,
      liveStop: undefined,
      livePty: false,
      markReady: null,
      shownKey: "",
      progress: null,
      screenBlock: null,
      pendingGen: 0,
      prompt: null,
  });
  for (const p of config.projects) entries.set(p.name, newEntry(p));

  const get = (name: string): Entry => {
    const e = entries.get(name);
    if (!e) throw new Error(`未定義の project: ${name}`);
    return e;
  };
  const snapshot = (e: Entry): RcStatus => ({ ...e.status, args: e.status.args ? [...e.status.args] : null, ...(e.conversationId ? { conversationId: e.conversationId } : {}) });

  /** 直前に読めた remoteControl。読み直しに失敗した時の起動に使う。 */
  let lastGoodRc: Config["remoteControl"] = rc;
  /** launch のたびに config ファイルから remoteControl を読み直す（configPath 未指定なら起動時の値）。 */
  const currentRc = (project: string): Config["remoteControl"] => {
    if (!opts.configPath) return rc;
    try {
      lastGoodRc = loadConfigSync(opts.configPath).remoteControl;
    } catch (err) {
      log(`config の読み直しに失敗。直前の値で起動: project=${project} ${(err as Error).message}`);
    }
    return lastGoodRc;
  };

  /** 一覧の effectiveModel 用（W39）。config ファイルが変わっていれば（mtime・大きさ）読み直して lastGoodRc を新しくする。読めなければ直前の値（log は出さない）。 */
  let rcFileKey: string | undefined;
  const freshRc = (): Config["remoteControl"] => {
    if (!opts.configPath) return rc;
    try {
      const st = statSync(opts.configPath);
      const key = `${st.mtimeMs}:${st.size}`;
      if (key !== rcFileKey) {
        // 読めなくても key は記録する（壊れた config を一覧のたびに読み直さない。R20 L-b）
        rcFileKey = key;
        lastGoodRc = loadConfigSync(opts.configPath).remoteControl;
      }
    } catch {
      // 読めない時は直前の値（起動の時の読み直しが log を出す）
    }
    return lastGoodRc;
  };

  const shownKeyOf = (e: Entry): string => JSON.stringify([e.status.state, e.status.sessionUrl ?? null, e.status.lastError ?? null]);
  /** 一覧に出る起動の状態が、最後に知らせた時から変わっていれば 1 回知らせる。 */
  const noteState = (e: Entry): void => {
    const key = shownKeyOf(e);
    if (key === e.shownKey) return;
    e.shownKey = key;
    opts.onStateChange?.(e.project.name, snapshot(e));
  };
  /** 今の値を知らせ済みにする（呼び手の知らせ・同時に出る別の知らせで、画面が取り直す時）。 */
  const syncState = (e: Entry): void => {
    e.shownKey = shownKeyOf(e);
  };

  /** 認証まわりの項目を変え、どれかが変わった時だけ通知する。 */
  const setAuth = (e: Entry, next: Partial<Pick<RcStatus, "auth" | "loginUrl" | "loginError">>): boolean => {
    const s = e.status;
    const changed =
      (next.auth !== undefined && next.auth !== s.auth) ||
      (next.loginUrl !== undefined && next.loginUrl !== s.loginUrl) ||
      (next.loginError !== undefined && next.loginError !== s.loginError);
    if (!changed) return false;
    Object.assign(s, next);
    if (next.auth === "login_required" || next.auth === "keychain_locked") opts.inputLock?.unlock(e.project.name, "login");
    opts.onAuthChange?.(e.project.name, snapshot(e));
    return true;
  };

  let closing = false;

  /** 起動の指示の結果を決める（1 つの指示に 1 回だけ）。 */
  const settlePrompt = (e: Entry, outcome: StartupOutcome): void => {
    if (!e.prompt) return;
    e.prompt = null;
    if (outcome === "released") opts.inputLock?.unlock(e.project.name, "released");
    if (outcome === "failed" && closing) return;
    opts.onPromptOutcome?.(e.project.name, outcome);
  };
  /** claude が終わった時の最後の確かめ: 記録に書かれていれば渡し終え（poll の間に合わなかった分・終わる時に書き出された分）。 */
  const checkPromptAtExit = (e: Entry): void => {
    if (e.prompt?.delivered()) settlePrompt(e, "released");
  };

  /** 子プロセスを 1 本起動して監視を付ける。部品（adapter）の LaunchPlan と AgentEvent だけを使い、どのエージェントかは知らない。 */
  /**
   * internal: center の内側で始めた起動（--continue の失敗からの素の起動・異常終了の後の自動の起こし直し）。
   * 呼び手が知らせを出さないので、起動で変わった一覧の値（消えた URL・lastError など）を知らせる。
   */
  const launch = async (e: Entry, useContinue: boolean, fallback = false, prompt = "", internal = false): Promise<void> => {
    const name = e.project.name;
    // E2-3c2 段 1 の門: 端末（pty）の道は 0.1.102 で無くなった。起動せず error にする（例外で center を落とさない）
    e.status.state = "error";
    e.status.lastError = "端末の道は 0.1.102 で無くなった";
    log(`端末の道の起動を拒否: project=${name}（0.1.102 で無くなった）`);
    opts.inputLock?.unlock(name, "error");
    if (internal) noteState(e);
  };

  const isActive = (e: Entry): boolean => e.status.state === "starting" || e.status.state === "connected" || e.pendingGen !== 0;

  const start = async (name: string, startOpts: { resume?: boolean; prompt?: string; conversationId?: string } = {}): Promise<RcStatus> => {
    const e = get(name);
    if (isActive(e) || closing) return snapshot(e);
    const stopSeq = e.stopSeq;
    await mkdir(config.logDir, { recursive: true });
    // await 中に別の start が割り込んだ場合の二重起動を避ける
    if (isActive(e)) return snapshot(e);
    // await 中に stop / shutdown された場合は起動しない
    if (closing || e.stopSeq !== stopSeq) {
      log(`remote-control 起動中止（停止要求あり）: project=${name}`);
      return snapshot(e);
    }
    // 前の center が残した同名の孤児を止めてから起動する（重複起動を避ける）
    try {
      await reap(name);
    } catch (err) {
      log(`孤児回収に失敗（起動は続行）: project=${name} ${(err as Error).message}`);
    }
    if (isActive(e)) return snapshot(e);
    if (closing || e.stopSeq !== stopSeq) {
      log(`remote-control 起動中止（停止要求あり）: project=${name}`);
      return snapshot(e);
    }
    e.status.restarts = 0;
    // 会話の id は、新しい起動（resume なし）では捨て、続きの起動では呼び手の指定（center の再起動）を使う
    e.conversationId = startOpts.resume === true ? (startOpts.conversationId ?? e.conversationId) : undefined;
    await launch(e, startOpts.resume === true, startOpts.resume === true, startOpts.prompt ?? "");
    return snapshot(e);
  };

  /** 止めた後に process group に残った物（裏の command など）を、SIGTERM → 猶予 → SIGKILL で片付ける。実 spawn の時だけ。 */
  const sweepGroup = async (name: string, child: ChildLike): Promise<void> => {
    if (opts.spawnImpl || child.pid === undefined || child.pid <= 1) return;
    const groupAlive = (): boolean => {
      try {
        process.kill(-child.pid!, 0);
        return true;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === "EPERM";
      }
    };
    if (!groupAlive()) return;
    log(`remote-control 残った process を片付ける: project=${name} SIGTERM`);
    killImpl(child, "SIGTERM");
    for (let i = 0; i < SWEEP_GRACE_MS / 100 && groupAlive(); i++) await sleep(100);
    if (groupAlive()) {
      log(`remote-control 残った process を片付ける: project=${name} SIGKILL`);
      killImpl(child, "SIGKILL");
    }
  };

  const stop = async (name: string): Promise<RcStatus> => {
    const e = get(name);
    stopRequestedAt.set(name, Date.now());
    e.stopRequested = true;
    e.stopSeq++;
    e.pendingGen = 0;
    e.signals?.source.stop();
    opts.inputLock?.unlock(name, "stopped");
    if (e.timer) {
      clearTimeout(e.timer);
      e.timer = null;
    }
    const child = e.child;
    if (child && e.exited) {
      const exited = e.exited;
      if (e.livePty) {
        // wrapper には stop メッセージで子を止めさせる（signal なら wrapper が SIGTERM → SIGKILL、close-pty なら pty を閉じて待つ）
        const how = wrapperStopHow(e.liveStop);
        log(`remote-control 停止要求: project=${name} stop メッセージ${how ? `（${how}）` : ""}`);
        child.stdin?.write(encodeStop(how), () => {});
      } else {
        log(`remote-control 停止要求: project=${name} SIGTERM`);
        killImpl(child, "SIGTERM");
      }
      // pty を閉じて止める時は、wrapper の側が「閉じて待つ → SIGTERM → SIGKILL」の順で進む。その分を待ってから最後の SIGKILL を送る
      const graceMs = e.livePty && e.liveStop?.kind === "close-pty" ? rc.stopGraceMs + WRAPPER_CLOSE_FALLBACK_MS : rc.stopGraceMs;
      const graceful = await Promise.race([exited.then(() => true), sleep(graceMs).then(() => false)]);
      if (!graceful) {
        log(`remote-control SIGKILL: project=${name} (${graceMs}ms 以内に終了せず)`);
        killImpl(child, "SIGKILL");
        await Promise.race([exited, sleep(5000)]);
      }
      await sweepGroup(name, child);
    }
    // 止めた: 記録に書かれていれば渡し終え、書かれていなければ渡っていない
    checkPromptAtExit(e);
    e.status.state = "stopped";
    settlePrompt(e, "failed");
    e.status.restarts = 0;
    // 止めたのは呼び手。知らせは呼び手が出す
    syncState(e);
    return snapshot(e);
  };

  /** master-cap の起動の値（実行 file・env・型付きの option・許可の方式・参照フォルダ）を決める唯一の入口（Issue #126）。会話の道と一時チャットは conversationLaunch の名前でこれを呼ぶ。 */
  const resolveCapLaunchOptions = async (name: string, tempKey?: string): Promise<{ ok: true; command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string; options?: LaunchPlan["options"]; permissionMode: ProjectConfig["permissionMode"]; addDirs: string[] } | { ok: false; error: string }> => {
    const e = entries.get(name);
    if (!e) return { ok: false, error: `未定義の project: ${name}` };
    const wd = opts.wrapper;
    if (!wd) return { ok: false, error: "wrapper の設定が無い" };
    const adapter = adapterOf(e.agent);
    // 会話の表示を持つ部品だけ（能力 conversation）。centerContext = MCP と system 指示を center が組んで渡す部品（能力 launchContext）
    const centerContext = adapter?.capabilities.launchContext === "center";
    if (!adapter || adapter.capabilities.conversation !== true) return { ok: false, error: `使えないエージェント: ${e.agent}` };
    const rc = currentRc(name);
    let named = e.named;
    if (e.namedResolve) {
      const r = e.namedResolve();
      if (r && "error" in r) return { ok: false, error: r.error };
      named = r && (r.executable || Object.keys(r.env ?? {}).length > 0) ? r : undefined;
    }
    let exe = named?.executable ? { path: named.executable, source: "named-agent" } : exeOf(e.agent);
    if (!named?.executable && isClaudeKind(e.agent) && opts.resolveClaude && !opts.executables?.[agentOf(e.agent)]) {
      try {
        exe = await opts.resolveClaude();
      } catch (err) {
        log(`claude の実行 file を解けない（起動時の結果を使う）: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    let memory: MemorySetting | null = e.memory;
    if (opts.memoryOf) {
      try {
        memory = opts.memoryOf(name) ?? null;
      } catch (err) {
        log(`外部記憶の設定を取れない（付けずに起動）: project=${name} ${err instanceof Error ? err.name : "error"}`);
        memory = null;
      }
    }
    const configEnv = { ...rc.env, ...e.project.env, ...(named?.env ?? {}) };
    const model = modelFor(adapter.capabilities, e.agentConfig, rc.model);
    // 許可の方式と参照フォルダは、ここで 1 回だけ読んだ値を option と結果の両方に使う（Issue #126）
    const permissionMode = e.project.permissionMode;
    const addDirs = [...e.addDirs];
    // X4: codex には TUI の起動と同じく、center が組む MCP（bantou・外部記憶・保存した接続）と system 指示を渡す（鍵の実値は env だけ）
    let mcp: { servers: Record<string, unknown>; env: Record<string, string>; coordinator: boolean } | undefined;
    const mcpUrl = centerContext ? wd.mcpUrl() : null;
    if (centerContext) {
      const saved = safeMcp(name, mcpUrl);
      mcp = { servers: { ...(saved?.servers ?? {}) } as Record<string, unknown>, env: { ...(saved?.env ?? {}) }, coordinator: saved?.coordinator === true };
      if (mcpUrl) mcp.servers[BANTOU_SERVER_KEY] = { type: "http", url: mcpUrl, headers: { Authorization: "Bearer ${BANTOU_SESSION_TOKEN}", "X-Bantou-Session": name } };
      if (memory) {
        try {
          const m = memoryEntry(memory, name);
          mcp.servers[MEMORY_SERVER_KEY] = m.entry;
          Object.assign(mcp.env, m.env);
        } catch (err) {
          log(`外部記憶の設定を載せられない（付けずに起動）: project=${name} ${err instanceof Error ? err.name : "error"}`);
          memory = null;
        }
      }
      if (saved?.skipped.length) log(`載せなかった MCP の接続: project=${name} ${saved.skipped.map((k) => `${k.name}(${k.reason})`).join(", ")}`);
    }
    let plan: LaunchPlan;
    try {
      plan = await adapter.buildLaunch(
        {
          session: name,
          cwd: e.cwd ?? e.project.path,
          mode: { kind: "new" },
          ...(model ? { model } : {}),
          ...(e.agentConfig ? { agentConfig: e.agentConfig } : {}),
          ...(centerContext && opts.systemInstructions ? { systemInstructions: opts.systemInstructions.build({ session: name, memory: memory !== null, coordinator: mcp?.coordinator === true, resession: mcpUrl !== null && wordingFor(e.agent).noResession !== true }) } : {}),
          permissionMode,
          userInstructions: e.instructions,
          addDirs,
          ...(tempKey ? { refsAsIs: true } : {}),
          outputStyle: e.outputStyle,
          memory,
          configEnv,
          mcp: (mcp?.servers ?? {}) as Record<string, McpServerDef>,
          secretEnv: { BANTOU_SESSION_TOKEN: tempKey ? wd.tokens.issueSub(tempKey) : wd.tokens.issue(name), ...(mcp?.env ?? {}) },
          home: adapter.defaultHome(named?.env ? { ...process.env, ...named.env } : process.env),
          cols: DEFAULT_COLS,
          rows: DEFAULT_ROWS,
          host: { hookUrl: () => null, log },
        },
        exe,
        process.env,
      );
    } catch (err) {
      if (tempKey) wd.tokens.revokeSub(tempKey);
      else wd.tokens.revoke(name);
      return { ok: false, error: `組み立てに失敗: ${err instanceof Error ? err.name : "error"}` };
    }
    if (plan.refuse) {
      if (tempKey) wd.tokens.revokeSub(tempKey);
      else wd.tokens.revoke(name);
      return { ok: false, error: plan.refuse };
    }
    // 型付きの option は起動の組み立てが必ず載せる（Issue #126）。欠けたまま進むと、会話の道が settings・MCP・model の無い既定値で黙って起きるので、ここで断る
    if (!plan.options) {
      if (tempKey) wd.tokens.revokeSub(tempKey);
      else wd.tokens.revoke(name);
      return { ok: false, error: "組み立てに失敗: 起動の option が無い" };
    }
    // option の kind は起こす部品の種類と同じ物だけ通す（Issue #126）。違うまま進むと、会話の道が option を捨てて既定値で黙って起きるので、ここで断る。部品の表に無い id は今までどおり
    const expectedKind = descriptorOf(agentOf(e.agent))?.id;
    if (expectedKind && plan.options.kind !== expectedKind) {
      if (tempKey) wd.tokens.revokeSub(tempKey);
      else wd.tokens.revoke(name);
      return { ok: false, error: `組み立てに失敗: 起動の option の種類が違う（${expectedKind} の起動に ${plan.options.kind}）` };
    }
    const env = { ...plan.env };
    for (const k of Object.keys(env)) if (k.startsWith(MCP_KEY_ENV_PREFIX)) delete env[k];
    delete env[LAUNCHER_KEY_ENV];
    return { ok: true, command: plan.command, args: plan.args, env, cwd: e.cwd ?? e.project.path, ...(plan.options ? { options: plan.options } : {}), permissionMode, addDirs };
  };

  const add = (project: ProjectConfig, addOpts: { wrapper?: boolean; instructions?: string; addDirs?: string[]; outputStyle?: string; memory?: MemorySetting; stop?: StopStrategy; agent?: AgentId; agentConfig?: Record<string, unknown>; named?: NamedLaunch; namedResolve?: NamedResolve; cwd?: string } = {}): void => {
    if (entries.has(project.name)) throw new Error(`project が既に存在: ${project.name}`);
    if (addOpts.wrapper && !opts.wrapper) throw new Error("wrapper の設定が無いので wrapper 起動の project は足せない");
    const entry = newEntry(project, addOpts.wrapper === true, addOpts.instructions, addOpts.addDirs, addOpts.outputStyle, addOpts.memory ?? null, addOpts.stop, addOpts.agent, addOpts.agentConfig);
    if (addOpts.named && (addOpts.named.executable || Object.keys(addOpts.named.env ?? {}).length > 0)) entry.named = addOpts.named;
    if (addOpts.namedResolve) entry.namedResolve = addOpts.namedResolve;
    if (addOpts.cwd) entry.cwd = addOpts.cwd;
    entries.set(project.name, entry);
    if (addOpts.wrapper) opts.wrapper?.core.register(project.name);
    dynamic.add(project.name);
  };

  const setAgentConfig = (name: string, agentConfig: Record<string, unknown> | undefined): void => {
    get(name).agentConfig = agentConfig;
  };

  const setCwd = (name: string, cwd: string | undefined): void => {
    const e = get(name);
    if (cwd) e.cwd = cwd;
    else delete e.cwd;
  };

  const setAgent = (name: string, agent: AgentId, agentConfig: Record<string, unknown> | undefined): void => {
    const e = get(name);
    if (agentOf(e.agent) !== agentOf(agent)) e.status.claude = exeOf(agent) as ResolvedClaude;
    e.agent = agent;
    e.agentConfig = agentConfig;
  };

  const setInstructions = (name: string, instructions: string): void => {
    get(name).instructions = instructions;
  };

  const setAddDirs = (name: string, addDirs: string[]): void => {
    get(name).addDirs = [...addDirs];
  };
  const setOutputStyle = (name: string, outputStyle: string): void => {
    get(name).outputStyle = outputStyle;
  };
  const setMemory = (name: string, memory: MemorySetting | undefined): void => {
    get(name).memory = memory ? { ...memory } : null;
  };

  const remove = async (name: string): Promise<void> => {
    get(name);
    if (!dynamic.has(name)) throw new Error(`config 由来の project は外せない: ${name}`);
    await stop(name);
    if (opts.wrapper && entries.get(name)?.wrapper) {
      opts.wrapper.core.remove(name);
      opts.wrapper.tokens.revoke(name);
      opts.referencePlugins?.remove(name);
    }
    entries.delete(name);
    dynamic.delete(name);
    opts.inputLock?.unlock(name, "removed");
  };

  return {
    start,
    add,
    remove,
    setInstructions,
    setAddDirs,
    setOutputStyle,
    setMemory,
    setAgentConfig,
    setCwd,
    setAgent,
    conversationLaunch: resolveCapLaunchOptions,
    reapOrphans: (name) => reap(name),
    conversationRevoke: (name) => {
      opts.wrapper?.tokens.revoke(name);
    },
    conversationRevokeSub: (key) => {
      opts.wrapper?.tokens.revokeSub(key);
    },
    effectiveModel: (name) => {
      const e = entries.get(name);
      if (!e) return undefined;
      const adapter = adapterOf(agentOf(e.agent));
      // 部品が無い session は center 共通の model を使わないので、session の model だけ（R20 L-f）
      if (!adapter) return modelFor({}, e.agentConfig, undefined) ?? null;
      return modelFor(adapter.capabilities ?? {}, e.agentConfig, freshRc().model) ?? null;
    },
    stop,
    status: (name) => snapshot(get(name)),
    list: () => [...entries.values()].map(snapshot),
    markReady: (name, via) => entries.get(name)?.markReady?.(via),
    noteEvents: (name, evs) => entries.get(name)?.progress?.(evs),
    noteScreenBlock: (name, kind) => {
      const e = entries.get(name);
      if (e && e.child) e.screenBlock = kind;
    },
    noticeProbe: (name) => {
      const e = entries.get(name);
      if (!e) return undefined;
      return { running: isActive(e) && e.child !== null && e.livePty, ...(e.conversationId ? { conversationId: e.conversationId } : {}), afterAbort: e.afterAbort, firstTurnStarted: e.firstTurnStarted, turnBegun: e.firstTurnStarted || e.launchedWithPrompt || (e.signals?.turnBegunOnScreen?.() ?? false) || (opts.wrapper?.core.userInputCount(name) ?? 0) > e.draftBase, leftover: e.leftover !== undefined && e.draftLeft, busyStartup: !!e.status.startupStall || !!opts.inputLock?.isLocked(name), ready: e.status.ready === true, ...(e.launchedAt !== undefined ? { launchedAt: e.launchedAt } : {}), enterPendingAt: ((): number => { const at = opts.wrapper?.core.userEnterAt(name) ?? 0; return at > 0 && e.turnStartedAt < at ? at : 0; })() };
    },
    beginNotice: async (name, text, conversationId) => {
      try {
        const e = entries.get(name);
        const messages = e?.signals?.messages;
        const id = conversationId ?? e?.conversationId;
        if (!e || !id || !messages) return undefined;
        return await messages.begin(id, text);
      } catch {
        return undefined;
      }
    },
    pastNotice: async (name, text, conversationId, sentAt, stoppedAt) => {
      try {
        const e = entries.get(name);
        const m = e?.signals?.messages as { pastTurn?: (id: string, t: string, at: number) => Promise<PastNoticeTurn> } | undefined;
        if (!m?.pastTurn) return "unknown";
        return classifyPastNotice(await m.pastTurn(conversationId, text, sentAt), stoppedAt ?? stopRequestedAt.get(name), e?.launchedAt);
      } catch {
        return "unknown";
      }
    },
    hasNotice: async (name, text, conversationId, since, sentAt) => {
      try {
        const e = entries.get(name);
        const messages = e?.signals?.messages;
        const id = conversationId ?? e?.conversationId;
        if (!e || !id || !messages) return undefined;
        await e.signals?.refresh();
        if (await messages.confirm(id, text, since ?? 0, 0, sentAt)) return true;
        const lo = e.leftover;
        const m = messages as { startsWithAfter?: (id: string, p: string, mark: number) => boolean };
        if (lo && m.startsWithAfter && (lo.text === text || lo.text === ` ${text}`) && m.startsWithAfter(id, lo.text, lo.mark)) return true;
        return false;
      } catch {
        return undefined;
      }
    },
    hasNoticePath: (name) => {
      const e = entries.get(name);
      return !!(e && adapterOf(e.agent)?.enqueueNotice);
    },
    enqueueNotice: async (name, text, state, o) => {
      try {
        const e = entries.get(name);
        const adapter = e ? adapterOf(e.agent) : undefined;
        const core = opts.wrapper?.core;
        // 確認の画面で止まっている間は、端末へ何も書かない（画面の既定の選択を選んでしまう）。時間では外れない
        if (e?.status.startupStall) return { queued: false, reason: startupStallReason(e.status.startupStall) };
        // center の起動の指示を渡している途中（入力の停止中）は送らない（指示の入力に混ざる）
        if (e && opts.inputLock?.isLocked(name)) return { queued: false, reason: "input-locked" };

        if (!e || !adapter?.enqueueNotice || !core) return { queued: false, reason: "not-supported" };
        // 会話の道の session は named でなく namedResolve（行の置き場を起動のたびに引く）を持つ。置き場（CODEX_HOME など）は起動と同じ行から引く
        let namedEnv: Record<string, string> = e.named?.env ?? {};
        if (e.namedResolve) {
          const r = e.namedResolve();
          if (r && "error" in r) return { queued: false, reason: "not-supported" };
          namedEnv = r?.env ?? {};
        }
        const configEnv = { ...rc.env, ...e.project.env, ...namedEnv };
        const signals = e.signals;
        e.submits?.centerWrote(text);
        return await adapter.enqueueNotice({
          ...(o?.route ? { route: o.route } : {}),
          ...(o?.nudge ? { nudge: true } : {}),
          ...(o?.enterOnly ? { enterOnly: true } : {}),
          ...(e.conversationId ? { conversationId: e.conversationId } : {}),
          text,
          home: adapter.defaultHome({ ...process.env, ...configEnv }),
          session: {
            running: isActive(e) && e.child !== null && e.livePty,
            ...(signals ? { signals } : {}),
            refresh: async () => void (await signals?.refresh()),
            state,
            firstTurnStarted: e.firstTurnStarted,
            ready: () => e.status.ready === true,
            awaitConversationId: async (ms) => {
              const end = Date.now() + ms;
              while (!e.conversationId && Date.now() < end) await sleep(250);
              return e.conversationId || undefined;
            },
            afterAbort: e.afterAbort,
            hasDraft: () => e.draftLeft || core.userDraft(name),
            draftIdleMs: () => { const at = core.userInputAt(name); return at > 0 ? Date.now() - at : Number.POSITIVE_INFINITY; },
            clearDraft: () => void (e.draftLeft = false),
            markDraft: (t) => {
              e.draftLeft = true;
              if (t !== undefined) core.markLeftover(name, t);
              const m = e.signals?.messages;
              if (t !== undefined && m && 'mark' in m) e.leftover = { text: t, mark: (m as { mark(): number }).mark() };
            },
            holdInput: (ms) => core.holdUserInput?.(name, ms) ?? null,
            write: async (plan) => {
              for (const step of plan.steps) {
                core.input(name, step.bytes);
                if (step.delayAfterMs > 0) await sleep(step.delayAfterMs);
              }
            },
          },
        });
      } catch (err) {
        return { queued: false, reason: err instanceof Error ? err.message : String(err) };
      }
    },
    resetLogin: (name) => {
      const e = get(name);
      e.loginCodePrompt = false;
      e.loginUntil = Date.now() + LOGIN_WINDOW_MS;
      setAuth(e, { loginUrl: null, loginError: null });
    },
    endLogin: (name) => {
      get(name).loginUntil = undefined;
    },
    loginCodePrompted: (name) => get(name).loginCodePrompt === true,
    shutdown: async () => {
      closing = true;
      await Promise.all([...entries.keys()].map((n) => stop(n)));
    },
    killAllSync: (signal) => {
      for (const e of entries.values()) {
        if (!e.child) continue;
        try {
          // wrapper 経由の子（claude）は wrapper に止めさせる。signal だけでは pty 側が残り得る
          if (e.livePty) e.child.stdin?.write(encodeStop(wrapperStopHow(e.liveStop)));
          // pty を閉じて止める部品は signal を直接送ると裏の command が残るので送らない（wrapper が閉じた後に signal の順へ進む）
          if (!(e.livePty && e.liveStop?.kind === "close-pty")) killImpl(e.child, signal);
        } catch {
          // 既に終了している等。最後の砦なので握りつぶす
        }
      }
    },
  };
}
