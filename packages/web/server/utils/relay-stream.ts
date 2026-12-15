import { PassThrough, type Readable } from "node:stream";

/** center の応答が無音のまま続けて良い上限。center の SSE は 12〜15 秒ごとに comment を流す（その 4 倍強）。 */
export const RELAY_IDLE_MS = 60_000;

/**
 * center の応答をブラウザへ流す stream にする。center 側が終わった・切れた・error になった・無音が続いた時は、
 * ブラウザへの応答を必ず閉じる（閉じれば購読は繋ぎ直す）。ブラウザが切った時（返す close）は center 側も閉じる。
 * `idleMs` が 0 以下なら無音の上限を置かない。
 */
export function relayStream(src: Readable, closeSrc: () => void, idleMs: number = RELAY_IDLE_MS): { body: PassThrough; close: () => void } {
  const out = new PassThrough();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!out.destroyed && !out.writableEnded) out.end();
  };
  const arm = () => {
    if (idleMs <= 0) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      closeSrc();
      finish();
    }, idleMs);
    timer.unref?.();
  };
  src.on("data", (c) => {
    arm();
    if (!out.write(c)) {
      src.pause();
      out.once("drain", () => src.resume());
    }
  });
  src.on("end", finish);
  src.on("error", finish);
  src.on("close", finish);
  out.on("close", () => {
    if (timer) clearTimeout(timer);
    closeSrc();
  });
  arm();
  return { body: out, close: () => { if (timer) clearTimeout(timer); closeSrc(); out.destroy(); } };
}
