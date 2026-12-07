import type { McpServerDef } from "../mcp-server-def.js";
import type { SessionActivity } from "../session-activity.js";

/** 部品の識別。保存と API ではこの文字列をそのまま使う。 */
export type AgentId = string; // "claude" | "codex" | …

/** できる事の一覧。本体と画面はこれを見て機能を出すか隠すかを決める。エージェント名では分岐しない。 */
export interface AgentCapabilities {
  label: string;
  /** 遠隔の URL を持つか（false の部品は remote-url を出さない）。 */
  remoteUrl: boolean;
  /** 裏の作業の数を出せるか（false = 常に null）。 */
  backgroundCount: boolean;
  /** 常設の指示を、いつ変えられるか。 */
  instructions: "every-launch" | "frozen-at-conversation-start";
  /** 出力の style（output style）を使えるか（false の部品の session では画面が項目を無効にする）。 */
  outputStyle: boolean;
  /** 会話の id を呼び手が決められるか（agent-assigned の時は conversation event で知らせる）。 */
  conversationId: "caller-assigned" | "agent-assigned";
  /**
   * messenger の message を受ける所。in-session = session の中の MCP が受けて会話に出す（claude）。
   * stand-in = 受け口が無いので、center の身代わりが起きている間も受け、enqueueNotice で会話に入れる（codex）。
   */
  messenger: "in-session" | "stand-in";
}

/** login の置き場。session ごとに center が決めて渡し、部品は中身を解釈しない（add-agent-logins が選ぶ。今は既定の 1 つだけ）。 */
export interface AgentHome {
  id: string;
  /** 部品の子 process の env に足す変数（claude: CLAUDE_CONFIG_DIR、codex: CODEX_HOME）。 */
  env: Record<string, string>;
  /** 設定 dir（記録を探す根）。 */
  dir: string;
}

/** 部品が使う center の道具。 */
export interface AgentHost {
  /** hook の POST 先。hook を使わない部品は呼ばない。無ければ null。 */
  hookUrl(session: string): string | null;
  log(msg: string): void;
}

export interface LaunchInput {
  session: string;
  cwd: string;
  /** resume の時、conversationId があれば特定の会話、無ければ「その dir の直近」。 */
  mode: { kind: "new" } | { kind: "resume"; conversationId?: string };
  /** 最初の turn の入力。無ければ入力なしで待機。 */
  startupPrompt?: string;
  model?: string;
  systemInstructions?: string;
  addDirs?: string[];
  /** 変換前の bantou の MCP 定義。 */
  mcp: Record<string, McpServerDef>;
  /** この起動の secret の env。argv・log に出さない。 */
  secretEnv: Record<string, string>;
  /** login の置き場（session ごと）。 */
  home: AgentHome;
  cols: number;
  rows: number;
  host: AgentHost;
}

/**
 * 部品の止め方。既定（省略）は今の claude と同じ（wrapper の stop メッセージ = SIGTERM → 猶予 → SIGKILL）。
 * close-pty = wrapper に pty を閉じさせて待つ（{"t":"stop","how":"close"}。子には HUP と EOF が届く）。猶予の間は signal を送らず、
 * 終わらなければ wrapper が signal の順へ進む。端末へは何も書かない（codex は許可待ちの画面で文と Enter を受けると、その操作を許可してしまう）。
 * （codex は process へ signal を送ると、裏の command が孤児で残る。pty を閉じると一緒に止まる。）
 */
export type StopStrategy = { kind: "signal" } | { kind: "close-pty" };

export interface LaunchPlan {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** 起動前に部品が作った物を戻す。session 削除時に呼ぶ。 */
  cleanup?: () => Promise<void>;
  /** status・log に出す形（secret と本文を伏せた argv）。 */
  display: string[];
  /** 止め方。省略 = signal（claude の今の止め方）。 */
  stop?: StopStrategy;
  /** 渡せない理由（本文は入れない）。あれば起動せず error にする。 */
  refuse?: string;
}

export interface UsageLimit {
  label: string;
  usedPercent: number | null;
  resetsAt: string | null;
}

/** 部品が出す正規化 event。at は発火時刻（ms）。同じ session で at が戻る event は作業状態に反映しない。at-least-once で、冪等に扱う。 */
export type AgentEvent =
  /** 入力を受けられる（対話の画面が出た）。遠隔の URL の有無とは別。 */
  | { type: "ready"; at: number; /** 起動の種類（承認の知らせ直しは新規・続きの起動だけ見る）。 */ origin?: "startup" | "resume" | "other" }
  /** 遠隔の URL。在る時だけ出す。 */
  | { type: "remote-url"; at: number; url: string }
  | { type: "conversation"; at: number; conversationId: string }
  /** user = 利用者の発言で始まった turn（本文は要る機能（外部記憶）だけが読む。log・status・画面に出さない）。 */
  | { type: "turn-started"; at: number; user?: { text?: string; promptId?: string } }
  | { type: "turn-ended"; at: number; outcome: "complete" | "aborted" | "error"; lastMessage: string | null; promptId?: string; /** outcome が error の時だけ。 */ errorKind?: string }
  /** 待機中と分かった（turn の終わりではない。turn の終わりを待つ機能は動かさない）。 */
  | { type: "idle"; at: number }
  | { type: "awaiting-user"; at: number; kind: "permission" | "question" | "plan" | "unknown" }
  | { type: "awaiting-cleared"; at: number }
  /**
   * 裏の作業の数。null = 分からない（0 ではない）。
   * agent 無し: 数の全置き換え（動いている subagent の id の補助記録も捨てる）。
   * agent 有り: started = id を補助記録に足す（数は null）。stopped = 数があれば全置き換え、null なら id を補助記録から外すだけ。
   */
  | { type: "background"; at: number; subagents: number | null; tasks: number | null; agent?: { id: string; phase: "started" | "stopped" } }
  | { type: "usage"; at: number; usedTokens: number | null; windowTokens: number | null; percent: number | null; model?: string; limits?: UsageLimit[] }
  | { type: "prompt-delivered"; at: number }
  | { type: "login-required"; at: number; reason: "not-logged-in" | "expired" | "keychain-locked" }
  | { type: "screen-block"; at: number; kind: "trust" | "update" | "workdir" | "model-intro" | "consent" | "unknown"; id?: string }
  /** 状態を変えない通知が来た印。順序の印と「何か来た」だけを進める（claude の subagent 内の hook など）。 */
  | { type: "alive"; at: number };

/** 端末の出力を読む。状態を持つ（文言が chunk をまたぐ）。起動ごとに 1 つ。投げない（読めなければ event を出さない）。 */
export interface ScreenReader {
  feed(chunk: { raw: Buffer; text: string }, now: number): AgentEvent[];
  reset(): void;
}

/** 画面以外の信号（記録 file の読み・hook の POST）。投げない。読めない間は「まだ」として再試行し、永続の失敗は log に 1 回だけ出して event を出さない（状態は不明）。 */
export interface SignalSource {
  /** 起動の直後に呼ぶ。以後 onEvent で event を出す。 */
  start(ctx: { session: string; cwd: string; home: AgentHome; launchedAt: number; conversationId?: string; onEvent: (e: AgentEvent) => void }): void;
  /** hook を使う部品の受け口。使わない部品は no-op。壊れた本文は捨てる。 */
  ingest(kind: "hook" | "status-line", body: unknown): void;
  /** 冪等。 */
  stop(): void;
}

export interface SendPlan {
  steps: { bytes: Buffer; delayAfterMs: number }[];
}

/** 送らない理由。awaiting-user = 許可待ち（文と Enter が許可の返事になりうる）、state-unknown = 状態が分からない。 */
export type SendRefusal = "awaiting-user" | "state-unknown" | "working";
export type SendDecision = { send: true; plan: SendPlan } | { send: false; reason: SendRefusal };

/** 知らせを会話に入れた結果。queued = 部品の列に入った。delivered = 会話に届いたかどうか（届いたら true、待ち上限までに確認できなければ false）。投げない。 */
export type NoticeResult =
  | { queued: false; reason: string }
  | {
      queued: true;
      delivered: Promise<boolean>;
      /** 届いたかを、記録でもう一度だけ確かめる（列にも端末にも入れ直さない。二重に渡さない）。 */
      recheck: () => Promise<boolean>;
    };

/** enqueueNotice を呼ぶ時の session の今の様子。center が渡す。 */
export interface NoticeSession {
  /** session の process が動いている（止まっている・眠っている = false。この時は入れず center が預かる）。 */
  running: boolean;
  /** 本体の作業状態（呼ぶ直前に読み直した物）。 */
  state(): SessionActivity;
  /** 最初の turn が始まった後か。 */
  firstTurnStarted: boolean;
  /** 直近が Esc などの中断（記録の turn_aborted）で、その後の turn がまだ終わっていない。 */
  afterAbort: boolean;
  /** 端末へ書く。 */
  write(plan: SendPlan): Promise<void>;
}

export interface InteractiveAgentAdapter {
  readonly id: AgentId;
  readonly capabilities: AgentCapabilities;

  /** session の作成・起動のたびに呼ぶ。見つからなければ null（「その agent は未導入」。投げない）。 */
  resolveExecutable(config: { path?: string }): Promise<{ path: string; source: string } | null>;

  /** 起動・再起動・resume のたびに呼ぶ。投げない（渡せない物は plan.refuse に理由を入れる）。 */
  buildLaunch(input: LaunchInput, exe: { path: string }, baseEnv: NodeJS.ProcessEnv): Promise<LaunchPlan>;

  /** 起動のたびに 1 つ作る。 */
  createScreenReader(): ScreenReader;
  /** 起動のたびに 1 つ作る。 */
  createSignalSource(host: AgentHost): SignalSource;

  /**
   * 端末へ文を送る手順を返す。呼ぶ側が state（本体の作業状態）を渡す。
   * needs-input（許可待ち）と unknown の時は send: false を返せる（送ると許可の返事になる部品がある）。送れなければ呼ぶ側は書かない。
   */
  sendText(text: string, state: SessionActivity): SendDecision;

  /**
   * 知らせを、端末へ書かずに会話へ入れる口（持たない部品は省く）。端末への送信（sendText）とは別。
   * 「列に入れた」と「届いた」を分けて返す。入れられなければ queued: false（reason に理由。center が預かって次の機会に呼び直す）。投げない。
   */
  enqueueNotice?(input: { conversationId?: string; text: string; home: AgentHome; session: NoticeSession }): Promise<NoticeResult>;

  /** 起動の指示の長さの検査（OS の引数の上限など）。 */
  canPassPrompt(prompt: string, platform: NodeJS.Platform): boolean;

  /** 続きの起動の前に呼ぶ。false なら呼ぶ側が新規に切り替える（起動の失敗にしない）。 */
  canResume(input: { cwd: string; home: AgentHome; conversationId?: string }): Promise<boolean>;
}
