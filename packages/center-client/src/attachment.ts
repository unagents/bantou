// Image attachments for a center session: the bytes go to the center host
// (`POST /sessions/<name>/attachments`), then the saved absolute path is typed into the session's
// pty (` <path> `, no Enter). Mirrors `packages/desktop/src-tauri/src/attachment.rs` for the byte
// source (clipboard / upload). The file-path and file-dialog sources are desktop only (no fs here).

import { centerRouteErrorMessage, fixedStatusText, statusText } from "./center-error.ts";
import { redactUrl } from "./normalize.ts";
import type { Target } from "./settings.ts";
import { scrub } from "./mcp.ts";
import { CenterUnreachableError, connectKind, rawText } from "./unreachable.ts";
import { checkSessionName, clipBody, sessionUrl, TerminalError, type Logger, type Terminals } from "./terminal.ts";

/** One image at most 20 MB (the center refuses more). */
export const MAX_BYTES = 20 * 1024 * 1024;
export const UPLOAD_TIMEOUT_MS = 120_000;
const TYPES_HINT = "png / jpeg / gif / webp のみ";

/** What the caller shows: the paths typed into the pty, and one short line per refusal (same shape as `AttachOutcome` in packages/ui). */
export interface AttachOutcome {
  saved: string[];
  errors: string[];
  /** UI9: a conversation session's saved images (id = saved file name), sent with the next message instead of typed into the pty. */
  attached?: { id: string; name: string; type: string }[];
}

/** The center's answer to a saved image. */
export interface Saved {
  path: string;
  bytes: number;
  type: string;
}

const startsWith = (b: Uint8Array, p: ArrayLike<number>): boolean => b.length >= p.length && Array.from({ length: p.length }, (_, i) => b[i] === p[i]).every(Boolean);
const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

/** Image type from the first bytes (the declared type / extension is not trusted). */
export function sniffType(b: Uint8Array): string | undefined {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(b, ascii("GIF87a")) || startsWith(b, ascii("GIF89a"))) return "image/gif";
  if (b.length >= 12 && startsWith(b, ascii("RIFF")) && startsWith(b.subarray(8), ascii("WEBP"))) return "image/webp";
  return undefined;
}

const mb = (n: number) => Math.floor(n / 1024 / 1024);

/** A reason when a file of `len` bytes is too big or empty. */
export function checkSize(len: number): string | undefined {
  if (len === 0) return "空のファイル";
  if (len > MAX_BYTES) return `${mb(MAX_BYTES)}MB を超えている（1 枚 ${mb(MAX_BYTES)}MB まで）`;
  return undefined;
}

/** The text typed into the pty: every path with one space before and after, joined by spaces. */
export const inputText = (paths: string[]): string => ` ${paths.join(" ")} `;

export const toBase64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");

/** Check clipboard / upload bytes; `Error` text is the short reason shown to the user. */
export function loadBytes(name: string, data: Uint8Array): { name: string; data: Uint8Array; kind: string } {
  const bad = checkSize(data.length);
  if (bad) throw new TerminalError(`${name}: ${bad}`);
  const kind = sniffType(data);
  if (!kind) throw new TerminalError(`${name}: 画像の型が違う（${TYPES_HINT}）`);
  return { name, data, kind };
}

/** The center's error text out of a response body (`{"error": "..."}` only), else undefined (not the center's own). */
export function errorReason(body: string): string | undefined {
  const r = centerRouteErrorMessage(body);
  return r === undefined ? undefined : [...r].slice(0, 200).join("");
}

export interface UploadOptions {
  fetch?: typeof fetch;
  target: Target;
  session: string;
  data: Uint8Array;
  kind: string;
  timeoutMs?: number;
  log?: Logger;
}

/** Upload one image; the result is what the center saved. Nothing of the body goes to the log. */
export async function upload(o: UploadOptions): Promise<Saved> {
  const url = sessionUrl(o.target.url, o.session, "attachments");
  const where = redactUrl(url);
  const tok = o.target.token;
  const headers: Record<string, string> = { "content-type": o.kind };
  if (tok) headers.authorization = `Bearer ${tok}`;
  let resp: Response;
  try {
    resp = await (o.fetch ?? fetch)(url, {
      method: "POST",
      headers,
      body: o.data as BodyInit,
      signal: AbortSignal.timeout(o.timeoutMs ?? UPLOAD_TIMEOUT_MS),
    });
  } catch (e) {
    // 接続の失敗: 原文は log にだけ。応答には種類の決まった文だけ
    o.log?.warn(scrub(`attachment: ${where} に接続できない: ${rawText(e)}`, o.target.url, tok));
    throw new TerminalError(new CenterUnreachableError(connectKind(e)).message);
  }
  const text = await resp.text().catch(() => "");
  if (!resp.ok) {
    // 401 / 403 / 5xx / 3xx: the fixed sentence of the status, never the body; another 4xx: the center's own shape only
    const fixed = fixedStatusText(resp.status);
    if (fixed !== undefined) {
      o.log?.warn(scrub(`attachment: ${where}: HTTP ${resp.status}: ${clipBody(text, (t) => scrub(t, o.target.url, tok))}`, o.target.url, tok));
      throw new TerminalError(fixed, resp.status);
    }
    const reason = errorReason(text);
    if (reason === undefined) {
      // not the center's own answer (a proxy's text or page): its head goes to the log only
      o.log?.warn(scrub(`attachment: ${where}: HTTP ${resp.status}: ${clipBody(text, (t) => scrub(t, o.target.url, tok))}`, o.target.url, tok));
      throw new TerminalError(statusText(resp.status), resp.status);
    }
    throw new TerminalError(scrub(`center が ${resp.status} を返した: ${reason}`, o.target.url, tok), resp.status);
  }
  try {
    const v = JSON.parse(text) as Partial<Saved>;
    if (typeof v.path !== "string" || typeof v.bytes !== "number" || typeof v.type !== "string") throw new Error("shape");
    return { path: v.path, bytes: v.bytes, type: v.type };
  } catch {
    throw new TerminalError("center の応答が読めない");
  }
}

export interface AttachmentsOptions {
  fetch?: typeof fetch;
  log?: Logger;
}

export interface ByteSource {
  name: string;
  data: Uint8Array;
}

/** `session_attach_bytes`-like handler: upload each image; the saved files come back as `attached` of the next message. */
export function createAttachments(terminals: Terminals, opts: AttachmentsOptions = {}) {
  const log = opts.log;
  return {
    /** One saved image of the session (`GET /sessions/<name>/attachments/<file>`); `undefined` when the center has none (404 and the like). */
    async read(sessionName: string, file: string): Promise<{ type: string; data: Uint8Array } | undefined> {
      const session = checkSessionName(sessionName);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpe?g|gif|webp)$/i.test(file)) return undefined;
      const target = await terminals.getTarget();
      const url = sessionUrl(target.url, session, `attachments/${file}`);
      const headers: Record<string, string> = {};
      if (target.token) headers.authorization = `Bearer ${target.token}`;
      let resp: Response;
      try {
        resp = await (opts.fetch ?? fetch)(url, { headers, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
      } catch (e) {
        throw new TerminalError(new CenterUnreachableError(connectKind(e)).message);
      }
      if (!resp.ok) {
        await resp.body?.cancel().catch(() => {});
        if (resp.status === 404) return undefined;
        throw new TerminalError(fixedStatusText(resp.status) ?? statusText(resp.status), resp.status);
      }
      const type = (resp.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(type)) {
        await resp.body?.cancel().catch(() => {});
        return undefined;
      }
      return { type, data: new Uint8Array(await resp.arrayBuffer()) };
    },
    async attachBytes(sessionName: string, sources: ByteSource[]): Promise<AttachOutcome> {
      const session = checkSessionName(sessionName);
      const target = await terminals.getTarget();
      const out: AttachOutcome = { saved: [], errors: [], attached: [] };
      for (const src of sources) {
        let loaded: ReturnType<typeof loadBytes>;
        try {
          loaded = loadBytes(src.name, src.data);
        } catch (e) {
          const m = (e as Error).message;
          log?.warn(`attachment [${session}]: refused: ${m}`);
          out.errors.push(m);
          continue;
        }
        try {
          const s = await upload({ fetch: opts.fetch, target, session, data: loaded.data, kind: loaded.kind, log: opts.log });
          log?.info(`attachment [${session}]: saved ${s.path} (${s.bytes} bytes, ${s.type})`);
          out.saved.push(s.path);
          out.attached?.push({ id: s.path.split(/[\\/]/).pop()!, name: loaded.name, type: s.type });
        } catch (e) {
          const m = (e as Error).message;
          log?.warn(`attachment [${session}]: ${loaded.name}: ${m}`);
          out.errors.push(`${loaded.name}: ${m}`);
        }
      }
      return out;
    },
  };
}
