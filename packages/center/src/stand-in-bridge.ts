/**
 * 身代わりが messenger を受ける session（capabilities.messenger = "stand-in"）の配線。
 * - 身代わりの登録は、作る・起こす・眠る・消す・改名・center の再起動で 1 つだけ続く（sleep-gate の persistent）。
 * - 起きている間に届いた message は notice-delivery が預かり、adapter.enqueueNotice で会話へ入れる。作業状態が待機中になった時に入れ直す（poke）。
 * claude の session には何もしない（sleep-gate の今の道のまま）。
 */
import type { NoticeResult } from "./agents/types.js";
import type { NoticeStore } from "./notice-store.js";
import { createNoticeDelivery, type NoticeDelivery } from "./notice-delivery.js";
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
  /** 承認の知らせ直しなど、center 自身の知らせを会話へ入れる。stand-in の session なら true（入れる。貼らない）。 */
  notify(name: string, text: string, o?: { transient?: boolean }): boolean;
  isStandIn(name: string): boolean;
  delivery: NoticeDelivery;
}

export function createStandInBridge(deps: {
  gate: Pick<SleepGate, "sync" | "drop">;
  isStandIn: (name: string) => boolean;
  isSleeping: (name: string) => boolean;
  stateOf: (name: string) => SessionActivity;
  enqueue: (name: string, text: string, state: () => SessionActivity) => Promise<NoticeResult>;
  /** 眠り終えた時に預かりが在れば起こす（SessionManager.wake）。省略時は起こさない。 */
  wake?: (name: string) => Promise<unknown>;
  /** 預かっている本文の置き場（center の再起動で失わない）。省略時は memory だけ。 */
  store?: NoticeStore;
  /** 今ある session の名前。読めなかった時は undefined（その時は預かりの file を消さない）。 */
  sessionNames?: () => string[] | undefined;
  /** その session の会話の記録に、この本文が既に在るか（true / false / 確かめられない = undefined）。 */
  alreadyDelivered?: (name: string, text: string) => Promise<boolean | undefined>;
  log: Logger;
}): StandInBridge {
  const { gate, log } = deps;
  const delivery = createNoticeDelivery({ enqueue: (name, text) => deps.enqueue(name, text, () => deps.stateOf(name)), log, ...(deps.store ? { persist: (n: string, t: string[]) => deps.store!.save(n, t) } : {}), ...(deps.alreadyDelivered ? { alreadyDelivered: deps.alreadyDelivered } : {}) });
  // center の再起動の前に預かっていた物を戻す（渡せたら消える）
  // その名前の session が無い物は、渡さずに消す（session の一覧が読めない時は消さない）
  let known: Set<string> | undefined;
  try {
    const names = deps.sessionNames?.();
    if (names) known = new Set(names);
  } catch {
    known = undefined;
  }
  for (const r of deps.store?.loadAll() ?? []) {
    if (known && !known.has(r.session)) {
      deps.store?.save(r.session, []);
      log(`預かりの file の session が無い（渡さずに消す）`);
      continue;
    }
    delivery.restore(r.session, r.texts);
  }
  const sync = (name: string): void => {
    if (deps.isStandIn(name)) void gate.sync(name, deps.isSleeping(name), { persistent: true });
  };
  const drop = async (name: string): Promise<void> => {
    delivery.forget(name);
    await gate.drop(name);
  };
  return {
    delivery,
    isStandIn: deps.isStandIn,
    deliverAwake: (name, m) => delivery.submit(name, { from: m.from_name, text: m.text }),
    async onSleepChange(name, sleeping) {
      if (!deps.isStandIn(name)) return gate.sync(name, sleeping);
      await gate.sync(name, sleeping, { persistent: true });
      // 眠る途中（止まってから眠り終わるまで）に届いて預かった message は、眠り終えても誰も起こさない。ここで起こして渡す
      if (sleeping) await delivery.recheck(name); // 眠る前に届いていた物は、記録で確かめ直して預かりから外す
      if (sleeping && deps.wake && delivery.pendingCount(name) > 0) {
        log(`眠る途中に届いた message が預かりのまま。起こす: session=${name}`);
        void deps.wake(name).catch((e: unknown) => log(`預かりの message のために起こせなかった: session=${name} ${e instanceof Error ? e.message : String(e)}`));
      }
      // 起き直した時は、預かっている物をまた試す
      if (!sleeping) void delivery.poke(name, { idle: deps.stateOf(name) === "idle", wake: true }).catch((e: unknown) => log(`知らせの再試行で例外: session=${name} ${e instanceof Error ? e.message : String(e)}`));
    },
    onSessionEvent(ev) {
      if (ev.reason === "created" || ev.reason === "restored" || ev.reason === "updated") sync(ev.name);
      else if (ev.reason === "deleted") void drop(ev.name);
    },
    async onRenamed(from, to) {
      delivery.rename(from, to); // 預かりを先の名前へ引き継ぐ（file も付け替わる）
      await gate.drop(from);
      if (deps.isStandIn(to)) await gate.sync(to, deps.isSleeping(to), { persistent: true });
    },
    onActivity(name) {
      if (!deps.isStandIn(name) || delivery.pendingCount(name) === 0) return;
      // 待機中でない変わり目（次の turn の始まり）でも呼ぶ: 書きかけで預かった物を、普段の列で入れる
      void delivery.poke(name, { idle: deps.stateOf(name) === "idle" }).catch((e: unknown) => log(`知らせの再試行で例外: session=${name} ${e instanceof Error ? e.message : String(e)}`));
    },
    notify(name, text, o) {
      if (!deps.isStandIn(name)) return false;
      delivery.submit(name, { from: "bantou", text }, o);
      return true;
    },
  };
}
