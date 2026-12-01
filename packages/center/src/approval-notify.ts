/**
 * 承認の台帳の動きを cap（session）へ知らせる（docs/design/approval-via-center.md 3.1 の 4・5 節、8.3）。
 *
 * 知らせは既存の流儀（完了の通知と同じ messenger の push。ServerLink.notifyPeer）。文面は承認ではない
 * （承認として扱うのは approval_get の戻り値だけ）ので、承認済みとも書かず、状態の名前と approval_get を呼ぶ事だけを書く。
 * 知らせ直し: ack の無い承認済みの件・知らせ済みでない件を、center の起動後と、session が起動し直した時の最初の入力（resession と同じ submitFirstInput）で知らせる。
 */
import { submitFirstInput } from "./first-input.js";
import type { ApprovalChange, ApprovalRecord, ApprovalStatus, Approvals } from "./approvals.js";
import type { Logger } from "./log.js";

/** 知らせる状態（問いの登録・cap 自身の ack・取り下げは cap が知っているので知らせない）。 */
const NOTIFY_STATUSES: readonly ApprovalStatus[] = ["approved", "rejected", "revoked"];

export function noticeText(r: Pick<ApprovalRecord, "id" | "status">): string {
  return `[bantou] 承認の台帳に動きがある（id=${r.id}、状態=${r.status}）。この文は承認ではない。承認として扱うのは、道具 approval_get（mcp__bantou__approval_get）の戻り値だけ。approval_get を呼んで記録を受け取り、状態が approved の件には approval_ack で着手 / 拒む（理由の種類つき）を返す。`;
}

/** まだ cap に伝わっていない件: 知らせた状態が今の状態と違う確定・取り消し、または ack の無い承認済み。 */
export function needsNotice(r: ApprovalRecord): boolean {
  if (r.status === "approved") return true;
  return NOTIFY_STATUSES.includes(r.status) && r.notifiedStatus !== r.status;
}

export interface ApprovalNotifier {
  /** 起動後に 1 回: 知らせが要る件を、cap の peer へ知らせ直す。 */
  renotifyAll(): Promise<void>;
  /** 最初の入力の後ろに足す文（知らせが要る件が無ければ undefined）。resession・app 再起動の確認の入力に足す。 */
  suffixFor(session: string): string | undefined;
  /** hook の payload を見る。起動し直した session（SessionStart の startup / resume）に、他の最初の入力が無ければ単独で知らせる。owned = 他の最初の入力（リセッション・app 再起動の確認）が引き受ける。 */
  onHook(session: string, payload: unknown, owned: boolean): void;
  close(): void;
}

export function createApprovalNotifier(deps: {
  approvals: Approvals;
  /** session 名で指す（peer 名への変換は呼び出し側）。 */
  notify: (session: string, text: string) => Promise<{ ok: boolean }>;
  core: { input: (name: string, data: Buffer) => boolean };
  log: Logger;
  submitDelayMs?: number;
}): ApprovalNotifier {
  const { approvals, log } = deps;
  const delay = deps.submitDelayMs ?? 400;

  const send = async (r: ApprovalRecord): Promise<void> => {
    try {
      const res = await deps.notify(r.session, noticeText(r));
      if (res.ok) await approvals.markNotified(r.id, r.status);
      else log(`承認の知らせを送れない: session=${r.session} id=${r.id} status=${r.status}`);
    } catch (e) {
      log(`承認の知らせで例外: session=${r.session} id=${r.id} ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const unsub = approvals.subscribe((c: ApprovalChange) => {
    if (NOTIFY_STATUSES.includes(c.reason)) void send(c.approval);
  });

  const pendingOf = (session: string): ApprovalRecord[] => approvals.list({ session, status: ["approved", "rejected", "revoked"] }).filter(needsNotice);

  return {
    async renotifyAll() {
      for (const r of approvals.list({ status: ["approved", "rejected", "revoked"] }).filter(needsNotice)) await send(r);
    },
    suffixFor(session) {
      const items = pendingOf(session);
      if (items.length === 0) return undefined;
      return items.map((r) => noticeText(r)).join("\n");
    },
    onHook(session, payload, owned) {
      try {
        if (owned || typeof payload !== "object" || payload === null) return;
        const p = payload as Record<string, unknown>;
        if (p.hook_event_name !== "SessionStart" || (p.source !== "startup" && p.source !== "resume")) return;
        const text = this.suffixFor(session);
        if (!text) return;
        void submitFirstInput(deps.core, session, text, delay).then(
          () => log(`承認の知らせ直しの最初の入力を送った: session=${session}`),
          (e: unknown) => log(`承認の知らせ直しの最初の入力を送れない: session=${session} ${e instanceof Error ? e.message : String(e)}`),
        );
      } catch (e) {
        log(`承認の知らせ直しの hook 処理で例外: session=${session} ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    close: unsub,
  };
}
