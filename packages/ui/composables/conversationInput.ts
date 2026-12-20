// 入力欄と状態の帯の芯（設計 6 の StatusBar・Composer、計画 UI5）。Vue・Nuxt を import しない（test で単独に動かす）。
import type { ConversationEvent, SendMessageResult } from "../types/conversation";
import type { Session } from "../types/index";

/** 作業状態: 待機 / 作業中 / 問い待ち。null = 分からない（出さない）。 */
export type WorkState = "idle" | "working" | "waiting_ask";
export const WORK_LABEL: Record<WorkState, string> = { idle: "待機", working: "作業中", waiting_ask: "問い待ち" };

export interface StatusView {
  work: WorkState | null;
  model: string | null;
  permissionMode: string | null;
  /** context の使用量。値が無ければ null（出さない）。 */
  context: { totalTokens: number; percentage: number | null } | null;
}

type SessionFields = Pick<Session, "activity" | "contextUsage"> | null | undefined;

const ACTIVITY: Record<string, WorkState> = { working: "working", "needs-input": "waiting_ask", idle: "idle" };
const STATUS_STATE: Record<string, WorkState> = { running: "working", waiting_ask: "waiting_ask", idle: "idle" };

/**
 * 帯の値。会話の event（status・context）を先に、無ければ Session の field（activity・contextUsage）を使う。
 * - 作業状態: 最後の status の state（running / waiting_ask / idle）。無い・他の state なら Session.activity。
 * - model・permission mode: 値の在る最後の status。
 * - context: 最後の context の event。無ければ Session.contextUsage。
 */
export function statusOf(session: SessionFields, events: readonly ConversationEvent[], isTemp = false): StatusView {
  let state: string | undefined;
  let model: string | null = null;
  let permissionMode: string | null = null;
  let context: StatusView["context"] = null;
  // center が出す status は running だけ。turn_end より前の status は「終わった turn の物」なので作業中の根拠にしない。
  let turnEnded = false;
  let openAsk = false;
  const resolved = new Set<string>();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    // 後ろから見て、必要な物（最後の turn の状態・model・permission mode・context）が揃ったら止める。
    if (turnEnded && model !== null && permissionMode !== null && context !== null) break;
    if (e.kind === "turn_end") turnEnded = true;
    else if (e.kind === "ask_resolved") resolved.add(e.askId);
    else if (e.kind === "ask" && !turnEnded && !resolved.has(e.askId)) openAsk = true;
    if (e.kind === "status") {
      if (state === undefined && !turnEnded) state = e.state;
      if (model === null && e.model) model = e.model;
      if (permissionMode === null && e.permissionMode) permissionMode = e.permissionMode;
    } else if (e.kind === "context" && context === null) context = { totalTokens: e.totalTokens, percentage: e.percentage };
  }
  // 一時チャットは main の activity が無いので、turn_end の後・開いた直後（何も聞いていない）は待機。
  const tempIdle = isTemp && state === undefined && !openAsk;
  const work = openAsk ? "waiting_ask" : (state !== undefined ? STATUS_STATE[state] : undefined) ?? (session?.activity ? ACTIVITY[session.activity] : undefined) ?? (tempIdle ? "idle" : null);
  if (!context && session?.contextUsage) context = { totalTokens: session.contextUsage.usedTokens, percentage: session.contextUsage.percent };
  return { work, model, permissionMode, context };
}

/** context の表示の文。 */
export function contextLabelOf(c: StatusView["context"]): string | null {
  if (!c) return null;
  const k = c.totalTokens >= 1000 ? `${Math.round(c.totalTokens / 1000)}k` : String(c.totalTokens);
  return c.percentage === null ? `context ${k}` : `context ${Math.round(c.percentage)}%（${k}）`;
}

/** 割り込みの釦は、作業中か、待機中でも動いているサブエージェントが 1 以上の時に出す（裏の Bash だけの時は割り込みで止まらないので出さない）。 */
export function canInterrupt(work: WorkState | null, subagents = 0): boolean {
  return work === "working" || (work === "idle" && subagents > 0);
}

/** 状態の印の隣に出す、裏の作業の数（0・不明・負は出さない）。 */
export function backgroundMarksOf(bg: { subagents?: number | null; tasks?: number | null } | null | undefined): string[] {
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
  const out: string[] = [];
  if (ok(bg?.subagents)) out.push(`サブエージェント ${bg!.subagents}`);
  if (ok(bg?.tasks)) out.push(`裏の実行 ${bg!.tasks}`);
  return out;
}

/** 送れない理由（null = 送れる）。 */
export type SendBlock = "empty" | "locked" | "sending";
export function sendBlockOf(o: { text: string; locked: boolean; sending: boolean; attachments?: number }): SendBlock | null {
  if (o.locked) return "locked";
  if (o.sending) return "sending";
  if (o.text.trim() === "" && !o.attachments) return "empty";
  return null;
}

export const LOCKED_TEXT = "起動の直後で入力が止められています。少し待ってから送ってください";

/** 送った結果の知らせ（null = 知らせ無し）。interrupted = 渡す前に中断で取りやめた、refused = 動いているが渡せなかった（center が返す。理由は会話に出る）。 */
export function sendNoticeOf(result: SendMessageResult | "interrupted" | "refused"): string | null {
  if (result === "ok") return null;
  if (result === "locked") return LOCKED_TEXT;
  if (result === "interrupted") return "中断したので送りませんでした";
  if (result === "refused") return "送れませんでした。理由は会話に出ています";
  return "session が動いていないので送れませんでした";
}

/** key の扱い。desktop 版: Enter で送る、Shift+Enter で改行。web 版: keyboard からは送らない（Enter は textarea の改行のまま）。IME の変換中は何もしない。 */
export function keyActionOf(e: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number }, variant: "desktop" | "web" = "desktop"): "send" | "newline" | null {
  if (e.key !== "Enter") return null;
  if (e.isComposing || e.keyCode === 229) return null;
  if (variant === "web") return null;
  return e.shiftKey ? "newline" : "send";
}

/** Esc で割り込むか: 作業中で、長押し（repeat）でなく、IME の変換中でなく、command の候補を出していない時だけ。 */
export function escInterrupts(e: { key: string; isComposing?: boolean; keyCode?: number; repeat?: boolean }, work: WorkState | null | undefined, candidatesShown: boolean, subagents = 0): boolean {
  if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || e.repeat || candidatesShown) return false;
  return canInterrupt(work ?? null, subagents);
}

/**
 * 貼り付けで添付に足す画像。text/plain が空でない時は文だけを貼る（表計算の表は同じ中身の画像も clipboard に入るため）ので空。
 */
export function pastedImagesOf(data: { files?: ArrayLike<File> | null; getData?: (type: string) => string } | null | undefined): File[] {
  if (!data) return [];
  if ((data.getData?.("text/plain") ?? "") !== "") return [];
  return Array.from(data.files ?? []).filter((f) => f.type.startsWith("image/"));
}

export interface SlashCommand {
  name: string;
  description?: string;
}

/** session の commands（口が出来るまでは空）。 */
export const NO_COMMANDS: readonly SlashCommand[] = [];

/** `/` で始めた入力の補完: 空白の前までを名前として、前方一致を先に、含む物を後に（大文字小文字は見ない）。`/` で始まらない・空白が在る時は空。 */
export function commandCandidatesOf(text: string, commands: readonly SlashCommand[], max = 20): SlashCommand[] {
  if (!text.startsWith("/") || /\s/.test(text)) return [];
  const q = text.slice(1).toLowerCase();
  const name = (c: SlashCommand) => c.name.replace(/^\//, "").toLowerCase();
  const head = commands.filter((c) => name(c).startsWith(q));
  const rest = q ? commands.filter((c) => !name(c).startsWith(q) && name(c).includes(q)) : [];
  return [...head, ...rest].slice(0, max);
}

/** 補完を選んだ後の入力の文。 */
export function applyCommand(c: SlashCommand): string {
  return `/${c.name.replace(/^\//, "")} `;
}

/** 待ちの発言の数: 最後の turn_end より後の queued の user_message（center の queued）。 */
export function queuedCountOf(events: readonly ConversationEvent[]): number {
  let n = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.kind === "turn_end") break;
    if (e.kind === "user_message" && e.queued) n++;
  }
  return n;
}

/**
 * まだ待っている発言の seq: 最後の turn_end より後の queued の user_message（queuedCountOf と同じ決まり）。
 * 発言の「待ち」の印はこれに入っている間だけ出す（turn が終わった後は、event の queued が true のままでも消す）。
 */
export function waitingSeqsOf(events: readonly ConversationEvent[]): Set<number> {
  const out = new Set<number>();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.kind === "turn_end") break;
    if (e.kind === "user_message" && e.queued) out.add(e.seq);
  }
  return out;
}

/** The session's claude needs a re-login (the StatusBar's 「要再ログイン」 shows for these auth states). */
export function loginNeededOf(auth: string | null | undefined): boolean {
  return auth === "login_required" || auth === "keychain_locked";
}


/**
 * 変換中の文字を確定させてから動くための前処理（送信の釦）。
 * 変換中（composing）は、同じ event の中で同期に blur → focus して変換中の文字を今の見た目のまま確定し（keyboard を閉じない）、caret を戻す。
 * まだ変換中なら onPending を呼んで false（保留）。動いてよい（確定済み）なら true。
 */
export function commitComposition(el: HTMLTextAreaElement, composing: boolean | (() => boolean) = false, onPending?: () => void): boolean {
  const isComposing = () => (typeof composing === "function" ? composing() : composing);
  if (el.disabled || el.readOnly) return false;
  if (isComposing()) {
    const a = el.selectionStart;
    const b = el.selectionEnd;
    el.blur();
    el.focus({ preventScroll: true });
    try {
      el.setSelectionRange(a, b);
    } catch {
      // 選択を戻せない時は、確定後の caret のまま
    }
    if (typeof composing !== "function" || isComposing()) {
      onPending?.();
      return false;
    }
  }
  return true;
}

/** 変換中に押した釦の保留を取り消して動くまでの時間（ms）。compositionend が来ない環境でも、釦が効かなくならない。 */
export const COMMIT_PENDING_MS = 300;

/**
 * 送信の釦の状態（composing と保留）。Vue を import しない。
 * - blur でも composing を false にする（変換中に blur → focus しても compositionend が来ない環境の対策）。
 * - 保留は COMMIT_PENDING_MS で取り消し、その時に 1 回だけ run する（compositionend が先に来れば、そちらで 1 回だけ run して timer は消す = 二重に動かない）。
 */
export function createCommitGate(o: {
  el: () => HTMLTextAreaElement | null;
  run: (el: HTMLTextAreaElement) => void;
  /** 保留が時間切れで変換中の印を戻した時（画面の側の印も戻す） */
  onTimeout?: () => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}) {
  const setT = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearT = o.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let composing = false;
  let pending = false;
  let timer: unknown = null;
  const clear = () => {
    pending = false;
    if (timer != null) clearT(timer);
    timer = null;
  };
  const fire = () => {
    clear();
    const el = o.el();
    if (el) o.run(el);
  };
  return {
    get composing() {
      return composing;
    },
    get pending() {
      return pending;
    },
    start() {
      composing = true;
    },
    end() {
      composing = false;
      if (!pending) return;
      clear();
      timer = setT(() => {
        timer = null;
        const el = o.el();
        if (el && !composing) o.run(el);
      }, 0);
    },
    blur() {
      composing = false;
    },
    press() {
      const el = o.el();
      if (!el || pending) return; // 保留中は二重に動かさない
      const ready = commitComposition(
        el,
        () => composing,
        () => {
          pending = true;
          timer = setT(() => {
            if (!pending) return;
            composing = false;
            o.onTimeout?.();
            fire();
          }, COMMIT_PENDING_MS);
        },
      );
      if (ready) o.run(el);
    },
    cancel: clear,
  };
}

/** 「リセッション」釦が、利用者の発言として送る指示（確かめの後に 1 回）。 */
export const RESESSION_TEXT = `リセッションの指示（許可済み。改めての確認は要らない）。
今すぐ区切れるなら、引継ぎを書いて session_resession を呼ぶ。動いている worker・サブエージェント・裏の処理や、worker の返事待ちが残っている時は、それが終わるのを待ち、呼べるようになった時点で呼ぶ。私への未回答の問いは、待たずに引継ぎに書く。断られた時も、理由が無くなった時点で呼び直す。
待つ間は新しい作業を広げない。途中の作業は、仕掛かりと次の一手を引継ぎに書き、再起動の後に続ける。`;

/** 「リセッション」釦を押せない理由（null: 押せる）。眠っている・止まっている・起動中・center とつながらない session では押せない。 */
export function resessionBlockOf(info: { sleeping?: boolean; state?: string | null } | null | undefined, unreachable: boolean): string | null {
  if (unreachable) return "center とつながっていない";
  if (!info) return "読み込み中";
  if (info.sleeping) return "スリープ中（開くと起きる）";
  if (info.state === "starting") return "起動中";
  if (info.state == null) return "動いていない"; // center が state を返していない
  if (info.state !== "connected") return `動いていない（${info.state}）`;
  return null;
}
