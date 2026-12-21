/**
 * core: master-cap session の pty 出力のキューと、入力・サイズ変更の受け口。
 * center プロセスの中のモジュール（MCP の窓口とは独立）。HTTP への公開は http.ts が担う。
 */

import type { SessionActivity } from "./session-activity.js";
import { isTerminalAutoReplyOnly, terminalAutoRepliesOf } from "@agent-hand/bantou-protocol";

/** セッションごとのキューの上限（デコード後バイト数の合計）。 */
export const CORE_QUEUE_MAX_BYTES = 8 * 1024 * 1024;

export type CoreEvent =
  | { type: "reset" }
  | { type: "chunk"; id: number; data: Buffer }
  /** session が core から外された。購読は終わる。 */
  | { type: "end" };

/** wrapper へ入力・サイズ変更を渡す口（supervisor が実行中だけ attach する）。 */
export interface CoreSink {
  input(data: Buffer): void;
  resize(cols: number, rows: number): void;
  /** 利用者の入力が届けられた後に呼ぶ（center 自身の入力・停止中に捨てた入力では呼ばない）。 */
  userInput?(data: Buffer): void;
}

/** 利用者の入力の結果。ok = 届けた / not_running = 未登録または実行中でない / locked = 起動直後の停止中で、自動応答の部分も無く届けなかった。 */
export type UserInputResult = "ok" | "not_running" | "locked";

export interface Core {
  /** session を登録する（冪等）。登録済みの session だけ output を購読できる。 */
  register(name: string): void;
  /** session をキューごと外し、購読者へ end を送る。 */
  remove(name: string): void;
  has(name: string): boolean;
  /** 出力を 1 チャンクとして積む。付けたチャンク ID を返す。 */
  push(name: string, data: Buffer): number;
  /** push したチャンクを積み置きから取り除く（既に渡した購読者の表示は戻らない。後から繋ぐ者・再生には出ない）。 */
  drop(name: string, id: number): void;
  /** 実行中の wrapper を繋ぐ / 外す。 */
  attach(name: string, sink: CoreSink): void;
  detach(name: string): void;
  running(name: string): boolean;
  /** 入力を wrapper へ渡す。未登録または実行中でなければ false。 */
  input(name: string, data: Buffer): boolean;
  /**
   * 利用者の入力の口（HTTP・GraphQL の入力はこちら）。center 自身の入力（login・first-input・resession）は input を使う。
   * 停止中（input-lock）は届けない。ただし端末の自動応答の列（protocol の terminalAutoRepliesOf）は通す: 入力の全体が自動応答だけならそのまま、混ざっていれば自動応答の部分だけ。
   */
  userInput(name: string, data: Buffer): UserInputResult;
  /** 利用者が端末へ打った入力（端末の自動応答だけの物と、停止中に捨てた物は数えない）の通し番号。書きかけの有無の判定に使う。 */
  userInputCount(name: string): number;
  /** 入力欄に書きかけが在るか（打った文字と消した文字からの見積り。分からない操作が混ざれば在る側）。 */
  userDraft(name: string): boolean;
  /** 見積りを空に戻す（起動）。turn の開始では戻さない（入力欄の文は turn をまたいで残る）。 */
  resetUserDraft(name: string): void;
  /** 利用者の発言（Enter・Tab で送った物）が記録に出た。送った物が在れば true で、順番待ちの印も消す。無ければ何もしない（center の知らせで始まった turn では、入力欄の文は残る）。 */
  consumeUserSubmit(name: string, turnStart?: boolean): boolean;
  /** turn が中断で終わった。順番待ちの文が在れば、入力欄に戻ったので unknown にする。 */
  noteTurnAborted(name: string): void;
  /** center が貼った文が入力欄に残った（Enter を送らなかった）。書きかけの文として覚える。 */
  markLeftover(name: string, text: string): void;
  /** 利用者が最後に Enter を含む入力を送った時刻（無ければ 0）。 */
  userEnterAt(name: string): number;
  /** 利用者が最後に入力した時刻（無ければ 0）。 */
  userInputAt(name: string): number;
  /** サイズを wrapper へ渡して覚える（最後に送った側が勝つ）。未登録または実行中でなければ false。 */
  resize(name: string, cols: number, rows: number): boolean;
  /** 最後に覚えたサイズ（無ければ null）。次の wrapper 起動の初期値に使う。 */
  size(name: string): { cols: number; rows: number } | null;
  /**
   * 購読する。after = 受け取り済みの最後のチャンク ID（無ければ undefined）。
   * 続きが残っていれば after より後のチャンクだけ、残っていない / after が無ければ reset の後に積んである全部を、
   * 同期で listener に渡し、以降は live で渡す。未登録なら null。戻り値は購読解除。
   */
  subscribe(name: string, after: number | undefined, listener: (ev: CoreEvent) => void): (() => void) | null;
  /**
   * 利用者の打鍵を順番どおりに溜める（center が端末に貼ってから Enter を書き終えるまでの短い間）。端末の自動応答だけの入力と resize は止めない。
   * maxMs を過ぎたら自動で流す（expired() が true）。実行中でない・既に溜めている時は null。
   */
  holdUserInput?(name: string, maxMs: number): InputHold | null;
}

export interface InputHold {
  /** 上限を過ぎて、もう流した。 */
  expired(): boolean;
  /** 溜めた分を流して終える（2 回目以後は何もしない）。afterEnter = center の Enter の後（書きかけは実行中として数える）。dropAll = 流さず捨てる（許可の画面）。戻り値は捨てた件数。 */
  release(o?: { afterEnter?: boolean; dropAll?: boolean }): { dropped: number };
}

interface Queue {
  chunks: { id: number; data: Buffer }[];
  bytes: number;
  nextId: number;
  sink: CoreSink | null;
  size: { cols: number; rows: number } | null;
  listeners: Set<(ev: CoreEvent) => void>;
}

/**
 * 利用者の入力が、入力欄に文字を足すか（書きかけに数えるか）。Esc・Ctrl-C・矢印・Enter だけ・制御文字は足さない。文字・貼り付けは足す。
 * （Esc で中断した後に「書きかけ」と数えると、知らせが端末へ送られず、待機中なのに動き出さない。）
 */
export function addsText(data: Buffer | string): boolean {
  const t = typeof data === "string" ? data : data.toString("utf8");
  if (t.includes("\x1b[200~")) return true;
  const rest = t
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, "") // CSI（矢印・function key・マウス）
    .replace(/\x1b[OP][\x20-\x7e]?/g, "") // SS3
    .replace(/[\x00-\x1f\x7f]/g, ""); // Esc・Ctrl・Enter・Tab・Backspace
  return rest.length > 0;
}

/** 入力欄の書きかけの見積り。文字（書記素）の列と、見積れない操作が混ざったか。 */
export interface DraftEstimate {
  buf: string[];
  unknown: boolean;
  /** 貼り付けが入っている（札になり、Ctrl-U の範囲が見積れない）。buf が空になれば戻す。 */
  pasted?: boolean;
  /** Tab で順番待ちに入れた文が在る（実行中）。中断すると入力欄に戻る。 */
  queued?: boolean;
  /** Enter・Tab で送った物の、記録にまだ出ていない数。 */
  submitted?: number;
  /** 待機中に Tab を押した（送信か無変化）。利用者の発言が記録に出れば、入力欄は空。 */
  tabPending?: boolean;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const graphemes = (t: string): string[] => [...segmenter.segment(t)].map((x) => x.segment);
/** 貼り付けの本文を見積りの要素にする。1000 字を超える貼り付けは札（1 つの塊）になり、Backspace 1 回で全部消えるので 1 要素にする。 */
const pasteItems = (body: string): string[] => (body.length > 1000 ? ["\u0000paste"] : graphemes(body));

/**
 * 利用者の入力 1 回分（複数の key が 1 つに届いても可）を見積りに反映する。codex-cli 0.174.0 の実測に合わせる。
 * 間違えた時に「書きかけ無し」の側へ倒れない事が最優先（倒れると、利用者の文と center の文がつながって送られる）。
 * - 文字・貼り付けで増やす。Backspace は 1 つ（貼り付けの札は 1 回で全部消えるので、多めに残る側）。Ctrl-W は前の 1 語（記号で切れるので、消す量は少なめに見積る）。
 * - Ctrl-U は「カーソルから行頭」。1 行だけと言える時（改行・貼り付け・unknown が混ざっていない）だけ全部消えた事にし、他は unknown。
 * - Ctrl-C は文が在ると言える時だけ空にする（空で待機中なら codex が終了するが、書きかけの見積りは変えない）。
 * - Enter は送信（実行中も割り込みの送信）。Tab は、待機中は送信か無変化（書きかけが在れば unknown）、実行中は順番待ち。
 * - 許可・選択・質問の画面（activity = needs-input）での key は、入力欄を変えない。
 * - 上下矢印・Ctrl-K/P/N/R/Y・F7・Alt+Z・mouse・知らない列は unknown。unknown は Enter・Ctrl-C（文が在る時）・Ctrl-U（1 行だけの時）で戻る。
 */
export function applyDraftInput(st: DraftEstimate, data: Buffer | string, activity?: SessionActivity): void {
  if (activity === "needs-input") return;
  const working = activity === "working";
  const t = typeof data === "string" ? data : data.toString("utf8");
  if (t !== "\t") st.tabPending = false;
  const hasText = (): boolean => st.buf.length > 0 || st.unknown;
  let i = 0;
  while (i < t.length) {
    if (t.startsWith("\x1b[200~", i)) {
      const end = t.indexOf("\x1b[201~", i + 6);
      const body = t.slice(i + 6, end === -1 ? t.length : end);
      if (body.length > 0) {
        st.buf.push(...pasteItems(body));
        st.pasted = true;
      }
      i = end === -1 ? t.length : end + 6;
      continue;
    }
    const c = t[i];
    if (c === "\x1b") {
      const n = t[i + 1];
      if (n === "[") {
        const m = /^\x1b\[[0-9;?<>=]*[ -/]*[@-~]/.exec(t.slice(i));
        const seq = m ? m[0] : t.slice(i);
        i += seq.length;
        // focus の出入りだけは入力欄に影響しない
        if (seq !== "\x1b[I" && seq !== "\x1b[O") st.unknown = true;
        continue;
      }
      if (n === "O") {
        i += 3;
        st.unknown = true;
        continue;
      }
      if (n === "\r" || n === "\n") {
        st.buf.push("\n");
        i += 2;
        continue;
      }
      if (n !== undefined && n >= " ") {
        // Alt+key（Alt+Z の元に戻す・Alt+Backspace など）: 何が起きるか分からない
        st.unknown = true;
        i += 2;
        continue;
      }
      // Esc 単独（1 回でも 2 回でも入力欄は変わらない）
      i += 1;
      continue;
    }
    if (c === "\r") {
      if (hasText()) st.submitted = (st.submitted ?? 0) + 1;
      st.buf = [];
      st.unknown = false;
    } else if (c === "\t") {
      if (working) {
        // 実行中: 文は順番待ちに入る（入力欄からは出る）。unknown の中身は分からないので unknown のまま
        if (hasText()) {
          st.queued = true;
          st.buf = [];
        }
      } else if (hasText()) {
        st.unknown = true; // 待機中: 送信か無変化
        st.tabPending = true;
      }
    } else if (c === "\x15") {
      const single = !st.unknown && !st.pasted && !st.buf.includes("\n");
      if (single) st.buf = [];
      else if (hasText()) st.unknown = true;
    } else if (c === "\x03") {
      if (st.buf.length > 0) {
        st.buf = [];
        st.unknown = false;
      }
    } else if (c === "\x7f" || c === "\x08") {
      st.buf.pop();
    } else if (c === "\x17") {
      // 記号で切れるので、codex より多く消さない: 空白を除き、英数字の連なり 1 つ（無ければ記号 1 つ）
      while (st.buf.length > 0 && /^\s$/.test(st.buf[st.buf.length - 1])) st.buf.pop();
      if (st.buf.length > 0 && /^[A-Za-z0-9_]$/.test(st.buf[st.buf.length - 1])) {
        while (st.buf.length > 0 && /^[A-Za-z0-9_]$/.test(st.buf[st.buf.length - 1])) st.buf.pop();
      } else st.buf.pop();
    } else if (c === "\n") {
      st.buf.push("\n");
    } else if (c < " ") {
      st.unknown = true; // Ctrl-K/P/N/R/Y/A/E など
    } else {
      const g = graphemes(t.slice(i))[0];
      st.buf.push(g);
      i += g.length;
      continue;
    }
    i += 1;
  }
  if (st.buf.length === 0 && !st.unknown) st.pasted = false;
}

export function createCore(opts: { maxBytes?: number; /** 利用者の入力を止めている session か（input-lock の isLocked）。省略時は止めない。 */ inputLocked?: (name: string) => boolean; /** session の作業状態（許可の画面と実行中で key の効きが違う）。省略時は待機中として数える。 */ activityOf?: (name: string) => SessionActivity } = {}): Core {
  const maxBytes = opts.maxBytes ?? CORE_QUEUE_MAX_BYTES;
  const userCounts = new Map<string, number>();
  const drafts = new Map<string, DraftEstimate>();
  const enterAts = new Map<string, number>();
  const inputAts = new Map<string, number>();
  const queues = new Map<string, Queue>();
  const holds = new Map<string, { buf: Buffer[]; sink: CoreSink }>();
  // 端末が替わった（切断・停止・繋ぎ直し）時は、溜めた打鍵を捨てる（次の端末・次の session へ流さない）
  const dropHold = (name: string): void => {
    const h = holds.get(name);
    if (!h) return;
    h.buf.splice(0);
    holds.delete(name);
  };
  const deliverUser = (name: string, sink: CoreSink, data: Buffer, activity?: SessionActivity): void => {
    if (!isTerminalAutoReplyOnly(data) && addsText(data)) userCounts.set(name, (userCounts.get(name) ?? 0) + 1);
    if (!isTerminalAutoReplyOnly(data)) {
      const st = drafts.get(name) ?? { buf: [], unknown: false };
      drafts.set(name, st);
      applyDraftInput(st, data, activity ?? opts.activityOf?.(name));
      const now = Date.now();
      inputAts.set(name, now);
      if (/[\r\n]/.test(data.toString("utf8").replace(/\x1b\[200~[\s\S]*?(\x1b\[201~|$)/g, ""))) enterAts.set(name, now);
    }
    sink.input(data);
    sink.userInput?.(data);
  };

  return {
    register(name) {
      if (queues.has(name)) return;
      queues.set(name, { chunks: [], bytes: 0, nextId: 1, sink: null, size: null, listeners: new Set() });
    },
    remove(name) {
      const q = queues.get(name);
      if (!q) return;
      dropHold(name);
      queues.delete(name);
      q.sink = null;
      for (const l of [...q.listeners]) l({ type: "end" });
      q.listeners.clear();
    },
    has: (name) => queues.has(name),
    push(name, data) {
      const q = queues.get(name);
      if (!q) throw new Error(`未登録の session: ${name}`);
      const id = q.nextId++;
      q.chunks.push({ id, data });
      q.bytes += data.length;
      while (q.bytes > maxBytes && q.chunks.length > 0) q.bytes -= q.chunks.shift()!.data.length;
      for (const l of [...q.listeners]) l({ type: "chunk", id, data });
      return id;
    },
    drop(name, id) {
      const q = queues.get(name);
      if (!q) return;
      const i = q.chunks.findIndex((c) => c.id === id);
      if (i >= 0) q.bytes -= q.chunks.splice(i, 1)[0]!.data.length;
    },
    attach(name, sink) {
      const q = queues.get(name);
      if (q && q.sink !== sink) dropHold(name);
      if (q) q.sink = sink;
    },
    detach(name) {
      const q = queues.get(name);
      dropHold(name);
      if (q) q.sink = null;
    },
    running: (name) => queues.get(name)?.sink != null,
    input(name, data) {
      const sink = queues.get(name)?.sink;
      if (!sink) return false;
      sink.input(data);
      return true;
    },
    userInputCount: (name) => userCounts.get(name) ?? 0,
    userDraft(name) {
      const st = drafts.get(name);
      return !!st && (st.unknown || st.buf.length > 0);
    },
    resetUserDraft: (name) => void drafts.delete(name),
    consumeUserSubmit(name, turnStart = false) {
      const st = drafts.get(name);
      if (!st) return false;
      const had = (st.submitted ?? 0) > 0;
      st.submitted = 0;
      // 順番待ちの文は、次の turn が始まった時に処理される（実行中に Enter で割り込んだ発言の記録では消さない）
      if (turnStart) st.queued = false;
      if (st.tabPending) {
        st.tabPending = false;
        st.buf = [];
        st.unknown = false;
        st.pasted = false;
        return true;
      }
      return had;
    },
    noteTurnAborted(name) {
      const st = drafts.get(name);
      if (st?.queued) {
        st.queued = false;
        st.unknown = true;
      }
    },
    markLeftover(name, text) {
      const st = drafts.get(name) ?? { buf: [], unknown: false };
      drafts.set(name, st);
      st.buf.push(...pasteItems(text));
      st.pasted = true;
    },
    userEnterAt: (name) => enterAts.get(name) ?? 0,
    userInputAt: (name) => inputAts.get(name) ?? 0,
    userInput(name, data) {
      const sink = queues.get(name)?.sink;
      if (!sink) return "not_running";
      if (!opts.inputLocked?.(name)) {
        const h = holds.get(name);
        // 溜めている間は、利用者の打鍵を順番どおりに溜める（数えるのは流した時点）。端末の自動応答だけの入力は止めない
        if (h && !isTerminalAutoReplyOnly(data)) {
          h.buf.push(Buffer.from(data));
          return "ok";
        }
        deliverUser(name, sink, data);
        return "ok";
      }
      const replies = terminalAutoRepliesOf(data);
      if (replies.length === 0) return "locked";
      sink.input(Buffer.from(replies));
      return "ok";
    },
    resize(name, cols, rows) {
      const q = queues.get(name);
      if (!q?.sink) return false;
      q.size = { cols, rows };
      q.sink.resize(cols, rows);
      return true;
    },
    size: (name) => queues.get(name)?.size ?? null,
    subscribe(name, after, listener) {
      const q = queues.get(name);
      if (!q) return null;
      // 先頭の ID（空なら次に付く ID）。after が oldest - 1 以上なら続きが全部残っている。
      // after が最新より先（古い center が付けた ID など）の時も、続きとして扱えないので reset。
      const oldest = q.chunks.length > 0 ? q.chunks[0].id : q.nextId;
      const resumable = after !== undefined && after >= oldest - 1 && after <= q.nextId - 1;
      if (!resumable) listener({ type: "reset" });
      for (const c of q.chunks) {
        if (!resumable || c.id > after!) listener({ type: "chunk", id: c.id, data: c.data });
      }
      q.listeners.add(listener);
      return () => void q.listeners.delete(listener);
    },
    holdUserInput(name, maxMs) {
      const sink0 = queues.get(name)?.sink;
      if (!sink0 || holds.has(name)) return null;
      const h = { buf: [] as Buffer[], sink: sink0 };
      holds.set(name, h);
      let done = false;
      let expired = false;
      const finish = (o: { afterEnter?: boolean; dropAll?: boolean } = {}): { dropped: number } => {
        if (done) return { dropped: 0 };
        done = true;
        clearTimeout(timer);
        if (holds.get(name) === h) holds.delete(name);
        const buf = h.buf.splice(0);
        if (o.dropAll) return { dropped: buf.length };
        for (const data of buf) {
          const sink = queues.get(name)?.sink;
          // 溜め始めた時の端末でなければ流さない（次の session へ流さない）
          if (!sink || sink !== h.sink) return { dropped: 0 };
          deliverUser(name, sink, data, o.afterEnter ? "working" : undefined);
        }
        return { dropped: 0 };
      };
      const timer = setTimeout(() => {
        expired = true;
        finish();
      }, maxMs);
      return { expired: () => expired, release: (o) => finish(o) };
    },
  };
}

/**
 * 記録に出た発言が「利用者の送信が処理された物」かを、本文で決めて、書きかけの数えを戻す（consumeUserSubmit）。
 * center が入れた文（知らせ・再送・nudge・依頼・承認・起動の指示。渡した本文の控えと一致する物）は戻さない。文の頭の形では決めない。
 * 「残った文 + 利用者の文」は控えと一致しないので利用者の発言。
 * deferBody = turn-started の時点で本文が分からない部品（codex）。turn-started では戻さず、user-message の本文が来てから決める。本文が来ないまま turn が終われば戻さない。
 */
export interface SubmitTracker {
  centerWrote(text: string): void;
  /** true = 書きかけの見積りを戻した。 */
  turnStarted(): boolean;
  userMessage(text: string): boolean;
  turnEnded(): void;
}

export function createSubmitTracker(core: Pick<Core, "consumeUserSubmit">, name: string, deferBody: boolean, initial: string[] = []): SubmitTracker {
  const bodies = [...initial];
  let pending = false;
  return {
    centerWrote(text) {
      bodies.push(text);
      if (bodies.length > 64) bodies.shift();
    },
    turnStarted() {
      if (deferBody) {
        pending = true;
        return false;
      }
      return core.consumeUserSubmit(name, true);
    },
    userMessage(text) {
      const afterStart = pending;
      pending = false;
      const t = text.trim();
      const i = bodies.findIndex((b) => b.trim() === t);
      if (i >= 0) {
        bodies.splice(i, 1);
        return false;
      }
      return core.consumeUserSubmit(name, afterStart);
    },
    turnEnded() {
      pending = false;
    },
  };
}
