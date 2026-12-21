/**
 * 身代わりが messenger を受ける session（capabilities.messenger = "stand-in"）の配線。
 * - 身代わりの登録は、作る・起こす・眠る・消す・改名・center の再起動で 1 つだけ続く（sleep-gate の persistent）。
 * - 起きている間に届いた message は notice-delivery が預かり、adapter.enqueueNotice で会話へ入れる。作業状態が待機中になった時に入れ直す（poke）。
 * claude の session には何もしない（sleep-gate の今の道のまま）。
 */
import type { NoticeResult } from "./agents/types.js";
import { messageKey } from "./message-key.js";
import type { Probe } from "./notice-delivery.js";
import type { NoticeStore } from "./notice-store.js";
import { createNoticeDelivery, type NoticeDelivery, type PendingRecord, type PastNoticeVerdict } from "./notice-delivery.js";
import type { SessionActivity } from "./session-activity.js";
import type { SessionsEvent } from "./events.js";
import type { SleepGate } from "./sleep-gate.js";
import type { LinkInbound } from "./server-link.js";
import type { Logger } from "./log.js";

export interface StandInBridge {
  /** SleepGate.deliverAwake に渡す。 */
  deliverAwake(name: string, m: LinkInbound): void;
  /** SessionManager.onSleepChange に渡す。 */
  onSleepChange(name: string, sleeping: boolean): Promise<void>;
  /** session の一覧の event（created・restored・updated・deleted）。 */
  onSessionEvent(ev: SessionsEvent): void;
  /** 改名（旧い名前の登録と預かりを外し、新しい名前で置く）。 */
  onRenamed(from: string, to: string): Promise<void>;
  /** 作業状態が変わった。待機中なら預かった物を入れる。 */
  onActivity(name: string): void;
  /** center の起動し直しの後、残しておいた預かりを戻す。session の復帰（sessions.restore）が済んだ後に 1 回呼ぶ。 */
  restoreStored(): void;
  /** 承認の知らせ直しなど、center 自身の知らせを会話へ入れる。stand-in の session なら true（入れる。貼らない）。 */
  notify(name: string, text: string, o?: { transient?: boolean; ttlMs?: number; onDropped?: (reason: string) => void }): boolean;
  /** 渡せずに預かっている依頼の文を渡さずに捨てる。捨てたら true。 */
  dropTransient(name: string): boolean;
  isStandIn(name: string): boolean;
  delivery: NoticeDelivery;
}

/** 眠り終えた時、預かりを理由に起こしてよいか。渡す道（会話の発言・端末の enqueueNotice）が無ければ起こさない（起こしても渡せず、眠れなくなる。眠ったまま預かり、起きた時に渡す）。 */
export function wakeOnHeldPolicy(o: { conversation: boolean; terminalPath: boolean }): boolean {
  return !o.conversation && o.terminalPath;
}

export function createStandInBridge(deps: {
  gate: Pick<SleepGate, "sync">  & { drop: (name: string, movedTo?: string) => Promise<void> };
  isStandIn: (name: string) => boolean;
  isSleeping: (name: string) => boolean;
  stateOf: (name: string) => SessionActivity;
  enqueue: (name: string, text: string, state: () => SessionActivity, o?: { route?: "queue" | "terminal"; nudge?: boolean; enterOnly?: boolean }) => Promise<NoticeResult>;
  /** session の今の様子（作業状態以外）。 */
  probe: (name: string) => Omit<Probe, "state"> | undefined;
  /** 起動の指示がまだ渡っていないか（startupInput.pending）。 */
  startupPending?: (name: string) => boolean;
  /** 眠り終えた時に預かりが在れば起こす（SessionManager.wake）。省略時は起こさない。 */
  wake?: (name: string) => Promise<unknown>;
  /** 眠り終えた時、預かりを理由に起こしてよいか（省略 = よい）。会話の道の session は、眠った後に渡す道が無い。起こし直すと眠れないので、眠ったまま預かり、起きた時に渡す。 */
  wakeOnHeld?: (name: string) => boolean;
  store?: NoticeStore;
  /** 今ある session の名前。読めなかった時は undefined（その時は預かりの file を消さない）。 */
  sessionNames?: () => string[] | undefined;
  /** 一覧に無い session の分も消さずに残すか（center が session の記録を読めていない間。一覧が欠けているので、無いのか読めていないのか分からない）。渡しにも行かない。 */
  keepUnknown?: () => boolean;
  /** その会話（id 省略 = 今の会話）の記録に本文が在るか。 */
  alreadyDelivered?: (name: string, text: string, conversationId?: string, since?: number, sentAt?: number) => Promise<boolean | undefined>;
  /** 別の会話で起きた時、前の会話の記録での照合（省略 = 従来どおり held に戻す）。 */
  pastDelivered?: (name: string, text: string, conversationId: string, sentAt: number, stoppedAt?: number) => Promise<PastNoticeVerdict | undefined>;
  /** 渡す前に、その会話の記録に在る同じ本文の行の数。 */
  countDelivered?: (name: string, text: string, conversationId?: string) => Promise<number | undefined>;
  /** test だけ: 渡しの確かめの間隔と、待機中が続いた時の送り直しの間（省略時は既定）。 */
  timing?: { timerMs?: number; idleResendMs?: number };
  log: Logger;
}): StandInBridge {
  const { gate, log } = deps;
  /** 預かりの file を読んだか（restoreStored の後）。読む前に書く時は、file に在ってまだ読んでいない物を残す（上書きで消さない）。 */
  let loaded = false;
  /** この center が memory に持った知らせの id（渡し終えた・消した物も。file に残っていても前の center の物ではない）。 */
  const ours = new Set<string>();
  // id と本文の組で見る（broker が起き直すと id を振り直す）
  const keyOf = (r: PendingRecord): string => `${r.nid}\n${r.text}`;
  const keepUnread = (session: string, recs: PendingRecord[]): PendingRecord[] => {
    for (const r of recs) if (r.nid) ours.add(keyOf(r));
    const old = (deps.store?.loadAll() ?? []).find((f) => f.session === session)?.records ?? [];
    return [...old.filter((r) => !r.nid || !ours.has(keyOf(r))), ...recs];
  };
  const delivery = createNoticeDelivery({
    enqueue: (name, text, o) => deps.enqueue(name, text, () => deps.stateOf(name), o),
    probe: (name) => {
      const p = deps.probe(name);
      if (!p) return undefined;
      return { ...p, state: deps.stateOf(name), running: p.running && !deps.isSleeping(name), ...(deps.startupPending ? { startupPending: deps.startupPending(name) } : {}) };
    },
    hasNotice: async (name, text, conv, since, sentAt) => (deps.alreadyDelivered ? deps.alreadyDelivered(name, text, conv, since, sentAt) : undefined),
    ...(deps.pastDelivered ? { pastNotice: (name: string, text: string, conv: string, sentAt: number, stoppedAt?: number) => deps.pastDelivered!(name, text, conv, sentAt, stoppedAt) } : {}),
    ...(deps.countDelivered ? { begin: (name: string, text: string, conv?: string) => deps.countDelivered!(name, text, conv) } : {}),
    log,
    ...(deps.store ? { persist: (n: string, r: PendingRecord[]) => deps.store!.save(n, loaded ? r : keepUnread(n, r)) } : {}),
    ...(deps.timing?.timerMs !== undefined ? { timerMs: deps.timing.timerMs } : {}),
    ...(deps.timing?.idleResendMs !== undefined ? { idleResendMs: deps.timing.idleResendMs } : {}),
  });
  // 預かりの file は、session の復帰が済んだ後（restoreStored）にだけ読む。復帰の前は一覧が空で、全部消してしまう
  const restoreStored = (): void => {
    loaded = true;
    let known: Set<string> | undefined;
    try {
      const names = deps.sessionNames?.();
      if (names) known = new Set(names);
    } catch {
      known = undefined;
    }
    for (const r of deps.store?.loadAll() ?? []) {
      if (known && !known.has(r.session)) {
        if (deps.keepUnknown?.()) {
          log(`預かりの file の session が一覧に無いが、記録を読めていないので残す: session=${r.session}`);
          continue;
        }
        deps.store?.save(r.session, []);
        log(`預かりの file の session が無い（渡さずに消す）`);
        continue;
      }
      delivery.restore(r.session, r.records);
    }
  };
  const sync = (name: string): void => {
    if (deps.isStandIn(name)) void gate.sync(name, deps.isSleeping(name), { persistent: true });
  };
  const drop = async (name: string): Promise<void> => {
    delivery.forget(name);
    await gate.drop(name);
  };
  return {
    delivery,
    restoreStored,
    isStandIn: deps.isStandIn,
    deliverAwake: (name, m) => {
      const id = (m as { id?: unknown }).id;
      // 預かりの id は message の鍵（id・送り手の id・時刻・本文。broker が起き直して id を振り直しても別の知らせを除かない）
      const key = typeof id === "number" ? messageKey({ ...(m as { from_id?: string; sent_at?: string }), text: m.text, id }) : typeof id === "string" && id ? id : undefined;
      delivery.submit(name, { from: m.from_name, text: m.text }, key ? { id: key } : undefined);
    },
    async onSleepChange(name, sleeping) {
      if (!deps.isStandIn(name)) return gate.sync(name, sleeping);
      await gate.sync(name, sleeping, { persistent: true });
      if (sleeping) {
        // 眠り終えた。記録で確かめ直し、confirmed でない物が在れば起こす（眠る途中に届いた物も held / handed に居る）
        await delivery.settle(name);
        if (deps.wake && delivery.pendingCount(name) > 0 && deps.wakeOnHeld?.(name) !== false) {
          log(`眠った後も知らせが預かりのまま。起こす: session=${name}`);
          void deps.wake(name).catch((e: unknown) => log(`預かりの message のために起こせなかった: session=${name} ${e instanceof Error ? e.message : String(e)}`));
        }
      } else {
        delivery.setStopping(name, false);
        void delivery.poke(name, { wake: true }).catch((e: unknown) => log(`知らせの再試行で例外: session=${name} ${e instanceof Error ? e.message : String(e)}`));
      }
    },
    onSessionEvent(ev) {
      if (ev.reason === "created" || ev.reason === "restored" || ev.reason === "updated") sync(ev.name);
      else if (ev.reason === "deleted") void drop(ev.name);
    },
    async onRenamed(from, to) {
      delivery.rename(from, to);
      await gate.drop(from, to);
      if (deps.isStandIn(to)) await gate.sync(to, deps.isSleeping(to), { persistent: true });
    },
    onActivity(name) {
      if (!deps.isStandIn(name) || !delivery.hasUnits(name)) return;
      void delivery.poke(name).catch((e: unknown) => log(`知らせの再試行で例外: session=${name} ${e instanceof Error ? e.message : String(e)}`));
    },
    dropTransient: (name) => delivery.dropTransient(name),
    notify(name, text, o) {
      if (!deps.isStandIn(name)) return false;
      delivery.submit(name, { from: "bantou", text }, o);
      return true;
    },
  };
}
