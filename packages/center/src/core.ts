/**
 * core: master-cap session の pty 出力のキューと、入力・サイズ変更の受け口。
 * center プロセスの中のモジュール（MCP の窓口とは独立）。HTTP への公開は http.ts が担う。
 */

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
  /** 見積りを空に戻す（次の turn の開始・起動）。 */
  resetUserDraft(name: string): void;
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
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const graphemes = (t: string): string[] => [...segmenter.segment(t)].map((x) => x.segment);

/**
 * 利用者の入力 1 回分（複数の key が 1 つに届いても可）を見積りに反映する。
 * 文字・貼り付けで増やし、Backspace(0x7f/0x08)で 1 つ、Ctrl-W で直前の語、Ctrl-U / Ctrl-C で全部、Enter で空にする（送信）。
 * Alt+Enter・Ctrl-J は改行 1 文字。Esc 2 回・矢印・Tab・mouse・その他の制御は、位置や中身が分からないので unknown（書きかけ在りの側）。
 * unknown は Enter・Ctrl-U・Ctrl-C・次の turn の開始で戻る。
 */
export function applyDraftInput(st: DraftEstimate, data: Buffer | string): void {
  const t = typeof data === "string" ? data : data.toString("utf8");
  let i = 0;
  let lastEsc = false;
  while (i < t.length) {
    if (t.startsWith("\x1b[200~", i)) {
      const end = t.indexOf("\x1b[201~", i + 6);
      const body = t.slice(i + 6, end === -1 ? t.length : end);
      st.buf.push(...graphemes(body));
      i = end === -1 ? t.length : end + 6;
      lastEsc = false;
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
        lastEsc = false;
        continue;
      }
      if (n === "O") {
        i += 3;
        st.unknown = true;
        lastEsc = false;
        continue;
      }
      if (n === "\r" || n === "\n") {
        st.buf.push("\n");
        i += 2;
        lastEsc = false;
        continue;
      }
      if (n !== undefined && n >= " ") {
        // Alt+key: 何が起きるか分からない
        st.unknown = true;
        i += 2;
        lastEsc = false;
        continue;
      }
      if (lastEsc) st.unknown = true;
      lastEsc = true;
      i += 1;
      continue;
    }
    lastEsc = false;
    if (c === "\r") {
      st.buf = [];
      st.unknown = false;
    } else if (c === "\x15" || c === "\x03") {
      st.buf = [];
      st.unknown = false;
    } else if (c === "\x7f" || c === "\x08") {
      st.buf.pop();
    } else if (c === "\x17") {
      while (st.buf.length > 0 && /^\s$/.test(st.buf[st.buf.length - 1])) st.buf.pop();
      while (st.buf.length > 0 && !/^\s$/.test(st.buf[st.buf.length - 1])) st.buf.pop();
    } else if (c === "\n") {
      st.buf.push("\n");
    } else if (c < " ") {
      st.unknown = true; // Tab・Ctrl-A/E/K など
    } else {
      const g = graphemes(t.slice(i))[0];
      st.buf.push(g);
      i += g.length;
      continue;
    }
    i += 1;
  }
}

export function createCore(opts: { maxBytes?: number; /** 利用者の入力を止めている session か（input-lock の isLocked）。省略時は止めない。 */ inputLocked?: (name: string) => boolean } = {}): Core {
  const maxBytes = opts.maxBytes ?? CORE_QUEUE_MAX_BYTES;
  const userCounts = new Map<string, number>();
  const drafts = new Map<string, DraftEstimate>();
  const enterAts = new Map<string, number>();
  const inputAts = new Map<string, number>();
  const queues = new Map<string, Queue>();

  return {
    register(name) {
      if (queues.has(name)) return;
      queues.set(name, { chunks: [], bytes: 0, nextId: 1, sink: null, size: null, listeners: new Set() });
    },
    remove(name) {
      const q = queues.get(name);
      if (!q) return;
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
    attach(name, sink) {
      const q = queues.get(name);
      if (q) q.sink = sink;
    },
    detach(name) {
      const q = queues.get(name);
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
    userEnterAt: (name) => enterAts.get(name) ?? 0,
    userInputAt: (name) => inputAts.get(name) ?? 0,
    userInput(name, data) {
      const sink = queues.get(name)?.sink;
      if (!sink) return "not_running";
      if (!opts.inputLocked?.(name)) {
        if (!isTerminalAutoReplyOnly(data) && addsText(data)) userCounts.set(name, (userCounts.get(name) ?? 0) + 1);
        if (!isTerminalAutoReplyOnly(data)) {
          const st = drafts.get(name) ?? { buf: [], unknown: false };
          drafts.set(name, st);
          applyDraftInput(st, data);
          const now = Date.now();
          inputAts.set(name, now);
          if (/[\r\n]/.test(data.toString("utf8").replace(/\x1b\[200~[\s\S]*?(\x1b\[201~|$)/g, ""))) enterAts.set(name, now);
        }
        sink.input(data);
        sink.userInput?.(data);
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
  };
}
