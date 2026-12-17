/**
 * JAI bridge 用の JSON Lines transport 基盤。
 * bridge の実際のイベント仕様はここでは仮定しない。認証・ツール実行も行わない。
 * stdout は UTF-8 の JSON object + LF のみとし、診断は別 stream に分離する。
 */
export const JAI_JSONL_MAX_BYTES = 1024 * 1024;

export type JaiJsonlErrorCode = "invalid_json" | "invalid_utf8" | "invalid_object" | "frame_too_large" | "incomplete_frame" | "closed";

/** 入力内容（秘密値を含み得る）を error の文や cause に載せない。 */
export class JaiJsonlError extends Error {
  constructor(readonly code: JaiJsonlErrorCode) {
    super(`JAI JSONL transport: ${code}`);
    this.name = "JaiJsonlError";
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function checkLimit(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError("maxBytes must be a positive safe integer");
}

/** JSON object を LF 終端の frame にする。上限は LF を除く UTF-8 byte 数。 */
export function encodeJaiJsonl(value: Record<string, unknown>, maxBytes = JAI_JSONL_MAX_BYTES): Buffer {
  checkLimit(maxBytes);
  if (!isObject(value)) throw new JaiJsonlError("invalid_object");
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    throw new JaiJsonlError("invalid_json");
  }
  if (text === undefined) throw new JaiJsonlError("invalid_object");
  // toJSON が object 以外を返す場合も、受信側と同じ規則で拒否する。
  if (!isObject(JSON.parse(text))) throw new JaiJsonlError("invalid_object");
  const frame = Buffer.from(text, "utf8");
  if (frame.length > maxBytes) throw new JaiJsonlError("frame_too_large");
  return Buffer.concat([frame, Buffer.from("\n")]);
}

/**
 * 任意の byte 境界で届く stdout を frame に戻す。CRLF も受ける（CR は上限に含む）。
 * 不正な frame・上限超過・途中 EOF は fail closed。以降の入力は受け付けない。
 * schema・version・request ID などの意味検証は、別の契約検証層の責務。
 */
export class JaiJsonlDecoder {
  private parts: Buffer[] = [];
  private bytes = 0;
  private closed = false;
  private readonly decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

  constructor(private readonly maxBytes = JAI_JSONL_MAX_BYTES) {
    checkLimit(maxBytes);
  }

  private fail(code: JaiJsonlErrorCode): never {
    this.closed = true;
    this.parts = [];
    this.bytes = 0;
    throw new JaiJsonlError(code);
  }

  push(chunk: Uint8Array): Record<string, unknown>[] {
    if (this.closed) throw new JaiJsonlError("closed");
    const out: Record<string, unknown>[] = [];
    let start = 0;
    for (let i = 0; i <= chunk.length; i++) {
      const end = i === chunk.length;
      if (!end && chunk[i] !== 10) continue;
      const length = i - start;
      if (this.bytes + length > this.maxBytes) this.fail("frame_too_large");
      if (length) this.parts.push(Buffer.from(chunk.subarray(start, i)));
      this.bytes += length;
      start = i + 1;
      if (end) break;
      const frame = Buffer.concat(this.parts, this.bytes);
      this.parts = [];
      this.bytes = 0;
      let text: string;
      try {
        text = this.decoder.decode(frame);
      } catch {
        this.fail("invalid_utf8");
      }
      let value: unknown;
      try {
        value = JSON.parse(text!);
      } catch {
        this.fail("invalid_json");
      }
      if (!isObject(value)) this.fail("invalid_object");
      out.push(value);
    }
    return out;
  }

  /** EOF。LF の無い末尾を成功として扱わない。 */
  finish(): void {
    if (this.closed) throw new JaiJsonlError("closed");
    if (this.bytes) this.fail("incomplete_frame");
    this.closed = true;
  }
}
