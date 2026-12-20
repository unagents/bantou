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
  /**
   * center 共通の model の設定（remoteControl.model）を渡すか。省略 = 渡す（claude）。false = 渡さない（その session の
   * エージェントごとの設定 agentConfig.model がある時だけ渡し、無ければ部品の既定に任せる）。
   */
  centerModel?: false;
  /** 会話の表示（会話の道）を持つか。false の部品は端末の道だけ。 */
  conversation: boolean;
  /** 一時チャットを使えるか。 */
  tempChat: boolean;
  /** model の名前の例（「、」区切り。画面が model の入力欄の助けに出す）。省略 = 例を持たない（画面は一般の文を出す）。 */
  modelExample?: string;
  /** 会話の起動で、MCP と system 指示を誰が組むか。self = 部品が自分の起動の引数で持つ。center = center が組んで渡す。 */
  launchContext: "self" | "center";
  /**
   * 前の会話の取り込み・切れた turn の閉じを誰が行うか。center-transcript = center が部品の記録（claude の jsonl）を読む。
   * self = 部品の supervisor が自分で行う（center は記録を読まない）。
   */
  history: "center-transcript" | "self";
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
  /** session のエージェントごとの設定（model 以外の鍵は部品が読む。本体は中身を解釈しない）。 */
  agentConfig?: Record<string, unknown>;
  systemInstructions?: string;
  addDirs?: string[];
  /** 参照フォルダの plugin の置き場を作り直さず、今在る物を使う（一時チャット）。 */
  refsAsIs?: boolean;
  /** 変換前の bantou の MCP 定義。 */
  mcp: Record<string, McpServerDef>;
  /** 許可の方式（部品が使う物だけ）。 */
  permissionMode?: string;
  /** 利用者の追加指示（system 指示とは別。部品が合わせて渡す）。 */
  userInstructions?: string;
  /** 出力 style の本文（outputStyle を使える部品だけ）。 */
  outputStyle?: string;
  /** 外部記憶の設定（部品が使う物だけ）。 */
  memory?: McpServerDef | null;
  /** 部品が渡された止め方を上書きしたい時の、呼び手の指定。 */
  stop?: StopStrategy;
  /** 設定 file の env（remoteControl.env と project.env を合わせた値）。center の env より優先し、部品の除外の対象にしない。 */
  configEnv?: Record<string, string>;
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
  /** status・log に出す形（secret と本文を伏せた argv）。pty wrapper 経由は command から始める（wrapper の引数が前に付く）。pty: false は args と同じ並び（command を含まない）。 */
  display: string[];
  /** 止め方。省略 = signal（claude の今の止め方）。 */
  stop?: StopStrategy;
  /** true = pty wrapper の通信（1 行 1 JSON）で動かす。false = 素の stdin / stdout（従来の remote-control の形）。省略 = true。 */
  pty?: boolean;
  /** 状態の表示に出す、付けた指示の印（`<id>@<version>`）。 */
  instructionLabels?: string[];
  /** 利用者の追加指示を付けたか（status 用）。 */
  hasInstructions?: boolean;
  /** 渡せない理由（本文は入れない）。あれば起動せず error にする。 */
  refuse?: string;
}

export interface UsageLimit {
  label: string;
  usedPercent: number | null;
  resetsAt: string | null;
}

/** 本体が使う turn の error の種類。 */
export type ErrorClass = "usage-limit" | "auth" | "other";

/** 部品が出す正規化 event。at は発火時刻（ms）。同じ session で at が戻る event は作業状態に反映しない。at-least-once で、冪等に扱う。 */
export type AgentEvent =
  /** 入力を受けられる（対話の画面が出た）。遠隔の URL の有無とは別。 */
  | { type: "ready"; at: number; /** 起動の種類（承認の知らせ直しは新規・続きの起動だけ見る）。 */ origin?: "startup" | "resume" | "other" }
  /** 遠隔の URL。在る時だけ出す。 */
  | { type: "remote-url"; at: number; url: string }
  | { type: "conversation"; at: number; conversationId: string }
  /** user = 利用者の発言で始まった turn（本文は要る機能（外部記憶）だけが読む。log・status・画面に出さない）。 */
  | { type: "turn-started"; at: number; user?: { text?: string; promptId?: string } }
  /**
   * 利用者の発言の本文が、turn-started より後に分かった（codex。記録の発言の行は turn の始まりの後に届く）。本文は外部記憶とリセッションの「利用者の発言か」の判定だけが読む。
   * 本文が turn-started と同時に分かる部品（claude）は、turn-started.user に入れ、これは出さない。同じ発言に両方は出さない。
   */
  | { type: "user-message"; at: number; text: string; promptId?: string }
  | {
      type: "turn-ended";
      at: number;
      outcome: "complete" | "aborted" | "error";
      lastMessage: string | null;
      promptId?: string;
      /** outcome が error の時だけ。元の名前（log 用。claude の hook の error、codex の codex_error_info の名前）。 */
      errorKind?: string;
      /** outcome が error の時、本体が使う種類（利用の上限・認証・その他）。部品が写す。無ければ本体は「その他」と見る（claude は今のまま errorKind だけ）。 */
      errorClass?: ErrorClass;
    }
  /** 待機中と分かった（turn の終わりではない。turn の終わりを待つ機能は動かさない）。 */
  | { type: "idle"; at: number }
  | { type: "awaiting-user"; at: number; kind: "permission" | "question" | "plan" | "unknown" }
  /** user = subagent の中で出た利用者の発言（turn の状態は変えない。本文は外部記憶だけが読む）。 */
  | { type: "awaiting-cleared"; at: number; user?: { text?: string; promptId?: string } }
  /**
   * 裏の作業の数。null = 分からない（0 ではない）。
   * agent 無し: 数の全置き換え（動いている subagent の id の補助記録も捨てる）。
   * agent 有り: started = id を補助記録に足す（数は null）。stopped = 数があれば全置き換え、null なら id を補助記録から外すだけ。
   */
  | { type: "background"; at: number; subagents: number | null; tasks: number | null; agent?: { id: string; phase: "started" | "stopped" } }
  | {
      type: "usage";
      at: number;
      usedTokens: number | null;
      windowTokens: number | null;
      percent: number | null;
      model?: string;
      limits?: UsageLimit[];
      /** 値の時刻を文字列で持つ部品が、そのまま渡す時だけ（無ければ at から作る）。 */
      updatedAt?: string;
      /** 値を捨てる（usedTokens は null）。 */
      clear?: true;
      /** 変化の通知の要否を部品が決める時だけ。無ければ本体が値（使用量・窓・％・モデル）の変化で決める。 */
      notify?: boolean;
      /** JAI だけ。その run を始めた時に session に設定されていたモデルの値（既定のままなら null。今の session のモデルと違えば捨てる）。 */
      runModel?: string | null;
      /** JAI だけ。その run を始めてから知らせを作るまでの経過 ms（時計の違う process の時刻は比べない。受け取った時刻から引いて run の始めを見る）。 */
      runAgeMs?: number;
    }
  | { type: "prompt-delivered"; at: number }
  | { type: "login-required"; at: number; reason: "not-logged-in" | "expired" | "keychain-locked"; /** 画面に出た失敗の文（keychain-locked の時。本体が loginError として持つ）。 */ message?: string }
  /** 認証の URL が画面に出た（部品が決めた形の完全な URL）。 */
  | { type: "login-url"; at: number; url: string }
  /** `/login` が code の入力を待っている（URL を拾えなくても code を送れる）。 */
  | { type: "login-code-prompt"; at: number }
  /** 認証のコードの失敗（message = 画面の文。本体が loginError として持つ）。 */
  | { type: "login-error"; at: number; message: string }
  /** 認証が通った。 */
  | { type: "login-ok"; at: number }
  /** 従来の remote-control の形が出す environment の URL。 */
  | { type: "environment-url"; at: number; url: string }
  /** 画面が返事を求めている物に、自動で返す入力（同意の y など）。本体がそのまま端末へ書く。会話の状態には影響しない。 */
  | { type: "send-input"; at: number; data: string }
  | { type: "screen-block"; at: number; kind: "trust" | "update" | "workdir" | "model-intro" | "consent" | "unknown"; id?: string }
  /** 止まっていた画面（screen-block）が閉じた。kind・id は閉じた screen-block と同じ。 */
  | { type: "screen-block-closed"; at: number; kind: "trust" | "update" | "workdir" | "model-intro" | "consent" | "unknown"; id?: string }
  /**
   * 作業状態が分からなくなった（読み手が端末と記録の食い違いを解けない）。待機中と言わない。reducer は状態を unknown にする。
   * 次の ready・turn-started・turn-ended・idle・awaiting-user で、また分かる。reason は log 用（本文を入れない）。
   */
  | { type: "unknown"; at: number; reason?: string }
  /** 状態を変えない通知が来た印。順序の印と「何か来た」だけを進める（claude の subagent 内の hook など）。 */
  | { type: "alive"; at: number };

/** 端末の出力と画面以外の信号の読み手の組。会話の id などを分け合うので、起動ごとに組で作る。 */
export interface AgentSignals {
  screen: ScreenReader;
  source: SignalSource;
  /**
   * 読み手の最新の状態に追いつく（記録を今すぐ読む）。送信・知らせの直前に呼び、その後で状態を読み直す。必要の無い部品（claude）は no-op。
   * 端末は文を送った後に状態を変えるのでなく、直前の変化（計画の後の選択など）が記録の読みより先に端末に出ている事がある。
   */
  refresh(): Promise<void>;
  /** 起動の指示が、会話の記録にもう書かれているか（同期。process が終わった時の最後の確かめ。持たない部品は省く）。 */
  promptDeliveredNow?(): boolean;
  /** 端末に作業中と出ているが、会話の記録にまだ turn が無い（turn は始まっている。会話の id が遅れているだけ。持たない部品は省く）。 */
  turnBegunOnScreen?(): boolean;
  /** 知らせが会話に届いた事を、記録の利用者の発言の行で確かめる（持たない部品は省く）。begin = 入れる前の同じ文の行の数、confirm = それより後に出たか。 */
  messages?: {
    begin(conversationId: string, text: string): Promise<number>;
    confirm(conversationId: string, text: string, since: number, timeoutMs: number, sentAt?: number): Promise<boolean>;
  };
}

/** 端末の出力を読む。状態を持つ（文言が chunk をまたぐ）。起動ごとに 1 つ。投げない（読めなければ event を出さない）。 */
export interface ScreenReader {
  /**
   * 何を読むか。text（既定）= wrapper が escape を除いた文。raw = 端末の byte そのまま（OSC を読む部品。wrapper の output を渡す）。
   * 本体は、どちらか片方だけを feed する（同じ出力を 2 回渡さない）。
   */
  input?: "text" | "raw";
  feed(chunk: { raw: Buffer; text: string }, now: number): AgentEvent[];
  /** 出力が終わった（改行で終わらない最後の行を読む部品だけ持つ）。 */
  end?(now: number): AgentEvent[];
  /** 利用者の入力が端末へ届けられた（center 自身の入力は渡らない）。計画の選択を閉じる Esc・Enter を見る部品だけ持つ。 */
  userInput?(data: Buffer, now: number): AgentEvent[];
  /** 時間で確定する読み手だけ持つ。remote-control が、出力の後に呼ぶ。 */
  poll?(now: number): AgentEvent[];
  reset(): void;
}

/** 画面以外の信号（記録 file の読み・hook の POST）。投げない。読めない間は「まだ」として再試行し、永続の失敗は log に 1 回だけ出して event を出さない（状態は不明）。 */
export interface SignalSource {
  /** 起動の直後に呼ぶ。以後 onEvent で event を出す。 */
  start(ctx: { session: string; cwd: string; home: AgentHome; launchedAt: number; conversationId?: string; /** 記録を読む間隔を長くしてよいか（利用者の返事を待つ画面で長く止まっている間）。 */ slow?: () => boolean; /** poll の頭で呼ぶ。true なら読みを止める（本体が「指示が渡ったか分からない」と決めた時）。 */ promptGiveUp?: () => boolean; /** 1 回の通知で出た event を、1 つのまとまりで渡す（間に状態を見せない）。 */ onEvents: (events: readonly AgentEvent[]) => void }): void;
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
  /** unknown: true = 入ったか分からない（時間切れ・signal での終了など）。入れ直さず、会話の記録で確かめる。省く = 入っていないと言える。 */
  | { queued: false; reason: string; unknown?: true }
  | {
      queued: true;
      delivered: Promise<boolean>;
      /** 届いたかを、記録でもう一度だけ確かめる（列にも端末にも入れ直さない。二重に渡さない）。 */
      recheck: () => Promise<boolean>;
      /** 端末ではなく queue に入れた（中断の後の 2 分の書きかけ）。利用者の次の発言か nudge で turn が始まるまで処理されない。 */
      viaQueue?: true;
    };

/** enqueueNotice を呼ぶ時の session の今の様子。center が渡す。 */
export interface NoticeSession {
  /** session の process が動いている（止まっている・眠っている = false。この時は入れず center が預かる）。 */
  running: boolean;
  /** その session の今の起動の読み手（createSignals の結果）。入れる前に refresh し、届いた事の確かめ（messages）に使う。 */
  signals?: AgentSignals;
  /** 読み手の最新の状態に追いつく。signals が無い時の代わり（test 用）。入れる直前に呼ぶ。 */
  refresh?(): Promise<void>;
  /** 本体の作業状態（refresh の後に読み直した物）。 */
  state(): SessionActivity;
  /** 最初の turn が始まった後か。 */
  firstTurnStarted: boolean;
  /** 対話の画面が出ている（準備完了）か。省くと見ない。最初の turn の前に端末へ送る時の確かめ。 */
  ready?(): boolean;
  /** 会話の id が分かるのを待つ（最初の turn の前に端末へ送った知らせの、届いた事の確かめ用）。上限までに分からなければ undefined。 */
  awaitConversationId?(timeoutMs: number): Promise<string | undefined>;
  /** 直近が Esc などの中断（記録の turn_aborted）で、その後の turn がまだ終わっていない。 */
  afterAbort: boolean;
  /** 最後の turn の開始より後に、利用者が端末に打った物（または貼ったまま残った文）が在る = 入力欄に書きかけが在るかもしれない。端末の自動応答は数えない。省くと無し。 */
  hasDraft?(): boolean;
  /** 端末に貼った文が入力欄に残った（Enter を送らなかった）。以後、次の turn の開始まで hasDraft は true。 */
  markDraft?(text?: string): void;
  /** 利用者が最後に入力してからの経過（ms。入力が無ければ Infinity）。 */
  draftIdleMs?(): number;
  /** 貼った分を消した（入力欄を空にした）ので、center が付けた書きかけの印を外す。 */
  clearDraft?(): void;
  /** 端末へ書く。 */
  write(plan: SendPlan): Promise<void>;
  /** 利用者の打鍵を溜め始める（core.holdUserInput）。省くと溜めない。 */
  holdInput?(maxMs: number): import("../core.js").InputHold | null;
}

export interface InteractiveAgentAdapter {
  readonly id: AgentId;
  readonly capabilities: AgentCapabilities;

  /** 部品の login の置き場の既定（env の指定があればそれを見る）。 */
  defaultHome(env: NodeJS.ProcessEnv): AgentHome;

  /** session の作成・起動のたびに呼ぶ。見つからなければ null（「その agent は未導入」。投げない）。 */
  resolveExecutable(config: { path?: string }): Promise<{ path: string; source: string } | null>;

  /** 起動・再起動・resume のたびに呼ぶ。投げない（渡せない物は plan.refuse に理由を入れる）。 */
  buildLaunch(input: LaunchInput, exe: { path: string }, baseEnv: NodeJS.ProcessEnv): Promise<LaunchPlan>;

  /**
   * 端末の読み手と画面以外の読み手を、組で作る（起動のたびに 1 組）。prompt = 起動の時に渡した指示（記録に同じ発言が出たら prompt-delivered を出す部品がある）。
   * 読み手の event は、本体が AgentEventHub に渡し、reducer が作業状態にする。
   */
  createSignals?(host: AgentHost, opts?: { prompt?: string; /** 起動する process の cwd と env（記録の場所の決定と、起こす直前の記録の大きさの控え）。 */ cwd?: string; env?: NodeJS.ProcessEnv; /** 有効化の確認に自動で同意するか（設定の autoConsent）。 */ autoConsent?: boolean }): AgentSignals;

  /**
   * 端末へ文を送る手順を返す。呼ぶ側が state（本体の作業状態）を渡す。
   * needs-input（許可待ち・質問・計画の後の選択など、入力待ちのどの種類でも）と unknown の時は send: false を返せる（送ると許可の返事になる部品がある）。送れなければ呼ぶ側は書かない。
   * 呼ぶ側は、先に AgentSignals.refresh() を待ち、その後の state を渡す。
   */
  sendText(text: string, state: SessionActivity): SendDecision;

  /**
   * 知らせを、端末へ書かずに会話へ入れる口（持たない部品は省く）。端末への送信（sendText）とは別。
   * 「列に入れた」と「届いた」を分けて返す。入れられなければ queued: false（reason に理由。center が預かって次の機会に呼び直す）。投げない。
   */
  enqueueNotice?(input: { /** 道の指定。省くと従来どおり自動（queue か terminal）。queue は会話の id が要り、terminal は待機中・書きかけ無しの時だけ書く。 */ route?: "queue" | "terminal"; /** turn を始めさせる 1 行（NUDGE_TEXT）。書きかけの在る入力欄へは送らず、queue にも入れない。 */ nudge?: boolean; /** nudge の送り直しで、前に貼った 1 行が入力欄に残っているかもしれない時: 貼らずに Enter だけを送る（2 回続けて貼らない）。 */ enterOnly?: boolean; conversationId?: string; text: string; home: AgentHome; session: NoticeSession }): Promise<NoticeResult>;

  /**
   * 従来の形（config の project を、対話の wrapper なしで直に起こす）の起動。持たない部品は省く。
   * 動きは変えずに部品の別の起動の形として持つ（claude の `claude remote-control`）。
   */
  buildProjectLaunch?(input: { name: string; cwd: string; permissionMode: string; spawn?: string; capacity?: number; resume: boolean; configEnv?: Record<string, string> }, exe: { path: string }, baseEnv: NodeJS.ProcessEnv): LaunchPlan;

  /** 前の center が残した同じ session の孤児 process を止める（持たない部品は省く）。start の前に呼ぶ。 */
  reapOrphans?(session: string, log: (msg: string) => void): Promise<unknown>;

  /** 起動の指示の長さの検査（OS の引数の上限など）。 */
  canPassPrompt(prompt: string, platform: NodeJS.Platform): boolean;

  /** 続きの起動の前に呼ぶ。false なら呼ぶ側が新規に切り替える（起動の失敗にしない）。 */
  canResume(input: { cwd: string; home: AgentHome; conversationId?: string }): Promise<boolean>;

  /**
   * 続きの起動（resume）が、会話を復帰できずに早く終わった時の判定（--continue の失敗）。呼ぶ側が起動から終了までの時間と、準備完了・確認の画面の有無を渡す。
   * true なら呼ぶ側は新しい会話で起こし直す。
   */
  resumeFailed(info: { elapsedMs: number; ready: boolean; screenBlocked: boolean }): boolean;
}
