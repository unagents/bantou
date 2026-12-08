/**
 * 受け口の無いエージェント（capabilities.messenger = "stand-in"）の session 宛ての messenger の message を、会話へ入れる。
 *
 * 知らせ 1 件は必ず次のどれか 1 つの状態に在る（どれでもない瞬間を作らない）:
 *   held      center が預かっている
 *   handed    codex に渡した（道 = queue か terminal、会話の id、時刻を持つ）。会話の記録で本文を見るまでここに居る
 *   confirmed 記録で本文を見た = 一覧から消える
 *
 * 状態の表（出来事 → 動作）は docs/design/notice-delivery.md を見る。要点:
 * - 渡すのは「待機中」で、前に渡した物が全部 confirmed の時だけ。列（queue）に残る物は最大 1 つ。
 * - 中断の後・最初の turn の前は terminal の道。queue の物が handed の間に中断が起きたら、短い 1 行を端末へ送って turn を始めさせる。
 * - handed が在る間は timer で記録を確かめ直す。待機中が idleResendMs 続いても記録に無ければ、turn を始めさせ、それでも無ければ held に戻す（3 回まで）。
 * - 全部の状態を file に残す。center の起動し直しの後は、記録を確かめてから進める。
 * この部品はエージェントの名前を知らない。
 */
import { randomUUID } from "node:crypto";
import type { NoticeResult } from "./agents/types.js";
import type { SessionActivity } from "./session-activity.js";

export const NOTICE_MAX_CHARS = 6000;
export const NOTICE_BATCH_CHARS = 6000;
export const MAX_RESENDS = 3;
export const RESEND_MARK = "[resend] ";
/** handed の物が待機中のまま記録に出ない時、turn を始めさせる／held に戻すまでの時間。 */
export /** 依頼の文を保って渡し直す理由（すぐ満ちる物。enqueueNotice の reason）。これ以外は利用者の動きが要るので外して返す。 */
const TRANSIENT_RETRY_REASONS = new Set(["working", "changed-before-enter", "not-ready", "conversation-unknown", "input-locked"]);
/** 依頼の文を保てる上限の既定（スリープの依頼の時間切れと同じ 5 分）。 */
const TRANSIENT_TTL_MS = 5 * 60_000;
const IDLE_RESEND_MS = 15_000;
/** 記録の見直しの間隔。 */
export const RECHECK_INTERVAL_MS = 5_000;
/** 記録に本文が出るまでの遅れの上限（実測 1.6 秒）に余裕を足した時間。この間は「記録に無い」と判断しない。 */
export const RECORD_LAG_MS = 3_000;
/** 中断の後の queue の物を動かすために端末へ送る 1 行。 */
export const NUDGE_TEXT = "[bantou] 利用者が直前の作業を中断した。中断した作業は再開しない。列に在る知らせだけを処理する";
/** 同じ会話で起き直した時、知らせの turn が center の停止で切れていたら、本文を入れ直さずに 1 回だけ送る 1 行。 */
export const CONTINUE_TEXT = "[bantou] 直前の知らせの処理が、session の停止で途中で切れた。まだ終わっていなければ、続きをする。";
/** 中断の後に端末から渡す message の前に付ける文（中断した作業を model がもう一度実行しないように）。届いた事の照合は付けた後の文で行う。 */
export const ABORT_PREFIX = "（利用者が直前の作業を中断した。中断した作業は再開しない。次の message だけを処理する）\n";

/** 別の会話で起きた時の、前の会話の照合の答え。delivered = 届いた。resend = 停止で切れた（新しい会話に 1 回入れる）。missing = 無い。unknown = 確かめられない。running = 今の起動の後に始まり、まだ終わりの行が無い（終わるまで待つ）。 */
export type PastNoticeVerdict = "delivered" | "resend" | "missing" | "unknown" | "running";

export interface InboundNotice {
  from: string;
  text: string;
}

export function formatNotice(m: InboundNotice, part?: { n: number; of: number }): string {
  return `[messenger message from ${m.from}${part ? ` (${part.n}/${part.of})` : ""}]\n${m.text}`;
}

/** 0.1.82 が file に残した依頼の文（nid も印も無い）の決まった先頭。center が作る文（from = bantou）だけに当たる。 */
const OLD_ASK_HEAD = "[messenger message from bantou]\n[bantou] スリープの依頼。";
/** file から戻す時に捨てる依頼の文か。印（transient）で見る。印も nid も無い 0.1.82 の物だけ、center が作る文の先頭で見る。 */
export const isStaleAsk = (r: PendingRecord): boolean => r.transient === true || (r.nid === undefined && r.text.startsWith(OLD_ASK_HEAD));

export function splitMessage(m: InboundNotice, max = NOTICE_MAX_CHARS): string[] {
  const chars = [...m.text];
  if (chars.length <= max) return [formatNotice(m)];
  const of = Math.ceil(chars.length / max);
  return Array.from({ length: of }, (_, i) => formatNotice({ from: m.from, text: chars.slice(i * max, (i + 1) * max).join("") }, { n: i + 1, of }));
}

export type Route = "queue" | "terminal";

/** file に残す 1 件。 */
export interface PendingRecord {
  /** 知らせの id（messenger の message の id = `m:<id>`。無ければ center が振る `c:<uuid>`）。file と memory の突き合わせに使う。0.1.82 の file には無い。 */
  nid?: string;
  text: string;
  status: "held" | "handed";
  route?: Route;
  conversationId?: string;
  at?: number;
  resends?: number;
  sentText?: string;
  resent?: boolean;
  nudged?: boolean;
  /** nudge を送った回数（再送の上限に使う） */
  nudges?: number;
  /** center が停止を頼まれた時刻（handed の間に。別の会話で起きた時、前の会話の中断が停止で切れた物かを分ける）。 */
  stoppedAt?: number;
  /** 続きを促す 1 行（CONTINUE_TEXT）。本文の知らせとは束ねず、中断の前置きも付けない。古い center が読むと、ただの知らせとして渡す。 */
  cont?: boolean;
  /** 依頼の文（スリープの依頼など。その依頼が生きている間だけ意味が在る）の印。今の版は file に残さない。在れば起動の時に捨てる。 */
  transient?: boolean;
  /** 渡した時に、その会話の記録に在った同じ本文の行の数。これより後の行だけを届いた印にする（同じ本文の取り違えを避ける）。 */
  since?: number;
  /** 1 度記録で本文を確かめた（turn の終わり・起き直しを待って残している）。以後の照合が何と答えても、本文を入れ直さない。 */
  recorded?: boolean;
}

interface Unit extends PendingRecord {
  /** 渡した時の process の起動の時刻（Probe.launchedAt）。memory だけに持つ。 */
  launch?: number;
  id: number;
  resends: number;
  parked: boolean;
  transient?: boolean;
  /** 依頼の文: 渡せないまま居られる上限の時刻（過ぎたら外して onDropped へ理由を返す）。 */
  expiresAt?: number;
  /** 依頼の文: 渡さずに外した時の受け手（理由は短い文）。 */
  onDropped?: (reason: string) => void;
  /** file から戻した物。渡す前に記録を 1 回確かめる。 */
  restored?: boolean;
  logged?: boolean;
}

/** session の今の様子（読み手が最新の状態）。 */
export interface Probe {
  running: boolean;
  state: SessionActivity;
  conversationId?: string;
  afterAbort: boolean;
  firstTurnStarted: boolean;
  /** 起動の指示を渡している最中。渡さない。 */
  busyStartup?: boolean;
  /** 停止を頼まれた後。渡さない。 */
  stopping?: boolean;
  /** 起動の指示がまだ記録に出ていない（渡っていない）。待機中が idleResendMs 続くまで渡さない。 */
  startupPending?: boolean;
  /** 準備完了か。false の間は渡さない（省略 = 見ない）。 */
  ready?: boolean;
  /** 今の process の起動の時刻（渡した時と違えば、その間に process が起き直した = 渡した turn は切れた候補）。省略 = 見ない。 */
  launchedAt?: number;
  /** 取りやめで、貼った文が入力欄に残っている（利用者の次の発言で「残った文 + 発言」として処理される）。真の間は、terminal で渡した物を預かりに戻さない（戻すと 2 回処理される）。 */
  leftover?: boolean;
}

export interface PokeContext {
  wake?: boolean;
  /** 互換のため残す（無視）。 */
  idle?: boolean;
}

export interface NoticeDelivery {
  /**
   * 依頼の文（transient）は、渡せない理由が短く済む物（作業中・前の知らせの確かめ中・起動の指示の turn の途中）なら保って、満ちた時に渡す（ttlMs まで）。
   * 利用者が動かないと満ちない物（書きかけ・選択・許可）や ttlMs の超過は、渡さずに外して onDropped へ理由を返す。
   */
  submit(session: string, m: InboundNotice, o?: { id?: number | string; transient?: boolean; ttlMs?: number; onDropped?: (reason: string) => void }): void;
  /** 渡せずに預かっている依頼の文（transient・held）を、渡さずに捨てる（onDropped は呼ばない）。捨てた物が在れば true。 */
  dropTransient(session: string): boolean;
  /** 記録を確かめて confirmed を外す（眠った後に呼ぶ）。 */
  settle(session: string): Promise<void>;
  rename(from: string, to: string): void;
  poke(session: string, ctx?: PokeContext): Promise<void>;
  restore(session: string, records: PendingRecord[]): void;
  /** 渡し待ちの物が在るか（依頼の文を含む）。 */
  hasUnits(session: string): boolean;
  /** confirmed でない件数（held + handed。依頼の文は数えない）。 */
  pendingCount(session: string): number;
  /** 停止を頼まれた（以後渡さない）。false で解除。 */
  setStopping(session: string, stopping: boolean): void;
  forget(session: string): void;
  /** test 用: 状態の一覧。 */
  snapshot(session: string): PendingRecord[];
}

export interface DeliveryDeps {
  enqueue: (session: string, text: string, o: { route: Route; nudge?: boolean; enterOnly?: boolean }) => Promise<NoticeResult>;
  probe: (session: string) => Probe | undefined;
  /** その会話（id 省略 = 今の会話）の記録に本文が在るか。true / false / 確かめられない = undefined。 */
  hasNotice: (session: string, text: string, conversationId?: string, since?: number, sentAt?: number) => Promise<boolean | undefined>;
  /** 別の会話で起きた時、前の会話の記録で知らせとその turn の終わり方を見る（持たない = 従来どおり held に戻す）。 */
  pastNotice?: (session: string, text: string, conversationId: string, sentAt: number, stoppedAt?: number) => Promise<PastNoticeVerdict | undefined>;
  /** 渡す前に、その会話（id 省略 = 今の会話）の記録に在る同じ本文の行の数。数えられない = undefined。 */
  begin?: (session: string, text: string, conversationId?: string) => Promise<number | undefined>;
  persist?: (session: string, records: PendingRecord[]) => void;
  log: (msg: string) => void;
  idleResendMs?: number;
  now?: () => number;
  /** 記録の見直しの間隔（0 = timer を使わない。test 用）。 */
  timerMs?: number;
}

interface Slot {
  units: Unit[];
  idleSince: number | null;
  /** この起動で nudge を貼り、その後 turn が始まっていない（1 行が入力欄に残っているかもしれない。次は Enter だけを送る）。 */
  nudgeLeft?: boolean;
  stopping: boolean;
  wakePending: boolean;
  busy: Promise<void> | null;
  again: boolean;
  timer: NodeJS.Timeout | null;
  /** 改名された先（実行の途中で改名された時、残りの変更を先の名前で残す）。 */
  movedTo?: string;
}

export function createNoticeDelivery(deps: DeliveryDeps): NoticeDelivery {
  const idleResendMs = deps.idleResendMs ?? IDLE_RESEND_MS;
  const clock = deps.now ?? Date.now;
  const timerMs = deps.timerMs ?? RECHECK_INTERVAL_MS;
  const { log } = deps;
  const slots = new Map<string, Slot>();
  let nextId = 1;
  const slotOf = (s: string): Slot => {
    let v = slots.get(s);
    if (!v) slots.set(s, (v = { units: [], idleSince: null, stopping: false, wakePending: false, busy: null, again: false, timer: null }));
    return v;
  };
  const records = (v: Slot | undefined): PendingRecord[] =>
    (v?.units ?? []).filter((u) => !u.transient).map((u) => ({ ...(u.nid ? { nid: u.nid } : {}), text: u.text, status: u.status, ...(u.route ? { route: u.route } : {}), ...(u.conversationId ? { conversationId: u.conversationId } : {}), ...(u.at !== undefined ? { at: u.at } : {}), resends: u.resends, ...(u.sentText ? { sentText: u.sentText } : {}), ...(u.resent ? { resent: true } : {}), ...(u.nudged ? { nudged: true } : {}), ...(u.since !== undefined ? { since: u.since } : {}), ...(u.stoppedAt !== undefined ? { stoppedAt: u.stoppedAt } : {}), ...(u.cont ? { cont: true } : {}), ...(u.recorded ? { recorded: true } : {}) }));
  const save = (session: string): void => {
    if (!deps.persist) return;
    try {
      deps.persist(session, records(slots.get(session)));
    } catch (e) {
      log(`預かった知らせを残せない: session=${session} ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const has = async (session: string, text: string, conv?: string, since?: number, sentAt?: number): Promise<boolean | undefined> => {
    try {
      return await deps.hasNotice(session, text, conv, since, sentAt);
    } catch {
      return undefined;
    }
  };
  /** 渡し直しの回数を数える。上限を超えたら止めて預かる（どの道でも効く）。 */
  const bumpResend = (u: Unit, session: string): void => {
    u.resends++;
    if (u.resends > MAX_RESENDS) {
      u.parked = true;
      if (!u.logged) {
        u.logged = true;
        log(`知らせが記録に出ない。入れ直しを${MAX_RESENDS}回尽くした。預かって、起き直した時にまた試す: session=${session} id=${u.id}`);
      }
    }
  };
  const toHeld = (u: Unit, why: string, session: string): void => {
    u.status = "held";
    delete u.route;
    delete u.at;
    delete u.conversationId;
    delete u.since;
    delete u.sentText;
    delete u.stoppedAt;
    u.restored = false;
    u.nudged = false;
    u.resent = true;
    bumpResend(u, session);
    log(`渡した知らせを預かりに戻す（${why}）: session=${session} id=${u.id}`);
  };

  const dropTransient = (s: Slot, u: Unit, session: string, reason: string): void => {
    s.units = s.units.filter((x) => x !== u);
    log(`依頼の文を渡さずに外す: session=${session} reason=${reason}`);
    try { u.onDropped?.(reason); } catch { /* 知らせ先の失敗で止めない */ }
  };

  /** 実行の途中で session が無くなった・改名された。改名なら、先の名前で残す。 */
  const gone = (session: string, s: Slot): boolean => {
    if (slots.get(session) === s) return false;
    if (s.movedTo) save(s.movedTo);
    return true;
  };

  async function step(session: string): Promise<void> {
    const s = slots.get(session);
    if (!s) return;
    const wake = s.wakePending;
    s.wakePending = false;
    const p = deps.probe(session);
    const now = clock();
    for (const u of [...s.units]) {
      if (u.transient && u.status === "held" && u.expiresAt !== undefined && now >= u.expiresAt) dropTransient(s, u, session, "渡せる状態にならないまま上限を過ぎた");
    }
    const idle = !!p && p.running && p.state === "idle" && !p.stopping && !s.stopping;
    if (!idle) s.idleSince = null;
    else if (s.idleSince === null) s.idleSince = now;
    // turn が始まった（待機中でない・中断の後でない）・止まっている: 貼った 1 行は入力欄に残っていない
    if (!p || !p.running || p.state !== "idle" || !p.afterAbort) s.nudgeLeft = false;
    // 起動の指示の turn が終わるまで渡さない。指示が渡ったと確かめられないまま待機中が続いたら渡す
    const idleFor = s.idleSince === null ? 0 : now - s.idleSince;
    const startupBlocked = !!p && (!!p.busyStartup || p.ready === false || (!!p.startupPending && idleFor < idleResendMs));

    // test の center だけ（SMOKE_TRACE）: 依頼の文が居る間の判断を 1 行で残す（本文は出さない）
    if (process.env.SMOKE_TRACE && s.units.some((u) => u.transient)) {
      log(`[trace] notice-step session=${session} idle=${idle} state=${p?.state} running=${p?.running} ready=${p?.ready} busyStartup=${p?.busyStartup} startupPending=${p?.startupPending} firstTurn=${p?.firstTurnStarted} afterAbort=${p?.afterAbort} stopping=${p?.stopping ?? s.stopping} idleFor=${idleFor} units=${s.units.map((u) => `${u.transient ? "t" : "n"}:${u.status}`).join(",")}`);
    }
    // 1. 記録で確かめる: handed と、file から戻した held
    for (const u of [...s.units]) {
      if (u.transient) continue;
      // 渡した後に process だけが起き直した（codex が落ちた・center を通さずに止まった）: 停止の依頼が無くても、停止で切れた候補にする
      if (u.status === "handed" && u.stoppedAt === undefined && !u.cont && u.launch !== undefined && p?.launchedAt !== undefined && p.launchedAt > u.launch) {
        u.stoppedAt = p.launchedAt;
        log(`知らせを渡した後に process が起き直した（切れた候補にする）: session=${session} id=${u.id}`);
      }
      if (u.status === "held" && (!u.restored || !u.resent)) {
        if (u.restored) u.restored = false; // 渡していない物は記録に無い（同じ本文の前の行で消さない）
        continue;
      }
      // 1 度記録で確かめた物は、後の照合（読み手の作り直し・改名・使った行の印・記録が読めない時）が何と答えても届いた物と見る
      // （残るのは turn が切れたかの判定だけ）
      const r = u.recorded && u.status === "handed" ? true : await has(session, u.sentText ?? (u.resent ? `${RESEND_MARK}${u.text}` : u.text), u.conversationId, u.since, u.at);
      if (gone(session, s)) return;
      if (r === true && u.status === "handed" && !u.recorded) {
        u.recorded = true;
        save(session);
      }
      // 記録に出たが、その turn がまだ動いている（許可待ちも turn の途中）: 終わるまで消さない（終わる前に停止で切れたら、起き直した時に続きを促す）
      if (r === true && u.status === "handed" && u.stoppedAt === undefined && !u.restored && !u.cont && p && p.running && (p.state === "working" || p.state === "needs-input") && !s.stopping && !p.stopping) {
        u.recorded = true;
        continue;
      }
      // 停止で切れた候補は、動いている session で判定する（止まっている・眠っている間は残す。起き直した会話を見てから決める）
      if (r === true && u.status === "handed" && (u.stoppedAt !== undefined || u.restored) && !u.cont && (!p || !p.running || s.stopping || !!p.stopping)) {
        u.recorded = true;
        continue;
      }
      // 停止で切れた候補で、今 turn が動いている（起き直した後に始まった turn か、始まりの時刻が分からない）: 待機中になるまで待ってから決める
      if (r === true && u.status === "handed" && (u.stoppedAt !== undefined || u.restored) && !u.cont && p && p.running && (p.state === "working" || p.state === "needs-input")) {
        u.recorded = true;
        continue;
      }
      if (r === true) {
        // 停止の依頼の時に渡していた物: その turn が center の停止で切れていたら、本文は入れ直さず、続きを促す 1 行を 1 回だけ送る
        // （完了・利用者の中断・確かめられない物は送らない。判定は別の会話の時と同じ classifyPastNotice）
        let cut = false;
        const conv = u.conversationId ?? p?.conversationId;
        // file から戻した handed（center が落ちた・終わった。停止の時刻が残っていないかもしれない）も、停止で切れた候補として見る
        // 別の会話で起きた（リセッション）時は送らない（新しい会話に、前の会話の turn の続きを頼まない）
        const sameConv = !p?.conversationId || p.conversationId === conv;
        if (u.status === "handed" && (u.stoppedAt !== undefined || u.restored) && conv && sameConv && deps.pastNotice) {
          const sent = u.sentText ?? (u.resent ? `${RESEND_MARK}${u.text}` : u.text);
          let v: PastNoticeVerdict | undefined;
          try {
            v = await deps.pastNotice(session, sent, conv, u.at ?? 0, u.stoppedAt);
          } catch {
            v = undefined;
          }
          if (gone(session, s)) return;
          // 今の process の起動の後に始まり、まだ終わりの行が無い turn: 待機中になるまで残す。
          // 待機中になっても終わりの行が無ければ、切れた物として 1 回促す（残し続けない）
          if (v === "running" && !idle) {
            u.recorded = true;
            continue;
          }
          cut = v === "resend" || v === "running";
        }
        s.units = s.units.filter((x) => x !== u);
        log(`知らせを記録で確かめた（消す）: session=${session} id=${u.id}`);
        if (cut) {
          const tries = u.cont ? u.resends + 1 : 0;
          if (s.units.some((x) => x.cont && x.status === "held")) log(`知らせの turn が停止で切れた（続きを促す 1 行は既に在る）: session=${session} id=${u.id}`);
          else if (tries > MAX_RESENDS) log(`続きを促す 1 行を${MAX_RESENDS}回送った。もう送らない: session=${session}`);
          else {
            s.units.push({ nid: `c:${randomUUID()}`, id: nextId++, text: CONTINUE_TEXT, status: "held", resends: tries, parked: false, cont: true });
            log(`知らせの turn が停止で切れた。続きを促す 1 行を送る: session=${session} id=${u.id}`);
          }
        }
      } else if (u.status === "held") u.restored = false;
    }
    if (!p) {
      save(session);
      return;
    }
    // 2. handed の整理
    for (const u of [...s.units]) {
      if (u.status !== "handed") continue;
      if (u.route === "terminal" && !u.conversationId && p.conversationId) u.conversationId = p.conversationId;
      if (u.route === "queue" && u.conversationId && p.conversationId && u.conversationId !== p.conversationId && now - (u.at ?? 0) >= RECORD_LAG_MS) {
        if (!deps.pastNotice) {
          toHeld(u, "別の会話で起きた", session);
          continue;
        }
        // 前の会話の記録で見る。届いた物は入れない。停止で切れた物・無い物・確かめられない物は、新しい会話に入れる（失わない側）
        const sent = u.sentText ?? (u.resent ? `${RESEND_MARK}${u.text}` : u.text);
        let v: PastNoticeVerdict | undefined;
        try {
          v = await deps.pastNotice(session, sent, u.conversationId, u.at ?? 0, u.stoppedAt);
        } catch {
          v = undefined;
        }
        if (gone(session, s)) return;
        if (u.status !== "handed" || !s.units.includes(u)) continue;
        if (v === "running") continue; // 前の会話の turn がこの起動の後に始まり、まだ終わっていない
        if (v === "delivered" || u.recorded) {
          s.units = s.units.filter((x) => x !== u);
          log(`知らせを前の会話の記録で確かめた（消す）: session=${session} id=${u.id}`);
        } else if (v === "resend") toHeld(u, "別の会話で起きた。前の会話では停止で切れた", session);
        else if (v === "missing") toHeld(u, "別の会話で起きた。前の会話の記録に無い", session);
        else {
          log(`前の会話の記録を確かめられない（失わない側に倒し、新しい会話に入れる）: session=${session} id=${u.id}`);
          toHeld(u, "別の会話で起きた。前の会話を確かめられない", session);
        }
      }
    }
    const handed = s.units.filter((u) => u.status === "handed" && !u.transient);
    if (handed.length > 0) {
      if (idle && !startupBlocked) {
        const waited = s.idleSince === null ? 0 : now - s.idleSince;
        const queued = handed.filter((u) => u.route === "queue");
        // 中断の後: nudge 前ならすぐ送る。送った後は待機中が idleResendMs 続いた時だけ送り直す（回数は再送と同じ上限）
        // 中断の後でない: 待機中が idleResendMs 続いた時に 1 回だけ送る。その後も記録に出なければ預かりに戻して入れ直す（従来どおり）
        const fresh = queued.some((u) => !u.nudged);
        const needNudge = queued.length > 0 && (p.afterAbort ? fresh || (waited >= idleResendMs && queued.some((u) => (u.nudges ?? 0) < MAX_RESENDS)) : fresh && waited >= idleResendMs);
        if (needNudge) {
          const r = await deps.enqueue(session, NUDGE_TEXT, { route: "terminal", nudge: true, ...(s.nudgeLeft ? { enterOnly: true } : {}) }).catch((e: unknown) => ({ queued: false as const, reason: e instanceof Error ? e.message : String(e) }));
          if (r.queued) {
            for (const u of queued) {
              u.nudged = true;
              u.nudges = (u.nudges ?? 0) + 1;
            }
            s.idleSince = null;
            log(`${s.nudgeLeft ? "nudge の Enter だけを送り直した" : "nudge を貼り、Enter を送った"}: session=${session}`);
            s.nudgeLeft = true;
          } else log(`nudge を取りやめた（${r.reason}）: session=${session}`);
        } else if (waited >= idleResendMs) {
          // terminal の道で書いた物は turn を始めるはず。待機中のまま記録に出ないなら、書けていなかった（中断の後でも同じ）
          for (const u of handed) if (!u.recorded && ((u.route === "terminal" && !p.leftover) || (u.route !== "terminal" && !p.afterAbort))) toHeld(u, "待機中が続いても記録に出ない", session);
        }
      }
      save(session);
      return;
    }
    // 3. 渡す
    if (!idle || startupBlocked) {
      save(session);
      return;
    }
    let cands = s.units.filter((u) => u.status === "held" && !u.restored && !u.parked);
    if (cands.length === 0 && wake) {
      for (const u of s.units) if (u.parked) { u.parked = false; u.resends = 0; }
      cands = s.units.filter((u) => u.status === "held" && !u.restored);
    }
    if (cands.length === 0) {
      save(session);
      return;
    }
    const route: Route = !p.firstTurnStarted || p.afterAbort ? "terminal" : "queue";
    if (route === "queue" && !p.conversationId) {
      save(session);
      return;
    }
    const first = cands[0];
    const batch = [first];
    if (!first.transient && !first.cont && first.resends === 0) {
      let size = first.text.length;
      for (const u of cands.slice(1)) {
        if (u.transient || u.cont || u.resends > 0 || size + u.text.length + 2 > NOTICE_BATCH_CHARS) break;
        size += u.text.length + 2;
        batch.push(u);
      }
    }
    let unit = first;
    if (batch.length > 1) {
      unit = { ...first, text: batch.map((u) => u.text).join("\n\n") };
      const at = s.units.indexOf(first);
      s.units = s.units.filter((u) => !batch.includes(u));
      s.units.splice(at, 0, unit);
    }
    // 中断の後に端末から渡す時だけ、中断した作業を再開しない旨を前に付ける（最初の turn の前・中断の無い時は付けない）
    // 続きを促す 1 行には付けない（停止で切れた turn は、利用者の中断ではない）
    const abortNote = route === "terminal" && p.afterAbort && p.firstTurnStarted && !unit.cont ? ABORT_PREFIX : "";
    const sentText = `${abortNote}${unit.resent && !unit.cont ? `${RESEND_MARK}${unit.text}` : unit.text}`;
    const convNow = p.conversationId;
    let since: number | undefined;
    if (deps.begin) {
      try {
        since = await deps.begin(session, sentText, convNow);
      } catch {
        since = undefined;
      }
      if (gone(session, s)) return;
      // 数えている間に状況が変わっていたら、渡さずに次の poke へ
      const p2 = deps.probe(session);
      if (!p2 || !p2.running || p2.state !== "idle" || p2.stopping || s.stopping || p2.busyStartup || p2.conversationId !== p.conversationId) {
        s.again = true;
        save(session);
        return;
      }
    }
    // 渡す前に残す（渡した直後に center が落ちても、handed として戻せる）
    unit.status = "handed";
    unit.route = route;
    unit.at = now;
    if (p.launchedAt !== undefined) unit.launch = p.launchedAt;
    else delete unit.launch;
    if (route === "queue") unit.conversationId = p.conversationId as string;
    else if (p.conversationId) unit.conversationId = p.conversationId;
    if (since !== undefined) unit.since = since;
    else delete unit.since;
    unit.sentText = sentText;
    unit.nudged = false;
    save(session);
    log(`渡す: session=${session} id=${unit.id} route=${route}${unit.resent ? " 再送" : ""}`);
    const r: NoticeResult = await deps.enqueue(session, unit.sentText, { route }).catch((e: unknown): NoticeResult => ({ queued: false, reason: e instanceof Error ? e.message : String(e) }));
    if (gone(session, s)) return;
    if (!r.queued && !unit.transient && r.unknown) {
      // 入ったか分からない（時間切れ・signal）: 入っているかもしれない。held に戻さず handed のまま記録で確かめる（戻すと、入っていた時に 2 回処理される）
      log(`会話へ入れた結果が分からない（時間切れ。記録で確かめる）: session=${session} id=${unit.id}`);
      s.idleSince = null;
    } else if (!r.queued && !unit.transient && r.reason === "changed-before-enter") {
      // 貼った文が入力欄に残っているかもしれない（取りやめ）: 利用者の次の発言に「残った文 + 発言」として入って処理される。held に戻すと、その後に queue で入れ直して 2 回処理される
      // → handed のまま記録で確かめる（hasNotice が残った文の照合をする）
      log(`貼った文が入力欄に残った（記録で確かめる）: session=${session} id=${unit.id}`);
      s.idleSince = null;
    } else if (!r.queued) {
      unit.status = "held";
      delete unit.route;
      delete unit.at;
      delete unit.conversationId;
      delete unit.sentText;
      delete unit.since;
      if (!unit.transient && r.reason.startsWith("queue-exit-")) bumpResend(unit, session); // 入っていないと言える失敗だけ数える（作業中などの待ちは数えない）
      if (unit.transient) {
        // すぐ満ちる理由は保って次に渡す。利用者が動かないと満ちない理由（書きかけ・選択・許可）は、すぐ理由を返して外す
        if (!TRANSIENT_RETRY_REASONS.has(r.reason)) dropTransient(s, unit, session, r.reason);
        else {
          s.again = false;
          log(`依頼の文は今は入れられない（保って渡し直す）: session=${session} reason=${r.reason}`);
        }
      } else log(`会話へ入れられない（預かる）: session=${session} reason=${r.reason}`);
    } else if (unit.transient) {
      s.units = s.units.filter((x) => x !== unit); // 依頼の文は追わない
    } else {
      // 端末の道のつもりで、adapter が queue に入れた（中断の後の書きかけ）: queue の物として扱う（nudge で turn を始めさせる。端末に入れ直すと 2 回処理される）
      if (r.queued && r.viaQueue && p.conversationId) {
        unit.route = "queue";
        unit.conversationId = p.conversationId;
      }
      s.idleSince = null;
    }
    save(session);
  }

  const arm = (session: string): void => {
    const s = slots.get(session);
    if (!s || timerMs <= 0) return;
    // 眠っている間・止まっている間は timer を置かない（起きた時の poke で run → arm が置き直す）
    const need = s.units.length > 0 && deps.probe(session)?.running === true;
    if (need && !s.timer) {
      s.timer = setInterval(() => void run(session), timerMs);
      s.timer.unref?.();
    } else if (!need && s.timer) {
      clearInterval(s.timer);
      s.timer = null;
    }
  };
  function run(session: string): Promise<void> {
    const s = slots.get(session);
    if (!s) return Promise.resolve();
    if (s.busy) {
      s.again = true;
      return s.busy;
    }
    const p = (async () => {
      try {
        do {
          s.again = false;
          try {
            await step(session);
          } catch (e) {
            log(`知らせの処理で例外: session=${session} ${e instanceof Error ? e.message : String(e)}`);
          }
        } while (s.again && slots.get(session) === s);
      } finally {
        s.busy = null;
        arm(session);
      }
    })();
    s.busy = p;
    return p;
  }

  return {
    restore(session, recs) {
      const s = slotOf(session);
      // file から戻す = center の起動し直し（前の入力欄は残っていない）: nudge の回数は数え直す
      for (const r of recs) {
        // 依頼の文は、その依頼が生きている間だけ意味が在る。起動し直した center に依頼は無いので、渡さずに捨てる
        if (isStaleAsk(r)) {
          log(`file に残った依頼の文を渡さずに捨てる: session=${session}`);
          continue;
        }
        // もう積んだ物（同じ id。復元の前に受け直した物）は除く。id の無い物（0.1.82 の file）は center が振る
        // 本文も比べる（broker が起き直すと id を 1 から振り直す。同じ id の別の知らせを除かない）
        if (r.nid && s.units.some((u) => u.nid === r.nid && u.text === r.text)) continue;
        const { nudges: _n, ...rest } = r;
        s.units.push({ ...rest, nid: r.nid ?? `c:${randomUUID()}`, id: nextId++, resends: r.resends ?? 0, parked: false, restored: true });
      }
      arm(session);
      void run(session);
    },
    submit(session, m, o) {
      const s = slotOf(session);
      const base = typeof o?.id === "number" ? `m:${o.id}` : typeof o?.id === "string" && o.id ? o.id : `c:${randomUUID()}`;
      const parts = splitMessage(m);
      // 同じ id の知らせは 1 度だけ積む（控えの受け直しと復元が重なった時）
      // 本文も比べる（broker が起き直すと id を振り直す。同じ id の別の知らせを除かない）
      if (parts.some((text, i) => s.units.some((u) => u.nid === (parts.length > 1 ? `${base}#${i}` : base) && u.text === text))) return;
      for (const [i, text] of parts.entries()) s.units.push({ nid: parts.length > 1 ? `${base}#${i}` : base, id: nextId++, text, status: "held", resends: 0, parked: false, ...(o?.transient ? { transient: true, expiresAt: clock() + (o.ttlMs ?? TRANSIENT_TTL_MS), ...(o.onDropped ? { onDropped: o.onDropped } : {}) } : {}) });
      save(session);
      arm(session);
      void run(session);
    },
    dropTransient(session) {
      const s = slots.get(session);
      if (!s) return false;
      const gone = s.units.filter((u) => u.transient && u.status === "held");
      if (gone.length === 0) return false;
      s.units = s.units.filter((u) => !gone.includes(u));
      log(`依頼の文を渡さずに捨てる: session=${session}`);
      save(session);
      return true;
    },
    async settle(session) {
      await run(session);
    },
    rename(from, to) {
      const v = slots.get(from);
      if (!v) return;
      if (v.timer) clearInterval(v.timer);
      slots.delete(from);
      v.movedTo = to;
      const t = slotOf(to);
      // 依頼の文は改名で止めた session の物（新しい名前へ移さない）
      t.units.push(...v.units.filter((u) => !u.transient));
      try { deps.persist?.(from, []); } catch { /* 消せなくても進む */ }
      save(to);
      arm(to);
      void (v.busy ?? Promise.resolve()).then(() => run(to)); // 前の名前で動いている最中の処理が済んでから
    },
    async poke(session, ctx = {}) {
      const s = slots.get(session);
      if (!s) return;
      if (ctx.wake) s.wakePending = true;
      await run(session);
    },
    hasUnits: (s) => (slots.get(s)?.units.length ?? 0) > 0,
    pendingCount: (s) => (slots.get(s)?.units ?? []).filter((u) => !u.transient && !u.recorded).length,
    setStopping(session, stopping) {
      // 戻す時に、無い slot を作らない（消した・改名した後の名前に残骸を作らない）
      if (!stopping) {
        const v = slots.get(session);
        if (v) v.stopping = false;
        return;
      }
      const s = slotOf(session);
      s.stopping = true;
      // 止める（眠る・引継ぎの受理・停止）と依頼は済む: 依頼の文は渡さずに捨てる（列に入れた物も、起き直した会話に入れ直さない）
      // 依頼の側へ外した事を知らせる（onDropped）: 停止が取り消されても、文の無いまま依頼だけが残って時間切れを待たない
      for (const u of s.units.filter((x) => x.transient)) dropTransient(s, u, session, "停止で捨てた");
      // handed の物に停止の時刻を控える（別の会話で起きた時、前の会話の中断が停止で切れた物かを分ける。起動し直しをまたぐので残す）
      const t = clock();
      let changed = false;
      for (const u of s.units) if (u.status === "handed" && u.stoppedAt === undefined) { u.stoppedAt = t; changed = true; }
      // 止まると入力欄は消える: nudge の回数を戻す（上限まで送った知らせも、起き直した時にまた試す）
      s.nudgeLeft = false;
      for (const u of s.units) if (u.nudges !== undefined) { delete u.nudges; changed = true; }
      if (changed) save(session);
    },
    forget(session) {
      const v = slots.get(session);
      if (v?.timer) clearInterval(v.timer);
      slots.delete(session);
      try { deps.persist?.(session, []); } catch { /* 残せなくても消す側は止めない */ }
    },
    snapshot: (s) => records(slots.get(s)),
  };
}
