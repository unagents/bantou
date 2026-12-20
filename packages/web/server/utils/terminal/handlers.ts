import {
  createError,
  defineEventHandler,
  getHeader,
  getRouterParam,
  setResponseHeader,
  type EventHandler,
  type H3Event,
} from "h3";
import {
  MAX_ATTACHMENT_BYTES,
  lingerAfterAnswer,
  MAX_BODY_BYTES,
  TerminalError,
  checkSessionName,
  readBytesLimited,
  sniffType,
  type CenterClient,
} from "bantou-center-client";
import { PART_MAX_BYTES, UploadError, type UploadStore } from "./uploads";

/** 薄い route の本体。検査は center-client（と center）が行い、ここは HTTP への写しだけ。 */

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** TerminalError → HTTP。4xx はそのまま（center の 401/403 は center への認証の問題でブラウザの問題ではないので 502）、それ以外（到達不可・接続先なし・5xx）は 502。文は scrub 済みで、さらに center-client の redactor を通す。 */
export async function toHttpError(c: CenterClient, e: unknown) {
  if (e instanceof TerminalError) {
    const s = e.status;
    const code = s !== undefined && s >= 400 && s < 500 && s !== 401 && s !== 403 ? s : 502;
    return createError({ statusCode: code, statusMessage: code === 502 ? "center_error" : "request_refused", data: { error: await c.safeText(e.message) } });
  }
  return createError({ statusCode: 500, statusMessage: "terminal_error" });
}

async function sessionName(c: CenterClient, event: H3Event): Promise<string> {
  try {
    return checkSessionName(getRouterParam(event, "name"));
  } catch (e) {
    throw await toHttpError(c, e);
  }
}

/** body を center-client の readBytesLimited で受ける（上限は受信中に守る。Content-Length 超過は読まずに 413）。413 の応答は接続を閉じる。 */
async function readBytes413(event: H3Event, max: number): Promise<Buffer> {
  const r = await readBytesLimited(event.node.req, max, { lingering: true });
  if (r.ok) return r.bytes;
  // the answer goes out first; the unread rest is dropped after it (bounded), then the connection is cut
  lingerAfterAnswer(event.node.req, event.node.res, max);
  throw createError({ statusCode: 413, statusMessage: "too_large" });
}

async function readJsonBody(event: H3Event): Promise<Record<string, unknown>> {
  const raw = (await readBytes413(event, MAX_BODY_BYTES)).toString("utf8");
  if (raw === "") throw createError({ statusCode: 400, statusMessage: "bad_request", data: { error: "body が無い" } });
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v === "object" && v !== null && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // fallthrough
  }
  throw createError({ statusCode: 400, statusMessage: "bad_request", data: { error: "body は JSON object" } });
}

/** 端末の道（output / input / resize）は 0.1.102 で終わった。古い phone・PWA が失敗で止まらない様に、route は残して案内の 1 行を返す。 */
export const TERMINAL_GONE_NOTICE = "端末の表示は終わりました。center と画面を更新して、会話の画面を使ってください";

export function createTerminalGoneHandler(): EventHandler {
  return defineEventHandler((event) => {
    setResponseHeader(event, "cache-control", "no-store");
    return { ok: false, notice: TERMINAL_GONE_NOTICE };
  });
}

function imageType(event: H3Event): string {
  const type = (getHeader(event, "content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!IMAGE_TYPES.has(type)) throw createError({ statusCode: 415, statusMessage: "unsupported_media_type", data: { error: "png / jpeg / gif / webp のみ" } });
  return type;
}

/** 型の検査（先頭 bytes）と center への中継。1 枚の道も分割の道も、揃った 1 つをここへ渡す。 */
async function deliver(c: CenterClient, name: string, type: string, body: Buffer) {
  if (body.length === 0) throw createError({ statusCode: 400, statusMessage: "bad_request", data: { error: "空のファイル" } });
  const data = new Uint8Array(body);
  if (sniffType(data) !== type) throw createError({ statusCode: 415, statusMessage: "unsupported_media_type", data: { error: "画像の型が違う" } });
  try {
    // 保存した画像は次の発言の添付（attached の id）になる（pty への打鍵は無い）
    const got = await c.redactor.value(await c.attachments.attachBytes(name, [{ name: "image", data }]));
    // 断りの文（center への接続の error の原文が入りうる）は address を含まない形に
    const out = { saved: got.saved, errors: await Promise.all(got.errors.map((m) => c.safeText(m))), ...(got.attached ? { attached: got.attached } : {}) };
    if (out.saved.length === 0) throw createError({ statusCode: 502, statusMessage: "center_error", data: out });
    return out;
  } catch (e) {
    if (e && typeof e === "object" && "statusCode" in e) throw e;
    throw await toHttpError(c, e);
  }
}

/** 画像 1 枚（body がそのまま bytes）。型は Content-Type と先頭 bytes の両方で見る。20MB 超は読む途中で 413。 */
export function createAttachmentsHandler(getClient: () => CenterClient): EventHandler {
  return defineEventHandler(async (event) => {
    const c = getClient();
    const name = await sessionName(c, event);
    let type: ReturnType<typeof imageType>;
    try {
      type = imageType(event);
    } catch (e) {
      // 型違い（415）も、先に答え、答えた後に読まない本文を（上限つきで）捨てる（捨てずに閉じると、断りの応答が利用者に届かない事がある）
      lingerAfterAnswer(event.node.req, event.node.res, MAX_ATTACHMENT_BYTES);
      throw e;
    }
    const body = await readBytes413(event, MAX_ATTACHMENT_BYTES);
    return deliver(c, name, type, body);
  });
}

/** 認証（守り）は全 route の手前で済んでいる。upload の持ち主は守りが積んだ識別（email）。 */
const ownerOf = (event: H3Event): string => event.context.access?.email ?? "";

function uploadError(e: unknown) {
  if (e instanceof UploadError) return createError({ statusCode: e.status, statusMessage: "upload_refused", data: { error: e.message } });
  return e;
}

/** 分割 upload の開始: JSON {type, size, partSize} → {id, partSize, count}。session の検査は 1 枚の口と同じ。 */
export function createUploadBeginHandler(getClient: () => CenterClient, store: UploadStore): EventHandler {
  return defineEventHandler(async (event) => {
    const c = getClient();
    const name = await sessionName(c, event);
    const spec = await readJsonBody(event);
    try {
      return store.begin(ownerOf(event), name, spec as { type: unknown; size: unknown; partSize: unknown });
    } catch (e) {
      throw uploadError(e);
    }
  });
}

/** 部分 1 つ（body がそのまま bytes、192KiB まで）。揃った時の応答は 1 枚の口の応答と同じ。 */
export function createUploadPartHandler(getClient: () => CenterClient, store: UploadStore): EventHandler {
  return defineEventHandler(async (event) => {
    const c = getClient();
    const name = await sessionName(c, event);
    const id = getRouterParam(event, "id") ?? "";
    const index = Number(getRouterParam(event, "index"));
    const body = await readBytes413(event, PART_MAX_BYTES);
    try {
      const r = await store.put(ownerOf(event), name, id, index, body, (type, bytes) => deliver(c, name, type, bytes));
      return r.done ? r.value : { received: r.received, count: r.count };
    } catch (e) {
      throw uploadError(e);
    }
  });
}

/** 保存済みの画像 1 枚を返す（会話の発言の写真）。型は 4 つだけ・nosniff。無ければ 404。 */
export function createAttachmentReadHandler(getClient: () => CenterClient): EventHandler {
  return defineEventHandler(async (event) => {
    const c = getClient();
    const name = await sessionName(c, event);
    const file = getRouterParam(event, "file") ?? "";
    try {
      const got = await c.attachments.read(name, file);
      if (!got) throw createError({ statusCode: 404, statusMessage: "not_found" });
      setResponseHeader(event, "content-type", got.type);
      setResponseHeader(event, "x-content-type-options", "nosniff");
      setResponseHeader(event, "cache-control", "private, max-age=3600");
      return Buffer.from(got.data);
    } catch (e) {
      if (e && typeof e === "object" && "statusCode" in e) throw e;
      throw await toHttpError(c, e);
    }
  });
}

/** output だけは EventSource が読む: text/event-stream で案内を 1 回送り、開いたままにする（JSON を 200 で返すと古い client は閉じて案内が出ない）。 */
export function createTerminalGoneStreamHandler(): EventHandler {
  return defineEventHandler((event) => {
    const res = event.node.res;
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" });
    res.write(`event: notice\ndata: ${JSON.stringify({ ok: false, notice: TERMINAL_GONE_NOTICE })}\n\n`);
    return new Promise<void>((resolve) => event.node.req.on("close", () => resolve()));
  });
}
