/**
 * 添付を claude の user の content にする（center の conversation/attachment-input.ts の形のまま）。
 * 画像（png・jpeg・gif・webp）は上限以下なら base64 の content block、それ以外は path を文に「 <path> 」で足す。
 * file は path から plugin が読む（symlink・dir は断る）。本文は log に出さない。
 */
import { constants } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { extname } from "node:path";
import { AgentRuntimeError, type RunAttachment } from "@agent-hand/bantou-agent-runtime";

export const MAX_INLINE_IMAGE_BYTES = Math.floor((5 * 1024 * 1024 * 3) / 4);
export const MAX_ATTACHMENTS_PER_MESSAGE = 20;
const IMAGE_TYPES: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

type Resolved = { path: string; image?: { mediaType: string; data: string } };

export const withPathText = (text: string, paths: readonly string[]): string => text + paths.map((p) => ` ${p} `).join("");

export async function claudeContentOf(text: string, attachments: readonly RunAttachment[] | undefined, maxImageBytes = MAX_INLINE_IMAGE_BYTES): Promise<string | unknown[]> {
  if (!attachments || attachments.length === 0) return text;
  if (attachments.length > MAX_ATTACHMENTS_PER_MESSAGE) throw new AgentRuntimeError("invalid_request", `添付は 1 発言 ${MAX_ATTACHMENTS_PER_MESSAGE} 個まで`, "claude");
  const items: Resolved[] = [];
  for (const a of attachments) {
    // 読めない物（無い・symlink・dir）は、center が今そうしている通り断る
    let size: number;
    try {
      const st = await lstat(a.path);
      if (!st.isFile()) throw new Error("not file");
      size = st.size;
    } catch {
      throw new AgentRuntimeError("invalid_request", `この session の添付に無い: ${a.ref.id}`, "claude");
    }
    const mediaType = a.image ? IMAGE_TYPES[extname(a.path).toLowerCase()] : undefined;
    if (!mediaType) { items.push({ path: a.path }); continue; }
    if (size > maxImageBytes) throw new AgentRuntimeError("invalid_request", `画像が大きすぎる（${size} bytes。上限 ${maxImageBytes} bytes）: ${a.ref.id}`, "claude");
    let data: string;
    try {
      data = (await readFile(a.path, { flag: constants.O_RDONLY | constants.O_NOFOLLOW })).toString("base64");
    } catch {
      throw new AgentRuntimeError("invalid_request", `この session の添付に無い: ${a.ref.id}`, "claude");
    }
    items.push({ path: a.path, image: { mediaType, data } });
  }
  const body = withPathText(text, items.filter((a) => !a.image).map((a) => a.path));
  const blocks: unknown[] = items.filter((a) => a.image).map((a) => ({ type: "image", source: { type: "base64", media_type: a.image!.mediaType, data: a.image!.data } }));
  if (body.trim() !== "") blocks.push({ type: "text", text: body });
  return blocks;
}
