/**
 * codex の端末の出力から、状態の列（OSC 7501）と題名（OSC 0 / 2）を読む。
 * どちらも codex が安定を約束した形ではない（0.174.0 で確かめた）。知らない形は捨てる（event にしない）。
 */

const ESC = 0x1b;
const BEL = 0x07;
const CAN = 0x18;
const SUB = 0x1a;

/** 1 つの列で持つ byte の上限。読む列（状態・題名）は 200 byte に届かない。超えた列は、終わりまで読み飛ばす。 */
export const MAX_OSC_BYTES = 4096;

export interface OscScanner {
  /** 完結した OSC の中身（`ESC ]` と終わりの印を除いた文字列）を、来た順に返す。列がどこで分かれて届いても同じ結果になる。 */
  feed(chunk: Uint8Array): string[];
  reset(): void;
}

/** 終わりの印は BEL と `ESC \`。C1 の ST（0x9c）は UTF-8 の文字の途中に現れるので見ない。CAN・SUB と、`ESC \` 以外の ESC は列の打ち切り。 */
export function createOscScanner(): OscScanner {
  let mode: "ground" | "esc" | "osc" | "osc-esc" = "ground";
  let held: number[] = [];
  let tooLong = false;

  const open = (): void => {
    mode = "osc";
    held = [];
    tooLong = false;
  };
  const close = (out: string[]): void => {
    if (!tooLong) out.push(Buffer.from(held).toString("utf8"));
    mode = "ground";
    held = [];
  };

  return {
    feed(chunk) {
      const out: string[] = [];
      for (let i = 0; i < chunk.length; i++) {
        if (mode === "ground") {
          i = chunk.indexOf(ESC, i);
          if (i < 0) break;
          mode = "esc";
          continue;
        }
        const b = chunk[i]!;
        if (mode === "osc-esc" && b === 0x5c) close(out);
        else if (mode === "esc" || mode === "osc-esc") {
          held = [];
          if (b === 0x5d) open();
          else mode = b === ESC ? "esc" : "ground";
        } else if (b === BEL) close(out);
        else if (b === ESC) mode = "osc-esc";
        else if (b === CAN || b === SUB) {
          mode = "ground";
          held = [];
        } else if (held.length < MAX_OSC_BYTES) held.push(b);
        else {
          tooLong = true;
          held = [];
        }
      }
      return out;
    },
    reset() {
      mode = "ground";
      held = [];
      tooLong = false;
    },
  };
}

export type CodexStatus = "idle" | "working" | "blocked" | "done" | "error";

export type CodexScreenSignal =
  /** id = 本体の外の確認（`startup/trust` など）の印。null = 会話の画面。clear = 出していた状態を消した。 */
  | { type: "status"; id: string | null; state: CodexStatus | "clear"; kind: string | null }
  /** 題名に出た会話の id（先頭の 29 文字。全部出ていれば 36 文字）。 */
  | { type: "thread"; idPrefix: string };

const STATES: ReadonlySet<string> = new Set(["idle", "working", "blocked", "done", "error", "clear"]);
/** `-c 'tui.terminal_title=["run-state","thread-id"]'` の題名（`Ready | 01234567-89ab-7cde-8f01-23456...`）の末尾。 */
const TITLE_ID = /(?:^|\s)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-(?:[0-9a-f]{12}|[0-9a-f]{5,11}(?=\.\.\.|…)))(?:\.\.\.|…)?$/;

/** OSC の中身 1 つを読む。純粋。関係の無い列・知らない形は null。 */
export function parseCodexOsc(body: string): CodexScreenSignal | null {
  const sep = body.indexOf(";");
  if (sep < 0) return null;
  const code = body.slice(0, sep);
  const data = body.slice(sep + 1);
  if (code === "0" || code === "2") {
    const m = TITLE_ID.exec(data.trim());
    return m ? { type: "thread", idPrefix: m[1]! } : null;
  }
  if (code !== "7501") return null;
  const f = new Map<string, string>();
  for (const part of data.split(":")) {
    const eq = part.indexOf("=");
    if (eq > 0) f.set(part.slice(0, eq), part.slice(eq + 1));
  }
  const state = f.get("state");
  if (state === undefined || !STATES.has(state)) return null;
  const app = f.get("app");
  if (app !== undefined && app !== "codex") return null; // codex が端末を貸した別の program の列
  return { type: "status", id: f.get("id") ?? null, state: state as CodexStatus | "clear", kind: f.get("kind") ?? null };
}
