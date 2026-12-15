// UI9: 会話の session の入力欄に貯める添付（id = center に保存した file 名、B14）。
// 釦・drop・web の file の選びで保存した物を足し、外す釦で外し、次の sendMessage に id を載せる。送れたら空にする。
import type { AttachOutcome } from "../api/attachment";

export interface PendingAttachment {
  id: string;
  name: string;
}

/** 保存の結果の attached を足す（同じ id は 1 つ）。 */
export function addAttached(list: readonly PendingAttachment[], attached: AttachOutcome["attached"]): PendingAttachment[] {
  const out = [...list];
  for (const a of attached ?? []) if (!out.some((p) => p.id === a.id)) out.push({ id: a.id, name: a.name });
  return out;
}

export const removeAttached = (list: readonly PendingAttachment[], id: string): PendingAttachment[] => list.filter((p) => p.id !== id);

/** 発言を送る。id を載せ（無ければ undefined）、"ok" なら貯めた物を空にして返す。 */
export async function sendWithAttachments<R>(
  send: (session: string, text: string, ids?: string[]) => Promise<R>,
  session: string,
  text: string,
  list: readonly PendingAttachment[],
): Promise<{ result: R; rest: PendingAttachment[] }> {
  const ids = list.map((a) => a.id);
  const result = await send(session, text, ids.length ? ids : undefined);
  return { result, rest: result === "ok" ? [] : [...list] };
}

/** 発言の添付の写真の URL（web の server の口）。画像でない・id が file 名の形でない・web でない（desktop）時は null（file 名の印を出す）。 */
export function attachmentImageUrl(session: string, a: { id: string; mimeType?: string }, web: boolean): string | null {
  if (!web) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(session) || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpe?g|gif|webp)$/i.test(a.id)) return null;
  if (a.mimeType !== undefined && !a.mimeType.startsWith("image/")) return null;
  return `/api/sessions/${session}/attachments/${encodeURIComponent(a.id)}`;
}
