/**
 * 端末の列（OSC）と会話の記録から来た事を、1 本の AgentEvent の列にする。file にも端末にも触らない。
 * - turn の始まりと終わりは記録だけが決める。OSC の idle は turn の終わりの印ではない（done・error の後に何か打つと idle に戻る）。
 * - 許可待ちと質問は OSC だけが決める（記録に残らない）。
 * - 端末はすぐ届き、記録は最大で読む間隔だけ遅れる。at は戻さない（本体は、at が戻った event を作業状態に反映しない）。
 */
import type { AgentEvent } from "../types.js";
import type { CodexScreenSignal, CodexStatus } from "./osc.js";

type AwaitingKind = Extract<AgentEvent, { type: "awaiting-user" }>["kind"];
type ScreenBlockKind = Extract<AgentEvent, { type: "screen-block" }>["kind"];

/** 作業状態が分からなくなった理由。no-turn = 端末は作業中なのに記録に turn が無い。no-end = 端末は終わっているのに記録の turn が開いたまま。 */
export type UnknownReason = "no-turn" | "no-end";

/**
 * 端末と記録の食い違いを、読み取りの遅れと見なす時間。記録の行は、ふつう端末の 0.1 秒以内、負荷が高い時の実測で 2.1 秒後に書かれ、読む間隔は 0.2 秒。
 * 長くすると、記録を読めない時に待機中と見える時間が延びる。これより遅れて届いた時は、いったん「分からない」になり、届いた時に分かる状態に戻る。
 */
export const MISMATCH_GRACE_MS = 3000;

/** 計画の選択で Enter を打った後、この間に turn が始まらなければ「No, stay in Plan mode」で閉じたと見る。 */
export const PLAN_ENTER_GRACE_MS = 3000;

/** 記録の turn を読んだ後のこの間に届いた「作業中」は、その turn の物と見る（短い turn は、端末の列が届く前に記録で終わっている事がある）。 */
const SAME_TURN_MS = 2000;

const STARTUP = "startup/";
const SCREEN_BLOCKS: Readonly<Record<string, ScreenBlockKind>> = { "startup/trust": "trust", "startup/update": "update" };

export interface CodexMerge {
  screen(signal: CodexScreenSignal, now: number): AgentEvent[];
  /** 今の会話の記録から来た event。plan = その turn で計画を出した（turn-ended の時だけ見る）。 */
  record(event: AgentEvent, plan?: boolean, keepPlan?: boolean): AgentEvent[];
  /** 利用者が答えた（center の知らせでない発言が出た）。計画の選択の印を消す。 */
  answered(): void;
  /** 利用者の入力が端末へ届いた。計画の選択が出ている間の、Esc だけの入力は選択を閉じた事なので印を消す。Enter は、grace の間に turn が始まらなければ settle が消す。 */
  userInput(data: Buffer, now: number): AgentEvent[];
  /** 記録を読むたびに呼ぶ。Enter の後に turn が始まらないまま grace が過ぎたら、計画の選択を閉じたと見て印を消す。 */
  settle(now: number): AgentEvent[];
  background(count: { subagents: number | null; tasks: number | null }, now: number): AgentEvent[];
  /** 記録を読む会話が決まった・別の会話に移った。to = 移った先の今（前に読んでいた会話に戻った時）。 */
  switched(conversationId: string, now: number, to: { turnOpen: boolean; usage: AgentEvent | null }): AgentEvent[];
  /** check が理由を返した時に、その event にする。 */
  unknown(now: number, reason: UnknownReason): AgentEvent[];
  /** 記録を読むたびに呼ぶ。食い違いが続いて作業状態が分からなくなったら、その理由を 1 回返す（入力待ちを出した後は、もう一度）。view = 端末が出している会話が、記録を読んでいる会話か。 */
  check(now: number, view: "same" | "subagent" | "other"): UnknownReason | null;
  /** 端末に作業中と出た turn が、まだ記録に無い（記録は、これから出来るか、別の file に続いている）。分からなくなった後は false。 */
  readonly missingTurn: boolean;
}

export function createCodexMerge(): CodexMerge {
  let lastAt = 0;
  let ready = false;
  let root: CodexStatus | null = null; // 会話の画面の状態。null = 出ていない
  const dialogs = new Map<string, ScreenBlockKind>(); // 起動の時の確認
  const blocks = new Map<string, AwaitingKind>(); // 返事を待っている画面（"" = 会話の画面）
  let plan = false;
  let enterAt: number | null = null; // 計画の選択が出ている間に利用者が Enter を打った時刻
  let planHeld = false; // turn が走っている間、計画の選択が画面に残っているかもしれない（知らせの turn の後に戻す）
  let turn = false;
  let turnAt = -Infinity; // 記録の turn の event を最後に読んだ時刻
  let missing = false; // 端末に作業中と出た turn が、まだ記録に無い
  let held = false; // 返事は済んだが、記録の turn がまだ来ていない
  let lost: { reason: UnknownReason; told: boolean } | null = null; // 作業状態が分からない（記録に次の turn が出るまで）
  let mismatch: { reason: UnknownReason; since: number } | null = null;
  const sent = { background: "", usage: "", conversation: "" };
  let count: { subagents: number | null; tasks: number | null } = { subagents: 0, tasks: 0 };

  const stamp = (at: number): number => (lastAt = Math.max(lastAt, at));
  const waiting = (): AwaitingKind | null => [...blocks.values()][0] ?? (plan ? "plan" : null);
  /** 作業状態を動かす event の後に付ける。まだ返事を待っているなら、待っている事をもう一度出す。 */
  const andWaiting = (at: number): AgentEvent[] => {
    const kind = waiting();
    return kind ? [{ type: "awaiting-user", at, kind }] : [];
  };
  const dismiss = (at: number): AgentEvent[] => {
    plan = false;
    planHeld = false;
    enterAt = null;
    return blocks.size === 0 && !lost ? [{ type: "awaiting-cleared", at }] : [];
  };
  const backgroundEvent = (at: number): AgentEvent[] => {
    const key = `${count.subagents}/${count.tasks}`;
    if (!ready || lost || key === sent.background) return []; // 分からない間に数だけ出すと、本体が待機中と読む
    sent.background = key;
    return [{ type: "background", at, ...count }];
  };
  const beReady = (at: number): AgentEvent[] => {
    if (ready) return [];
    ready = true;
    return [{ type: "ready", at }, ...backgroundEvent(at)];
  };

  const status = (id: string | null, state: CodexStatus | "clear", kind: string | null, at: number): AgentEvent[] => {
    if (id?.startsWith(STARTUP)) {
      if (state !== "blocked") {
        const kind = dialogs.get(id);
        dialogs.delete(id);
        const closed: AgentEvent[] = kind ? [{ type: "screen-block-closed", at, kind, id }] : [];
        return [...closed, ...(dialogs.size === 0 && root ? beReady(at) : [])];
      }
      if (dialogs.has(id)) return [];
      const kind = SCREEN_BLOCKS[id] ?? "unknown";
      dialogs.set(id, kind);
      return [{ type: "screen-block", at, kind, id }];
    }
    const out: AgentEvent[] = [];
    if (id === null) {
      root = state === "clear" ? null : state;
      if (root === "working" && !turn && at - turnAt > SAME_TURN_MS) missing = true;
      if (root && dialogs.size === 0) out.push(...beReady(at));
    }
    const key = id ?? "";
    if (state === "blocked") {
      const k = kind === "permission" || kind === "question" ? kind : "unknown";
      if (blocks.get(key) === k) return out;
      blocks.set(key, k);
      held = false;
      out.push({ type: "awaiting-user", at, kind: waiting() ?? k });
      return out;
    }
    if (blocks.delete(key)) held = blocks.size === 0;
    // 作業に戻ったのに記録の turn がまだ無い時は、解除を出すと待機中に見える。turn が来るか、終わるまで待つ
    if (held && (lost || turn || (root !== "working" && !missing))) {
      held = false;
      if (lost) lost.told = false; // 入力待ちと出した後なので、分からない事をもう一度伝える
      else out.push({ type: "awaiting-cleared", at }, ...andWaiting(at));
    }
    return out;
  };

  return {
    get missingTurn() {
      return missing && !lost;
    },
    screen(s, now) {
      return s.type === "status" ? status(s.id, s.state, s.kind, stamp(now)) : [];
    },
    answered() {
      plan = false;
      planHeld = false;
      enterAt = null;
    },
    userInput(data, now) {
      if (!plan || blocks.size > 0) return [];
      const at = stamp(now);
      if (data.length === 1 && data[0] === 0x1b) return dismiss(at); // 矢印などの列の先頭の ESC（後ろに続きが在る）は含まれない
      // 数字 1 文字だけ（選択肢の番号の key）も、Enter と同じに決定として扱う
      if (data.length === 1 && data[0] >= 0x30 && data[0] <= 0x39) enterAt = at;
      else if (!data.includes(0x1b) && /[\r\n]$/.test(data.toString("latin1"))) enterAt = at;
      return [];
    },
    settle(now) {
      if (enterAt === null) return [];
      if (!plan) {
        enterAt = null;
        return [];
      }
      if (now - enterAt < PLAN_ENTER_GRACE_MS) return [];
      return dismiss(stamp(now));
    },
    record(e, planned = false, keepPlan = false) {
      if (e.type === "usage") {
        const { at: _at, ...rest } = e;
        const key = JSON.stringify(rest);
        if (key === sent.usage) return [];
        sent.usage = key;
        return [{ ...e, at: stamp(e.at) }];
      }
      const at = stamp(e.at);
      if (e.type !== "turn-started" && e.type !== "turn-ended") return [{ ...e, at }];
      const out = beReady(at); // turn が在るなら、画面は出ている
      turn = e.type === "turn-started";
      turnAt = at;
      missing = false;
      // 計画の選択は、center が入れた知らせの turn では消さない（利用者が答えた時に answered で消す）。turn の始まりでも消さない
      if (e.type === "turn-started") {
        enterAt = null;
        planHeld = planHeld || plan;
        plan = false;
      } else {
        plan = planned || (planHeld && keepPlan);
        planHeld = false;
      }
      held = false;
      lost = null;
      mismatch = null;
      out.push({ ...e, at }, ...andWaiting(at), ...backgroundEvent(at));
      return out;
    },
    background(c, now) {
      count = c;
      return backgroundEvent(stamp(now));
    },
    switched(conversationId, now, to) {
      if (conversationId === sent.conversation) return [];
      const first = sent.conversation === "";
      sent.conversation = conversationId;
      const at = stamp(now);
      const out: AgentEvent[] = [{ type: "conversation", at, conversationId }];
      if (first) return out;
      mismatch = null;
      sent.usage = "";
      out.push(to.usage ? { ...to.usage, at } : { type: "usage", at, usedTokens: null, windowTokens: null, percent: null }); // 前の会話の値を残さない
      const planWas = plan;
      plan = false;
      if (to.turnOpen) out.push(...this.record({ type: "turn-started", at }));
      else if (turn) {
        // 前の会話の turn は裏に回った（裏の作業に数える）。終わりでも中断でもないので、待機中と分かった事だけを知らせる
        turn = false;
        turnAt = at;
        missing = false;
        held = false;
        lost = null;
        out.push({ type: "idle", at }, ...andWaiting(at), ...backgroundEvent(at));
      } else if (planWas && blocks.size === 0 && !lost) out.push({ type: "awaiting-cleared", at });
      return out;
    },
    unknown(now, reason) {
      return [{ type: "unknown", at: stamp(now), reason }];
    },
    check(now, view) {
      if (blocks.size > 0) return null; // 返事を待っている事は、記録が読めなくても分かっている
      if (lost) {
        if (lost.told) return null;
        lost.told = true;
        return lost.reason;
      }
      let reason: UnknownReason | null = null;
      if (view !== "subagent" && !turn && (missing || root === "working")) reason = "no-turn";
      else if (view === "same" && turn && (root === "idle" || root === "done" || root === "error")) reason = "no-end";
      if (!reason) {
        mismatch = null;
        return null;
      }
      if (mismatch?.reason !== reason) mismatch = { reason, since: now };
      if (now - mismatch.since < MISMATCH_GRACE_MS) return null;
      lost = { reason, told: true };
      sent.background = ""; // 分かるようになったら、数も出し直す
      return reason;
    },
  };
}
