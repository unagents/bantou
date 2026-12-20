/**
 * スリープ中の session の messenger の身代わり peer。
 *
 * session をスリープさせると claude が止まり、claude の messenger peer（名前 = capSessionName(session)）は登録から消える。
 * center が同じ名前の身代わりの peer を登録しておくと、その session 宛の message（他の session・remote の完了通知など）は身代わりに届く。
 * 届いたら (1) 身代わりを外す (2) session を起こす（新しい会話。眠る時の引継ぎが最初の入力で渡る） (3) 起きた claude の peer が現れるまで待って、届いた message を渡す。
 * 眠っていない session には身代わりを置かない（同名の peer が並ばない）。broker に繋がらない間は定期的に登録をやり直す。
 */
import type { LinkClient, LinkInbound, PeerMark, TakenMessage } from "./server-link.js";
import type { Logger } from "./log.js";
import { randomUUID } from "node:crypto";
import { messageKey } from "./message-key.js";
import type { NoticeStore } from "./notice-store.js";
import type { PendingRecord } from "./notice-delivery.js";

/**
 * 預かりの file（pending-sleep-messages）の 1 件。0.1.82 の形（text・status）に id を足した物（0.1.82 の code は id を読まずに本文を渡す）。
 * id: messenger の message が在ればその鍵（"k:<hash>"。message-key.ts）、無ければ center が振った "c:<uuid>"。0.1.82 が書いた物には無い。
 * 途中の版が書いた "m:<id>" も、そのまま 1 件の id として読む（新しい鍵とは突き合わない。渡し漏れはしない）。
 */
export type StoredRecord = PendingRecord & { id?: string };

export interface SleepGate {
  /**
   * session の眠りの状態が変わった（sleeping = 今眠っている）。眠った・眠ったまま復帰 = 身代わりを置く。起きた・消えた = 外す。
   * 返す Promise: 外す時は、身代わりの登録を外し終えた時（預かっていた message の受け渡しは待たない）。置く時は、最初の登録の試みが済んだ時（失敗して再試行に回った時を含む）。
   * 呼び手は、本人の claude を起動する前に外す側の Promise を待つ（broker に同じ名前を重ねて登録しない）。投げない。
   */
  sync(name: string, sleeping: boolean, o?: { persistent?: boolean }): Promise<void>;
  /**
   * session が消えた・改名した: 身代わりを外して控えも消す。外し終えるまで待つ。投げない。
   * 改名（movedTo）の時は、まだ渡していない message の file を新しい名前へ移す（消えた時は file も消す）。
   */
  drop(name: string, movedTo?: string): Promise<void>;
  /** persistent の身代わりから message を送る（送り手 = 身代わりの登録名 = その session の `<session>-cap`）。身代わりが無い・送れない時は投げる。 */
  send(name: string, to: string, text: string): Promise<void>;
  /** persistent の身代わりから見える peer（自分は除く）。身代わりが無い時は投げる。 */
  peers(name: string): Promise<{ name: string; hostname?: string; summary?: string }[]>;
  /**
   * center の起動の後: file に残っていた「眠っている間に届いた message」を、起こして渡す（渡した後は消す）。session の復帰が済んでから呼ぶ。
   * 無い session の file は渡さずに消す。
   */
  restoreStored(): Promise<void>;
  /**
   * claude の session が準備完了になった: その名前の預かり（file）が在り、渡している途中の物でなければ渡す。
   * 眠っている session は起こさない（呼び手は claude の session だけで呼ぶ）。
   */
  onReady(name: string): Promise<void>;
  /**
   * 止める前に引き取った未読を name へ渡す。file に残し（id で重複を除く）、眠っていれば起こして、起きていれば新しい claude の登録を待って渡す。
   * deliver=false なら file に残すだけ（center の終了。次の起動の restoreStored が渡す）。
   */
  adopt(name: string, msgs: TakenMessage[], o?: { deliver?: boolean; mark?: PeerMark | null }): Promise<void>;
  /** adopt（deliver:false）で file に残した物を、止めた後に渡す（眠っていれば起こす）。 */
  deliverKept(name: string, msgs: TakenMessage[], mark?: PeerMark): Promise<void>;
  /** adopt で file に残した物を消す（止めに失敗し、元の claude が読める時）。 */
  unadopt(name: string, msgs: TakenMessage[]): void;
  /** 全部の身代わりを外す（center の終了）。 */
  close(): Promise<void>;
  /** 今身代わりを置いている（置こうとしている）session の名前。 */
  standingIn(): string[];
}

interface Slot {
  name: string;
  client: LinkClient | null;
  timer: NodeJS.Timeout | null;
  /** 外した（以後 connect が済んでも使わない）。 */
  gone: boolean;
  /** 起こしの最中（message を取りこぼさないよう、起きるまでの間に届いた分も束ねる）。 */
  waking: boolean;
  pending: LinkInbound[];
  /** 最初の登録の試み（connect）。置いた時に作る。 */
  firstConnect: Promise<void> | null;
  /** 起きている間も身代わりを続ける（messenger の受け口が無いエージェント）。眠る・起きるで登録を付け外ししない。 */
  persistent: boolean;
  /** persistent で、今起きている（message は起こさず deliverAwake へ）。 */
  awake: boolean;
  /** 外す処理（release）。1 度だけ走らせ、何度でも待てる。 */
  releasing: Promise<void> | null;
}

/** 眠っている claude へ渡す文（受けた message の整形）。 */
// 止める直前に引き取った物（msgId つき）は、止まるまでの間に claude が自分で読んでいる事がある（消える側に倒さないため、もう 1 度渡す）
const FORWARD_HEAD = "[session が止まっている間に届いた message。送り手: ";
export const sleepMessageText = (m: LinkInbound): string =>
  `${FORWARD_HEAD}${m.from_name}${(m as { msgId?: number }).msgId !== undefined ? "。既に読んで対応した物なら、繰り返さない" : ""}] ${m.text}`;

export function createSleepGate(opts: {
  /** 身代わりの client（名前 = peerName の別の messenger client）。 */
  clientFactory: (peerName: string) => LinkClient;
  /** session を起こす（SessionManager.wake。resume）。 */
  wake: (name: string) => Promise<unknown>;
  /** 起きた session の claude の peer へ text を messenger（pull）で渡す（link.notifyPeer）。 */
  deliver: (name: string, text: string, mark?: PeerMark) => Promise<{ ok: boolean; reason?: string; to?: string }>;
  /**
   * 起こす前の印（失敗は null）。起きた後の送りは、この印より後に登録された peer（新しい claude）だけに送る。
   * 眠らせた claude の登録は broker に最大約 60 秒残る。絞らないと、起床直後の送りが新しい claude の peer の登録前に古い peer へ届き（ok になり）消える。
   */
  peerMark?: (name: string) => Promise<PeerMark | null>;
  /** persistent の session で、起きている時（と起こした後）に届いた message を会話へ入れる。投げない。 */
  deliverAwake?: (name: string, m: LinkInbound) => void;
  /** 起こせなかった後、まだ眠っているか（眠っているなら身代わりを置き直す）。省略時は置き直さない。 */
  isSleeping?: (name: string) => boolean;
  /** session 名 → messenger の peer 名（capSessionName）。 */
  peerName: (name: string) => string;
  /**
   * center 自身の messenger の名前と peer id（deliver の送り手。link.name）。身代わりが受けた転送が center 自身から来たかを見分ける。
   * 省略時は、身代わりの peer id から来た物だけを自分の物と見る。
   */
  self?: () => { name?: string; id?: string | null };
  log: Logger;
  /** broker に繋がらない時の登録のやり直し間隔（既定 30 秒）。 */
  retryMs?: number;
  /** 起きた claude の peer を待つ間隔（既定 2 秒）と上限（既定 180 秒）。 */
  deliverIntervalMs?: number;
  deliverTimeoutMs?: number;
  /**
   * 眠っている claude 宛てに受けた message（まだ渡していない物）の置き場。受けた時、起こす前に file に残し、渡したら消す。
   * center が起こしている途中で強制終了されても、起動の後に restoreStored で起こして渡せる。
   */
  store?: NoticeStore;
  /** 今ある session の名前。読めなかった時は undefined（file を消さない）。 */
  sessionNames?: () => string[] | undefined;
  /** 一覧に無い session の分も消さずに残すか（center が session の記録を読めていない間。一覧が欠けているので、無いのか読めていないのか分からない）。渡しにも行かない。 */
  keepUnknown?: () => boolean;
  /**
   * center の起動: restoreStored が終わるまで「復元の前」の状態で始める（daemon が渡す）。
   * 復元の前の onReady は名前だけ覚えて復元の後に 1 回処理し、復元の前の書き込みは file の今の中身を先に合わせる。省略時は復元の後として動く。
   */
  restoring?: boolean;
}): SleepGate {
  const { log } = opts;
  const retryMs = opts.retryMs ?? 30_000;
  const deliverIntervalMs = opts.deliverIntervalMs ?? 2_000;
  const deliverTimeoutMs = opts.deliverTimeoutMs ?? 180_000;
  const slots = new Map<string, Slot>();
  let closed = false;
  const sleepMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  /** file から戻した message の、渡す文（受けた時に整形した物）。 */
  const restoredText = new WeakMap<LinkInbound, string>();
  const textOf = (m: LinkInbound): string => restoredText.get(m) ?? sleepMessageText(m);

  /**
   * 預かりの 1 件ごとの id（file に残す。突き合わせと重複除きはこれだけで行う）。
   * messenger の message の id が在れば鍵（"k:<hash>"。id・送り手の id・時刻・本文から作る。止める時の引き取り・身代わりが受けた物・身代わりの控えで同じ）、無ければ center が振る（"c:<uuid>"）。
   */
  const ids = new WeakMap<LinkInbound, string>();
  const idOf = (m: LinkInbound): string => {
    let id = ids.get(m);
    if (id) return id;
    const n = (m as { msgId?: unknown }).msgId ?? (m as { id?: unknown }).id;
    id = typeof n === "number" ? messageKey({ ...(m as { from_id?: string; sent_at?: string }), text: m.text, id: n }) : `c:${randomUUID()}`;
    ids.set(m, id);
    return id;
  };
  const findById = (name: string, id: string): LinkInbound | undefined => (unsent.get(name) ?? []).find((m) => idOf(m) === id);

  /**
   * 渡している途中の物（deliverAll の中か、起こす途中の身代わりの pending に在る）。準備完了の受け渡し（onReady）・deliverKept はこれを除く（同じ物を 2 度渡さない）。
   * 渡せずに諦めた物・捨てた pending は外す（file に残り、次の準備完了で渡る）。
   */
  const claimed = new WeakSet<LinkInbound>();
  const claim = (ms: readonly LinkInbound[]): void => {
    for (const m of ms) claimed.add(m);
  };
  const unclaim = (ms: readonly LinkInbound[]): void => {
    for (const m of ms) claimed.delete(m);
  };
  /** 受けたがまだ渡していない message（session ごと）。file と同じ内容。 */
  const unsent = new Map<string, LinkInbound[]>();
  /** 復元（restoreStored）の前か。前の間は、file に他の道（adoptAwakeSpools）が書き足しうる。 */
  let restoring = opts.restoring === true && opts.store !== undefined;
  /** 復元の前に来た準備完了の名前（復元の後に 1 回処理する）。 */
  const readyBeforeRestore = new Set<string>();
  /** session ごとの、file から読んだ・file に書いた物の id（まだ読んでいない物を見分ける）。 */
  const fileSeen = new Map<string, Set<string>>();
  /**
   * file に在ってまだ読んでいない物を unsent に合わせる。memory に在る物だけで file を置き換える前に、必ずこれを通す（この 1 か所）。
   * 復元の前は毎回 file を読み直す（他の道が書き足しうる）。復元の後は、まだ読んでいない名前だけ読む。
   * 突き合わせは id だけ。id の無い物（0.1.82 が書いた file）は 1 件ずつ別の id を振り、file に書き戻す（本文が同じでもまとめない）。
   */
  const absorb = (name: string, force = false): void => {
    if (!opts.store) return;
    if (!force && !restoring && fileSeen.has(name)) return;
    let records: StoredRecord[] = [];
    try {
      records = opts.store.loadAll().find((r) => r.session === name)?.records ?? [];
    } catch {
      records = [];
    }
    const seen = fileSeen.get(name) ?? new Set<string>();
    const known = new Set((unsent.get(name) ?? []).map(idOf));
    const added: LinkInbound[] = [];
    let legacy = false;
    const now = new Set<string>();
    for (const rec of records) {
      let id = typeof rec.id === "string" && rec.id.length > 0 ? rec.id : "";
      if (!id) {
        id = `c:${randomUUID()}`;
        legacy = true;
      }
      if (now.has(id)) continue;
      now.add(id);
      if (seen.has(id) || known.has(id)) continue;
      const m: LinkInbound = { from_name: "", text: rec.text };
      restoredText.set(m, rec.text);
      ids.set(m, id);
      added.push(m);
    }
    fileSeen.set(name, now);
    if (added.length > 0) unsent.set(name, [...added, ...(unsent.get(name) ?? [])]);
    // id の無い物に振った id を file に残す（次に読んだ時に、同じ物を別の物として読み直さない）
    if (legacy) writeUnsent(name);
  };
  const writeUnsent = (name: string): void => {
    if (!opts.store) return;
    const list = unsent.get(name) ?? [];
    if (list.length === 0) unsent.delete(name);
    opts.store.save(name, list.map((m): StoredRecord => ({ text: textOf(m), status: "held", id: idOf(m) })));
    fileSeen.set(name, new Set(list.map(idOf)));
  };
  const saveUnsent = (name: string): void => {
    if (!opts.store) return;
    absorb(name);
    writeUnsent(name);
  };
  /** 預かりに足す（file に残す）。同じ id の物が既に在れば足さず、在る方を返す。 */
  const keep = (name: string, m: LinkInbound): LinkInbound => {
    absorb(name);
    const had = findById(name, idOf(m));
    if (had) return had;
    const list = unsent.get(name) ?? [];
    list.push(m);
    unsent.set(name, list);
    saveUnsent(name); // 起こす前に残す
    return m;
  };
  const settled = (name: string, m: LinkInbound): void => {
    const list = unsent.get(name);
    if (!list) return;
    const i = list.indexOf(m);
    if (i >= 0) list.splice(i, 1);
    saveUnsent(name);
  };

  /** 身代わりの登録の id（登録してから、外し終えるまで）。center 自身の転送が身代わりに落ちたかを見分ける。 */
  const standInPeerIds = new Set<string>();

  const release = (slot: Slot): Promise<void> => {
    if (slot.releasing) return slot.releasing;
    slot.gone = true;
    if (slot.timer) clearTimeout(slot.timer);
    slot.timer = null;
    const c = slot.client;
    slot.client = null;
    const id = c?.peer?.id;
    slot.releasing = c
      ? c
          .close()
          .catch(() => {})
          .finally(() => {
            if (id) standInPeerIds.delete(id);
          })
      : Promise.resolve();
    return slot.releasing;
  };

  /**
   * 渡している途中の宛先（deliverAll ごと）。渡している途中で改名されたら、その宛先だけを新しい名前へ移す。
   * 名前どうしの対応は残さない（後で旧名と同じ名前で作った session 宛ての物を、改名先へ回さない）。
   */
  const inflight = new Set<{ to: string }>();

  const deliverAll = async (slot: Slot, messages: LinkInbound[], mark?: PeerMark): Promise<void> => {
    const target = { to: slot.name };
    claim(messages);
    inflight.add(target);
    try {
      await deliverEach(slot, messages, target, mark);
    } finally {
      inflight.delete(target);
    }
  };

  const deliverEach = async (slot: Slot, messages: LinkInbound[], target: { to: string }, mark?: PeerMark): Promise<void> => {
    for (const [i, m] of messages.entries()) {
      const deadline = Date.now() + deliverTimeoutMs;
      let last = "";
      for (;;) {
        // 起こした後、渡す前に眠りに戻った（claude が起動し切れなかった）: 置き直した身代わり宛てに送ると、また起こしてしまう。次に起きた時に渡すよう引き継ぐ
        const next = slots.get(slot.name);
        if (next && next !== slot && !next.waking && opts.isSleeping?.(slot.name)) {
          next.pending.unshift(...messages.slice(i));
          return;
        }
        const to = target.to;
        let r = await opts.deliver(to, textOf(m), mark);
        // 送り先が身代わり（まだ登録が残っている）だった: claude には届いていない。身代わりはこれを捨てる（onInbound）ので、渡せなかった物として送り直す
        if (r.ok && r.to !== undefined && standInPeerIds.has(r.to)) r = { ok: false, reason: `身代わり peer に届いた（${r.to}）` };
        if (r.ok) {
          settled(to, m);
          log(`message を渡した: session=${to} id=${(m as { msgId?: number }).msgId ?? "-"}`);
          break;
        }
        last = r.reason ?? "";
        if (closed) {
          // center の終了: file に残したまま（次の起動の restoreStored・準備完了が渡す）
          unclaim(messages.slice(i));
          return;
        }
        if (Date.now() >= deadline) {
          // 捨てずに file に残す（次の準備完了で渡る）。log へも全文を残す
          log(`スリープ中に届いた message を渡せなかった（${Math.round(deliverTimeoutMs / 1000)} 秒待った。file に残し、次の準備完了で渡す）: session=${to} from=${m.from_name} reason=${last} text=${JSON.stringify(m.text)}`);
          unclaim([m]);
          break;
        }
        await sleepMs(deliverIntervalMs);
      }
    }
  };

  const flushAwake = (slot: Slot): void => {
    for (const m of slot.pending.splice(0)) opts.deliverAwake?.(slot.name, m);
  };

  /** 送り手がこの center 自身（center の peer の名前か id、または身代わりの peer id）か。他の peer から来た、たまたま同じ頭の物は預かる（失わない）。 */
  const fromSelf = (m: LinkInbound): boolean => {
    if (m.from_id !== undefined && standInPeerIds.has(m.from_id)) return true;
    const me = opts.self?.();
    if (!me) return false;
    if (me.id && m.from_id === me.id) return true;
    return !!me.name && m.from_name === me.name;
  };

  const onInbound = (slot: Slot, m: LinkInbound): void => {
    // center 自身の転送（起きた claude 宛て。頭の文つき）が、まだ登録の残る身代わりに落ちた: 預かり直さない（頭の文を重ねてもう 1 度送ると 2 重に届く）。
    // 転送の元は預かり（file）に残り、送った側（deliverEach）が身代わりに落ちた物を渡せなかった物として送り直す
    if (m.text.startsWith(FORWARD_HEAD) && fromSelf(m)) {
      log(`身代わりが center 自身の転送を受けた（預かり直さずに捨てる）: session=${slot.name} id=${(m as { id?: number }).id ?? "-"}`);
      return;
    }
    // 本文は出さない（id と session 名だけ）
    log(`身代わりが message を受けた: session=${slot.name} id=${(m as { id?: number; msgId?: number }).id ?? (m as { msgId?: number }).msgId ?? "-"}`);
    if (slot.persistent && opts.deliverAwake) {
      if (slot.awake) {
        opts.deliverAwake(slot.name, m);
        return;
      }
      // 眠っている: 受けたらすぐ知らせの預かり（file に残る held）へ渡し、それから起こす（起こしている途中で center が落ちても失われない）。身代わりは外さない
      opts.deliverAwake(slot.name, m);
      if (slot.waking) return;
      slot.waking = true;
      log(`スリープ中の session 宛の message を受けた。起こす: session=${slot.name} from=${m.from_name}`);
      void opts
        .wake(slot.name)
        .then(() => {
          slot.awake = true;
        })
        .catch((e) => log(`スリープ中の session を起こせなかった（message は預かったまま）: session=${slot.name} ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => {
          slot.waking = false;
        });
      return;
    }
    if (slot.waking) {
      // 同じ id の物が預かりに在れば足さない（控えから受け直した物など）。渡している途中でなければ、在る方を渡す
      const k = keep(slot.name, m);
      if (claimed.has(k)) return;
      slot.pending.push(k);
      claim([k]);
      return;
    }
    if (slot.gone) return;
    const k = keep(slot.name, m);
    if (claimed.has(k)) return;
    slot.pending.push(k);
    claim([k]);
    log(`スリープ中の session 宛の message を受けた。起こす: session=${slot.name} from=${m.from_name}`);
    kick(slot);
  };

  /** 溜まった message を渡すために起こす（身代わりを外し、起こし、渡す）。 */
  const kick = (slot: Slot): void => {
    if (slot.waking) return;
    slot.waking = true;
    claim(slot.pending);
    void (async () => {
      try {
        // 身代わりを先に外す（外さないと、起きた claude の peer と同名が並ぶ）
        await release(slot);
        slots.delete(slot.name);
        const mark = (await opts.peerMark?.(slot.name)) ?? undefined;
        await opts.wake(slot.name);
        await deliverAll(slot, slot.pending.splice(0), mark);
      } catch (e) {
        log(`スリープ中の session を起こせなかった: session=${slot.name} ${e instanceof Error ? e.message : String(e)}`);
        if (opts.isSleeping?.(slot.name)) {
          // 溜まった message は捨てず、置き直した身代わりへ引き継ぐ（次に起きた時に渡す）
          const kept = slot.pending.splice(0);
          void gate.sync(slot.name, true);
          slots.get(slot.name)?.pending.unshift(...kept);
        } else {
          // もう眠っていない（消えた等）。引き継ぎ先が無いので、捨てずに全文を log に残す（file に残っていれば、次の準備完了で渡る）
          const left = slot.pending.splice(0);
          unclaim(left);
          for (const m of left) log(`起こせず、渡せなかった message: session=${slot.name} from=${m.from_name} text=${JSON.stringify(m.text)}`);
        }
      }
    })();
  };

  const connect = async (slot: Slot): Promise<void> => {
    if (slot.gone || closed) return;
    const client = opts.clientFactory(opts.peerName(slot.name));
    slot.client = client;
    client.onMessage((m) => onInbound(slot, m));
    try {
      await client.connect();
    } catch (e) {
      slot.client = null;
      await client.close().catch(() => {});
      if (slot.gone || closed) return;
      log(`身代わり peer を登録できない（${Math.round(retryMs / 1000)} 秒後に再試行）: session=${slot.name} ${e instanceof Error ? e.message : String(e)}`);
      slot.timer = setTimeout(() => void connect(slot), retryMs);
      slot.timer.unref();
      return;
    }
    if (slot.gone || closed) {
      await client.close().catch(() => {});
      return;
    }
    if (client.peer?.id) standInPeerIds.add(client.peer.id);
    log(`身代わり peer を登録: session=${slot.name} peer=${client.peer?.id ?? "?"}`);
  };

  /** 渡した・引き取った message の鍵（同じ物を 2 度渡さない。session ごと。id だけでは見ない: broker が起き直すと id を振り直す）。 */
  const seenIds = new Map<string, Set<string>>();
  const fresh = (name: string, msgs: TakenMessage[]): LinkInbound[] => {
    const seen = seenIds.get(name) ?? new Set<string>();
    seenIds.set(name, seen);
    const out: LinkInbound[] = [];
    for (const m of msgs) {
      const k = messageKey(m);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ ...(m.from_id ? { from_id: m.from_id } : {}), from_name: m.from_name, text: m.text, msgId: m.id, ...(m.sent_at ? { sent_at: m.sent_at } : {}) } as LinkInbound);
    }
    return out;
  };

  const restoreFromFile = async (): Promise<void> => {
    if (!opts.store || closed) return;
    let known: Set<string> | undefined;
    try {
      const names = opts.sessionNames?.();
      if (names) known = new Set(names);
    } catch {
      known = undefined;
    }
    for (const r of opts.store.loadAll()) {
      if (known && !known.has(r.session)) {
        if (opts.keepUnknown?.()) {
          log(`眠っている間に届いた message の file の session が一覧に無いが、記録を読めていないので残す: session=${r.session}`);
          continue;
        }
        opts.store.save(r.session, []);
        fileSeen.set(r.session, new Set());
        unsent.delete(r.session);
        log(`眠っている間に届いた message の file の session が無い（渡さずに消す）`);
        continue;
      }
      // file に在ってまだ読んでいない物を合わせる（起動の後にもう受けた物・渡し始めた物は除く）
      absorb(r.session, true);
      const msgs = (unsent.get(r.session) ?? []).filter((m) => !claimed.has(m));
      if (msgs.length === 0) continue;
      log(`眠っている間に届いた message が file に残っていた。起こして渡す: session=${r.session} 件数=${msgs.length}`);
      let slot = slots.get(r.session);
      if (!slot && opts.isSleeping?.(r.session)) {
        await gate.sync(r.session, true);
        slot = slots.get(r.session);
      }
      if (slot && !slot.persistent) {
        slot.pending.push(...msgs);
        claim(msgs);
        kick(slot);
      } else {
        // 起きている（起こした後に落ちた）か、身代わりを置けない: 今の渡し方で渡す
        const tmp: Slot = { name: r.session, client: null, timer: null, gone: true, waking: false, pending: [], firstConnect: null, releasing: null, persistent: false, awake: false };
        void deliverAll(tmp, msgs);
      }
    }
  };
  const gate: SleepGate = {
    async adopt(name, msgs, o) {
      if (closed) return;
      // file に同じ id の物が在れば足さない（起動し直しの後の引き取り直し）
      absorb(name);
      const list = fresh(name, msgs).filter((m) => !findById(name, idOf(m)));
      if (list.length === 0) return;
      const cur = unsent.get(name) ?? [];
      cur.push(...list);
      unsent.set(name, cur);
      saveUnsent(name);
      log(`止める前に未読を引き取った: session=${name} ids=${list.map((m) => (m as { msgId?: number }).msgId).join(",")}`);
      if (o?.deliver === false) return;
      await gate.deliverKept(name, msgs, o?.mark ?? undefined);
    },
    async deliverKept(name, msgs, mark) {
      const want = new Set(msgs.map((m) => messageKey(m)));
      // 既に渡し始めた物は除く（同じ message を 2 度渡さない）。file から戻した同じ id の物も含める
      absorb(name);
      const list = (unsent.get(name) ?? []).filter((m) => want.has(idOf(m)) && !claimed.has(m));
      if (list.length === 0 || closed) return;
      claim(list);
      const slot = slots.get(name);
      if (slot && !slot.persistent && !slot.gone) {
        slot.pending.push(...list);
        kick(slot);
        return;
      }
      const tmp: Slot = { name, client: null, timer: null, gone: true, waking: false, pending: [], firstConnect: null, releasing: null, persistent: false, awake: false };
      void deliverAll(tmp, list, mark);
    },
    unadopt(name, msgs) {
      const drop = new Set(msgs.map((m) => messageKey(m)));
      const list = unsent.get(name);
      if (!list) return;
      unsent.set(
        name,
        list.filter((m) => !drop.has(idOf(m))),
      );
      for (const m of msgs) seenIds.get(name)?.delete(messageKey(m));
      saveUnsent(name);
    },
    sync(name, sleeping, o) {
      const cur = slots.get(name);
      if (o?.persistent) {
        if (closed) return Promise.resolve();
        if (cur) {
          cur.persistent = true;
          cur.awake = !sleeping;
          if (!sleeping) flushAwake(cur);
          return cur.firstConnect ?? Promise.resolve();
        }
        const slot: Slot = { name, client: null, timer: null, gone: false, waking: false, pending: [], firstConnect: null, releasing: null, persistent: true, awake: !sleeping };
        slots.set(name, slot);
        slot.firstConnect = connect(slot).catch(() => {});
        return slot.firstConnect;
      }
      if (!sleeping) {
        if (!cur) return Promise.resolve();
        // message の道（onInbound）で起こしている最中: その道が外している。外し終わりを待てるように返す
        if (cur.waking) return cur.releasing ?? Promise.resolve();
        slots.delete(name);
        // 他の経路（desktop で開く・wake）で起きる時、身代わりが預かっていた message があれば起きた claude へ渡す
        // 身代わりは止まる前に mailbox の残りを出し切る。release が済むまでに届く分も pending に入るよう、waking にして待つ
        cur.waking = true;
        const markP = opts.peerMark ? opts.peerMark(name).catch(() => null) : Promise.resolve(null);
        const released = (async () => {
          const mark = (await markP) ?? undefined;
          await release(cur);
          return mark;
        })();
        // 受け渡しは、起きた claude の peer が現れるのを待つので、外し終わりとは別に走らせる（呼び手は外し終わりだけを待ち、その後に claude を起動する）
        void (async () => {
          const mark = await released;
          const kept = cur.pending.splice(0);
          if (kept.length > 0) await deliverAll(cur, kept, mark);
        })();
        return released.then(
          () => {},
          () => {},
        );
      }
      if (cur || closed) return cur?.firstConnect ?? Promise.resolve();
      const slot: Slot = { name, client: null, timer: null, gone: false, waking: false, pending: [], firstConnect: null, releasing: null, persistent: false, awake: false };
      slots.set(name, slot);
      slot.firstConnect = connect(slot).catch(() => {});
      return slot.firstConnect;
    },
    async drop(name, movedTo) {
      // 渡していない message の file: 改名なら新しい名前へ移す、消えたなら消す（file に在ってまだ読んでいない物も含める）
      absorb(name);
      if (movedTo) absorb(movedTo);
      const kept = unsent.get(name);
      unsent.delete(name);
      if (movedTo) for (const t of inflight) if (t.to === name) t.to = movedTo;
      if (opts.store && kept && kept.length > 0 && movedTo) {
        const to = unsent.get(movedTo) ?? [];
        const have = new Set(to.map(idOf));
        to.push(...kept.filter((m) => !have.has(idOf(m))));
        unsent.set(movedTo, to);
        saveUnsent(movedTo);
      }
      if (opts.store && (kept || !movedTo)) {
        opts.store.save(name, []);
        fileSeen.set(name, new Set());
      }
      const cur = slots.get(name);
      if (!cur) return;
      slots.delete(name);
      unclaim(cur.pending.splice(0));
      await release(cur).catch(() => {});
    },
    async restoreStored() {
      try {
        await restoreFromFile();
      } catch (e) {
        log(`眠っている間に届いた message の file を戻せなかった: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        // 失敗しても「復元の前」に留まらない（後の知らせを渡す）
        restoring = false;
        const names = [...readyBeforeRestore];
        readyBeforeRestore.clear();
        for (const n of names) await gate.onReady(n);
      }
    },
    async onReady(name) {
      if (!opts.store || closed) return;
      if (restoring) {
        // 復元の前: 名前だけ覚えて、復元の後に 1 回処理する（眠っているかも、その時に見る）
        readyBeforeRestore.add(name);
        return;
      }
      if (opts.isSleeping?.(name)) return;
      absorb(name);
      const list = (unsent.get(name) ?? []).filter((m) => !claimed.has(m));
      if (list.length === 0) return;
      log(`準備完了した session に、預かりの message を渡す: session=${name} 件数=${list.length}`);
      // 準備完了した claude は、その名前の一番新しい登録（印は付けない）
      const tmp: Slot = { name, client: null, timer: null, gone: true, waking: false, pending: [], firstConnect: null, releasing: null, persistent: false, awake: false };
      void deliverAll(tmp, list);
    },
    async send(name, to, text) {
      const c = slots.get(name)?.client;
      if (!c) throw new Error("この session の身代わりが動いていない");
      await c.send(to, text, "pull");
    },
    async peers(name) {
      const c = slots.get(name)?.client;
      if (!c?.listPeers) throw new Error("この session の身代わりが動いていない");
      const own = c.peer?.id ?? null;
      return (await c.listPeers("all")).filter((p) => p.id !== own && p.name !== opts.peerName(name)).map((p) => ({ name: p.name, ...(p.hostname ? { hostname: p.hostname } : {}), ...(p.summary ? { summary: p.summary } : {}) }));
    },
    async close() {
      closed = true;
      const all = [...slots.values()];
      slots.clear();
      await Promise.all(all.map(release));
    },
    standingIn: () => [...slots.keys()],
  };
  return gate;
}
