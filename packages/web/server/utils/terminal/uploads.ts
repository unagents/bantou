import { randomBytes } from "node:crypto";

/**
 * 分割 upload の置き場（memory）。relay の 1 回 256KiB の上限を越える画像を、192KiB 以下の部分で受けて 1 つにする。
 * memory に置く理由: 止まった物は 5 分の timer で必ず捨てられ、process が落ちれば残り物が無い（file だと残る）。
 */
export const PART_MAX_BYTES = 192 * 1024;
export const UPLOAD_MAX_BYTES = 20 * 1024 * 1024;
export const UPLOAD_TTL_MS = 5 * 60 * 1000;
export const UPLOAD_MAX_PER_OWNER = 3;
export const UPLOAD_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
/** 揃った後、遅れて届いた同じ部分の再送に同じ結果を返すために結果だけ持つ時間 */
export const DONE_KEEP_MS = 60 * 1000;

export class UploadError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

interface Upload {
  id: string;
  owner: string;
  session: string;
  type: string;
  size: number;
  partSize: number;
  count: number;
  parts: Map<number, Buffer>;
  expires: number;
  /** 揃って assemble 後に走らせる 1 回だけの送信（再送もこの結果を待つ） */
  result?: Promise<unknown>;
  /** result が終わるまで true。待っている間は期限切れで捨てない */
  pending?: boolean;
}

export type Now = () => number;

export class UploadStore {
  private readonly uploads = new Map<string, Upload>();
  constructor(private readonly now: Now = Date.now) {}

  private sweep(): void {
    const t = this.now();
    for (const [id, u] of this.uploads) if (u.expires <= t && !u.pending) this.uploads.delete(id);
  }

  /** 保持中の量（宣言した大きさの合計。終わった物は bytes を持たない） */
  private reserved(): number {
    let n = 0;
    for (const u of this.uploads.values()) if (!u.result) n += u.size;
    return n;
  }

  get active(): number {
    this.sweep();
    return this.uploads.size;
  }

  begin(owner: string, session: string, spec: { type: unknown; size: unknown; partSize: unknown }): { id: string; partSize: number; count: number } {
    this.sweep();
    const { type, size, partSize } = spec;
    if (typeof type !== "string" || typeof size !== "number" || typeof partSize !== "number" || !Number.isInteger(size) || !Number.isInteger(partSize)) {
      throw new UploadError(400, "type・size・partSize が要る");
    }
    if (size <= 0) throw new UploadError(400, "空のファイル");
    if (size > UPLOAD_MAX_BYTES) throw new UploadError(413, "20MB を超えている（1 枚 20MB まで）");
    if (partSize <= 0 || partSize > PART_MAX_BYTES) throw new UploadError(400, "部分の大きさが合わない");
    const mine = [...this.uploads.values()].filter((u) => u.owner === owner && !u.result).length;
    if (mine >= UPLOAD_MAX_PER_OWNER) throw new UploadError(429, "同時に送れる画像の数を越えた。少し待ってください");
    if (this.reserved() + size > UPLOAD_MAX_TOTAL_BYTES) throw new UploadError(503, "今は混み合っている。少し待ってからもう一度");
    const id = randomBytes(24).toString("base64url");
    const count = Math.ceil(size / partSize);
    this.uploads.set(id, { id, owner, session, type, size, partSize, count, parts: new Map(), expires: this.now() + UPLOAD_TTL_MS });
    setTimeout(() => this.sweep(), UPLOAD_TTL_MS + 50).unref();
    return { id, partSize, count };
  }

  private get(owner: string, session: string, id: string): Upload {
    this.sweep();
    const u = this.uploads.get(id);
    // 別の利用者・別の session の id は「無い」と同じに見せる
    if (!u || u.owner !== owner || u.session !== session) throw new UploadError(404, "この upload は無い（期限切れかもしれない）");
    return u;
  }

  /**
   * 部分を足す。同じ番号の再送は同じ中身で置き直すだけ。揃ったら（最初に揃えた 1 回だけ）finish(type, bytes) を走らせ、
   * 揃った後の再送・同時の他の部分の応答もその 1 つの結果を待つ。揃っていなければ undefined。
   */
  async put<T>(owner: string, session: string, id: string, index: number, body: Buffer, finish: (type: string, bytes: Buffer) => Promise<T>): Promise<{ done: false; received: number; count: number } | { done: true; value: T }> {
    const u = this.get(owner, session, id);
    if (!Number.isInteger(index) || index < 0 || index >= u.count) throw new UploadError(400, "部分の番号が合わない");
    const want = index === u.count - 1 ? u.size - u.partSize * (u.count - 1) : u.partSize;
    if (body.length !== want) throw new UploadError(400, "部分の大きさが合わない");
    if (u.result) return { done: true, value: (await u.result) as T };
    u.parts.set(index, body);
    if (u.parts.size < u.count) return { done: false, received: u.parts.size, count: u.count };
    const whole = Buffer.concat([...Array(u.count).keys()].map((i) => u.parts.get(i)!));
    u.parts.clear();
    const run = finish(u.type, whole);
    u.result = run;
    u.pending = true;
    try {
      return { done: true, value: await run };
    } catch (e) {
      // 失敗は持たない: この upload を捨てる（同時に待っていた物は同じ理由を受け取る。やり直しは新しい upload から）
      this.uploads.delete(u.id);
      throw e;
    } finally {
      u.pending = false;
      // 成功した結果は、遅れて届いた同じ部分の再送の為に短い間だけ持つ（終わってから数える）
      u.expires = this.now() + DONE_KEEP_MS;
      setTimeout(() => this.sweep(), DONE_KEEP_MS + 50).unref();
    }
  }

  drop(id: string): void {
    this.uploads.delete(id);
  }
}
