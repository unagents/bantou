import { getPlatform, getTransport } from "~/tauri";
import { sniffImageType, toBase64 } from "./attachment-util";
import { graphql } from "./graphql";
import { M_ATTACH_TO_SESSION } from "./graphql-docs";

/** Mirror of `src-tauri/src/attachment.rs::AttachOutcome`. */
export interface AttachOutcome {
  /** Paths (on the center host) of the saved files. */
  saved: string[];
  /** One short reason per refused / failed image. */
  errors: string[];
  /** The saved images as conversation attachments (id = saved file name, B14). Desktop only; a conversation session sends them with the next message. */
  attached?: { id: string; name: string; type: string }[];
}

/**
 * Clipboard image: saved on the center (`attachToSession`), its path is returned (nothing is typed into a session).
 * A refusal comes back in `errors` (one short reason), like the paths of dropped files.
 */
export async function sessionAttachBytes(session: string, bytes: Uint8Array): Promise<AttachOutcome> {
  const type = sniffImageType(bytes);
  if (!type) return { saved: [], errors: ["画像の型が違う（png / jpeg / gif / webp のみ）"] };
  let path: string;
  try {
    path = (await graphql.request<{ attachToSession: { path: string } }>(M_ATTACH_TO_SESSION, { session, type, dataB64: toBase64(bytes) })).attachToSession.path;
  } catch (e) {
    return { saved: [], errors: [e instanceof Error ? e.message : String(e)] };
  }
  // 会話の session の添付（B14: id = 保存した file 名）。端末の貼り付けの呼び手は attached を使わない
  return { saved: [path], errors: [], attached: [{ id: path.split(/[\\/]/).pop()!, name: "image", type }] };
}

/** A browser shell (web) picks files with a file input and uploads their bytes; the desktop has neither. */
type BrowserFiles = { pickFiles?: () => Promise<File[]> };
const browserPick = () => (getPlatform() as BrowserFiles).pickFiles;

/** Whether files come as File objects (web: file input, DOM drop) instead of paths. */
export const attachesFileObjects = (): boolean => !!browserPick();

/** The images a paste, a pick or a drop may attach, and their size limit (one file). */
export const ATTACH_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const ATTACH_MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** Why `f` cannot be attached (the paste's words), or null. */
export function attachImageProblem(f: { type: string; size: number; name?: string }): string | null {
  if (f.size === 0) return "空のファイル（0 byte）は付けられない";
  if (/^image\/hei[cf]/i.test(f.type) || /\.hei[cf]$/i.test(f.name ?? "")) return "HEIC は付けられない（png / jpeg / gif / webp のみ）";
  if (!ATTACH_IMAGE_TYPES.includes(f.type)) return `画像の型が違う（${f.type}。png / jpeg / gif / webp のみ）`;
  if (f.size === 0) return "中身が空の画像（0 バイト）は付けられない";
  if (f.size > ATTACH_MAX_IMAGE_BYTES) return "20MB を超えている（1 枚 20MB まで）";
  return null;
}

/** Files the browser holds (picked or dropped): each image's bytes go to the backend's upload (`/api/sessions/:name/attachments`). */
export async function sessionAttachFiles(session: string, files: File[], conversation = false): Promise<AttachOutcome> {
  const out: AttachOutcome = conversation ? { saved: [], errors: [], attached: [] } : { saved: [], errors: [] };
  for (const f of files) {
    // The same check as a paste, before the file is read: a wrong type or a file over 20MB is not read nor sent.
    const bad = attachImageProblem(f);
    if (bad) {
      out.errors.push(bad);
      continue;
    }
    const bytes = new Uint8Array(await f.arrayBuffer());
    try {
      const headers: Record<string, string> = { "x-bantou-session": session };
      // UI9: a conversation session keeps the saved file as an attachment of the next message (not typed into the pty).
      if (conversation) headers["x-bantou-conversation"] = "1";
      const r = await getTransport().invoke<AttachOutcome>("session_attach_bytes", undefined, { headers, body: bytes });
      out.saved.push(...r.saved);
      if (out.attached) out.attached.push(...(r.attached ?? r.saved.map((p) => ({ id: p.split(/[\\/]/).pop()!, name: f.name, type: f.type }))));
      out.errors.push(...r.errors);
    } catch (e) {
      out.errors.push(`${f.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

/** Dropped files (absolute paths from the drag-drop event). */
export const sessionAttachPaths = (session: string, paths: string[], conversation = false) =>
  getTransport().invoke<AttachOutcome>("session_attach_paths", { session, paths, ...(conversation ? { conversation } : {}) });

/**
 * Web: open the browser's file picker. Resolves with the chosen files (empty on cancel) and may never resolve when the
 * browser has no cancel event, so the caller counts nothing as "sending" until files arrive. Null on the desktop.
 */
export const pickBrowserFiles = (): Promise<File[]> | null => browserPick()?.() ?? null;

/** File dialog (several files). Cancel returns empty lists. */
export async function sessionAttachPick(session: string, conversation = false): Promise<AttachOutcome> {
  const pick = browserPick();
  if (pick) return sessionAttachFiles(session, await pick(), conversation);
  return getTransport().invoke<AttachOutcome>("session_attach_pick", { session, ...(conversation ? { conversation } : {}) });
}

/** Files dropped on the window: `position` is in physical pixels. */
export const onFilesDropped = (handler: (paths: string[], position: { x: number; y: number }) => void) =>
  getPlatform().onFilesDropped(handler);
