import { wrapperStopHow } from "./agents/stop.js";
import { buildClaudeWrapperLaunch } from "./agents/claude/launch.js";
import type { StopStrategy } from "./agents/types.js";
import { spawn as nodeSpawn } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { withoutClaudeParentMarkers } from "./agents/claude/parent-env.js";
import type { ResolvedClaude } from "./agents/claude/path.js";
import { loadConfigSync, type Config, type ProjectConfig } from "./config.js";
import type { InputLock } from "./input-lock.js";
import type { Logger } from "./log.js";
import { reapOrphans } from "./agents/claude/reap.js";
import { capSessionName } from "./session-name.js";
import type { Core } from "./core.js";
import type { SessionTokens } from "./session-auth.js";
import {
  buildWrapperArgs,
  encodeInput,
  encodeResize,
  encodeStop,
  findSessionUrl,
  bantouAllowRules,
  mcpConfigJson,
  MEMORY_TOKEN_ENV,
  parseWrapperLine,
  resolveWrapperPath,
  TEXT_WINDOW,
  windowConnected,
} from "./wrapper.js";
import { canPassPromptAsArg, PROMPT_POLL_MS, PROMPT_POLL_SLOW_MS, promptWritten, snapshotTranscripts, transcriptDir, watchPromptSent, type PromptWatch } from "./startup-prompt.js";
import { SETUP_SCREENS } from "./agents/claude/setup-screens.js";
import type { StartupOutcome } from "./startup-input.js";
import { OUTPUT_STYLE_NAME, syncOutputStyleSync } from "./agents/claude/output-style.js";
import type { ReferencePlugins } from "./agents/claude/reference-plugins.js";
import { MCP_KEY_ENV_PREFIX, MCP_SECRET_ENV_PREFIX, MEMORY_SECRET_ENV_PREFIX, memoryEntry, type SessionMcp } from "./mcp-session.js";
import type { McpServerDef } from "./mcp-server-def.js";
import { LAUNCHER_KEY_ENV } from "./launcher.js";
/** 外部記憶の設定（普通の MCP の設定の形。Claude Code の mcp.json の mcpServers の値）。 */
type MemorySetting = McpServerDef;
import { hookUrl, statusLineUrl } from "./status-line.js";
import { hookCommand, statusLineCommand, statusLineSettings } from "./agents/claude/settings.js";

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

/** `--mcp-config` の値（JSON）を接続の名前だけにした表示。読めない時も値は出さない。 */
function redactMcpConfig(value: string): string {
  try {
    const parsed: unknown = JSON.parse(value);
    const servers = typeof parsed === "object" && parsed !== null ? (parsed as { mcpServers?: unknown }).mcpServers : undefined;
    if (typeof servers !== "object" || servers === null || Array.isArray(servers)) return "<mcp: ?>";
    return `<mcp: ${Object.keys(servers).join(", ")}>`;
  } catch {
    return "<mcp: ?>";
  }
}

/** status / log 用の引数列。`--append-system-prompt` と起動の指示（2 つ目の `--` の次）は「<N 文字>」、`--mcp-config` は接続の名前だけに置き換える。 */
export function redactSessionArgs(args: string[]): string[] {
  const out = [...args];
  const dashes = out.flatMap((a, i) => (a === "--" ? [i] : []));
  if (dashes.length >= 2 && dashes[1] + 1 < out.length) out[dashes[1] + 1] = `<${out[dashes[1] + 1].length} 文字>`;
  for (let i = 0; i + 1 < out.length; i++) {
    if (out[i] === "--append-system-prompt") out[i + 1] = `<${out[i + 1].length} 文字>`;
    else if (out[i] === "--mcp-config") out[i + 1] = redactMcpConfig(out[i + 1]);
  }
  return out;
}

/** wrapper が pty を閉じて待つ猶予（5 秒）+ SIGTERM の猶予（3 秒）。close-pty の時、center の SIGKILL はこの後に送る。 */
export const WRAPPER_CLOSE_FALLBACK_MS = 8000;
const SWEEP_GRACE_MS = 2000;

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
  start(project: string, opts?: { resume?: boolean; prompt?: string }): Promise<RcStatus>;
  /**
   * 実行中に project を足す（起動はしない）。同名は拒否。remove で外せるのはこの add で足したものだけ。
   * wrapper: true なら pty wrapper 経由の対話型（`claude --remote-control`）で起動する。省略は従来の `claude remote-control`。
   */
  add(project: ProjectConfig, opts?: { wrapper?: boolean; instructions?: string; addDirs?: string[]; outputStyle?: string; memory?: MemorySetting; stop?: StopStrategy }): void;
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
  stop(project: string): Promise<RcStatus>;
  status(project: string): RcStatus;
  list(): RcStatus[];
  /** `/login` を始める前に loginUrl / loginError を消す（auth は変えない）。 */
  resetLogin(project: string): void;
  shutdown(): Promise<void>;
  /**
   * 準備完了を知らせる（部品の event `ready` など、画面の読み取り以外の元）。starting の時だけ state を connected にする。遠隔の URL は要らない。
   * claude は使わない（画面の読み取りが先に決める。hook の ready は state を変えない）。
   */
  markReady(project: string, via: ReadyVia): void;
  /** 部品が screen-block を出した事を控える（準備完了が来ない時の印に、その種類を入れる）。 */
  noteScreenBlock(project: string, kind: string): void;
  /** 生きている子全てへ同期で signal を送る（exit handler / 強制終了タイマー用。待たない）。 */
  killAllSync(signal: NodeJS.Signals): void;
}

/**
 * `claude remote-control` の引数を組み立てる。
 * claude 2.1.312 は --continue を --spawn / --capacity と併用するとエラー終了する
 * ("--session-id and --continue cannot be used with --spawn, --capacity, or --create-session-in-dir.")。
 * そのため spawn が未指定 / same-dir かつ capacity 未指定の時は --spawn / --capacity を付けず、--continue を許す。
 * spawn が worktree / session、または capacity 指定がある時は --spawn / --capacity を付け、--continue は付けない。
 */
export function buildRcArgs(
  project: ProjectConfig,
  _cfg: Config["remoteControl"],
  opts: { continue: boolean },
): string[] {
  const plain = (project.spawn === undefined || project.spawn === "same-dir") && !project.capacity;
  return [
    "remote-control",
    "--name",
    capSessionName(project.name),
    ...(plain ? [] : ["--spawn", project.spawn ?? "same-dir"]),
    "--permission-mode",
    project.permissionMode,
    ...(project.capacity ? ["--capacity", String(project.capacity)] : []),
    ...(plain && opts.continue ? ["--continue"] : []),
  ];
}

const SESSION_URL = /https:\/\/claude\.ai\/code\/session_[A-Za-z0-9_-]+/;
const ANY_URL = /https:\/\/[^\s"'<>)\]]+/g;

/** 1 行から session URL と environment URL を拾う。 */
export function extractUrls(text: string): { sessionUrl?: string; environmentUrl?: string } {
  const out: { sessionUrl?: string; environmentUrl?: string } = {};
  const s = SESSION_URL.exec(text);
  if (s) out.sessionUrl = s[0];
  for (const u of text.match(ANY_URL) ?? []) {
    if (u.includes("environment=env_")) {
      out.environmentUrl = u;
      break;
    }
  }
  return out;
}

/** 接続完了の行か。 */
export function detectConnected(line: string): boolean {
  return /\bConnected\b/.test(line);
}

// claude（2.1.319 で実在確認）の認証まわりの表示文言
/** API が 401 等を返し、再ログインが要る。 */
export const LOGIN_REQUIRED_TEXT = "Please run /login";
/** `/login` のコード投入後、保存に失敗（macOS の keychain ロック時）。 */
export const LOGIN_SAVE_FAILED_TEXT = "Couldn't save your login";
/** `/login` 成功。 */
export const LOGIN_SUCCESS_TEXT = "Login successful";
/** `/login` のコードが不正。 */
export const LOGIN_INVALID_CODE_TEXT = "Invalid code";
/** 認証文言の照合に残す直近の text（文字数）。文言はチャンクを跨ぎ得る。 */
export const AUTH_TAIL = 400;
/** 指示の各行を伏せる時の、行の最短の長さ（文字）。これより短い行は普通の文と区別できないので伏せない。 */
export const PROMPT_LINE_SCRUB_MIN_CHARS = 8;
/**
 * 入力の停止が解けた後（60 秒・login・確認の画面に返事をした後）、指示が書かれるのを待つ期限（ms）。claude が動き続けていてこの間書かれなければ、渡ったか分からない（unknown）とする。
 * 確認の画面（SETUP_SCREENS）で止まっている間は数えない（指示がまだ送られていない事が分かっている）。
 */
export const PROMPT_WATCH_GRACE_MS = 10 * 60_000;
/** remote-control が有効になった時の表示。字抜けを許して照合する（URL も空白も欠けて描かれ、完全一致では拾えない事が在る）。 */
export const CONNECTED_TEXT = "/remote-control is active";
/** CONNECTED_TEXT の照合で許す字抜け。 */
export const CONNECTED_DROPS = 2;
/** 認証 URL の照合に残す直近の text（文字数）。URL は 500 文字前後で、TUI の折返しで複数チャンクに分かれる。 */
export const LOGIN_URL_TAIL = 2048;

// URL に使われる文字。TUI は端末幅で折り返す（単独の改行を挟む）ので、照合前に単独の改行を除く
const LOGIN_URL_CHARS = "A-Za-z0-9%&=_.+\\-?:/";
const LOGIN_URL_RE = new RegExp(`https://claude\\.com/cai/oauth/authorize\\?[${LOGIN_URL_CHARS}]+(?=[^${LOGIN_URL_CHARS}])`);

/**
 * text から `/login` の認証 URL を拾う。折返しの単独改行は除き、URL の直後に URL 以外の文字（空行等）が続くものだけ
 * （チャンクの末尾で切れた途中の URL は採らない）。
 */
export function findLoginUrl(text: string): string | undefined {
  return LOGIN_URL_RE.exec(text.replace(/(?<!\n)\n(?!\n)/g, ""))?.[0];
}

export type AuthEvent =
  | { kind: "login_required" }
  | { kind: "save_failed" }
  | { kind: "success" }
  | { kind: "invalid_code" };

/**
 * 字抜けを許す照合。wrapper の text は TUI の差分描画のせいで空白が無く、文字も一部落ちる
 * （実測: `Couldn't save your login. If your Mac's keychain is locked` が `Could't ave yo login.IfyourMac'skeyhainislocked`）。
 * 空白を除いた needle を、hay の連続した文字列に対して、needle 側の文字を maxDrops 個まで飛ばして順に合わせる
 * （hay 側への挿入は許さない）。見つかれば hay 上の位置、無ければ -1。
 */
export function fuzzyIndexOf(hay: string, needle: string, maxDrops: number): number {
  const n = needle.replace(/\s+/g, "");
  if (n.length === 0) return -1;
  for (let start = 0; start < hay.length; start++) {
    let drops = 0;
    let k = start;
    let j = 0;
    while (j < n.length) {
      if (k < hay.length && hay[k] === n[j]) {
        k++;
        j++;
      } else if (++drops > maxDrops) {
        break;
      } else {
        j++;
      }
    }
    if (j === n.length && drops <= maxDrops) return start;
  }
  return -1;
}

/** 文言ごとに許す字抜けの数（文言の長さの 2 割程度。短い文言は誤検知を避けて少なく）。 */
const AUTH_PATTERNS: { kind: AuthEvent["kind"]; text: string; drops: number }[] = [
  { kind: "success", text: LOGIN_SUCCESS_TEXT, drops: 2 },
  { kind: "save_failed", text: LOGIN_SAVE_FAILED_TEXT, drops: 4 },
  { kind: "invalid_code", text: LOGIN_INVALID_CODE_TEXT, drops: 1 },
  { kind: "login_required", text: LOGIN_REQUIRED_TEXT, drops: 1 },
];

/**
 * text（ANSI 除去済み）に認証まわりの文言があれば、その種類を返す。空白は無視し、字抜けを少し許す。
 * 複数あれば success > save_failed > invalid_code > login_required。
 */
export function detectAuthEvent(text: string): AuthEvent | undefined {
  const hay = text.replace(/\s+/g, "");
  for (const p of AUTH_PATTERNS) {
    if (fuzzyIndexOf(hay, p.text, p.drops) >= 0) return { kind: p.kind };
  }
  return undefined;
}

// eslint-disable-next-line no-control-regex
/** 初回起動時に claude remote-control が出す有効化確認。改行なしで入力待ちになる。 */
export const CONSENT_PROMPT = "Enable Remote Control? (y/n)";

/** --continue の起動がこの時間内に接続前で終了したら「復帰できなかった」とみなし、素の起動へ fallback する。 */
export const CONTINUE_FALLBACK_WINDOW_MS = 30_000;

/** exit 後に close が来ない（孫プロセスが pipe を握っている等）場合にログを閉じるまでの待ち。 */
const CLOSE_WAIT_MS = 2000;

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

interface Entry {
  project: ProjectConfig;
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
  /** `--append-system-prompt` に渡す追加指示。空なら付けない。再起動・--continue でも同じ値を使う。 */
  instructions: string;
  /** 参照フォルダ（`--settings` の permissions.additionalDirectories）。空なら付けない。再起動・--continue でも同じ値を使う。 */
  addDirs: string[];
  /** 出力スタイルの本文。起動のたびに project の `.claude/output-styles/bantou.md` に書き `--settings` で選ぶ。空なら書かず、古いファイルは消す。 */
  outputStyle: string;
  /** 外部記憶（session の値か共通の値）。あれば起動のたびに --mcp-config に memory を足す（headers・env の値は env BANTOU_MEMORY_SECRET_n で渡す）。 */
  memory: MemorySetting | null;
  /** 止め方（LaunchPlan.stop）。省略 = signal（claude と同じ）。 */
  stop?: StopStrategy;
  /** この起こしの起動の指示の検知。止めるのは、見つかった・子の終了・stop・次の launch。 */
  promptWatch: PromptWatch | null;
  /** 今の起動の準備完了の口（起動していなければ null）。 */
  markReady: ((via: ReadyVia) => void) | null;
  /** 今の起動で部品が出した screen-block の種類。 */
  screenBlock: string | null;
  /** まだ渡ったと分からない起動の指示。結果（released / failed / unknown）が決まったら null。claude が終わって起こし直す間も持つ。 */
  prompt: PendingPrompt | null;
}

/** 起動の指示と、それを渡した起動の形（起こし直す時に同じ形を使う）。 */
interface PendingPrompt {
  text: string;
  /** `--continue` を付けて渡したか（引継ぎは新しい会話、app 再起動の確認は元の会話）。 */
  useContinue: boolean;
  fallback: boolean;
  /** transcript の dir と、起こす直前の大きさ。 */
  dir: string;
  before: Map<string, number>;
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

/**
 * 子プロセスの環境変数を合成する。優先順は base < remoteControl.env < project.env。
 * base（center の env）からは、center の外の Claude Code の session から引き継いだ親の session の印（claude-parent-env.ts）を外す
 * （session の claude が自分を別の session の子と見なし、transcript を保存しなくなるため）。設定で書いた remoteControl.env・project.env の値は外さない。
 * 合成後に ANTHROPIC_API_KEY（remote-control が失敗する）と TMUX を除く（config からは注入できない）。
 */
export function mergeChildEnv(
  base: NodeJS.ProcessEnv,
  remoteControlEnv?: Record<string, string>,
  projectEnv?: Record<string, string>,
): NodeJS.ProcessEnv {
  const env = { ...withoutClaudeParentMarkers(base), ...remoteControlEnv, ...projectEnv };
  delete env.ANTHROPIC_API_KEY;
  delete env.TMUX;
  return env;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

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
  /** 解決済みの claude。省略時は config 指定、なければ PATH 任せの `claude`。 */
  claude?: ResolvedClaude;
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
  const reap =
    opts.reap ?? (opts.spawnImpl ? async () => {} : (project: string) => reapOrphans(project, { log }));
  const rc = config.remoteControl;
  const claude: ResolvedClaude =
    opts.claude ?? (rc.claude ? { path: rc.claude, source: "config" } : { path: "claude", source: "PATH" });
  const entries = new Map<string, Entry>();
  /** add() で足した project の名前（remove できるのはこれだけ）。 */
  const dynamic = new Set<string>();
  const newEntry = (p: ProjectConfig, wrapper = false, instructions = "", addDirs: string[] = [], outputStyle = "", memory: MemorySetting | null = null, stop?: StopStrategy): Entry => ({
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
        claude,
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
      instructions,
      addDirs,
      outputStyle,
      memory,
      stop,
      promptWatch: null,
      markReady: null,
      screenBlock: null,
      prompt: null,
  });
  for (const p of config.projects) entries.set(p.name, newEntry(p));

  const get = (name: string): Entry => {
    const e = entries.get(name);
    if (!e) throw new Error(`未定義の project: ${name}`);
    return e;
  };
  const snapshot = (e: Entry): RcStatus => ({ ...e.status, args: e.status.args ? [...e.status.args] : null });

  const childEnv = (p: ProjectConfig, cur: Config["remoteControl"]): NodeJS.ProcessEnv =>
    mergeChildEnv(process.env, cur.env, p.env);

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
    e.promptWatch?.stop();
    e.promptWatch = null;
    if (outcome === "released") opts.inputLock?.unlock(e.project.name, "released");
    if (outcome === "failed" && closing) return;
    opts.onPromptOutcome?.(e.project.name, outcome);
  };
  /** claude が終わった時の最後の確かめ: 記録に書かれていれば渡し終え（poll の間に合わなかった分・終わる時に書き出された分）。 */
  const checkPromptAtExit = (e: Entry): void => {
    if (e.prompt && promptWritten(e.prompt.dir, e.prompt.text, e.prompt.before)) settlePrompt(e, "released");
  };

  /** 子プロセスを 1 本起動して監視を付ける。 */
  const launch = (e: Entry, useContinue: boolean, fallback = false, prompt = ""): void => {
    const name = e.project.name;
    e.promptWatch?.stop();
    e.promptWatch = null;
    e.prompt = null;
    // 起動の指示は wrapper 起動だけ。remote-control の起動は指示を受けない
    if (!e.wrapper) prompt = "";
    // NUL は表示されない文字で、引数に入れると spawn が本文つきの error を投げる。引数にする前に取り除く（照合も取り除いた後の文で行う）
    if (prompt.includes("\u0000")) {
      prompt = prompt.replaceAll("\u0000", "");
      // 取り除いて空になった（渡す文が無い）時は、止めたままにしない
      if (prompt.trim() === "") {
        prompt = "";
        opts.inputLock?.unlock(name, "released");
      }
    }
    /** 起動の指示の本文は status・log・error に出さない（長さだけ）。全文と、一定の長さ以上の各行を伏せる。 */
    const scrub = (t: string): string => {
      if (!prompt) return t;
      let out = t.split(prompt).join(`<${prompt.length} 文字>`);
      for (const l of new Set(prompt.split(/\r?\n/).map((x) => x.trim()))) {
        if ([...l].length >= PROMPT_LINE_SCRUB_MIN_CHARS) out = out.split(l).join("<指示の一部>");
      }
      return out;
    };
    /** 指示を渡した起動の失敗は、error の文（本文を含みうる）を出さず、code と指示の byte 数だけにする。 */
    const spawnFailure = (err: unknown): string => {
      if (!prompt) return (err as Error).message;
      const code = (err as NodeJS.ErrnoException | null)?.code;
      return `code=${typeof code === "string" ? code : "unknown"} 指示=${Buffer.byteLength(prompt, "utf8")} byte`;
    };
    const rc = currentRc(name);
    const wd = e.wrapper ? opts.wrapper : undefined;
    // 外部記憶は起動のたびに取り直す（CLI で変えた設定が次の起動から効く）。取れなければ add / setMemory の値
    let memory: MemorySetting | null = e.memory;
    if (opts.memoryOf) {
      try {
        memory = opts.memoryOf(name) ?? null;
      } catch (err) {
        log(`外部記憶の設定を取れない（付けずに起動）: project=${name} ${err instanceof Error ? err.name : "error"}`);
        memory = null;
      }
    }
    let command = claude.path;
    /** この起動で統括の MCP の server が設定に書かれているか。指示文の部品と status の label の判定に使う。 */
    let assignedCoordinator = false;
    let assignedResession = false;
    let args: string[];
    let env = childEnv(e.project, rc);
    // 旧設定の auth.env が指していた環境変数（BANTOU_MCP_KEY_*）が center の環境に残っていても、どの session の子にも継承させない
    // （設定の headers の値は、下で BANTOU_MCP_SECRET_n として子の env にだけ渡す）
    for (const k of Object.keys(env)) if (k.startsWith(MCP_KEY_ENV_PREFIX)) delete env[k];
    // 起動元の鍵（desktop が sidecar に渡す）も子には渡さない（session から設定の口を起動元として呼ばせない）
    delete env[LAUNCHER_KEY_ENV];
    if (e.wrapper) {
      if (!wd) {
        e.status.state = "error";
        e.status.lastError = "起動失敗: wrapper の設定が無い";
        return;
      }
      const built = buildClaudeWrapperLaunch({
        name,
        projectPath: e.project.path,
        permissionMode: e.project.permissionMode,
        claudePath: claude.path,
        resume: useContinue,
        prompt,
        ...(rc.model ? { model: rc.model } : {}),
        instructions: e.instructions,
        addDirs: e.addDirs,
        ...(opts.referencePlugins ? { referencePlugins: opts.referencePlugins } : {}),
        outputStyle: e.outputStyle,
        stop: e.stop,
        memory,
        env,
        wrapper: wd,
        ...(opts.mcpOf ? { mcpOf: opts.mcpOf } : {}),
        ...(opts.serversOf ? { serversOf: opts.serversOf } : {}),
        ...(opts.systemInstructions ? { buildSystem: opts.systemInstructions.build } : {}),
        log,
      });
      command = built.command;
      args = built.args;
      env = built.env;
      memory = built.memory;
      assignedCoordinator = built.coordinator;
      assignedResession = built.resession;
    } else {
      args = buildRcArgs(e.project, rc, { continue: useContinue });
    }
    // 追加指示の本文は status にも log にも出さない（長さだけ）
    const shownArgs = redactSessionArgs(args);
    e.stopRequested = false;
    const gen = ++e.gen;
    if (prompt && !canPassPromptAsArg(prompt)) {
      wd?.tokens.revoke(name);
      e.status.state = "error";
      e.status.lastError = `起動失敗: 起動の指示が長すぎて引数で渡せない（${Buffer.byteLength(prompt, "utf8")} byte）`;
      opts.inputLock?.unlock(name, "error");
      opts.onPromptOutcome?.(name, "failed");
      log(`remote-control 起動失敗（起動の指示が長すぎる）: project=${name} bytes=${Buffer.byteLength(prompt, "utf8")}`);
      return;
    }
    e.status = {
      ...e.status,
      state: "starting",
      pid: null,
      sessionUrl: null,
      environmentUrl: null,
      startedAt: new Date().toISOString(),
      startSeq: (e.status.startSeq ?? 0) + 1,
      args: shownArgs,
      instructions: e.wrapper && !!e.instructions,
      ...(e.wrapper && opts.systemInstructions
        ? { systemInstructions: typeof opts.systemInstructions.labels === "function" ? opts.systemInstructions.labels({ session: name, memory: memory !== null, coordinator: assignedCoordinator, resession: assignedResession, ...(opts.serversOf?.(name) !== undefined ? { servers: opts.serversOf(name)! } : {}) }) : [...opts.systemInstructions.labels] }
        : {}),
    };
    delete e.status.lastError;
    e.status.ready = false;
    delete e.status.startupStall;
    e.screenBlock = null;
    setAuth(e, { auth: "ok", loginUrl: null, loginError: null });

    const logStream = createWriteStream(join(config.logDir, `${name}.log`), { flags: "a" });
    logStream.on("error", (err) => log(`ログ書込失敗: project=${name} ${err.message}`));
    e.logStream = logStream;

    if (prompt) {
      const tDir = transcriptDir(e.project.path, env);
      e.prompt = { text: prompt, useContinue, fallback, dir: tDir, before: snapshotTranscripts(tDir) };
    }
    let child: ChildLike;
    try {
      child = spawnImpl(command, args, { cwd: e.project.path, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    } catch (err) {
      wd?.tokens.revoke(name);
      e.status.state = "error";
      e.status.lastError = scrub(`起動失敗: ${spawnFailure(err)}`);
      opts.inputLock?.unlock(name, "error");
      logStream.end();
      e.logStream = null;
      log(`remote-control 起動失敗: project=${name} ${scrub(spawnFailure(err))}`);
      settlePrompt(e, "failed");
      return;
    }
    e.child = child;
    // 渡した指示が transcript に書かれたら「動き始めた」。起こす直前の file の大きさを控え、増えた分だけ読む
    const promptPending = (): boolean => e.prompt !== null && e.gen === gen;
    /** 利用者の返事を待つ画面（SETUP_SCREENS）が出た。接続するまでは、その画面で止まっていて指示は送られていないと見なす。 */
    let setupScreenSeen = false;
    let connectedSeen = false;
    const launchedAt = Date.now();
    let graceFrom: number | null = null;
    if (e.prompt) {
      e.promptWatch = watchPromptSent({
        dir: e.prompt.dir,
        prompt,
        before: e.prompt.before,
        intervalMs: () => (setupScreenSeen && !connectedSeen && Date.now() - launchedAt > PROMPT_WATCH_GRACE_MS ? PROMPT_POLL_SLOW_MS : PROMPT_POLL_MS),
        // 入力の停止が解けた後も見続ける（60 秒で解けても、記録が遅れて出る事が在る）。確認の画面で止まっている間は期限を数えない
        stopWhen: () => {
          if (e.gen !== gen) return true;
          if (!opts.inputLock) return false;
          if (opts.inputLock.isLocked(name) || (setupScreenSeen && !connectedSeen)) {
            graceFrom = null;
            return false;
          }
          graceFrom ??= Date.now();
          if (Date.now() - graceFrom <= PROMPT_WATCH_GRACE_MS) return false;
          settlePrompt(e, "unknown");
          return true;
        },
        onSeen: () => {
          if (e.gen === gen) settlePrompt(e, "released");
        },
      });
    }
    e.status.pid = child.pid ?? null;
    log(`remote-control 起動: project=${name} pid=${child.pid ?? "?"} args=${shownArgs.join(" ")}`);

    let resolveExited!: () => void;
    e.exited = new Promise<void>((r) => (resolveExited = r));

    let stallTimer: NodeJS.Timeout | null = null;
    /** 準備完了にする。state が starting の時だけ connected にする（外から見える変化はここだけ）。 */
    const markReady = (via: ReadyVia): void => {
      if (e.gen !== gen) return;
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = null;
      e.status.ready = true;
      delete e.status.startupStall;
      connectedSeen = true;
      if (e.status.state === "starting") {
        e.status.state = "connected";
        log(`remote-control 接続: project=${name}${via === "event" ? " (event ready)" : ""}`);
      }
    };
    e.markReady = markReady;
    stallTimer = setTimeout(() => {
      stallTimer = null;
      if (e.gen !== gen || e.status.ready || e.status.state !== "starting" || e.child === null) return;
      e.status.startupStall = { at: new Date().toISOString(), ...(e.screenBlock ? { block: e.screenBlock } : {}) };
      log(`起動の途中で止まっている（準備完了が ${(opts.readyTimeoutMs ?? READY_TIMEOUT_MS) / 1000} 秒来ない）: project=${name}${e.screenBlock ? ` block=${e.screenBlock}` : ""}`);
    }, opts.readyTimeoutMs ?? READY_TIMEOUT_MS);
    stallTimer.unref();
    /** 直近の非空行（stdout / stderr）。接続前に終了した時の原因表示に使う（例: Workspace not trusted）。 */
    let lastLine = "";
    const onLine = (line: string): void => {
      const clean = line.replace(ANSI, "");
      const urls = extractUrls(clean);
      if (urls.sessionUrl) e.status.sessionUrl = urls.sessionUrl;
      if (urls.environmentUrl) e.status.environmentUrl = urls.environmentUrl;
      if (e.status.state === "starting" && detectConnected(clean)) markReady("screen");
    };
    // stdin は子の生存中ずっと開けておく（閉じると確認待ちで固まる）。EPIPE は無視する
    child.stdin?.on("error", () => {});
    let consentSent = false;
    let consentTail = "";
    const answerConsent = (chunk: string): void => {
      if (!rc.autoConsent || consentSent || !child.stdin) return;
      consentTail = (consentTail + chunk).replace(ANSI, "").slice(-200);
      if (!consentTail.includes(CONSENT_PROMPT)) return;
      consentSent = true;
      log(`remote-control の有効化確認に y を送信: project=${name}`);
      child.stdin.write("y\n", () => {});
    };
    const attach = (s: Readable | null, parse: boolean): void => {
      if (!s) return;
      let buf = "";
      s.setEncoding("utf8");
      s.on("data", (chunk: string) => {
        if (!logStream.writableEnded) logStream.write(chunk);
        const tail = chunk.replace(ANSI, "").split("\n").map((l) => l.trim()).filter(Boolean).pop();
        if (tail) lastLine = tail.slice(0, 300);
        if (!parse) return;
        answerConsent(chunk);
        buf += chunk;
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) onLine(l);
      });
      // 改行で終わらない最後の行も拾う
      s.on("end", () => {
        if (parse && buf) onLine(buf);
        buf = "";
      });
    };
    /** wrapper の stdout（1 行 1 JSON）。output は core へ、text は窓に溜めて照合する。 */
    let wrapperExit: { code: number | null; signal: string | null } | null = null;
    const attachWrapperOut = (s: Readable | null): void => {
      if (!s || !wd) return;
      let buf = "";
      let win = "";
      let wconsent = false;
      // 認証文言・認証 URL の照合窓。一致したら捨てる（TUI の再描画で同じ文言が繰り返し流れても一度だけ反応する）
      let authTail = "";
      let urlTail = "";
      // 利用者の返事を待つ画面（作業フォルダの信頼・参照フォルダの確認）。起動してから接続するか指示が送られるまでの間だけ見る（会話の中の同じ文で反応しない）
      let setupTail = "";
      const watchSetupScreen = (text: string): void => {
        if (!promptPending() || connectedSeen) return;
        const hay = (setupTail + text).replace(/\s+/g, "");
        setupTail = hay.slice(-AUTH_TAIL);
        if (SETUP_SCREENS.some((s) => fuzzyIndexOf(hay, s.text, s.drops) >= 0)) {
          setupTail = "";
          if (!setupScreenSeen) log(`利用者の返事を待つ画面で止まっている（フォルダの確認）: project=${name}`);
          setupScreenSeen = true;
          opts.inputLock?.unlock(name, "trust");
        }
      };
      // 接続の表示（字抜けを許す照合。空白を除いた尾）
      let connectedTail = "";
      const sawConnected = (text: string): boolean => {
        const hay = (connectedTail + text).replace(/\s+/g, "");
        connectedTail = hay.slice(-AUTH_TAIL);
        return windowConnected(win) || fuzzyIndexOf(hay, CONNECTED_TEXT, CONNECTED_DROPS) >= 0;
      };
      const watchAuth = (text: string): void => {
        // 照合は「残していた尾 + 今回の text」全体に対して行う（text が窓より大きい時に先頭を落とさない）
        const ev = detectAuthEvent(authTail + text);
        authTail = (authTail + text).slice(-AUTH_TAIL);
        if (ev) {
          authTail = "";
          let changed: boolean;
          if (ev.kind === "login_required") changed = setAuth(e, { auth: "login_required" });
          else if (ev.kind === "save_failed") changed = setAuth(e, { auth: "keychain_locked", loginError: LOGIN_SAVE_FAILED_TEXT });
          else if (ev.kind === "invalid_code") changed = setAuth(e, { loginError: LOGIN_INVALID_CODE_TEXT });
          else changed = setAuth(e, { auth: "ok", loginUrl: null, loginError: null });
          if (changed) log(`remote-control 認証: project=${name} ${ev.kind}`);
        }
        const url = findLoginUrl(urlTail + text);
        urlTail = (urlTail + text).slice(-LOGIN_URL_TAIL);
        if (url) {
          urlTail = "";
          setAuth(e, { loginUrl: url });
        }
      };
      const onText = (text: string): void => {
        if (!logStream.writableEnded) logStream.write(text);
        const tail = text.split("\n").map((l) => l.trim()).filter(Boolean).pop();
        if (tail) lastLine = tail.slice(0, 300);
        watchAuth(text);
        watchSetupScreen(text);
        win = (win + text).slice(-TEXT_WINDOW);
        if (rc.autoConsent && !wconsent && win.includes(CONSENT_PROMPT)) {
          wconsent = true;
          log(`remote-control の有効化確認に y を送信: project=${name}`);
          child.stdin?.write(encodeInput(Buffer.from("y\r")), () => {});
        }
        const url = findSessionUrl(win);
        if (url) e.status.sessionUrl = url;
        if (e.status.state === "starting" && sawConnected(text)) markReady("screen");
      };
      const onMsg = (line: string): void => {
        const m = parseWrapperLine(line);
        if (!m) {
          if (line.trim()) log(`wrapper の不明な行を無視: project=${name} ${line.slice(0, 100)}`);
          return;
        }
        if (m.t === "output") wd.core.push(name, m.data);
        else if (m.t === "text") onText(m.data);
        else if (m.t === "exit") wrapperExit = { code: m.code, signal: m.signal };
      };
      s.setEncoding("utf8");
      s.on("data", (chunk: string) => {
        buf += chunk;
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) onMsg(l);
      });
      s.on("end", () => {
        if (buf) onMsg(buf);
        buf = "";
      });
    };
    if (wd) {
      child.stdin?.on("error", () => {});
      attachWrapperOut(child.stdout);
      attach(child.stderr, false);
      wd.core.attach(name, {
        input: (data) => void child.stdin?.write(encodeInput(data), () => {}),
        resize: (cols, rows) => void child.stdin?.write(encodeResize(cols, rows), () => {}),
      });
    } else {
      attach(child.stdout, true);
      attach(child.stderr, false);
    }

    // 状態の確定（exit / spawn 失敗）。古い世代は自分の後始末だけで、現在の entry は触らない
    let done = false;
    const finish = (): boolean => {
      if (done) return false;
      done = true;
      if (e.gen === gen) {
        e.promptWatch?.stop();
        e.promptWatch = null;
      }
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = null;
      if (e.gen === gen) {
        e.child = null;
        e.markReady = null;
        e.status.pid = null;
        if (wd) {
          wd.core.detach(name);
          wd.tokens.revoke(name);
        }
      }
      resolveExited();
      return true;
    };
    // ログ stream は stdout / stderr が閉じる close で閉じる（exit 直後の出力を落とさない）
    let logClosed = false;
    let closeTimer: NodeJS.Timeout | null = null;
    const closeLog = (): void => {
      if (logClosed) return;
      logClosed = true;
      if (closeTimer) clearTimeout(closeTimer);
      logStream.end();
      if (e.logStream === logStream) e.logStream = null;
    };

    child.on("error", (err) => {
      if (child.pid !== undefined) {
        // 起動済みの子の error（kill 失敗など）。子は生きているので追跡を続ける
        log(`remote-control エラー（継続）: project=${name} ${scrub(spawnFailure(err))}`);
        return;
      }
      if (!finish()) return;
      closeLog();
      if (e.gen !== gen) return;
      e.status.state = "error";
      e.status.lastError = scrub(`起動失敗: ${spawnFailure(err)}`);
      opts.inputLock?.unlock(name, "error");
      log(`remote-control エラー: project=${name} ${scrub(spawnFailure(err))}`);
      settlePrompt(e, "failed");
    });

    const handleExit = (rawCode: number | null, rawSignal: NodeJS.Signals | null): void => {
      // wrapper は子（claude）の終了コードを exit メッセージで伝える。あればそちらが実際の終了
      const code = wrapperExit ? wrapperExit.code : rawCode;
      const signal = wrapperExit ? (wrapperExit.signal as NodeJS.Signals | null) : rawSignal;
      if (e.gen !== gen) {
        log(`古い remote-control の終了を無視: project=${name} code=${code ?? "null"} signal=${signal ?? "null"}`);
        return;
      }
      e.status.lastExit = { code, signal: signal ?? null, at: new Date().toISOString() };
      if (!connectedSeen && !e.stopRequested && lastLine) e.status.lastError = scrub(`接続前に終了: ${lastLine}`);
      log(`remote-control 終了: project=${name} code=${code ?? "null"} signal=${signal ?? "null"}`);
      if (e.stopRequested) {
        e.status.state = "stopped";
        // 入力の停止は stop() が要求の時に解いている。ここ（exit の後始末は遅れる）で解くと、止めた直後に始めた次の起動の停止を誤って解く
        return;
      }
      checkPromptAtExit(e);
      // 確認の画面で利用者が終わらせた時は、--continue の失敗ではない（素の起動に切り替えると、元の会話に戻らない）
      if (fallback && useContinue && !connectedSeen && !setupScreenSeen && Date.now() - launchedAt < CONTINUE_FALLBACK_WINDOW_MS) {
        log(`--continue で復帰できず早期終了、素の起動へ fallback: project=${name}`);
        // 終了と見なさず、止めたまま 60 秒を数え直す
        opts.inputLock?.rearm(name);
        // 起動の指示は、まだ送られていなければ引き継ぐ（送られた後は引き継がない）
        launch(e, false, false, e.prompt?.text ?? "");
        return;
      }
      if (e.status.restarts < rc.maxRestarts) {
        // 指示がまだ送られていなければ、同じ指示・同じ会話の指定で起こし直す（止めたままなら 60 秒を数え直す）
        if (e.prompt) opts.inputLock?.rearm(name);
        else opts.inputLock?.unlock(name, "exited");
        e.status.restarts++;
        e.status.state = "starting";
        log(`remote-control 再起動予約: project=${name} ${e.status.restarts}/${rc.maxRestarts} delay=${rc.restartDelayMs}ms${e.prompt ? "（まだ送られていない起動の指示を付ける）" : ""}`);
        e.timer = setTimeout(() => {
          e.timer = null;
          const again = e.prompt;
          if (!again) {
            launch(e, rc.continueOnRestart);
            return;
          }
          opts.inputLock?.lock(name);
          opts.inputLock?.rearm(name);
          launch(e, again.useContinue, again.fallback, again.text);
        }, rc.restartDelayMs);
      } else {
        e.status.state = "error";
        opts.inputLock?.unlock(name, "error");
        e.status.lastError = e.status.lastError ? `再起動回数の上限（${e.status.lastError}）` : "再起動回数の上限";
        log(`remote-control 再起動上限: project=${name}`);
        settlePrompt(e, "failed");
      }
    };

    let exitHandled = false;
    let pendingExit: [number | null, NodeJS.Signals | null] | null = null;
    const runExit = (): void => {
      if (exitHandled || !pendingExit) return;
      exitHandled = true;
      handleExit(...pendingExit);
    };
    child.on("exit", (code, signal) => {
      if (!finish()) return;
      closeTimer = setTimeout(closeLog, CLOSE_WAIT_MS);
      closeTimer.unref();
      pendingExit = [code, signal];
      if (!wd) {
        runExit();
        return;
      }
      // wrapper は exit 直前の出力（接続判定・exit メッセージ）が stdout に残っているので、閉じるまで待ってから判定する
      const t = setTimeout(runExit, CLOSE_WAIT_MS);
      t.unref();
    });

    child.on("close", () => {
      closeLog();
      if (wd) runExit();
    });
  };

  const isActive = (e: Entry): boolean => e.status.state === "starting" || e.status.state === "connected";

  const start = async (name: string, startOpts: { resume?: boolean; prompt?: string } = {}): Promise<RcStatus> => {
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
    launch(e, startOpts.resume === true, startOpts.resume === true, startOpts.prompt ?? "");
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
    e.stopRequested = true;
    e.stopSeq++;
    e.promptWatch?.stop();
    e.promptWatch = null;
    opts.inputLock?.unlock(name, "stopped");
    if (e.timer) {
      clearTimeout(e.timer);
      e.timer = null;
    }
    const child = e.child;
    if (child && e.exited) {
      const exited = e.exited;
      if (e.wrapper) {
        // wrapper には stop メッセージで子を止めさせる（signal なら wrapper が SIGTERM → SIGKILL、close-pty なら pty を閉じて待つ）
        const how = wrapperStopHow(e.stop);
        log(`remote-control 停止要求: project=${name} stop メッセージ${how ? `（${how}）` : ""}`);
        child.stdin?.write(encodeStop(how), () => {});
      } else {
        log(`remote-control 停止要求: project=${name} SIGTERM`);
        killImpl(child, "SIGTERM");
      }
      // pty を閉じて止める時は、wrapper の側が「閉じて待つ → SIGTERM → SIGKILL」の順で進む。その分を待ってから最後の SIGKILL を送る
      const graceMs = e.wrapper && e.stop?.kind === "close-pty" ? rc.stopGraceMs + WRAPPER_CLOSE_FALLBACK_MS : rc.stopGraceMs;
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
    return snapshot(e);
  };

  const add = (project: ProjectConfig, addOpts: { wrapper?: boolean; instructions?: string; addDirs?: string[]; outputStyle?: string; memory?: MemorySetting; stop?: StopStrategy } = {}): void => {
    if (entries.has(project.name)) throw new Error(`project が既に存在: ${project.name}`);
    if (addOpts.wrapper && !opts.wrapper) throw new Error("wrapper の設定が無いので wrapper 起動の project は足せない");
    entries.set(project.name, newEntry(project, addOpts.wrapper === true, addOpts.instructions, addOpts.addDirs, addOpts.outputStyle, addOpts.memory ?? null, addOpts.stop));
    if (addOpts.wrapper) opts.wrapper?.core.register(project.name);
    dynamic.add(project.name);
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
    stop,
    status: (name) => snapshot(get(name)),
    list: () => [...entries.values()].map(snapshot),
    markReady: (name, via) => entries.get(name)?.markReady?.(via),
    noteScreenBlock: (name, kind) => {
      const e = entries.get(name);
      if (e && e.child) e.screenBlock = kind;
    },
    resetLogin: (name) => setAuth(get(name), { loginUrl: null, loginError: null }),
    shutdown: async () => {
      closing = true;
      await Promise.all([...entries.keys()].map((n) => stop(n)));
    },
    killAllSync: (signal) => {
      for (const e of entries.values()) {
        if (!e.child) continue;
        try {
          // wrapper 経由の子（claude）は wrapper に止めさせる。signal だけでは pty 側が残り得る
          if (e.wrapper) e.child.stdin?.write(encodeStop(wrapperStopHow(e.stop)));
          // pty を閉じて止める部品は signal を直接送ると裏の command が残るので送らない（wrapper が閉じた後に signal の順へ進む）
          if (!(e.wrapper && e.stop?.kind === "close-pty")) killImpl(e.child, signal);
        } catch {
          // 既に終了している等。最後の砦なので握りつぶす
        }
      }
    },
  };
}
