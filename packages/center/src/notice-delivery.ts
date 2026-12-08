/**
 * 受け口の無いエージェント（capabilities.messenger = "stand-in"）の session 宛ての messenger の message を、会話へ入れる。
 * center が message を預かり（pending）、adapter.enqueueNotice で 1 回に 1 件ずつ入れる。入れられない時（眠っている・許可待ち・状態不明など）は預かったまま、
 * 状態が変わった時（poke）に呼び直す。入れた物は二度と入れ直さない: 届かなければ log に 1 行（本文は出さない）残し、次の poke で記録を確かめ直すだけ。
 */
import type { NoticeResult } from "./agents/types.js";

/** 1 つの notice の本文の上限（文字）。超える message は複数の notice に割る（捨てない）。 */
export const NOTICE_MAX_CHARS = 6000;
/** 続けて来た message を 1 つの notice にまとめる上限（文字）。 */
export const NOTICE_BATCH_CHARS = 6000;
/** 入れ直しは続けて何回まで。それでも届かない時は捨てずに center が預かり、次に待機中になった時か session が起き直した時に、また試す。 */
export const MAX_RESENDS = 3;
/** 入れ直した知らせの本文に付ける印（再送と分かる）。 */
export const RESEND_MARK = "[resend] ";

export interface InboundNotice {
  from: string;
  text: string;
}

/** 会話に入る形。claude の session で見える形（誰から・本文）に合わせる。 */
export function formatNotice(m: InboundNotice, part?: { n: number; of: number }): string {
  return `[messenger message from ${m.from}${part ? ` (${part.n}/${part.of})` : ""}]\n${m.text}`;
}

/** 1 件を上限で割る。 */
export function splitMessage(m: InboundNotice, max = NOTICE_MAX_CHARS): string[] {
  const chars = [...m.text];
  if (chars.length <= max) return [formatNotice(m)];
  const of = Math.ceil(chars.length / max);
  return Array.from({ length: of }, (_, i) => formatNotice({ from: m.from, text: chars.slice(i * max, (i + 1) * max).join("") }, { n: i + 1, of }));
}

/** 知らせ 1 件（入れる単位）。id = 知らせごとの番号。 */
interface Unit {
  id: number;
  text: string;
  /** これまでに入れた回数分の「記録でもう一度確かめる」手段（初回の本文・再送の本文それぞれ）。 */
  rechecks: (() => Promise<boolean>)[];
  /** 続けて入れ直した回数（預かりから再開した時に 0 に戻る）。 */
  resends: number;
  /** 入れ直しを尽くして預かっている。待機中・起き直しの時だけ試す。 */
  parked: boolean;
  /** 預かりの log を出した。 */
  logged: boolean;
  /** スリープ・リセッションの依頼の文。預かりに数えない・再送しない・file に残さない・他の知らせとまとめない。 */
  transient?: boolean;
  /** 預かりの file から戻した物。渡す前に会話の記録を 1 回確かめる（確かめられた後は false）。 */
  restored?: boolean;
}

interface Slot {
  /** まだ届いていない知らせ（順番どおり）。先頭が checking の物は含まない。 */
  pending: Unit[];
  /** 入れて、届きの確認を待っている間。 */
  inFlight: boolean;
  /** 入れ直しを尽くして外した物（順番どおり）。後ろの知らせが済んだ後、待機中・起き直しの時に試す。 */
  parkedList: Unit[];
  /** 入れたが、待ちの間に記録に出なかった物（次に待機中になった時に確かめ、無ければ入れ直す）。 */
  checking: Unit | null;
  /** 確かめ中の物がある間、待機中が続いている起点（ms）。作業中になったら null に戻して数え直す。 */
  idleSince: number | null;
  timer: NodeJS.Timeout | null;
  /** 今入れている最中の物（保存の対象）。 */
  flying: Unit | null;
}

/** 列に入れた物を入れ直すまでに、待機中が続いているべき時間。列の次の turn は待機中で 4〜10 秒で始まる（実測）ので、それを超えて待つ。 */
export const IDLE_RESEND_MS = 15_000;

export interface PokeContext {
  /** 待機中になった（既定 true）。false = 他の状態の変わり目（入れ直しはしない）。 */
  idle?: boolean;
  /** session が起き直した。 */
  wake?: boolean;
}

export interface NoticeDelivery {
  /** message を預かり、入れられるなら入れる。 */
  submit(session: string, m: InboundNotice, o?: { transient?: boolean }): void;
  /** 確かめ中の物を会話の記録で確かめ直し、記録に在る物は預かりから外す（眠る前に呼ぶ）。 */
  recheck(session: string): Promise<void>;
  /** 預かり（file の分）を、改名の先へ引き継ぐ。 */
  rename(from: string, to: string): void;
  /** 状態が変わった（待機中になった・起きた等）。入れられなかった物の再試行と、届きの確かめ・入れ直し。 */
  poke(session: string, ctx?: PokeContext): Promise<void>;
  /** center の再起動の後、残しておいた本文を預かりに戻す（入れ方は submit と同じ。本文は整形済み）。 */
  restore(session: string, texts: string[]): void;
  /** 預かっている件数（まだ届いていない知らせ。確かめ中の物も含む）。 */
  pendingCount(session: string): number;
  forget(session: string): void;
}

export function createNoticeDelivery(opts: { enqueue: (session: string, text: string) => Promise<NoticeResult>; log: (msg: string) => void; idleResendMs?: number; now?: () => number; /** 預かっている本文を center の再起動で失わないよう残す先。 */ persist?: (session: string, texts: string[]) => void; /** 預かりから戻した本文が、既に会話の記録に在るか。true = 在る、false = 無い、undefined = 確かめられない（会話の id が分からない等。今の動きで渡す）。投げたら undefined 扱い。 */ alreadyDelivered?: (session: string, text: string) => Promise<boolean | undefined> }): NoticeDelivery {
  const idleResendMs = opts.idleResendMs ?? IDLE_RESEND_MS;
  const clock = opts.now ?? Date.now;
  const slots = new Map<string, Slot>();
  let nextId = 1;
  const slotOf = (s: string): Slot => {
    let v = slots.get(s);
    if (!v) slots.set(s, (v = { pending: [], parkedList: [], inFlight: false, checking: null, idleSince: null, timer: null, flying: null }));
    return v;
  };
  const save = (session: string): void => {
    if (!opts.persist) return;
    const v = slots.get(session);
    const units = v ? [v.flying, v.checking, ...v.pending, ...v.parkedList].filter((u): u is Unit => u !== null && u.transient !== true) : [];
    try {
      opts.persist(session, units.map((u) => u.text));
    } catch (e) {
      opts.log(`預かった知らせを残せない: session=${session} ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const pumpInner = async (session: string, retryParked = false): Promise<void> => {
    const slot = slotOf(session);
    if (slot.inFlight || slot.checking) return;
    if (slot.pending.length === 0) {
      if (!retryParked || slot.parkedList.length === 0) return;
      const back = slot.parkedList.shift()!;
      back.parked = false;
      back.resends = 0;
      slot.pending.push(back);
    }
    slot.inFlight = true;
    // 預かりの file から戻した物は、渡す前に記録を 1 回確かめる（渡した直後に center が落ちた時に 2 回渡さない）
    if (opts.alreadyDelivered) {
      for (const u of [...slot.pending]) {
        if (!u.restored) continue;
        let r: boolean | undefined;
        try {
          r = await opts.alreadyDelivered(session, u.text);
        } catch {
          r = undefined;
        }
        if (r === undefined) continue;
        u.restored = false;
        if (r) {
          slot.pending = slot.pending.filter((x) => x !== u);
          opts.log(`預かりから戻した知らせは既に会話に在る（渡さない）: session=${session} id=${u.id}`);
        }
      }
      save(session);
      if (slot.pending.length === 0) {
        slot.inFlight = false;
        return;
      }
    }
    // 初めて入れる短い message は続けて 1 つにまとめる（1 件ごとに turn が増えるのを避ける）。入れ直しの物は単独
    const batch: Unit[] = [slot.pending.shift()!];
    if (batch[0].rechecks.length === 0 && !batch[0].transient) {
      let size = batch[0].text.length;
      while (slot.pending.length > 0 && slot.pending[0].rechecks.length === 0 && !slot.pending[0].transient && size + slot.pending[0].text.length + 2 <= NOTICE_BATCH_CHARS) {
        size += slot.pending[0].text.length + 2;
        batch.push(slot.pending.shift()!);
      }
    }
    const unit: Unit = batch.length === 1 ? batch[0] : { ...batch[0], text: batch.map((u) => u.text).join("\n\n") };
    slot.flying = unit;
    save(session);
    const body = unit.rechecks.length > 0 ? `${RESEND_MARK}${unit.text}` : unit.text;
    let r: NoticeResult;
    try {
      r = await opts.enqueue(session, body);
    } catch (e) {
      r = { queued: false, reason: e instanceof Error ? e.message : String(e) };
    }
    slot.flying = null;
    if (!r.queued) {
      // 依頼の文は預からない（眠れない session になる）。捨てて、依頼の側の時間切れに任せる
      if (unit.transient) opts.log(`依頼の文を会話へ入れられない（預からない）: session=${session} reason=${r.reason}`);
      else slot.pending.unshift(...batch);
      slot.inFlight = false;
      if (unit.transient) return pump(session, retryParked);
      opts.log(`会話へ入れられない（預かる）: session=${session} reason=${r.reason}`);
      return;
    }
    unit.rechecks.push(r.recheck);
    const ok = await r.delivered.catch(() => false);
    slot.inFlight = false;
    if (ok) return pump(session, retryParked);
    slot.checking = unit; // 次に待機中になった時に、記録を読み直して、無ければ入れ直す
  };
  const pump = async (session: string, retryParked = false): Promise<void> => {
    try {
      await pumpInner(session, retryParked);
    } finally {
      save(session);
    }
  };
  return {
    restore(session, texts) {
      for (const text of texts) slotOf(session).pending.push({ id: nextId++, text, rechecks: [], resends: 0, parked: false, logged: false, restored: true });
      void pump(session);
    },
    submit(session, m, o) {
      for (const text of splitMessage(m)) slotOf(session).pending.push({ id: nextId++, text, rechecks: [], resends: 0, parked: false, logged: false, ...(o?.transient ? { transient: true } : {}) });
      void pump(session);
    },
    async recheck(session) {
      const slot = slots.get(session);
      const u = slot?.checking;
      if (!slot || !u || slot.inFlight) return;
      let landed = false;
      for (const rc of u.rechecks) if (await rc().catch(() => false)) landed = true;
      if (landed && slot.checking === u) {
        slot.checking = null;
        save(session);
      }
    },
    rename(from, to) {
      const v = slots.get(from);
      if (!v) return;
      if (v.timer) clearTimeout(v.timer);
      v.timer = null;
      slots.delete(from);
      const t = slotOf(to);
      t.pending.push(...(v.checking ? [v.checking] : []), ...v.pending);
      t.parkedList.push(...v.parkedList);
      try { opts.persist?.(from, []); } catch { /* 消せなくても進む */ }
      void pump(to);
    },
    async poke(session, ctx = {}) {
      const slot = slots.get(session);
      if (!slot) return;
      const idle = ctx.idle !== false;
      const u = slot.checking;
      let justParked = false;
      if (u && !slot.inFlight) {
        // 入れ直す前に、記録をもう一度読む（在れば入れ直さない）
        let landed = false;
        for (const rc of u.rechecks) if (await rc().catch(() => false)) landed = true;
        // 待機中が続いた時間を数える（作業中になったら数え直す）。記録に出ないまま 15 秒続いた時だけ入れ直す。起き直した時（列が消えている）はすぐ
        if (!idle) slot.idleSince = null;
        else if (slot.idleSince === null) slot.idleSince = clock();
        const waited = slot.idleSince === null ? 0 : clock() - slot.idleSince;
        const due = ctx.wake === true || (idle && waited >= idleResendMs);
        if (landed) slot.checking = null;
        else if (idle && !due) {
          // まだ待つ。残りの時間が過ぎたらもう一度見る
          if (slot.timer) clearTimeout(slot.timer);
          slot.timer = setTimeout(() => {
            slot.timer = null;
            void this.poke(session, { idle: true }).catch(() => {});
          }, Math.max(0, idleResendMs - waited) + 50);
          slot.timer.unref?.();
          return;
        } else if (due) {
          slot.idleSince = null;
          slot.checking = null;
          if (u.transient) {
            // 依頼の文は再送しない
          } else if (u.resends < MAX_RESENDS) u.resends++;
          else {
            u.parked = true;
            justParked = true;
            if (!u.logged) {
              u.logged = true;
              opts.log(`知らせが記録に出ない。入れ直しを${MAX_RESENDS}回尽くした。預かって、次に待機中になった時か起き直した時にまた試す: session=${session} id=${u.id}`);
            }
          }
          if (u.transient) opts.log(`依頼の文が記録に出ない（再送しない）: session=${session}`);
          else if (u.parked) slot.parkedList.push(u);
          else slot.pending.unshift(u);
        }
      }
      await pump(session, (idle || ctx.wake === true) && !justParked);
    },
    pendingCount: (s) => {
      const v = slots.get(s);
      return v ? [...v.pending, ...v.parkedList, ...(v.checking ? [v.checking] : [])].filter((u) => !u.transient).length : 0;
    },
    forget: (s) => {
      const v = slots.get(s);
      if (v?.timer) clearTimeout(v.timer);
      slots.delete(s);
      try {
        opts.persist?.(s, []);
      } catch {
        // 残せなくても消す側は止めない
      }
    },
  };
}
