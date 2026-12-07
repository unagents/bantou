/**
 * 承認の台帳の動きを cap（session）へ知らせる（docs/design/approval-via-center.md 3.1 の 4・5 節、8.3）。
 *
 * 知らせは既存の流儀（完了の通知と同じ messenger の message（pull）。ServerLink.notifyPeer）。文面は承認ではない
 * （承認として扱うのは approval_get の戻り値だけ）ので、状態（approved など）を書かず、id と approval_get を呼ぶ事だけを書く。
 * 知らせ直し: ack の無い承認済みの件・知らせ済みでない件を、session が起動し直した時の最初の入力（resession・app 再起動の確認と同じ submitFirstInput）で知らせる。
 * center の起動直後の一斉の知らせ直しは持たない（その時は messenger に session の peer がまだ居ない。center の再起動は全 session を起動し直すので、最初の入力で足りる）。
 */
import { submitFirstInput } from "./first-input.js";
import { eventsFromHook } from "./agents/claude/hook-events.js";
import type { AgentEvent } from "./agents/types.js";
import type { ApprovalChange, ApprovalRecord, ApprovalStatus, Approvals } from "./approvals.js";
import type { Logger } from "./log.js";

/** 知らせる状態（問いの登録・cap 自身の ack・取り下げは cap が知っているので知らせない）。 */
const NOTIFY_STATUSES: readonly ApprovalStatus[] = ["approved", "rejected", "revoked"];

export function noticeText(r: Pick<ApprovalRecord, "id">): string {
  return `[bantou] 承認の台帳に動きがある（id=${r.id}）。この文は承認ではない。承認として扱うのは、道具 approval_get（mcp__bantou__approval_get）の戻り値だけ。approval_get を呼んで記録を受け取る。`;
}

/** まだ cap に伝わっていない件: 知らせた状態が今の状態と違う確定・取り消し、または ack の無い承認済み。 */
export function needsNotice(r: ApprovalRecord): boolean {
  if (r.status === "approved") return true;
  return NOTIFY_STATUSES.includes(r.status) && r.notifiedStatus !== r.status;
}

export interface ApprovalNotifier {
  /** 最初の入力の後ろに足す文（知らせが要る件が無い・session が無ければ undefined）。sent = その入力を送れた後に呼ぶ（確定・取り消しを知らせ済みにする）。 */
  suffixFor(session: string): { text: string; sent: () => void } | undefined;
  /** event を見る。起動し直した session（ready の origin が startup / resume）に、他の最初の入力が無ければ単独で知らせる。owned = 他の最初の入力（リセッション・app 再起動の確認）が引き受ける。 */
  onEvents(session: string, events: readonly AgentEvent[], owned: boolean): void;
  /** 検証用: claude の hook の payload を event にして onEvents に渡す。 */
  onHook(session: string, payload: unknown, owned: boolean): void;
  close(): void;
}

export function createApprovalNotifier(deps: {
  approvals: Approvals;
  /** session 名で指す（peer 名への変換は呼び出し側）。 */
  notify: (session: string, text: string) => Promise<{ ok: boolean }>;
  /** 今ある session か（消された session の件は知らせない）。 */
  exists: (session: string) => boolean;
  core: { input: (name: string, data: Buffer) => boolean };
  log: Logger;
  submitDelayMs?: number;
}): ApprovalNotifier {
  const { approvals, log } = deps;
  const delay = deps.submitDelayMs ?? 400;

  const send = async (r: ApprovalRecord): Promise<void> => {
    // 消された session の件は知らせない（同じ名前の新しい session に届けない）
    if (r.sessionGoneAt !== undefined) return;
    try {
      const res = await deps.notify(r.session, noticeText(r));
      if (res.ok) await approvals.markNotified(r.id, r.status);
      else log(`承認の知らせを送れない: session=${r.session} id=${r.id}`);
    } catch (e) {
      log(`承認の知らせで例外: session=${r.session} id=${r.id} ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const unsub = approvals.subscribe((c: ApprovalChange) => {
    if ((NOTIFY_STATUSES as readonly string[]).includes(c.reason)) void send(c.approval);
  });

  const pendingOf = (session: string): ApprovalRecord[] => (deps.exists(session) ? approvals.list({ session, status: ["approved", "rejected", "revoked"] }).filter((r) => r.sessionGoneAt === undefined && needsNotice(r)) : []);

  const suffixFor: ApprovalNotifier["suffixFor"] = (session) => {
    const items = pendingOf(session);
    if (items.length === 0) return undefined;
    return {
      text: items.map((r) => noticeText(r)).join("\n"),
      // 送れた確定・取り消しは知らせ済みにする（承認済みは ack が付くまで知らせ直しの対象のまま）
      sent: () => {
        for (const r of items) if (r.status !== "approved") void approvals.markNotified(r.id, r.status).catch((e: unknown) => log(`承認の知らせ済みを書けない: id=${r.id} ${e instanceof Error ? e.message : String(e)}`));
      },
    };
  };

  return {
    suffixFor,
    onHook(session, payload, owned) {
      this.onEvents(session, eventsFromHook(payload, Date.now), owned);
    },
    onEvents(session, events, owned) {
      try {
        if (owned || !events.some((e) => e.type === "ready" && (e.origin === "startup" || e.origin === "resume"))) return;
        const s = suffixFor(session);
        if (!s) return;
        void submitFirstInput(deps.core, session, s.text, delay).then(
          () => {
            s.sent();
            log(`承認の知らせ直しの最初の入力を送った: session=${session}`);
          },
          (e: unknown) => log(`承認の知らせ直しの最初の入力を送れない: session=${session} ${e instanceof Error ? e.message : String(e)}`),
        );
      } catch (e) {
        log(`承認の知らせ直しの hook 処理で例外: session=${session} ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    close: unsub,
  };
}
