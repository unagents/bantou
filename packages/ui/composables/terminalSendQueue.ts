// Pure part of what the terminal view sends to the center (no Nuxt / Tauri imports, so a node spec can import it).
//
// Each send is one GraphQL mutation = one HTTP request. Sent per keystroke and all at once, a busy center piles them up
// (the input lags) and nothing keeps their order. Here they go one at a time, in the order they were made, and what is
// typed while one is on its way is joined into the next one.

/**
 * How long the first input after a pause waits for more before it is sent. Keys typed by hand are tens of ms apart, so
 * this joins no two of them; it joins what one action makes in several pieces within the same moment (a paste xterm
 * hands over in parts, an IME commit, our shift+enter bytes next to xterm's own, mouse reports). 5 ms is under a third
 * of a frame (16 ms), far below a delay that can be felt, and just above the 4 ms a browser gives a nested timer anyway.
 */
export const INPUT_BATCH_MS = 5;
/**
 * Inputs are joined up to this many bytes per request (the center refuses a body over 4 MB; a request this small is also
 * answered quickly). One input larger than this (a big paste) still goes alone and whole, as before.
 */
export const INPUT_BATCH_MAX_BYTES = 64 * 1024;

export type TerminalSend =
  | { kind: "input"; session: string; bytes: Uint8Array }
  | { kind: "resize"; session: string; cols: number; rows: number };

export interface TerminalSendQueueOptions {
  /** One request. The next one starts only after this settles. */
  send: (item: TerminalSend) => Promise<void>;
  onSent?: (item: TerminalSend) => void;
  /** A failed request: `item` is what did not arrive (it is not sent again: the center may have taken it). */
  onError: (item: TerminalSend, error: unknown) => void;
  delayMs?: number;
  maxBytes?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
}

type Pending = { kind: "input"; session: string; chunks: Uint8Array[]; size: number } | Extract<TerminalSend, { kind: "resize" }>;

function join(chunks: Uint8Array[], size: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/**
 * Sends inputs and resizes in the order of `push`, one request at a time.
 * - Inputs are joined only with the input right before them in the line, and only for the same session: nothing moves
 *   past a resize or past an input of another session, and what was typed for a session is never sent to another one
 *   (after a switch the rest for the session left still goes to that session, before anything for the new one).
 * - A failure is reported and the line goes on; nothing is dropped without `onError`.
 */
export function createTerminalSendQueue(o: TerminalSendQueueOptions): { push(item: TerminalSend): void; idle(): boolean } {
  const delayMs = o.delayMs ?? INPUT_BATCH_MS;
  const maxBytes = o.maxBytes ?? INPUT_BATCH_MAX_BYTES;
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const line: Pending[] = [];
  let busy = false;
  let waiting = false;

  async function drain() {
    busy = true;
    for (let next = line.shift(); next; next = line.shift()) {
      const item: TerminalSend = next.kind === "input" ? { kind: "input", session: next.session, bytes: join(next.chunks, next.size) } : next;
      try {
        await o.send(item);
        o.onSent?.(item);
      } catch (e) {
        o.onError(item, e);
      }
    }
    busy = false;
  }

  return {
    push(item) {
      if (item.kind === "input") {
        if (item.bytes.length === 0) return;
        const last = line.at(-1);
        if (last?.kind === "input" && last.session === item.session && last.size + item.bytes.length <= maxBytes) {
          last.chunks.push(item.bytes);
          last.size += item.bytes.length;
        } else line.push({ kind: "input", session: item.session, chunks: [item.bytes], size: item.bytes.length });
      } else line.push(item);
      // While a request is on its way the line is taken up when it settles (no further wait: the request was the wait).
      if (busy || waiting) return;
      waiting = true;
      setTimer(() => {
        waiting = false;
        void drain();
      }, delayMs);
    },
    idle: () => !busy && !waiting && line.length === 0,
  };
}
