/**
 * 会話の buffer の集まり（docs/design/conversation-view.md 3.4.5・3.4.6）。計画の単位 B20。
 *
 * - session ごとの EventLog（B5）を束ねる。memory の中だけ。disk・log に本文を出さない。
 * - `epoch`: 集まり（= center の起動）ごとの印。起動の時刻 + 短い乱数。新しい集まりは別の epoch で空から。
 * - 全体の上限（既定 64 MiB）: 越えたら、眠っている・止まっている session のうち最後に動いたのが古い物から、
 *   その session の古い方を捨てる（空になれば次の session へ）。それでも越えれば動いている session の
 *   最後に動いたのが古い物から、古い方を捨てる（動いている session の最新の 1 件は守る）。
 * - resume（process の起こし直し）: buffer を残し `divider(restart)` を入れる。seq は続く。
 * - 眠らせる・止める: 残す。消す（`remove`）: 捨てる。
 * - key は session の内部の id（改名に付いて行く）。
 */
import { randomBytes } from "node:crypto";
import { createEventLog, type EventLog, type EventLogOptions } from "./event-log.js";
import type { UnsequencedEvent } from "./normalize.js";
import type { ConversationEpoch, ConversationEvent } from "./types.js";

/** 全 session の合計の上限（設計 3.4.5、仮） */
export const BUFFER_BUDGET_MAX_BYTES = 64 * 1024 * 1024;

export type BufferSessionState = "running" | "sleeping" | "stopped";

export type BufferBudgetOptions = {
  /** 全体の上限（byte）。既定 64 MiB */
  maxTotalBytes?: number;
  /** session ごとの EventLog の opts（上限・onDrop） */
  log?: EventLogOptions;
  /** 全体の上限で捨てた時（debug の log 用）。本文は渡さない: key・件数・境だけ */
  onBudgetDrop?: (info: { key: string; dropped: number; droppedBefore: number | null }) => void;
  /** epoch を固定する（test 用）。既定は起動の時刻 + 乱数 */
  epoch?: ConversationEpoch;
};

export type BufferBudget = {
  /** この集まり（center の起動）の印 */
  readonly epoch: ConversationEpoch;
  /** session の buffer（無ければ作る）。読む口はこれを使う */
  log(key: string): EventLog;
  /** 在れば返す（作らない） */
  peek(key: string): EventLog | undefined;
  /** 入れて全体の上限を守る。入れた event を返す */
  append(key: string, event: UnsequencedEvent): ConversationEvent;
  /** session の状態を知らせる（動いている / 眠っている / 止まっている）。知らせが無ければ running とみなす */
  setState(key: string, state: BufferSessionState): void;
  state(key: string): BufferSessionState | undefined;
  /** process の起こし直し: buffer を残し divider(restart) を入れ、running にする */
  resume(key: string, info: { at: number; sessionId: string }): ConversationEvent;
  /** session を消した: buffer を捨てる */
  remove(key: string): void;
  /** 改名: buffer と状態を新しい key へ移す（新しい key に前の buffer が在れば捨てる） */
  rename(oldKey: string, newKey: string): void;
  /** 全体の大きさ（byte） */
  totalBytes(): number;
  keys(): string[];
};

export const newEpoch = (): ConversationEpoch => `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;

type Entry = { log: EventLog; state: BufferSessionState; lastActive: number };

export function createBufferBudget(opts: BufferBudgetOptions = {}): BufferBudget {
  const maxTotal = opts.maxTotalBytes ?? BUFFER_BUDGET_MAX_BYTES;
  const epoch = opts.epoch ?? newEpoch();
  const entries = new Map<string, Entry>();
  let tick = 0;

  const total = () => {
    let t = 0;
    for (const e of entries.values()) t += e.log.bytes();
    return t;
  };

  const entry = (key: string): Entry => {
    let e = entries.get(key);
    if (!e) {
      e = { log: createEventLog(opts.log), state: "running", lastActive: ++tick };
      entries.set(key, e);
    }
    return e;
  };

  /** 捨てる順: 眠っている・止まっている（古い順）→ 動いている（古い順）。動いている物は最新の 1 件を残す */
  const enforce = () => {
    let t = total();
    if (t <= maxTotal) return;
    const all = [...entries.entries()].sort((a, b) => a[1].lastActive - b[1].lastActive);
    const order = [...all.filter(([, e]) => e.state !== "running"), ...all.filter(([, e]) => e.state === "running")];
    for (const [key, e] of order) {
      if (t <= maxTotal) break;
      const keep = e.state === "running" ? 1 : 0;
      let n = 0;
      while (t > maxTotal) {
        const b = e.log.dropOldest(keep);
        if (b === 0) break;
        t -= b;
        n++;
      }
      if (n > 0) opts.onBudgetDrop?.({ key, dropped: n, droppedBefore: e.log.droppedBefore() });
    }
  };

  return {
    epoch,
    log: (key) => entry(key).log,
    peek: (key) => entries.get(key)?.log,
    append(key, event) {
      const e = entry(key);
      e.lastActive = ++tick;
      const out = e.log.append(event);
      enforce();
      return out;
    },
    setState(key, state) {
      const e = entry(key);
      if (e.state === "running" || state === "running") e.lastActive = ++tick;
      e.state = state;
      enforce();
    },
    state: (key) => entries.get(key)?.state,
    resume(key, info) {
      const e = entry(key);
      e.state = "running";
      e.lastActive = ++tick;
      const out = e.log.append({ kind: "divider", reason: "restart", at: info.at, sessionId: info.sessionId });
      enforce();
      return out;
    },
    remove(key) {
      const e = entries.get(key);
      if (!e) return;
      e.log.clear();
      entries.delete(key);
    },
    rename(oldKey, newKey) {
      if (oldKey === newKey) return;
      const e = entries.get(oldKey);
      const prev = entries.get(newKey);
      if (prev) {
        prev.log.clear();
        entries.delete(newKey);
      }
      if (!e) return;
      entries.delete(oldKey);
      entries.set(newKey, e);
    },
    totalBytes: total,
    keys: () => [...entries.keys()],
  };
}
