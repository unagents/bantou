/**
 * codex の対話の session の状態を、hook を使わずに読む（端末の出力 + 会話の記録）。まだ本番には配線していない。
 * 端末の題名で会話の id を知り、記録の file 名との前方一致で結ぶ。どちらかが読めない時は、待機中と言わずに「分からない」にする。
 */
import { join } from "node:path";
import type { AgentEvent, AgentHost, AgentSignals, SignalSource } from "../types.js";
import { createCodexMerge, type UnknownReason } from "./merge.js";
import { createOscScanner, parseCodexOsc } from "./osc.js";
import { createRolloutTail, findRollout, readFirstLine, type RolloutFile, type RolloutTail } from "./rollout-file.js";
import { createCommandLedger, createRolloutThread, parseRolloutLine, type RolloutThread } from "./rollout.js";
import { RESEND_MARK } from "../../notice-delivery.js";
import { findNoticeRows, readPastNoticeTurn, type PastNoticeTurn } from "./past-notice.js";

/** center が会話に入れた知らせ（messenger の message・center 自身の知らせ）の発言か。 */
const isNoticeText = (t: string): boolean => t.replace(RESEND_MARK, "").startsWith("[messenger message from");

/**
 * 記録を読む間隔（ms）。claude の検知（startup-prompt.ts の PROMPT_POLL_MS）と同じ。何も増えていない時は stat だけで終わる。
 * fs.watch は取りこぼすので使わない。許可待ちは端末の列ですぐ分かるので、この間隔に依らない。
 */
export const ROLLOUT_POLL_MS = 200;
/** まだ無い記録・同じ会話の続きの新しい file を探し直す間隔。端末が作業中なのに turn が無い時は、待たずに探す。 */
const RESCAN_MS = 2000;
/** subagent に触れた行から、その記録に turn が出るまで待つ時間。過ぎても記録が無ければ、数は分からない。 */
const CHILD_START_MS = 5000;
/** 起動の後に移った会話は、題名が変わる少し前からの行を今の物と見る（題名が行より遅れて届いた時の分）。 */
const SWITCH_SLACK_MS = 2000;

export interface CodexSignalsOptions {
  host: Pick<AgentHost, "log">;
  /** 起動の時に渡した指示。記録に同じ発言が出たら prompt-delivered を 1 回出す。 */
  prompt?: string;
  now?: () => number;
  intervalMs?: number;
}

/** 端末と記録の読み手の組。作業状態が分からなくなった時は、unknown event を出す。 */
export interface CodexSignals extends AgentSignals {
  /** 会話の記録の利用者の発言の行で、知らせが届いた事を確かめる（notice.ts の begin・confirm）。 */
  messages: {
    /** 今ある同じ文の行の数（記録を読み直してから数える）。 */
    begin(conversationId: string, text: string): Promise<number>;
    /** since より後に同じ文の行が出たら true。timeoutMs までに出なければ false（0 = 今ある分だけ）。 */
    confirm(conversationId: string, text: string, since: number, timeoutMs: number, sentAt?: number): Promise<boolean>;
    /** 利用者の発言の行の通し番号（印）。残った文の照合の起点に使う。 */
    mark(): number;
    /** mark より後に、prefix で始まる利用者の発言の行が出たか（残った文 + 利用者の文）。 */
    startsWithAfter(conversationId: string, prefix: string, mark: number): boolean;
    /** 前の会話（今の起動が読んでいない会話）の記録を file から読み、sentAt 以後の同じ本文の行と、その turn の終わり方を返す。file が無い = found: false。読めない = 投げる。 */
    pastTurn(conversationId: string, text: string, sentAt: number): Promise<PastNoticeTurn>;
  };
  /** 記録を今すぐ 1 回読む（start の後は間隔ごとに自分で読む）。送信の直前と test が呼ぶ。refresh と同じ。 */
  poll(): Promise<void>;
}

/** 読んでいる記録 1 つ。 */
interface Followed {
  id: string;
  subagent: boolean;
  file: RolloutFile | null;
  tail: RolloutTail | null;
  thread: RolloutThread;
  /** subagent の turn が始まるはずの時刻。始まったら null。 */
  expected: number | null;
  /** 最後に触れられた時刻。 */
  touchedAt: number;
  /** 最後に記録の file を探した時刻。 */
  lookedAt: number;
}

/** 起動ごとに 1 つ作る。端末の読み手と記録の読み手は、会話の id と状態を分け合うので、組で作る。 */
export function createCodexSignals(opts: CodexSignalsOptions): CodexSignals {
  type Context = Parameters<SignalSource["start"]>[0];
  const clock = opts.now ?? Date.now;
  const merge = createCodexMerge();
  const scanner = createOscScanner();
  const ledger = createCommandLedger();
  const others = new Map<string, Followed>(); // subagent と、前に開いていた会話

  let ctx: Context | null = null;
  let ctxLaunchedAt = Infinity;
  let homeDir: string | null = null; // 停止の後も前の会話の file を探せるように残す
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> = Promise.resolve();
  let shown: { idPrefix: string; at: number } | null = null; // 端末が出している会話
  let current: Followed | null = null; // 記録を event にしている会話
  let planned = false;
  let noticeTurn = false; // 今の turn は center の知らせで始まった（発言の本文が分かるのは turn の開始より後。本文が来ないまま終わった turn も、知らせの側に倒す）
  let bodySeen = false; // 今の turn の利用者の発言の本文が記録に出た
  let delivered = false;
  let logged = false;
  let scan: { want: string; at: number; retried: boolean } | null = null;

  // 1 回の読みで出た event は、1 つのまとまりで渡す（turn の終わりと入力待ちの間に、待機中が見えない）
  const batch: AgentEvent[] = [];
  const userRows = new Map<string, number>(); // 会話の id + 文 → 記録に出た利用者の発言の行の数
  const userLog: { id: string; text: string }[] = [];
  const pastRows: { id: string; text: string; at: number }[] = []; // 起動より前の利用者の発言の行（起き直しをまたぐ照合だけに使う）
  const timedRows: { id: string; text: string; at: number }[] = []; // 起動の後の行（時刻つき）
  const pastKeys = new Set<string>(); // 同じ行を読み直しても 2 回持たない
  const claimed = new Set<{ id: string; text: string; at: number }>(); // 時刻で照合して、届いた印に使った行（1 つの行で 2 件を消さない）
  const scanned = new Set<string>(); // 末尾だけを読んだ記録で見つからず、file を先頭から探した照合（会話 + 時刻 + 本文。読み直さない）
  const rowKey = (id: string, text: string): string => `${id}\n${text.trim()}`;
  const waiters = new Set<() => void>();
  const emit = (events: AgentEvent[]): void => {
    batch.push(...events);
  };
  const flush = (mine: Context): void => {
    const out = batch.splice(0);
    if (ctx === mine && out.length > 0) mine.onEvents(out);
  };
  const followedBy = (idPrefix: string): Followed | undefined => [...(current ? [current] : []), ...others.values()].find((f) => f.id.startsWith(idPrefix));
  const follow = (id: string, subagent: boolean, file: RolloutFile | null, since: number, now: number): Followed => ({
    id,
    subagent,
    file,
    tail: file && createRolloutTail(file.path),
    thread: createRolloutThread(since),
    expected: null,
    touchedAt: now,
    lookedAt: -Infinity,
  });
  const threadOf = (id: string): { turnOpen: boolean; commandEnds: boolean } => followedBy(id)?.thread ?? { turnOpen: false, commandEnds: false };

  const touchSubagent = (id: string, starts: boolean, since: number, now: number): void => {
    if (id === current?.id) return;
    let f = others.get(id);
    if (!f) others.set(id, (f = follow(id, true, null, since, now)));
    f.touchedAt = now;
    // もう動いている（子の記録を先に読んだ・作業中の子への追加の指示）なら、始まりを待たない
    if (starts && !f.thread.turnOpen && now - f.thread.startedAt > CHILD_START_MS) f.expected = now;
  };

  const countSubagents = (now: number): number | null => {
    let n = 0;
    for (const f of others.values()) {
      if (f.expected !== null && now - f.expected > CHILD_START_MS) return null; // 始まったはずの記録が無い
      if (f.thread.turnOpen || f.expected !== null) n++;
    }
    return n;
  };
  const countBackground = (now: number): AgentEvent[] => merge.background({ subagents: countSubagents(now), tasks: ledger.count(threadOf) }, now);

  /** 増えた行を読む。event にするのは、今の会話の分だけ。 */
  const read = async (f: Followed, mine: Context, now: number): Promise<void> => {
    const r = await f.tail?.read();
    if (!r || ctx !== mine) return;
    if (r.replaced) f.thread.replaced();
    let usage: AgentEvent[] = []; // 続いた使用量は最後の 1 つだけ出す（続きの起動では、前の全部の turn の分が並んでいる）
    for (const line of r.lines) {
      const { events, facts } = f.thread.line(line, now);
      for (const fact of facts) {
        if (fact.type === "user-message" && fact.past) {
          const row = { id: f.id, text: fact.text.trim(), at: fact.at ?? 0 };
          const pk = `${row.id}\n${row.at}\n${row.text}`;
          if (f === current && !pastKeys.has(pk)) {
            pastKeys.add(pk);
            pastRows.push(row);
          }
          continue;
        }
        ledger.apply(f.id, fact);
        if (fact.type === "subagents") for (const id of fact.ids) touchSubagent(id, fact.starts, mine.launchedAt, now);
        if (f !== current) continue;
        if (fact.type === "user-message") {
          const k = rowKey(f.id, fact.text);
          userRows.set(k, (userRows.get(k) ?? 0) + 1);
          userLog.push({ id: f.id, text: fact.text.trim() });
          timedRows.push({ id: f.id, text: fact.text.trim(), at: fact.at ?? now });
        }
        if (fact.type === "plan") planned = true;
        if (fact.type === "user-message" && f === current) {
          // center が入れた知らせの turn は、画面の計画の選択を消さない。利用者の発言が出たら消す
          bodySeen = true;
          if (isNoticeText(fact.text)) noticeTurn = true;
          else {
            noticeTurn = false;
            merge.answered();
          }
        }
        if (fact.type === "user-message" && f.thread.turnOpen) emit(merge.record({ type: "user-message", at: now, text: fact.text }));
        if (fact.type === "user-message" && !delivered && opts.prompt !== undefined && fact.text.trim() === opts.prompt.trim()) {
          delivered = true;
          emit(merge.record({ type: "prompt-delivered", at: now }));
        }
      }
      for (const e of events) {
        if (e.type === "turn-started") f.expected = null;
        if (f !== current) continue;
        if (e.type === "usage") {
          usage = [e];
          continue;
        }
        for (const u of usage.splice(0)) emit(merge.record(u));
        if (e.type === "turn-started") {
          planned = false;
          noticeTurn = false;
          bodySeen = false;
        }
        if (e.type === "turn-ended") emit(countBackground(now)); // 終わった時に裏で残る物を、終わりより先に知らせる
        emit(merge.record(e, planned && e.type === "turn-ended" && e.outcome === "complete", noticeTurn || !bodySeen));
      }
    }
    for (const u of usage) emit(merge.record(u));
  };

  /** 端末が出している会話の記録を探し、在れば読む会話を移す。前の発言に戻ってやり直した会話は、同じ id の新しい file に移る。 */
  const attach = async (mine: Context, now: number): Promise<void> => {
    const want = shown?.idPrefix ?? mine.conversationId;
    if (want === undefined) return;
    const known = followedBy(want);
    if (known?.subagent) return; // subagent の画面を見ているだけ。会話は変わっていない
    const moved = scan?.want !== want;
    if (!moved && !merge.missingTurn && now - scan!.at < RESCAN_MS) return;
    // 全部の日を見るのは、会話が変わった時と、端末が作業中なのに記録が無い時の 1 回ずつ
    const retry = !moved && merge.missingTurn && !scan!.retried;
    scan = { want, at: now, retried: !moved && (retry || scan!.retried) };
    const dir = join(mine.home.dir, "sessions");
    const file = (await findRollout(dir, want, now, false)) ?? (known ? null : moved || retry ? await findRollout(dir, want, now, true) : null);
    if (ctx !== mine || !file || (known === current && known?.file && file.order <= known.file.order)) return;

    let next = known?.file && file.order <= known.file.order ? known : null; // 前に開いていた会話に戻った
    if (!next) {
      const first = await readFirstLine(file.path);
      if (ctx !== mine) return;
      if (first === null) {
        scan = null; // 先頭の行がまだ書かれていない。次に探し直す
        return;
      }
      const meta = parseRolloutLine(first)?.fact;
      if (meta?.type === "meta" && meta.subagent) return touchSubagent(file.threadId, false, mine.launchedAt, now);
      const since = current && current.id !== file.threadId && shown ? Math.max(mine.launchedAt, shown.at - SWITCH_SLACK_MS) : mine.launchedAt;
      next = follow(file.threadId, false, file, since, now);
    }
    if (current) await read(current, mine, now); // 移る前に書かれた終わりを落とさない
    if (ctx !== mine) return;
    if (current && current.id !== next.id) others.set(current.id, current); // 裏の command は、会話を移っても動き続ける
    others.delete(next.id);
    current = next;
    planned = false;
    emit(merge.switched(next.id, now, { turnOpen: next.thread.turnOpen, usage: next.thread.usage }));
  };

  const readOthers = async (mine: Context, now: number): Promise<void> => {
    for (const f of others.values()) {
      const fresh = now - f.touchedAt < CHILD_START_MS;
      if (!fresh && !f.thread.turnOpen && f.expected === null && ledger.count(threadOf, f.id) === 0) continue; // 何も動いていない
      if (!f.file && (fresh || now - f.lookedAt >= RESCAN_MS)) {
        f.lookedAt = now;
        f.file = await findRollout(join(mine.home.dir, "sessions"), f.id, now, false);
        f.tail = f.file && createRolloutTail(f.file.path);
      }
      await read(f, mine, now);
      if (ctx !== mine) return;
      if (f.file && f.expected !== null && now - f.expected > CHILD_START_MS) f.expected = null; // 読めているのに始まらない
    }
  };

  const pollOnce = async (): Promise<void> => {
    const mine = ctx;
    if (!mine) return;
    try {
      await pollBody(mine);
    } finally {
      flush(mine);
      for (const w of [...waiters]) w();
    }
  };
  const pollBody = async (mine: Context): Promise<void> => {
    await attach(mine, clock());
    if (current && ctx === mine) await read(current, mine, clock());
    if (ctx === mine) await readOthers(mine, clock());
    if (ctx !== mine) return;
    const now = clock();
    emit(countBackground(now));
    emit(merge.settle(now));
    const looking = shown && followedBy(shown.idPrefix);
    const reason = merge.check(now, !shown || (looking && looking === current) ? "same" : looking?.subagent ? "subagent" : "other");
    if (!reason) return;
    if (!logged) opts.host.log(`codex の作業状態を読めない（${reason === "no-turn" ? "端末は作業中だが、会話の記録に turn が無い" : "端末は終わっているが、会話の記録の turn が終わらない"}）`);
    logged = true;
    emit(merge.unknown(now, reason));
  };
  const poll = (): Promise<void> => (running = running.then(pollOnce).catch(() => {})); // 重ねて読まない

  const schedule = (mine: Context): void => {
    timer = setTimeout(() => void poll().then(() => ctx === mine && schedule(mine)), opts.intervalMs ?? ROLLOUT_POLL_MS);
    timer.unref();
  };

  const messages: CodexSignals["messages"] = {
    mark: () => userLog.length,
    startsWithAfter: (id, prefix, mark) => userLog.slice(mark).some((u) => u.id === id && u.text.startsWith(prefix.trim())),
    async begin(id, text) {
      await poll();
      return userRows.get(rowKey(id, text)) ?? 0;
    },
    async pastTurn(id, text, sentAt) {
      if (homeDir === null) throw new Error("記録の置き場が分からない");
      const dir = join(homeDir, "sessions");
      const file = (await findRollout(dir, id, clock(), false)) ?? (await findRollout(dir, id, clock(), true));
      if (!file) return { found: false };
      return readPastNoticeTurn(file.path, text, sentAt);
    },
    async confirm(id, text, since, timeoutMs, sentAt) {
      const t = text.trim();
      // 渡したのが今の起動より前なら、行の数は使えない（前の起動の行は数に入らない）。渡した時刻以後の同じ本文の行で見る
      const crossed = sentAt !== undefined && sentAt < ctxLaunchedAt;
      // 時刻で見る時は、まだ印に使っていない一番早い行を使う（同じ本文を 2 回送った時、1 つの行で 2 件を届いた事にしない）
      const done = (): boolean => {
        if (!crossed) return (userRows.get(rowKey(id, text)) ?? 0) > since;
        const row = [...pastRows, ...timedRows].filter((u) => u.id === id && u.text === t && u.at >= sentAt && !claimed.has(u)).sort((a, b) => a.at - b.at)[0];
        if (!row) return false;
        claimed.add(row);
        return true;
      };
      await poll();
      if (done()) return true;
      // 起き直しをまたぐ照合で、末尾だけを読んだ記録に無い時: 知らせの行が読み始めより前に在るかもしれない。file を 1 回だけ先頭から探す
      // （その後に出る行は末尾の読み手が拾う。読めない時は印を付けず、次にまた探す）
      if (crossed && current?.id === id && current.file) {
        const sk = `${id}\n${sentAt}\n${t}`;
        if (!scanned.has(sk)) {
          const ats = await findNoticeRows(current.file.path, t, sentAt).catch(() => null);
          if (ats) {
            scanned.add(sk);
            for (const at of ats) {
              const pk = `${id}\n${at}\n${t}`;
              if (pastKeys.has(pk) || timedRows.some((u) => u.id === id && u.text === t && u.at === at)) continue;
              pastKeys.add(pk);
              pastRows.push({ id, text: t, at });
            }
            if (done()) return true;
          }
        }
      }
      if (timeoutMs <= 0 || !ctx) return false;
      return new Promise<boolean>((resolve) => {
        const finish = (ok: boolean): void => {
          clearTimeout(timer);
          waiters.delete(check);
          resolve(ok);
        };
        const check = (): void => {
          if (done()) finish(true);
          else if (!ctx) finish(false);
        };
        const timer = setTimeout(() => finish(false), timeoutMs); // stop() で必ず終わるので、unref しない
        waiters.add(check);
      });
    },
  };

  return {
    messages,
    refresh: () => poll(),
    turnBegunOnScreen: () => merge.missingTurn,
    screen: {
      input: "raw",
      feed({ raw }, now) {
        const out: AgentEvent[] = [];
        for (const body of scanner.feed(raw)) {
          const signal = parseCodexOsc(body);
          if (signal?.type === "thread" && signal.idPrefix !== shown?.idPrefix) shown = { idPrefix: signal.idPrefix, at: now };
          if (signal) out.push(...merge.screen(signal, now));
        }
        return out;
      },
      userInput: (data, now) => merge.userInput(data, now),
      reset: () => scanner.reset(),
    },
    source: {
      start(c) {
        if (ctx) return;
        ctx = c;
        ctxLaunchedAt = c.launchedAt;
        homeDir = c.home.dir;
        schedule(c);
      },
      ingest() {}, // hook を使わない
      stop() {
        ctx = null;
        for (const w of [...waiters]) w();
        if (timer) clearTimeout(timer);
        timer = null;
      },
    },
    poll,
  };
}
