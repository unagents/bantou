/**
 * B14: sendMessage の attachmentIds を、保存済みの添付（<workspace>/<session>/attachments/）に引き当てる。
 * id は保存時の file 名（REST の POST /sessions/<n>/attachments が返す path の basename）。path そのものも受けるが、その session の attachments の直下に限る。
 * 画像（png・jpeg・gif・webp）は上限以下なら base64 で持ち、それ以外は path だけを持つ（発言の文に「 <path> 」で足す）。本文は log に出さない。
 */
import { constants } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import type { AttachmentRef } from "./types.js";

/** 1 枚の画像を content に入れる上限（base64 で 5MB に収まる 3.75MB）。 */
export const MAX_INLINE_IMAGE_BYTES = Math.floor((5 * 1024 * 1024 * 3) / 4);
/** 1 発言の添付の数の上限。 */
export const MAX_ATTACHMENTS_PER_MESSAGE = 20;

const IMAGE_TYPES: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const OTHER_TYPES: Readonly<Record<string, string>> = { ".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/markdown", ".json": "application/json" };

export type UserAttachment = {
  ref: AttachmentRef;
  path: string;
  /** 画像の時だけ（base64）。 */
  image?: { mediaType: string; data: string };
};

export class AttachmentInputError extends Error {}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export async function resolveAttachments(o: { workspace: string | undefined; session: string; ids: readonly string[]; maxImageBytes?: number }): Promise<UserAttachment[]> {
  if (o.ids.length === 0) return [];
  if (!o.workspace) throw new AttachmentInputError("center に workspace が無いので添付を受けない");
  if (o.ids.length > MAX_ATTACHMENTS_PER_MESSAGE) throw new AttachmentInputError(`添付は 1 発言 ${MAX_ATTACHMENTS_PER_MESSAGE} 個まで`);
  const root = resolve(o.workspace);
  const dir = resolve(join(root, o.session, "attachments"));
  if (!dir.startsWith(root + sep)) throw new AttachmentInputError("session 名が不正");
  const max = o.maxImageBytes ?? MAX_INLINE_IMAGE_BYTES;
  const out: UserAttachment[] = [];
  for (const id of o.ids) {
    if (typeof id !== "string" || id === "") throw new AttachmentInputError("attachmentIds: 空でない文字列");
    let name: string;
    if (isAbsolute(id)) {
      if (resolve(dirname(id)) !== dir) throw new AttachmentInputError(`この session の添付でない: ${id}`);
      name = basename(id);
    } else name = id;
    if (!ID_RE.test(name)) throw new AttachmentInputError(`添付の id が不正: ${id}`);
    const path = join(dir, name);
    let size: number;
    try {
      // symlink はたどらない（普通の file だけを通す。symlink・dir は断る）
      const st = await lstat(path);
      if (!st.isFile()) throw new Error("not file");
      size = st.size;
    } catch {
      throw new AttachmentInputError(`この session の添付に無い: ${id}`);
    }
    const ext = extname(name).toLowerCase();
    const imageType = IMAGE_TYPES[ext];
    const ref: AttachmentRef = { id: name, name, mimeType: imageType ?? OTHER_TYPES[ext] ?? "application/octet-stream" };
    if (imageType) {
      if (size > max) throw new AttachmentInputError(`画像が大きすぎる（${size} bytes。上限 ${max} bytes）: ${name}`);
      const data = (await readFile(path, { flag: constants.O_RDONLY | constants.O_NOFOLLOW })).toString("base64");
      out.push({ ref, path, image: { mediaType: imageType, data } });
    } else out.push({ ref, path });
  }
  return out;
}

/** 画像以外の添付の path を、pty の道と同じ「 <path> 」の書き方で文に足す。 */
export const withPathText = (text: string, paths: readonly string[]): string => text + paths.map((p) => ` ${p} `).join("");

/** claude の user の content（添付が無ければ文のまま）。 */
export function claudeUserContent(text: string, attachments: readonly UserAttachment[]): string | unknown[] {
  if (attachments.length === 0) return text;
  const body = withPathText(text, attachments.filter((a) => !a.image).map((a) => a.path));
  const blocks: unknown[] = attachments.filter((a) => a.image).map((a) => ({ type: "image", source: { type: "base64", media_type: a.image!.mediaType, data: a.image!.data } }));
  // 文が空なら text の block は付けない（claude は空の text の block を断る）
  if (body.trim() !== "") blocks.push({ type: "text", text: body });
  return blocks;
}
