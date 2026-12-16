// 入力欄の下書き（文・添付・送信中・知らせ）を session ごとに持つ。送信・upload は始めた session の下書きにだけ書く。
// 再読み込みを越えては持たない。session が消えたら捨てる（pruneComposerDrafts）。
import { realNameOf } from "./tempChat";
import { reactive } from "vue";
import { revokeAttachment, type PendingAttachment } from "./conversationAttachments";

export interface ComposerDraft {
  text: string;
  attachments: PendingAttachment[];
  sending: boolean;
  notice: string | null;
  /** 送信を押した後、画像の upload が終わるのを待っている */
  waiting?: boolean;
  /** 文字の範囲にフォーカスが在った（窓の幅で画面の作りが替わって入力欄が作り直されても、フォーカスを戻す） */
  focused?: boolean;
}

const drafts = reactive<Record<string, ComposerDraft>>({});

/** 読むだけ（作らない）。 */
export const peekComposerDraft = (session: string): ComposerDraft | undefined => drafts[session];

/** 下書きを返す（無ければ作る）。 */
export function composerDraftOf(session: string): ComposerDraft {
  return (drafts[session] ??= { text: "", attachments: [], sending: false, notice: null });
}

export function dropComposerDraft(session: string) {
  drafts[session]?.attachments.forEach(revokeAttachment);
  delete drafts[session];
}

/** 一覧に無い session の下書きを捨てる（一覧が確かな時だけ呼ぶ）。 */
export function pruneComposerDrafts(alive: readonly string[]) {
  // 空の一覧（読み込み中・再起動直後）では捨てない。送信中・待ち中の下書きも捨てない（送り終わるまで）。
  if (alive.length === 0) return;
  const keep = new Set(alive);
  for (const k of Object.keys(drafts)) if (!keep.has(realNameOf(k)) && !drafts[k]!.sending && !drafts[k]!.waiting) dropComposerDraft(k);
}

/** 送れた分だけ消す: 文は送った文が先頭に残っていればそこだけ外し（打ち足しは残す）、添付は送った id だけ外す。 */
export function composerAfterSent(d: ComposerDraft, sentText: string, sentIds: readonly string[]) {
  if (d.text.startsWith(sentText)) d.text = d.text.slice(sentText.length);
  const ids = new Set(sentIds);
  d.attachments.filter((a) => ids.has(a.id)).forEach(revokeAttachment);
  d.attachments = d.attachments.filter((a) => !ids.has(a.id));
}
