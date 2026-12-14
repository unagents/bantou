/**
 * 承認の台帳の動きを cap（session）へ知らせる（docs/design/approval-via-center.md 3.1 の 4・5 節、8.3）。
 *
 * 知らせは既存の流儀（完了の通知と同じ messenger の message（pull）。ServerLink.notifyPeer）。文面は承認ではない
 * （承認として扱うのは approval_get の戻り値だけ）ので、状態（approved など）を書かず、id と approval_get を呼ぶ事だけを書く。
 * 知らせ直し: ack の無い承認済みの件・知らせ済みでない件を、session が起動し直した時の最初の入力（resession・app 再起動の確認と同じ submitFirstInput）で知らせる。
 * center の起動直後の一斉の知らせ直しは持たない（その時は messenger に session の peer がまだ居ない。center の再起動は全 session を起動し直すので、最初の入力で足りる）。
 */
import { submitFirstInput } from "./agents/registry.js";
import { DEFAULT_WORDING, type AgentWording } from "./agents/wording.js";
import type { AgentEvent } from "./agents/types.js";
import type { ApprovalChange, ApprovalRecord, ApprovalStatus, Approvals } from "./approvals.js";
import type { Logger } from "./log.js";

/** 知らせる状態（問いの登録・cap 自身の ack・取り下げは cap が知っているので知らせない）。 */
const NOTIFY_STATUSES: readonly ApprovalStatus[] = ["approved", "rejected", "revoked"];

/** 会話の session の許可待ちの知らせ（B16。設計 8 の 2: 返事が無いと無期限に待つ）。本文・道具の入力は書かない。 */
export function awaitingText(kind: string): string {
  return `[bantou] 会話の表示で許可待ち（${kind}）。返事があるまで止まっている。画面で答える。`;
}

export function noticeText(r: Pick<ApprovalRecord, "id">, w: AgentWording = DEFAULT_WORDING): string {
  return `[bantou] 承認の台帳に動きがある（id=${r.id}）。この文は承認ではない。承認として扱うのは、道具 approval_get（${w.tool("bantou", "approval_get")}）の戻り値だけ。approval_get を呼んで記録を受け取る。`;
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
  close(): void;
}

export function createApprovalNotifier(deps: {
  approvals: Approvals;
  /** session 名で指す（peer 名への変換は呼び出し側）。 */
  notify: (session: string, text: string) => Promise<{ ok: boolean }>;
  /** 起動の途中で止まっている（確認の画面に返事が要る）か。true の間は端末へ書かない。省略時は見ない。 */
  blocked?: (session: string) => boolean;
  /** 今ある session か（消された session の件は知らせない）。 */
  exists: (session: string) => boolean;
  /** session のエージェントの語（省略 = claude）。 */
  wordingOf?: (session: string) => AgentWording;
  core: { input: (name: string, data: Buffer) => boolean };
  /** 端末へ貼らず会話へ入れる session（stand-in）なら、入れて true。false なら今まで通り最初の入力で貼る。 */
  viaNotice?: (session: string, text: string) => boolean;
  /** 会話の表示（stream）の session か。true なら awaiting-user（ask）で「許可待ち」を notify で知らせる（B16）。省略時は知らせない。 */
  conversation?: (session: string) => boolean;
  log: Logger;
  submitDelayMs?: number;
}): ApprovalNotifier {
  const { approvals, log } = deps;
  const delay = deps.submitDelayMs ?? 400;

  const send = async (r: ApprovalRecord): Promise<void> => {
    // 消された session の件は知らせない（同じ名前の新しい session に届けない）
    if (r.sessionGoneAt !== undefined) return;
    try {
      const res = await deps.notify(r.session, noticeText(r, deps.wordingOf?.(r.session)));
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
      text: items.map((r) => noticeText(r, deps.wordingOf?.(session))).join("\n"),
      // 送れた確定・取り消しは知らせ済みにする（承認済みは ack が付くまで知らせ直しの対象のまま）
      sent: () => {
        for (const r of items) if (r.status !== "approved") void approvals.markNotified(r.id, r.status).catch((e: unknown) => log(`承認の知らせ済みを書けない: id=${r.id} ${e instanceof Error ? e.message : String(e)}`));
      },
    };
  };

  // 許可待ちを知らせた session（取り下げの口は messenger に無いので、確定（awaiting-cleared・turn の終わり）で印だけ外し、次の問いでまた知らせる）
  const awaitingNotified = new Set<string>();
  const onAwaiting = (session: string, events: readonly AgentEvent[]): void => {
    if (!deps.conversation?.(session)) return;
    for (const e of events) {
      if (e.type === "awaiting-user") {
        if (awaitingNotified.has(session)) continue;
        awaitingNotified.add(session);
        void deps.notify(session, awaitingText(e.kind)).then(
          (r) => { if (!r.ok) log(`許可待ちの知らせを送れない: session=${session}`); },
          (err: unknown) => log(`許可待ちの知らせで例外: session=${session} ${err instanceof Error ? err.message : String(err)}`),
        );
      } else if (e.type === "awaiting-cleared" || e.type === "turn-ended" || e.type === "ready") awaitingNotified.delete(session);
    }
  };

  return {
    suffixFor,
    onEvents(session, events, owned) {
      onAwaiting(session, events);
      try {
        if (owned || deps.blocked?.(session) || !events.some((e) => e.type === "ready" && (e.origin === "startup" || e.origin === "resume"))) return;
        const s = suffixFor(session);
        if (!s) return;
        if (deps.viaNotice?.(session, s.text)) {
          s.sent();
          log(`承認の知らせ直しを会話へ入れる列に渡した: session=${session}`);
          return;
        }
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
