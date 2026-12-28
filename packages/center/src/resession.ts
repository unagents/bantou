/**
 * リセッション（session の自律的な後始末と再起動）。設計は docs/design/resession.md。
 *
 * 流れ: session が tool `session_resession` で引継ぎを渡す（request: 安全確認 → 保存 → 印を付けて即返す）→ 次の `Stop` hook の応答を返した後に
 * 区切りの行を出力キューへ積み、引継ぎの本文を取り出し、入力を止めて `--continue` 無しで起動し直す（restartFresh）。引継ぎは claude の引数（起動の指示）で渡す。
 * SessionStart の hook は待たない。本文は center が保存先（外部記憶または file）から取り出す（10.3。保存した時の本文は持ち越さない）。
 * 取り出せなかった時（引数で渡せない長さの時も）は、その事・理由・置き場を指示に書く（10.4）。新しい session が自分で引きに行く形は採らない。
 * 渡し終えた（記録に deliveredAt）のは、指示が transcript に書かれて入力の停止が解けた時（released）。印は center の process の中だけに持つ（U8 の B）。
 *
 * スリープ（docs/design/sleep-resession.md）は同じ部品を使う「起動しないリセッション」: requestSleep が引継ぎを頼む 1 行を入力に貼り（kind = sleep）、
 * agent が session_resession で引継ぎを渡すと保存し、次の `Stop` で再起動でなく停止（sleepNow）する。起こす時は prepareWake で引継ぎを取り出して起動の指示にし、
 * 入力を止めて新しい会話で起動する（引数で渡す）。起こした時に別の状況確認の入力は送らない。
 */
import type { AgentEvent } from "./agents/types.js";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sessionCwd } from "./project-repo/cwd.js";
import { migrationAskText, migrationNoteText } from "./project-repo/migrate.js";
import { digest8 as digest8With, makeEventId as makeEventIdWith, MEMORY_BODY_MAX, redactReason } from "./memory.js";
import type { SessionInfo, SleepHandoffRef } from "./sessions.js";
import { DEFAULT_WORDING, type AgentWording } from "./agents/wording.js";
import { wordingFor } from "./agents/registry.js";
import type { Logger } from "./log.js";
import { buildFallbackHandoff, FALLBACK_WAKE_NOTE } from "./handoff-fallback.js";
import type { ConversationEvent } from "./conversation/types.js";
import { canPassPromptAsArg } from "./startup-prompt.js";
import { STARTUP_STALL_REASON, type StartupRun } from "./startup-input.js";
import { INPUT_LOCKED_SLEEP_REASON as INPUT_LOCKED_REASON, restartBlockReason } from "./restart-safety.js";

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

/** 区切りの行（出力キューに 1 chunk 積む。これより上は以前のやり取りの表示だけ）。 */
export const RESESSION_DIVIDER = "\r\n\u001b[2m──────── リセッション: ここから新しい session。上は以前のやり取り（表示のみ） ────────\u001b[0m\r\n";

/** スリープの依頼（asking）を貼ってから、引継ぎが渡る（または turn が終わる）のを待つ上限。依頼の turn が始まった後（prompted）も同じ（上限・認証切れで turn が終わらないまま止まる事がある）。 */
export const ASKING_STALE_MS = 5 * 60_000;

/** スリープから起こした時の区切りの行（RESESSION_DIVIDER と同じ形。起こす起動の前に出力キューへ積む）。 */
export const WAKE_DIVIDER = "\r\n\u001b[2m──────── スリープから起こした: ここから新しい session。上は以前のやり取り（表示のみ） ────────\u001b[0m\r\n";

/** requestSleep が session の入力に貼る 1 行（引継ぎを書いて既存の session_resession で渡し、turn を終える）。 */
export const sleepAskText = (w: AgentWording = DEFAULT_WORDING): string =>
  `[bantou] スリープの依頼。引継ぎ（仕掛かり・止まっている事・次の一手 / 決定と番号つきの未決 / 今の窓口）を書き、道具 session_resession（${w.tool("bantou", "session_resession")}）で渡す。渡したら「眠る」と短く言って turn を終える。center がこの session を止める（新しい会話はすぐには起動しない。起こした時に引継ぎが最初の入力で渡る）。新しい作業を始めない。`;
export const SLEEP_ASK_TEXT = sleepAskText();
/** 依頼の文を見分ける印（agent ごとの言い換えは道具の名前だけ）。 */
const SLEEP_ASK_MARK = "[bantou] スリープの依頼";

export interface HandoffRecord {
  id: string;
  session: string;
  at: string;
  /** memory に受理された（本文は memory にある。file は書かない）か、memory に無い・届かず file に保存した（本文はこの file にある）か。 */
  stored: "memory" | "file";
  /** stored が file の時だけ（file の記録は stored = "file" の時だけ書く。10.2）。 */
  body?: string;
  /** 新しい session へ渡した時刻。 */
  deliveredAt?: string;
}

export interface ResessionResult {
  accepted: true;
  handoff_id: string;
  stored: "memory" | "file";
  restart: string;
}

/** requestSleep が依頼を断った時の理由の頭。統括の道具（coordinator_session_sleep）は、この頭の付いた理由を（文の中身を見ずに）そのまま呼び手へ返す。 */
export const SLEEP_REFUSED_PREFIX = "スリープを断った: ";

/** 起動の指示を渡している間（入力の停止中）にスリープ・リセッションの依頼が来た時の断る理由。依頼の文が起動中の claude に貼られるのを避ける。 */
export { INPUT_LOCKED_SLEEP_REASON } from "./restart-safety.js";

/** asking = スリープの引継ぎを頼んだ（session_resession を待つ）。restarting = 再起動の途中（取り出し・停止・起動）。 */
type Phase = "asking" | "waiting-stop" | "restarting";
/** restart = リセッション / sleep = スリープ（止めるだけ）。起こす時（wake）は印を持たない（prepareWake が起動の指示を作る）。 */
type Kind = "restart" | "sleep";
type Kind2 = Kind | "wake";
/** 取り出しの結果。取り出しは投げず、失敗はこの形で `deliver` へ渡す。 */
type Fetched = { ok: true; body: string } | { ok: false; reason: string };
interface Mark {
  kind: Kind;
  /** asking の間は未定（""。引継ぎを受けてから入る）。 */
  id: string;
  stored: "memory" | "file";
  phase: Phase;
  since: number;
  /** asking の間、依頼の 1 行が入って turn が始まった（UserPromptSubmit を見た）。 */
  prompted?: boolean;
  /** asking の期限の timer（印が外れた時・session の削除時に止める）。 */
  timer?: ReturnType<typeof setTimeout>;
  /** 依頼の文を知らせの道（notify）で入れた。 */
  viaNotice?: boolean;
  /** 知らせの道が依頼の文を渡さずに外した（onDropped）。もう会話に入らない。 */
  notDelivered?: boolean;
  /** 引継ぎは center が履歴から作った代替（移行で、session_resession が付かない種類を起動し直す時）。 */
  fallback?: true;
}

/** 印が外れた後も、依頼の文を codex へ渡してしまった時の記録（その turn の session_resession を、依頼の種類で受ける）。 */
interface Late {
  since: number;
  /** 渡した依頼の turn が始まった（依頼の文の user-message を見た）。 */
  prompted: boolean;
}

/** requestSleep の返り値。pending = 引継ぎを頼んだ（眠るのは turn の後。眠った事は events の sleep と session_list の sleeping）。すでに眠っていれば pending = false・sleeping = true。 */
export interface SleepRequestResult {
  name: string;
  state: string;
  accepted: true;
  sleeping: boolean;
  pending: boolean;
}

export interface Resessioner {
  /**
   * session を眠らせる依頼（session_sleep の入口）。眠っている・未定義・config 由来の session は sleepNow（引継ぎ無し）へ任せる（今までの扱い）。
   * 動いている session は安全確認を通し、引継ぎを頼む 1 行を入力に貼る。作業中（turn・subagent・background が動いている）を含め、通らなければ Stop を待たず理由つきで投げる（眠らせない。待ちの上限は置かない）。
   */
  requestSleep(session: string, opts?: { acknowledgeUnknownBackground?: boolean }): Promise<SleepRequestResult>;
  /**
   * 眠っている session を新しい会話で起こす起動の前に呼ぶ: 区切りの行を積み、引継ぎを取り出して起動の指示にする（投げない。取り出せなければその旨の文）。
   * 渡し終えた（released）時に記録へ deliveredAt を書き、スリープの引継ぎの参照を外す。
   */
  prepareWake(session: string, handoff: SleepHandoffRef): Promise<StartupRun>;
  /** session が自分のリセッションを申告する（tool session_resession）。安全確認を通らなければ投げる。 */
  request(session: string, handoff: string): Promise<ResessionResult>;
  /** event を見る（turn の終わりで再起動）。同期で戻り、投げない。待機中と分かっただけの event（idle）では動かさない。 */
  onEvents(session: string, events: readonly AgentEvent[]): void;
  /** リセッション待ちか（休止の判定などが見る）。 */
  pending(session: string): boolean;
  /** session が削除された時に呼ぶ: その session の印（sleep の印・取り消し記録）と期限の timer を消す。以後その session へ sleepFailed を出さない。 */
  forget(session: string): void;
  /** 保存した引継ぎの記録（file に保存した時だけ。memory に保存した時は無い）。無ければ undefined。 */
  record(session: string): HandoffRecord | undefined;
  /**
   * 動いている session の agent を入れ替えて（止めて起こし直して）よいか。断る理由（無ければ null）。投げない。
   * requestSleep と同じ判定（印 = スリープ・リセッションの途中、安全確認、確認の画面、作業中）。印も記録も変えない。
   */
  switchRefusal(session: string): string | null;
  /**
   * agent が書けない時の代替の引継ぎを center が作って保存する（眠らせない）。置き場・形は通常の引継ぎと同じ。参照は fallback = true。
   * wake の引継ぎ無し・止まっている session の種類替えが使う。保存できなければ投げる。
   */
  makeFallbackHandoff(session: string, reason: string): Promise<SleepHandoffRef>;
  /**
   * 新しい配置への移行（#228）の依頼を、動いている session に入れる（投げない）。入れたら asked = true。
   * requestSleep と同じ判定（印 = スリープ・リセッションの途中、安全確認、確認の画面、作業中）に通る時だけ入れる。通らなければ理由を返す（呼び手が後でもう一度試す）。
   * session は引継ぎを書いて session_resession で渡す（以後は通常のリセッション。起点は sessions.restartFresh が替える）。
   * session_resession が付かない種類は、依頼せず center が代替の引継ぎを作って起動し直す。onDropped = 知らせの道が依頼を渡さずに外した。
   */
  requestMigration(session: string, o?: { onDropped?: () => void }): Promise<{ asked: boolean; reason?: string }>;
}

export interface ResessionDeps {
  /** session の今の状態（無ければ undefined）。 */
  info: (session: string) => SessionInfo | undefined;
  /** 起動の途中で止まった印の原因に合う断る理由（無ければ確認の画面の時の文）。 */
  stallReason?: (session: string) => string;
  /** startup = 起動の指示（引継ぎ）。sessions.restartFresh が入力を止めて prompt で起動する。 */
  restartFresh: (session: string, startup?: StartupRun) => Promise<unknown>;
  /** 会話を止めて眠らせる（`sessions.sleep`）。ref 無しは引継ぎの無い眠り（眠っている・config 由来の session の扱いもここで決まる）。新しい会話は起動しない。 */
  sleepNow: (session: string, ref?: SleepHandoffRef) => Promise<unknown>;
  /** 引継ぎを渡し終えた（released）・渡せたか分からない（60 秒で解けた等）時（スリープから起こした時だけ）。記録の sleepHandoff を外す先（`sessions.clearSleepHandoff`）。 */
  afterWakeDelivered?: (session: string, id: string) => Promise<unknown> | unknown;
  /** 引継ぎを memory に書き受理を待つ。memory の設定が無ければ "none"、届かなければ投げる。 */
  saveToMemory: (session: string, h: { id: string; body: string }) => Promise<"memory" | "none">;
  /**
   * 引継ぎの本文を memory から id で読む（`CenterMemoryEvents.readHandoff`）。設定が無ければ "none"、memory が無いと答えたら "missing"、
   * 届かない・拒否・待ちが過ぎたら投げる。待ちの上限はこの口の側が持つ（U13 の A。`deliver` に別の上限は持たない）。
   */
  readFromMemory: (session: string, id: string) => Promise<"none" | "missing" | { body: string }>;
  /** 取り出せなかった理由の文から除く値（外部記憶の url・token・header の値）。無ければ空。 */
  secretsOf?: (session: string) => string[];
  core: { push: (name: string, data: Buffer) => unknown; drop?: (name: string, id: number) => void; input: (name: string, data: Buffer) => boolean };
  /** 部品が messenger を身代わりで受ける session に、center の知らせを会話へ入れる（stand-in-bridge.notify）。入れたら true。端末へは書かない。 */
  notify?: (session: string, text: string, o?: { ttlMs?: number; onDropped?: (reason: string) => void }) => boolean;
  /** 渡せずに預かっている依頼の文を、渡さずに捨てる（stand-in-bridge.dropTransient）。捨てた（まだ held だった）なら true。false = すでに渡した。省略時は渡した物と見ない。 */
  dropNotice?: (session: string) => boolean;
  /** 引継ぎを受け取って止めに掛かった間（true）。取り消し・終わりで false。この間は知らせを渡さない（stand-in の session だけ意味がある）。 */
  onStopping?: (session: string, stopping: boolean) => void;
  /** 起動の指示がまだ渡っていないか（`startupInput.pending`）。入力の停止が解けていても、確認の画面で止まっている事が在る。省略時は見ない。 */
  startupPending?: (session: string) => boolean;
  /** その session の一時チャットが開いている・開く途中か。移行の依頼（center が始める起動し直し）は、利用者が一時チャットを使っている間は入れない（起動し直しで一時チャットが閉じるため）。省略時は見ない。 */
  tempOpen?: (session: string) => boolean;
  /** session の記録を読み終えるまで待つ（SessionManager.whenLoaded。読み終える前の「一覧に無い」で断らない）。 */
  ready?: () => Promise<void>;
  /** session の添付・発言の記録の置き場（<workspace>/<session>。無ければ undefined）。移行（#228）の後始末の指示で、center の持ち物を挙げるのに使う。 */
  sessionDir?: (session: string) => string | undefined;
  /** 引継ぎの記録を置く dir（center の状態 dir の下）。 */
  dir: string;
  log: Logger;
  now?: () => number;
  /** スリープの依頼の本文を送ってから Enter を送るまでの間（ms）。既定 400。 */
  submitDelayMs?: number;
  /** 起動の指示の後ろに足す文（承認の台帳の知らせ直し。approval-notify.ts）。無ければ足さない。別の入力は送らない。 */
  firstInputSuffix?: (session: string) => { text: string; sent: () => void } | undefined;
  /** 会話の表示（stream）の session か（B12）。true なら起動の指示は最初の発言で渡すので、引数の上限で引継ぎを切らない。省略時は今の TUI と同じ（切る）。 */
  conversation?: (session: string) => boolean;
  /**
   * B13: 会話の session に center の発言（from は center）を入れる（supervisor の send）。入れたら true。
   * 会話の session のスリープの依頼は pty への貼り付け（core.input）でなく、ここを通す。
   */
  conversationSend?: (session: string, text: string) => Promise<boolean>;
  /** B13: 会話の session に依頼を入れられない理由（supervisor の状態: 起動中・関門の待ち・失敗・lock）。入れられるなら null。画面の読み取り（startupStalled）の代わり。 */
  conversationBlock?: (session: string) => string | null;
  /** 代替の引継ぎの材料（会話の履歴。hub の直近の頁）。無い・取れない時は履歴なしで作る。投げない物として呼ぶ（呼ぶ側で握る）。 */
  fallbackEvents?: (session: string) => readonly ConversationEvent[] | undefined;
  /** 再起動を始めるまでの間。既定は setImmediate（Stop の応答を返した後）。 */
  defer?: (fn: () => void) => void;
  /** スリープに至らなかった事を利用者の画面へ知らせる（events の sleepFailed。session 単位・短い日本語の理由）。投げない物として呼ぶ（呼ぶ側で握る）。 */
  notifySleepFailed?: (session: string, reason: string) => void;
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 起動の指示の本文。取り出せた時だけ引継ぎの本文（改行を含む）が入る。取り出せなかった時は 1 行（10.4）。 */
export function firstInputText(r: { id: string; stored: "memory" | "file"; session: string; file: string; result: Fetched; kind?: Kind2; fallback?: boolean }): string {
  // 先頭の語だけ kind で変える（リセッションの再起動 / スリープから起こした）。状況の確認の別の入力は付けない（引継ぎを読む事がその確認）
  const lead = r.kind === "wake" ? "スリープから起こした" : "リセッションで再起動した";
  if (r.result.ok) {
    const head = `[bantou] ${lead}（新しい会話。以前のやり取りは画面の上に表示だけ残っている）。`;
    const note = r.fallback ? `${FALLBACK_WAKE_NOTE}\n` : "";
    return `${head}${note}引継ぎ（id=${r.id}）の本文を渡す。common の [記録] の順に読んでから続きを進める。\n--- 引継ぎ ---\n${r.result.body}\n--- ここまで ---`;
  }
  const memoryPlace = `外部記憶（agent=${r.session}、eventId=${r.id}）`;
  const filePlace = `file ${r.file}`;
  const place = r.stored === "memory" ? `${memoryPlace}／${filePlace} には保存していない` : `${filePlace}／${memoryPlace} には保存していない`;
  return `[bantou] ${lead}（新しい会話）。引継ぎ（id=${r.id}）を取り出せなかった: ${r.result.reason}。置き場: ${place}。本文は渡していない。`;
}

export function createResessioner(deps: ResessionDeps): Resessioner {
  const { log } = deps;
  const now = deps.now ?? Date.now;
  const submitDelayMs = deps.submitDelayMs ?? 400;
  const defer = deps.defer ?? ((fn) => void setImmediate(fn));
  const marks = new Map<string, Mark>();
  /** 直近の turn が error で終わった session（上限到達・認証切れで止まったとみなす）。理由の文つき。次の turn の始まり・正常な終わり・眠り・削除で消す。 */
  const errored = new Map<string, string>();
  const records = new Map<string, HandoffRecord>();
  /** 期限切れで asking を外した session（その後の最初の session_resession は、取り消し済みとして断る）。次の requestSleep・UserPromptSubmit・session の削除で消す。 */
  const cancelled = new Set<string>();
  /** 依頼の文を渡した後に印が外れた session（依頼の turn が終わるまで、session_resession を眠る依頼として受ける）。 */
  const late = new Map<string, Late>();
  const lateOf = (session: string): Late | undefined => {
    const l = late.get(session);
    if (l && !l.prompted && now() - l.since > 2 * ASKING_STALE_MS) {
      late.delete(session);
      return undefined;
    }
    return l;
  };
  /** 依頼の印を外した後始末: 預かっている依頼の文は渡さずに捨てる。もう渡していたなら、その turn の申告を受ける為に記録する。渡していた（または渡した可能性がある）なら true。 */
  const settleAsk = (session: string, m: Mark | undefined): boolean => {
    if (!m || m.kind !== "sleep" || m.phase !== "asking" || !m.viaNotice || m.notDelivered || !deps.dropNotice) return false;
    let removed = false;
    try {
      removed = deps.dropNotice(session);
    } catch (e) {
      log(`預かった依頼の文を捨てられない: session=${session} ${e instanceof Error ? e.message : String(e)}`);
    }
    if (removed) return false;
    late.set(session, { since: now(), prompted: false });
    return true;
  };
  /** 引継ぎの受理・削除・改名: 依頼は済んだ。まだ渡していない依頼の文を捨てる（late は付けない。渡した物の turn の扱いは今のまま）。 */
  const dropAskText = (session: string): void => {
    try {
      deps.dropNotice?.(session);
    } catch (e) {
      log(`預かった依頼の文を捨てられない: session=${session} ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const dirReady: { p?: Promise<void> } = {};
  /** 会話の表示（stream）の session か（B12・B13）。区切りは sessions の起動（Proxy の start）が hub の divider で入れるので、ここでは core.push しない。 */
  const isConv = (session: string): boolean => deps.conversation?.(session) === true;

  /** 印を外す（期限の timer も止める）。 */
  const dropMark = (session: string): void => {
    const m = marks.get(session);
    if (m?.timer !== undefined) clearTimeout(m.timer);
    marks.delete(session);
    if (m?.phase === "waiting-stop" || m?.phase === "restarting") stopping(session, false);
  };
  const stopping = (session: string, v: boolean): void => {
    try {
      deps.onStopping?.(session, v);
    } catch (e) {
      log(`停止の依頼の印を渡せない: session=${session} ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const fileOf = (session: string): string => join(deps.dir, `${session}.json`);
  const writeRecord = async (r: HandoffRecord): Promise<void> => {
    dirReady.p ??= mkdir(deps.dir, { recursive: true, mode: 0o700 }).then(() => undefined);
    await dirReady.p;
    const tmp = `${fileOf(r.session)}.tmp`;
    await writeFile(tmp, JSON.stringify(r, null, 2), { mode: 0o600 });
    await rename(tmp, fileOf(r.session));
  };

  /** 保存先（stored）の側 1 つから本文を取り出す（10.3）。投げない。process 内に持った本文には頼らない。 */
  const fetchHandoff = async (session: string, mark: { id: string; stored: "memory" | "file" }): Promise<Fetched> => {
    try {
      if (mark.stored === "memory") {
        const r = await deps.readFromMemory(session, mark.id);
        if (r === "none") return { ok: false, reason: "外部記憶の設定が無い（または読む口が無い）" };
        if (r === "missing") return { ok: false, reason: "外部記憶に該当の引継ぎが無い" };
        if (typeof r.body !== "string" || r.body.trim() === "") return { ok: false, reason: "外部記憶の本文が空" };
        return { ok: true, body: r.body };
      }
      let rec: unknown;
      try {
        rec = JSON.parse(await readFile(fileOf(session), "utf8"));
      } catch (e) {
        return { ok: false, reason: `file を読めない（${(e as Error).message}）` };
      }
      const o = typeof rec === "object" && rec !== null ? (rec as Record<string, unknown>) : {};
      // 古い引継ぎを渡さない: file の id が印と同じ時だけ使う
      if (o.id !== mark.id) return { ok: false, reason: `file の id が違う（file=${str(o.id) ?? "なし"}）` };
      if (typeof o.body !== "string" || o.body.trim() === "") return { ok: false, reason: "file に本文が無い" };
      return { ok: true, body: o.body };
    } catch (e) {
      return { ok: false, reason: redactReason(e, deps.secretsOf?.(session) ?? []).replace(/https?:\/\/\S+/gi, "<url>") };
    }
  };

  /** 引継ぎの本文を保存する（memory → 届かなければ file。file にも書けなければ投げる）。request と代替が共有する。 */
  const storeHandoff = async (session: string, body: string): Promise<{ id: string; stored: "memory" | "file"; at: number }> => {
    const at = now();
    const id = makeEventIdWith(sha256, "c1", session, "handoff", at, digest8With(sha256, body));
    let stored: "memory" | "file";
    try {
      stored = (await deps.saveToMemory(session, { id, body })) === "memory" ? "memory" : "file";
    } catch (e) {
      log(`引継ぎを memory に書けない。file に残す: session=${session} id=${id} ${e instanceof Error ? e.message : String(e)}`);
      stored = "file";
    }
    // file は memory に保存できなかった時だけ書く（10.2。U11 の A）。file にも書けなければ、引継ぎを失うので断る
    if (stored === "file") {
      const rec: HandoffRecord = { id, session, at: new Date(at).toISOString(), stored, body };
      try {
        await writeRecord(rec);
      } catch (e) {
        throw new Error(`引継ぎを保存できない（memory に届かず、file にも書けない）: ${(e as Error).message}`);
      }
      records.set(session, rec);
    }
    return { id, stored, at };
  };

  /** 代替の引継ぎを作って保存する（眠らせない）。 */
  const makeFallback = async (session: string, reason: string): Promise<SleepHandoffRef> => {
    const s = deps.info(session);
    if (!s) throw new Error(`未定義の session: ${session}`);
    let events: readonly ConversationEvent[] | undefined;
    try {
      events = deps.fallbackEvents?.(session);
    } catch (e) {
      log(`代替の引継ぎの履歴を取れない（履歴なしで作る）: session=${session} ${e instanceof Error ? e.message : String(e)}`);
    }
    const body = buildFallbackHandoff({
      session,
      path: s.path ? sessionCwd(s) : "",
      agent: s.agent ?? "claude",
      ...(s.agentName ? { agentName: s.agentName } : {}),
      state: s.state,
      activity: s.activity,
      reason,
      ...(events ? { events } : {}),
      now: now(),
    });
    const r = await storeHandoff(session, body);
    log(`代替の引継ぎを作った: session=${session} id=${r.id} stored=${r.stored} reason=${reason}`);
    return { id: r.id, stored: r.stored, fallback: true };
  };

  /** 代替の引継ぎで眠らせている途中の session（二重に走らせない）。 */
  const fallbackRunning = new Set<string>();
  /**
   * 引継ぎを agent が書けなかった時、取り消す代わりに代替の引継ぎで眠らせる（作る → 停止）。失敗は理由つきで投げる。
   * 眠らせてよい形（存在・config 由来でない・まだ眠っていない・別の印が無い）だけ。作業中かは見ない（上限・認証切れで止まった session は working のまま動かない事がある）。
   */
  const sleepWithFallback = async (session: string, reason: string): Promise<boolean> => {
    const s = deps.info(session);
    if (!s || s.source !== "session" || s.sleeping) return false;
    if (marks.has(session) || fallbackRunning.has(session)) return false;
    fallbackRunning.add(session);
    try {
      const ref = await makeFallback(session, reason);
      // 作る間に session が消えた・別の依頼や申告が入った（印が付いた）・眠った時は、この引継ぎでは眠らせない（保存した物は使われないまま残る）
      const after = deps.info(session);
      if (after === undefined || after.sleeping || marks.has(session)) return false;
      await deps.sleepNow(session, ref);
      errored.delete(session);
      late.delete(session);
      log(`スリープ（代替の引継ぎ。新しい会話は起動しない）: session=${session} id=${ref.id} stored=${ref.stored}`);
      return true;
    } finally {
      fallbackRunning.delete(session);
    }
  };
  /** 代替で眠らせる（非同期）。失敗は画面へ知らせる（取り消しと同じ扱い）。 */
  const fallbackOrFail = (session: string, why: string): void => {
    void sleepWithFallback(session, why).catch((e) => {
      const msg = e instanceof Error ? e.message : String(e);
      log(`代替の引継ぎでスリープできない: session=${session} ${msg}`);
      notifyFailed(session, `${why}。代替の引継ぎでも眠らせられなかった（${msg}）`);
    });
  };

  const isStale = (m: Mark): boolean => m.kind === "sleep" && m.phase === "asking" && now() - m.since > ASKING_STALE_MS;

  /** スリープに至らなかった理由を利用者の画面へ（失敗しても本線は止めない）。 */
  const notifyFailed = (session: string, reason: string): void => {
    // 削除済みの session へは出さない
    if (deps.info(session) === undefined) return;
    try {
      deps.notifySleepFailed?.(session, reason);
    } catch (e) {
      log(`スリープの不達の知らせに失敗: session=${session} ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  /** 期限切れの asking（依頼の turn が始まらないまま上限を過ぎた）の印を外し、理由を出す。外したら true。 */
  const expireAsking = (session: string): boolean => {
    const m = marks.get(session);
    if (!m || m.kind !== "sleep" || m.phase !== "asking" || !isStale(m)) return false;
    dropMark(session);
    if (m.prompted) {
      // 依頼の turn は始まっている。遅れて届く通常の引継ぎは受ける（代替の保存の間に届けば通常が勝つ。代替は印を見て眠らせない）
      late.set(session, { since: now(), prompted: true });
    } else if (!settleAsk(session, m)) cancelled.add(session);
    log(`スリープの依頼が期限切れ（${m.prompted ? "依頼の turn が終わらないまま" : "依頼の turn が始まらないまま"} ${ASKING_STALE_MS / 60_000} 分）: session=${session}`);
    // 取り消す代わりに、center が履歴から作った代替の引継ぎで眠らせる（上限到達・認証切れ・応答無しで agent が書けない場面）
    fallbackOrFail(session, m.prompted ? "依頼の turn が終わらないまま 5 分経った" : "依頼が session に届かず 5 分経った");
    return true;
  };

  /** 安全確認。通らなければ理由つきで投げる（設計 3.1 の C）。waitStop = Stop の後の見直し（idle であるべき）。 */
  const check = (session: string, atStop: boolean): void => {
    const s = deps.info(session);
    if (!s) throw new Error(`未定義の session: ${session}`);
    if (s.source !== "session") throw new Error("session_create で作った session だけがリセッションできる");
    if (s.sleeping || (s.state !== "starting" && s.state !== "connected")) throw new Error(`session が動いていない（state=${s.state}）`);
    const blocked = restartBlockReason(s, { atStop, stallReason: () => deps.stallReason?.(session) });
    if (blocked !== null) throw new Error(blocked);
  };

  const run = async (session: string, mark: Mark): Promise<void> => {
    // 止める直前の見直し。利用者の入力が来て working になっていたら、会話が進んだので見送る（印を戻す。必要なら session がもう一度申告する）
    try {
      check(session, true);
    } catch (e) {
      dropMark(session);
      log(`リセッション見送り: session=${session} id=${mark.id} ${(e as Error).message}`);
      return;
    }
    mark.phase = "restarting";
    // 会話の session の区切り（divider reason=resession）は、restartFresh の起動（sessions の Proxy の start）が hub に 1 つ入れる
    if (!isConv(session)) {
      try {
        deps.core.push(session, Buffer.from(RESESSION_DIVIDER));
      } catch (e) {
        log(`リセッションの区切りを積めない（続行）: session=${session} ${(e as Error).message}`);
      }
    }
    try {
      // 引継ぎを取り出して起動の指示にし、入力を止めて起動し直す（restartFresh の中で lock → start に prompt）。取り出しの上限は memory の読み口（readHandoff の 20 秒）が持つ
      const startup = await buildStartup(session, mark, "restart");
      await deps.restartFresh(session, startup);
      log(`リセッション再起動: session=${session} id=${mark.id} stored=${mark.stored}`);
    } catch (e) {
      log(`リセッションの再起動に失敗: session=${session} id=${mark.id} ${e instanceof Error ? e.message : String(e)}（引継ぎは保存済み。元の会話は残る）`);
    } finally {
      // 再起動が済んだ（成功も失敗も）。印を外す。以後の「渡し終えた」は起動の指示の結果（released）で決まる
      if (marks.get(session) === mark) dropMark(session);
    }
  };

  /**
   * 引継ぎを取り出して起動の指示を作る（投げない）。取り出せなければ、その事・理由・置き場の文。引数で渡せない長さなら、同じ置き場の文で理由だけ「長すぎて渡せなかった」。
   * 結果（settle）: released = 渡し終えた（deliveredAt・スリープの参照を外す）。unknown = 渡せたか分からない（二重に渡さない為、スリープの参照だけ外す。置き場は残る）。failed = 何もしない（引継ぎは残る。起床なら sessions.wake が眠りに戻す）。
   */
  const buildStartup = async (session: string, mark: { id: string; stored: "memory" | "file"; session?: string; fallback?: boolean; migration?: boolean }, kind: "restart" | "wake"): Promise<StartupRun> => {
    // 置き場の鍵は、引継ぎを書いた時の名前（眠ったまま改名した session は今の名前と違う）
    const key = mark.session ?? session;
    let result = await fetchHandoff(key, mark);
    const what = kind === "wake" ? "スリープの起床" : "リセッション";
    if (!result.ok) log(`${what}の引継ぎを取り出せない: session=${session} id=${mark.id} stored=${mark.stored} ${result.reason}`);
    const suffix = deps.firstInputSuffix?.(session);
    // 移行（#228）: 起点を新しい配置へ替える起動は、引継ぎの後ろに旧環境の後始末の指示を足す。
    // リセッションは記録が prepared の時（restartFresh が替える）、起床は参照に印が在る時（wake が替える・替えた後に渡し直す）
    const info = deps.info(session);
    const migrating = info !== undefined && (mark.migration === true || (kind === "restart" && info.repositoryMigration?.state === "prepared"));
    const note = migrating ? `\n${migrationNoteText({ path: info.path, sessionDir: deps.sessionDir?.(session) })}` : "";
    const textOf = (r: Fetched): string => firstInputText({ id: mark.id, stored: mark.stored, session, file: fileOf(key), result: r, kind, ...(mark.fallback ? { fallback: true } : {}) }) + note + (suffix ? `\n${suffix.text}` : "");
    let prompt = textOf(result);
    if (!isConv(session) && !canPassPromptAsArg(prompt)) {
      result = { ok: false, reason: "長すぎて渡せなかった" };
      log(`${what}の引継ぎが長すぎて引数で渡せない: session=${session} id=${mark.id} bytes=${Buffer.byteLength(prompt, "utf8")}`);
      prompt = textOf(result);
    }
    const delivered = result.ok;
    return {
      prompt,
      handoff: { id: mark.id, stored: mark.stored, ...(mark.session ? { session: mark.session } : {}), ...(mark.fallback ? { fallback: true as const } : {}), ...(migrating ? { migration: true as const } : {}) },
      settle: async (outcome) => {
        if (outcome === "failed") {
          log(`${what}の起動の指示は渡らなかった（引継ぎは残す）: session=${session} id=${mark.id}`);
          return;
        }
        if (outcome === "released") {
          suffix?.sent();
          const rec = records.get(key);
          if (delivered && rec && rec.id === mark.id) {
            const done = { ...rec, deliveredAt: new Date(now()).toISOString() };
            await writeRecord(done).then(() => void records.set(key, done), () => {});
          }
          log(`${what}の起動の指示が渡った: session=${session} id=${mark.id} stored=${mark.stored} fetched=${delivered}`);
        }
        // 渡し終えた（取り出せなかった時も。U5 の B）。渡せたか分からない時も、二重に渡さない為に外す。スリープの引継ぎの参照を記録から外す
        if (kind === "wake") {
          try {
            await deps.afterWakeDelivered?.(session, mark.id);
          } catch (e) {
            log(`スリープの引継ぎの参照を外せない: session=${session} id=${mark.id} ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      },
    };
  };

  /** 本文は bracketed paste で 1 回の貼り付けとして入れ、Enter は少し置いて別に送る（改行で途中の確定をさせない）。入れられなければ投げる。 */
  const pasteInput = async (session: string, text: string): Promise<void> => {
    // B13: 会話の session は pty に触らず、supervisor の発言（from は center）で入れる。turn の始まり・終わりは hub の event（turn-started・turn-ended）で来る
    if (isConv(session)) {
      const blocked = deps.conversationBlock?.(session) ?? null;
      if (blocked !== null) throw new Error(blocked);
      if (!(await deps.conversationSend?.(session, text))) throw new Error("session が実行中でない");
      return;
    }
    if (deps.info(session)?.startupStalled) throw new Error(deps.stallReason?.(session) ?? STARTUP_STALL_REASON);
    if (!deps.core.input(session, Buffer.from(`\u001b[200~${text}\u001b[201~`))) throw new Error("session が実行中でない");
    await sleep(submitDelayMs);
    if (!deps.core.input(session, Buffer.from("\r"))) throw new Error("session が実行中でない");
  };

  /** 眠らせる側の Stop 後の実行。見直し（check(true)）→ 停止（新しい会話は起動しない）。 */
  const runSleep = async (session: string, mark: Mark): Promise<void> => {
    try {
      check(session, true);
    } catch (e) {
      dropMark(session);
      log(`スリープ見送り: session=${session} id=${mark.id} ${(e as Error).message}`);
      notifyFailed(session, `見送った（${(e as Error).message}）`);
      return;
    }
    try {
      await deps.sleepNow(session, { id: mark.id, stored: mark.stored });
      log(`スリープ（停止。新しい会話は起動しない）: session=${session} id=${mark.id} stored=${mark.stored}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log(`スリープに失敗: session=${session} id=${mark.id} ${msg}（引継ぎは保存済み）`);
      notifyFailed(session, `停止に失敗した（${msg}）`);
    }
    dropMark(session);
  };

  /** 引継ぎを頼む 1 行を入力に貼る（asking にしてから）。入れられなければ印を外して投げる。 */
  const ask = async (session: string, mark: Mark): Promise<void> => {
    try {
      const askText = sleepAskText(wordingFor(deps.info(session)?.agent));
      // 身代わりが messenger を受ける部品: 知らせと同じ道（enqueueNotice）で会話へ入れる。画面の選択・書きかけに触れない
      // B13: 会話の session は知らせの道（端末の道の単位・probe）を通さず、下の pasteInput（supervisor.send）で入れる
      mark.viaNotice = !isConv(session);
      if (!isConv(session) && deps.info(session)?.capabilities?.messenger === "stand-in" && deps.notify?.(session, askText, {
        ttlMs: ASKING_STALE_MS,
        // 渡せない理由が利用者の動き待ち（書きかけ・選択・許可）、または上限を過ぎた: 時間切れまで黙らず、すぐ理由を返して印を外す
        onDropped: (reason) => {
          if (marks.get(session) !== mark || mark.prompted) return;
          mark.notDelivered = true;
          dropMark(session);
          notifyFailed(session, `依頼の文を会話へ入れられなかった（${reason}）`);
        },
      })) {
        log(`スリープの引継ぎを頼んだ（知らせの道）: session=${session}`);
        return;
      }
      mark.viaNotice = false;
      await pasteInput(session, askText);
      log(`スリープの引継ぎを頼んだ: session=${session}`);
    } catch (e) {
      if (marks.get(session) === mark) dropMark(session);
      throw e;
    }
  };

  // 利用者の発言で始まった turn（user）と、turn の終わり（complete = 応答を返した）だけを見る。idle（待機中と分かっただけ）では動かさない
  const onEvent = (session: string, ev: AgentEvent): void => {
    try {
      // 利用者の発言: claude は turn-started.user、本文が後から分かる部品（codex）は user-message（同じ発言に両方は出ない）
      const userPrompt = (ev.type === "turn-started" && ev.user !== undefined) || ev.type === "user-message";
      const stop = ev.type === "turn-ended" && ev.outcome === "complete";
      // error で終わった turn（上限到達・認証切れ）。aborted は依頼の turn の失敗としてだけ扱う（利用者の中断でも眠らせる為の代替に回す）
      // center が process を止めた為に切れた turn（停止・モデルの変更の起こし直し）は数えない。利用者が止めた session を、代わりに眠らせない
      const failed = ev.type === "turn-ended" && (ev.outcome === "error" || (ev.outcome === "aborted" && !ev.stopped));
      if (ev.type === "turn-started" || stop) errored.delete(session);
      if (ev.type === "turn-ended" && ev.outcome === "error") errored.set(session, `直近の turn が error で終わった（${ev.errorKind ?? "unknown"}。上限到達・認証切れの恐れ）`);
      // 利用者の入力が来たら取り消し記録は役目を終える（期限切れの asking の遅れた turn は、この入力の前に外している）
      if (userPrompt) cancelled.delete(session);
      expireAsking(session);
      // 印が外れた後に、渡してしまった依頼の turn（その文の user-message で始まり、turn の終わりで閉じる）
      const l = lateOf(session);
      if (l) {
        if (ev.type === "user-message" && ev.text.includes(SLEEP_ASK_MARK)) l.prompted = true;
        else if ((stop || failed) && l.prompted) late.delete(session);
      }
      const mark = marks.get(session);
      // test の center だけ（SMOKE_TRACE）: 依頼の印がある間に届いた turn の事象を、時刻つきで残す（本文は出さない）
      if (process.env.SMOKE_TRACE && mark && ["turn-started", "user-message", "turn-ended", "idle"].includes(ev.type)) {
        log(`[trace] resession-event session=${session} type=${ev.type} outcome=${ev.type === "turn-ended" ? ev.outcome : "-"} user=${userPrompt} mark=${mark.kind}/${mark.phase} prompted=${mark.prompted ?? false}`);
      }
      if (!mark) return;
      if (mark.kind === "sleep" && mark.phase === "asking") {
        // 依頼の 1 行が入って turn が始まった（印）。その turn が session_resession を呼ばずに終わったなら、依頼は流れた。印を外して次の session_sleep を受けられるようにする（期限は置かない）。入る前の turn の終わり（前の turn の遅れた物）では外さない
        // 依頼より前に渡った別の turn（起動の指示など。待機中と見えた後に遅れて始まる）の発言は、依頼の物ではない。本文が後から分かる部品（codex の user-message）は、依頼の文かを確かめる
        const ours = ev.type !== "user-message" || ev.text.includes(SLEEP_ASK_MARK);
        if (userPrompt && ours) mark.prompted = true;
        else if ((stop || failed) && mark.prompted) {
          dropMark(session);
          settleAsk(session, mark);
          const how = failed ? `依頼の turn が ${ev.outcome} で終わった${ev.type === "turn-ended" && ev.errorKind ? `（${ev.errorKind}）` : ""}` : "agent が引継ぎを渡さずに turn を終えた";
          log(`スリープの依頼が流れた（${how}）: session=${session}`);
          fallbackOrFail(session, `依頼が流れた（${how}）`);
        }
        return;
      }
      if (userPrompt && mark.phase === "waiting-stop") {
        // 申告の後に利用者の入力が来て会話が進んだ（turn の終わりが来ないまま後の turn が走りうる）。古い引継ぎで再起動しないよう印を戻す（3.3 の 4 の「利用者の入力で working に戻ったら印を戻して見送る」と同じ扱い。必要なら session がもう一度申告する）
        dropMark(session);
        log(`リセッション見送り（申告の後に利用者の入力）: session=${session} id=${mark.id}`);
        if (mark.kind === "sleep") notifyFailed(session, "見送った（引継ぎの後に利用者の入力が来た）");
        return;
      }
      if (stop && mark.phase === "waiting-stop") {
        // turn の終わりは同期で来る。ここでは印を立てるだけにして、止める・起動するのは応答を返した後（defer）に行う
        mark.phase = "restarting";
        const exec = mark.kind === "sleep" ? runSleep : run;
        defer(() => void exec(session, mark).catch((e) => log(`${mark.kind === "sleep" ? "スリープ" : "リセッション"}の実行で例外: session=${session} ${e instanceof Error ? e.message : String(e)}`)));
        return;
      }
    } catch (e) {
      log(`リセッションの hook 処理で例外: session=${session} ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return {
    switchRefusal(session) {
      const s = deps.info(session);
      if (!s) return `未定義の session: ${session}`;
      const cur = marks.get(session);
      if (cur && !isStale(cur)) return "リセッション・スリープの途中なので入れ替えられない（終わってから）";
      // 直近の turn が error で終わった session（上限・認証切れで止まった）は、作業中・入力待ちの表示が残っていても止めてよい（入れ替えは止めて resume する）
      if (errored.has(session) && (s.state === "starting" || s.state === "connected")) return null;
      try {
        check(session, false);
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
      if (deps.startupPending?.(session)) return INPUT_LOCKED_REASON;
      if (s.activity === "working" || s.background.subagents > 0 || s.background.tasks > 0) return "作業中は入れ替えられない（turn・subagent・background が動いている。終わってから）";
      return null;
    },

    async requestSleep(session, sleepOpts) {
      if (deps.ready) await deps.ready();
      cancelled.delete(session);
      late.delete(session);
      const s = deps.info(session);
      // 未定義・config 由来・すでに眠っている session は、今までの扱い（sleep が拒否する / 何もしない）に任せる。引継ぎは頼まない
      if (!s || s.source !== "session" || s.sleeping) {
        const r = (await deps.sleepNow(session)) as Partial<SessionInfo> | undefined;
        const after = deps.info(session);
        return { name: session, state: String(r?.state ?? after?.state ?? ""), accepted: true, sleeping: (r?.sleeping ?? after?.sleeping) === true, pending: false };
      }
      // 断る理由は全部 SLEEP_REFUSED_PREFIX を付けて投げる（呼び手へ必ず通る）。ask の失敗など、断りでない物は付けない
      const refuse = (reason: string): never => {
        throw new Error(SLEEP_REFUSED_PREFIX + reason);
      };
      expireAsking(session);
      const cur = marks.get(session);
      if (cur && !isStale(cur)) refuse("すでにリセッション・スリープの途中（申告済み・依頼済み）");
      if (fallbackRunning.has(session)) refuse("代替の引継ぎで眠らせている途中");
      // 直近の turn が error で終わった session（上限・認証切れ）は、working / needs-input の表示が残っていても安全確認を適用せず、代替で眠らせる（引継ぎを書かせられない）
      const stalledWhy = errored.get(session);
      const stalled = stalledWhy !== undefined && (s.state === "starting" || s.state === "connected");
      if (!stalled) {
      // 安全確認（作業中・needs-input・remote 未完了・未返答・動いていない session は断る。理由は呼び出し元へ返る。眠らせない。Stop は待たない）
      try {
        check(session, false);
      } catch (e) {
        refuse(e instanceof Error ? e.message : String(e));
      }
      // 確認の画面で止まっている claude に依頼の文と Enter を貼ると、画面の既定の選択（終わる）を選んでしまう
      if (deps.startupPending?.(session)) refuse(INPUT_LOCKED_REASON);
      // 数が分からない時（codex の部品など）は断る。利用者が画面で承知した時（acknowledgeUnknownBackground）だけ通す（道具・統括からは承知の印が付かない）
      if (s.backgroundKnown === false && sleepOpts?.acknowledgeUnknownBackground !== true) refuse("裏の作業が在るか分からないので眠らせられない（数が分かってからもう一度）");
      // 知らせの道で頼む部品は、画面の様子が分からない時（状態不明・起動中・入力待ち）に頼まない
      if (s.capabilities?.messenger === "stand-in" && (s.activity === "unknown" || s.activity === "needs-input" || s.state === "starting")) {
        refuse(`画面の様子が分からない・入力待ちの間は眠らせられない（activity=${s.activity} state=${s.state}。待機中になってからもう一度）`);
      }
      if (s.activity === "working" || s.background.subagents > 0 || s.background.tasks > 0) refuse("作業中は眠らせられない（turn・subagent・background が動いている。終わってから）");
      }
      // 引継ぎを書けない session は、依頼せず center が履歴から作った代替で直ちに眠らせる: session_resession が付かない種類（jai）、上限・認証切れで止まった session
      if (stalled || wordingFor(s.agent).noResession === true) {
        const slept = await sleepWithFallback(session, stalled ? (stalledWhy as string) : "この agent には session_resession が付かない");
        const after = deps.info(session);
        return { name: session, state: String(after?.state ?? s.state), accepted: true, sleeping: slept || after?.sleeping === true, pending: false };
      }
      const mark: Mark = { kind: "sleep", id: "", stored: "memory", phase: "asking", since: now() };
      marks.set(session, mark);
      await ask(session, mark);
      // 依頼の turn が始まらないまま上限を過ぎたら外して知らせる（次のボタンを待たない。時計は now と同じ物で見る）
      // 印が外れていたら（引継ぎを受けた・流れた・削除）timer も止まっているので、立っている間だけ張る
      if (marks.get(session) === mark) {
        mark.timer = setTimeout(() => void expireAsking(session), ASKING_STALE_MS + 1000);
        mark.timer.unref?.();
      }
      log(`スリープの依頼を受理: session=${session}`);
      return { name: session, state: s.state, accepted: true, sleeping: false, pending: true };
    },

    makeFallbackHandoff: (session, reason) => makeFallback(session, reason),

    async requestMigration(session, o) {
      const no = (reason: string): { asked: false; reason: string } => ({ asked: false, reason });
      try {
        if (deps.ready) await deps.ready();
        const s = deps.info(session);
        if (!s || s.source !== "session") return no("対象の session でない");
        expireAsking(session);
        const cur = marks.get(session);
        if ((cur && !isStale(cur)) || fallbackRunning.has(session)) return no("リセッション・スリープの途中");
        try {
          check(session, false);
        } catch (e) {
          return no(e instanceof Error ? e.message : String(e));
        }
        if (deps.startupPending?.(session)) return no(INPUT_LOCKED_REASON);
        if (deps.tempOpen?.(session)) return no("一時チャットを開いている");
        if (s.activity !== "idle" || s.background.subagents > 0 || s.background.tasks > 0) return no(`待機中でない（activity=${s.activity}）`);
        // 引継ぎを書けない種類（session_resession が付かない）: 依頼せず、center が履歴から作った代替の引継ぎで起動し直す
        if (wordingFor(s.agent).noResession === true) {
          // 裏の作業の数が分からない時は、止めて起動し直さない（スリープの依頼と同じ）
          if (s.backgroundKnown === false) return no("裏の作業が在るか分からない");
          fallbackRunning.add(session);
          try {
            const ref = await makeFallback(session, "新しい配置への移行（この agent には session_resession が付かない）");
            const after = deps.info(session);
            if (after === undefined || after.sleeping || marks.has(session)) return no("代替の引継ぎを作る間に状況が変わった");
            const mark: Mark = { kind: "restart", id: ref.id, stored: ref.stored, phase: "restarting", since: now(), fallback: true };
            marks.set(session, mark);
            stopping(session, true);
            await run(session, mark);
            return { asked: true };
          } finally {
            fallbackRunning.delete(session);
          }
        }
        const text = migrationAskText(s.path, wordingFor(s.agent));
        // 身代わりが messenger を受ける部品は、知らせと同じ道で会話へ入れる（スリープの依頼と同じ）
        if (!isConv(session) && s.capabilities?.messenger === "stand-in" && deps.notify?.(session, text, { ttlMs: ASKING_STALE_MS, onDropped: () => o?.onDropped?.() })) return { asked: true };
        await pasteInput(session, text);
        return { asked: true };
      } catch (e) {
        return no(e instanceof Error ? e.message : String(e));
      }
    },

    async prepareWake(session, handoff) {
      // 会話の session の区切り（divider reason=wake）は、起こす起動（sessions の Proxy の start）が hub に 1 つ入れる
      log(`スリープの起床の引継ぎを取り出す: session=${session} id=${handoff.id} stored=${handoff.stored}`);
      const run = await buildStartup(session, handoff, "wake");
      // 区切りは、起動の指示が出来て起こすと決まってから積む（断る筋で元の session の端末に残さない）
      let retract: (() => void) | undefined;
      if (!isConv(session)) {
        try {
          const id = deps.core.push(session, Buffer.from(WAKE_DIVIDER));
          if (typeof id === "number") retract = () => deps.core.drop?.(session, id);
        } catch (e) {
          log(`起床の区切りを積めない（続行）: session=${session} ${(e as Error).message}`);
        }
      }
      return retract ? { ...run, retract } : run;
    },

    async request(session, handoff) {
      if (handoff.trim() === "") throw new Error("handoff（引継ぎの本文）が空");
      if (handoff.includes("\0")) throw new Error("handoff に NUL 文字を含められない");
      if (handoff.length > MEMORY_BODY_MAX) throw new Error(`handoff が長すぎる（${MEMORY_BODY_MAX} 文字まで）。要点に絞る`);
      check(session, false);
      expireAsking(session);
      // 期限切れで外した後の遅れた呼びは、restart の印にせず断る（最初の 1 回だけ。断ったら記録は消える）
      if (cancelled.delete(session)) throw new Error("スリープの依頼は期限切れで取り消し済み（5 分経った。center が代替の引継ぎで眠らせる）。この引継ぎは受けていない。再起動もしない");
      // 印が外れた後に、渡した依頼の turn で来た申告は、元の依頼の種類（眠る）で受ける。利用者が取り消していれば断る
      const lt = marks.get(session) === undefined ? lateOf(session) : undefined;
      if (lt?.prompted) {
        marks.set(session, { kind: "sleep", id: "", stored: "memory", phase: "asking", since: now(), prompted: true });
        late.delete(session);
        log(`印が外れた後の依頼の turn の申告を、スリープの引継ぎとして受ける: session=${session}`);
      }
      const cur = marks.get(session);
      // スリープの引継ぎを頼んでいる間（asking）の呼びは、眠らせる為の引継ぎとして受ける。それ以外で印があれば途中
      const asking = cur?.kind === "sleep" && cur.phase === "asking" ? cur : undefined;
      if (cur && !asking && !isStale(cur)) throw new Error(cur.kind === "sleep" ? "すでにスリープの途中（依頼済み。turn を終えると眠る）" : "すでにリセッションの途中（申告済み。turn を終えると再起動する）");
      const { id, stored, at } = await storeHandoff(session, handoff);
      // 保存の間に状況が変わっていないか見直してから印を付ける（await の間に別の申告・needs-input があり得る）
      check(session, false);
      const again = marks.get(session);
      if (asking) {
        // 頼んだ印のまま（保存の間に取り消し・上書きされていない）の時だけ受ける
        if (again !== asking) throw new Error("スリープの依頼が取り消された（引継ぎは保存済み）");
        if (asking.timer !== undefined) clearTimeout(asking.timer);
        dropAskText(session);
        marks.set(session, { kind: "sleep", id, stored, phase: "waiting-stop", since: at });
        stopping(session, true);
        log(`スリープの引継ぎを受理: session=${session} id=${id} stored=${stored} bytes=${handoff.length}`);
        return { accepted: true, handoff_id: id, stored, restart: "このあと turn を終えると center がこの session を止めて眠らせる（新しい会話はすぐには起動しない。起こした時に引継ぎが最初の入力で渡る）。短く眠ると言って turn を終える" };
      }
      if (again && !isStale(again)) throw new Error("すでにリセッションの途中（申告済み）");
      dropAskText(session);
      marks.set(session, { kind: "restart", id, stored, phase: "waiting-stop", since: at });
      stopping(session, true);
      log(`リセッション申告を受理: session=${session} id=${id} stored=${stored} bytes=${handoff.length}`);
      return { accepted: true, handoff_id: id, stored, restart: "このあと turn を終えると center が新しい会話で起動し直す。短く再起動すると言って turn を終える。ただし、起動し直す前に別の発言や知らせが届いたら、この受理は見送られている（起動し直さない）。届いた物に応じた後に、もう一度 session_resession を呼ぶ" };
    },

    onEvents(session, events) {
      if (events.length === 0) {
        try {
          expireAsking(session);
        } catch (e) {
          log(`リセッションの hook 処理で例外: session=${session} ${e instanceof Error ? e.message : String(e)}`);
        }
        return;
      }
      for (const ev of events) onEvent(session, ev);
    },

    forget(session) {
      const m = marks.get(session);
      dropMark(session);
      settleAsk(session, m);
      dropAskText(session);
      late.delete(session);
      cancelled.delete(session);
      errored.delete(session);
    },

    pending: (session) => {
      const m = marks.get(session);
      return m !== undefined && !isStale(m);
    },
    record: (session) => records.get(session),
  };
}
