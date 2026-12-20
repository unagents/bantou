// Reading a request body with a cap, before it is all in memory. Framework independent (a Node `IncomingMessage`).

import type { IncomingMessage, ServerResponse } from "node:http";

export const MAX_BODY_BYTES = 1024 * 1024;
/** After the cap is passed, this many bytes (a multiple of the cap) are read and dropped so the 413 can still be answered. */
const DRAIN_FACTOR = 4;

/** The most time spent dropping an unread body so the refusal can still reach the client. */
const DRAIN_MS = 5000;
/** No byte for this long: the client is not sending the body (it waits for the answer), so answer now. */
const DRAIN_IDLE_MS = 300;

export type BodyRead = { ok: true; text: string } | { ok: false };
export type BytesRead = { ok: true; bytes: Buffer } | { ok: false };

/**
 * `Content-Length` over the cap: not kept (the body is only dropped, see drainBody). Otherwise the chunks are counted while they arrive: when the cap is
 * passed nothing is kept any more, the rest is dropped up to `cap * 4`, then reading stops (the answer carries
 * `Connection: close`). Memory use stays at the cap.
 */
export async function readBodyLimited(req: IncomingMessage, max = MAX_BODY_BYTES): Promise<BodyRead> {
  const r = await readBytesLimited(req, max);
  return r.ok ? { ok: true, text: r.bytes.toString("utf8") } : { ok: false };
}

/**
 * Drop the body that was refused without keeping it: up to `max * 4` bytes, `DRAIN_MS`, or a pause of `DRAIN_IDLE_MS` without bytes, whichever comes first.
 * Closing a connection with an unread body makes the OS reset it, and the client then loses the 413/415 that was
 * already sent. Resolves when the body ended, the connection went away, or a bound was reached (never throws).
 */
export function drainBody(req: IncomingMessage, max = MAX_BODY_BYTES): Promise<void> {
  if (req.complete || req.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    let total = 0;
    const timer = setTimeout(done, DRAIN_MS);
    let idle = setTimeout(done, DRAIN_IDLE_MS);
    function done() {
      clearTimeout(timer);
      clearTimeout(idle);
      req.off("data", onData);
      req.off("end", done);
      req.off("error", done);
      req.off("close", done);
      req.pause();
      resolve();
    }
    function onData(c: Buffer | string) {
      total += typeof c === "string" ? Buffer.byteLength(c) : c.length;
      clearTimeout(idle);
      idle = setTimeout(done, DRAIN_IDLE_MS);
      if (total > max * DRAIN_FACTOR) done();
    }
    req.on("data", onData);
    req.on("end", done);
    req.on("error", done);
    req.on("close", done);
  });
}

/**
 * A refusal that is answered without reading the body: once the answer is out, the unread rest is dropped for at most `LINGER_MS` / `max * 4` bytes
 * (so the OS does not reset the connection with the answer still on its way), then the connection is cut. One connection is held for `LINGER_MS` at most.
 */
const LINGER_MS = 5000;
export function lingerAfterAnswer(req: IncomingMessage, res: ServerResponse, max = MAX_BODY_BYTES): void {
  if (req.complete || req.destroyed) return;
  const socket = req.socket;
  let total = 0;
  const cut = () => {
    clearTimeout(timer);
    req.off("data", onData);
    if (!socket.destroyed) socket.destroy();
  };
  const timer = setTimeout(cut, LINGER_MS);
  timer.unref();
  const onData = (c: Buffer | string) => {
    total += typeof c === "string" ? Buffer.byteLength(c) : c.length;
    if (total > max * DRAIN_FACTOR) cut();
  };
  const start = () => {
    req.on("data", onData);
    req.once("end", () => {
      clearTimeout(timer);
      req.off("data", onData);
    });
    req.once("close", () => clearTimeout(timer));
    req.resume();
  };
  if (res.writableFinished) start();
  else res.once("finish", start);
}

/** `readBodyLimited` for a binary body (an upload): the same limits, the bytes as they are. */
export function readBytesLimited(req: IncomingMessage, max = MAX_BODY_BYTES, opts: { lingering?: boolean } = {}): Promise<BytesRead> {
  const len = Number(req.headers["content-length"]);
  // lingering: the caller answers at once and drops the rest after the answer is out (lingerAfterAnswer), so a slow sender sees the refusal early
  if (Number.isFinite(len) && len > max) return opts.lingering ? Promise.resolve({ ok: false }) : drainBody(req, max).then(() => ({ ok: false }));
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let over = false;
    const done = (r: BytesRead) => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("close", onClose);
      resolve(r);
    };
    const onData = (c: Buffer | string) => {
      total += typeof c === "string" ? Buffer.byteLength(c) : c.length;
      if (total > max) {
        over = true;
        chunks.length = 0;
        if (total > max * DRAIN_FACTOR) {
          req.pause();
          done({ ok: false });
        }
        return;
      }
      chunks.push(typeof c === "string" ? Buffer.from(c) : c);
    };
    const onEnd = () => done(over ? { ok: false } : { ok: true, bytes: Buffer.concat(chunks) });
    const onError = () => done({ ok: false });
    // closed before the whole body came (the client went away): not a body
    const onClose = () => done(over || !req.complete ? { ok: false } : { ok: true, bytes: Buffer.concat(chunks) });
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("close", onClose);
  });
}
