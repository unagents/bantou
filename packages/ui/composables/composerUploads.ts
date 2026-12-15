// 入力欄の写真の upload（手元の file を持ち、session の下書きに状態を書く）。始めた session の下書きにだけ書く。
// 写真は付けた時に object URL（手元の data）で出し、upload が終わるまで「送っています」、失敗したら理由と「やり直す」。
import { composerDraftOf, peekComposerDraft } from "./composerDrafts";
import { revokeAttachment, type PendingAttachment } from "./conversationAttachments";
import { attachImageProblem, type AttachOutcome } from "../api/attachment";

export type UploadOne = (file: File) => Promise<AttachOutcome>;

const inflight = new Map<string, Promise<void>>();
let seq = 0;

function run(session: string, key: string, file: File, uploadOne: UploadOne): Promise<void> {
  const p = (async () => {
    let err: string | null = null;
    let fid: string | undefined;
    try {
      const r = await uploadOne(file);
      fid = r.attached?.[0]?.id;
      err = r.errors[0] ?? (fid ? null : "保存できなかった");
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
    const it = peekComposerDraft(session)?.attachments.find((a) => a.id === key);
    if (!it) return; // 外された
    if (err === null) {
      it.fileId = fid;
      it.status = undefined;
      it.error = undefined;
    } else {
      it.status = "failed";
      it.error = /^(保存できなかった|画像を送れなかった)/.test(err) ? err : `送れなかった（${err}）`;
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** 手元の file を写真として足して upload を始める。付けられない物の理由を返す（写真は増やさない）。 */
export function addLocalFiles(session: string, files: File[], uploadOne: UploadOne): string[] {
  const d = composerDraftOf(session);
  const errs: string[] = [];
  for (const f of files) {
    const bad = attachImageProblem(f);
    if (bad) {
      errs.push(bad);
      continue;
    }
    const key = `local-${++seq}`;
    d.attachments.push({ id: key, name: f.name || "image", url: URL.createObjectURL(f), file: f, status: "uploading" });
    void run(session, key, f, uploadOne);
  }
  return errs;
}

export function retryUpload(session: string, key: string, uploadOne: UploadOne) {
  const it = peekComposerDraft(session)?.attachments.find((a) => a.id === key);
  if (!it?.file || it.status !== "failed") return;
  it.status = "uploading";
  it.error = undefined;
  void run(session, key, it.file, uploadOne);
}

/** 外す（object URL を revoke する）。 */
export function removeLocal(session: string, key: string) {
  const d = composerDraftOf(session);
  d.attachments.filter((a) => a.id === key).forEach(revokeAttachment);
  d.attachments = d.attachments.filter((a) => a.id !== key);
}

export const isUploading = (a: PendingAttachment) => a.status === "uploading";
export const isFailed = (a: PendingAttachment) => a.status === "failed";

/** 今の upload（only があればその id だけ）が全部終わるまで待つ（待ちが取り消されたら止める）。 */
export async function settleUploads(session: string, stillWaiting: () => boolean, only?: ReadonlySet<string>) {
  while (stillWaiting()) {
    const ps = (peekComposerDraft(session)?.attachments ?? []).filter((a) => isUploading(a) && (!only || only.has(a.id))).map((a) => inflight.get(a.id)).filter((p): p is Promise<void> => !!p);
    if (ps.length === 0) return;
    await Promise.all(ps);
  }
}
