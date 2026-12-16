/**
 * 外部記憶への書き込み（center 側）。設計は docs/design/external-memory.md の「書き込み」。
 * center が記録するのは master-cap の記憶（agent = session の agentId か session 名）: 利用者の発言・master-cap の応答・
 * remote の送信（task / reply。result / report は server から cap に直接届くので center は受けない）。cap 側の記憶（agent = cap_id）は書かない。eventId の名前空間は "c1"。
 * 送信は非同期のキュー（./memory.ts）。ここの関数は同期で戻り、投げない。
 */
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  buildEvent,
  createMcpEventSink,
  createMemoryQueue,
  eventAt,
  formatTaskBody,
  makeEventId as makeEventIdWith,
  digest8 as digest8With,
  type MemoryEvent,
  type MemoryQueue,
  type MemorySink,
  type McpSdkLike,
  type MemoryTarget,
} from "./memory.js";
import type { AgentEvent } from "./agents/types.js";
import { userMessageDisplayText } from "./conversation/types.js";
import { expandEnvRefs, headerOf, memoryDefOf, type McpServerDef } from "./mcp-server-def.js";
import type { Logger } from "./log.js";
import { isTempKey } from "./temp/types.js";

export const CENTER_EVENT_NS = "c1";

/** sha256 hex（protocol の共有モジュールは node:crypto を持たないので、ここで注入する）。 */
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const makeEventId = (ns: string, ...parts: Array<string | number>): string => makeEventIdWith(sha256, ns, ...parts);
const digest8 = (s: string): string => digest8With(sha256, s);

/** 実 MCP client（Streamable HTTP）の sink。 */
export function createCenterMemorySink(): MemorySink {
  return createMcpEventSink({ Client, StreamableHTTPClientTransport } as unknown as McpSdkLike, { clientName: "bantou-center" });
}

export interface CenterMemoryEvents {
  /** 正規化 event（利用者の発言で始まった turn の本文 / turn の終わりの最後の応答）を外部記憶の event にして積む。 */
  onEvents(session: string, events: readonly AgentEvent[]): void;
  /** remote_send の送信（kind: task）。 */
  task(session: string, t: { capId: string; taskId: string; goal: string; repo?: string; branch?: string; constraints?: string[]; parentRequirementId?: string; at?: number }): void;
  /** worker_reply（reply の answer / approve / reject）の送信（kind: reply）。 */
  reply(session: string, r: { capId: string; workerId: string; text: string; taskId?: string; at?: number }): void;
  /**
   * リセッションの引継ぎ（kind: handoff）を memory に書き、受理（recorded / duplicate）を待つ（キューを通さない。再起動の前に受理を確かめるため）。
   * memory の設定が無い（書き込み先が無い）時は "none"。届かない・拒否された時は投げる。
   */
  handoff(session: string, h: { id: string; body: string; at?: number }, timeoutMs?: number): Promise<"memory" | "none">;
  /**
   * リセッションの引継ぎ（kind: handoff）の本文を memory から id で読む（`handoff` の隣。設計 10.7 の W1）。
   * 戻り: memory の設定が無い／読む口が無い → "none"、memory が「無い」と答えた → "missing"、本文があれば `{ body }`。
   * 届かない・拒否された・待ちが過ぎた時は投げる。
   */
  readHandoff(session: string, id: string, timeoutMs?: number): Promise<"none" | "missing" | { body: string }>;
  /** 積んだ分が空になるまで待つ（テスト・終了用）。 */
  drain(timeoutMs?: number): Promise<boolean>;
  close(): void;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);

export function createCenterMemoryEvents(opts: {
  /** その session の外部記憶（共通 + session の合成後）。無ければ何もしない。 */
  memoryOf: (session: string) => McpServerDef | undefined;
  log: Logger;
  sink?: MemorySink;
  queue?: MemoryQueue;
  now?: () => number;
}): CenterMemoryEvents {
  const now = opts.now ?? Date.now;
  const sink = opts.sink ?? createCenterMemorySink();
  const queue =
    opts.queue ??
    createMemoryQueue({
      sink,
      log: opts.log,
      label: "memory",
    });

  /** http 以外の外部記憶（stdio・sse など）を書けないと log に出した session（1 度だけ出す）。 */
  const notHttp = new Set<string>();
  const targetOf = (session: string): MemoryTarget | undefined => {
    let m: McpServerDef | undefined;
    try {
      // 旧形式 { url, token, agentId } も読み替える
      m = memoryDefOf(opts.memoryOf(session));
    } catch {
      return undefined;
    }
    if (!m) return undefined;
    // center が書けるのは MCP Streamable HTTP（type: "http"）の外部記憶だけ。他は session の claude の道具としてだけ載る
    if (m.type !== "http" || typeof m.url !== "string") {
      if (!notHttp.has(session)) {
        notHttp.add(session);
        opts.log(`memory: 外部記憶の type が http でないので、center からの書き込みはしない（session の道具としては載る）: session=${session}`);
      }
      return undefined;
    }
    notHttp.delete(session);
    // ${VAR} は claude と同じく環境変数で展開する（center の環境）
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((m.headers as Record<string, unknown> | undefined) ?? {})) {
      if (typeof v === "string" && k.toLowerCase() !== "x-agent-id") headers[k] = expandEnvRefs(v);
    }
    const agent = headerOf(m.headers, "X-Agent-Id");
    return { url: expandEnvRefs(m.url), headers, agentId: agent !== undefined ? expandEnvRefs(agent) : session };
  };

  const push = (session: string, make: () => MemoryEvent | undefined): void => {
    // 一時チャット（<session>#temp）の会話は外部記憶へ渡さない（共通の設定が在っても書かない）
    if (isTempKey(session)) return;
    try {
      const target = targetOf(session);
      if (!target) return;
      const ev = make();
      if (ev) queue.enqueue(session, target, ev);
    } catch (e) {
      opts.log(`memory: event を作れない: session=${session} ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return {
    onEvents(session, events) {
      for (const e of events) {
        // claude は turn-started / awaiting-cleared の user、本文が後から分かる部品（codex）は user-message（同じ発言に両方は出ない）
        const user =
          e.type === "turn-started" || e.type === "awaiting-cleared"
            ? e.user
            : e.type === "user-message"
              ? { text: userMessageDisplayText(e.text), promptId: e.promptId }
              : undefined;
        const kind = user ? "u" : e.type === "turn-ended" && e.outcome === "complete" ? "a" : null;
        if (!kind) continue;
        push(session, () => {
          const text = user ? user.text : e.type === "turn-ended" && e.lastMessage !== null && e.lastMessage.trim() !== "" ? e.lastMessage : undefined;
          if (text === undefined) return undefined;
          const ts = e.at;
          // 空の prompt_id は無いのと同じ（0.1.81 は空の文字列を無い物として読んだ）
          const pid = (user ? user.promptId : e.type === "turn-ended" ? e.promptId : undefined) || "-";
          // 同じ通知の再送は ts と本文が同じ = 同じ id。別の発言は ts か本文の digest が違う
          const id = makeEventId(CENTER_EVENT_NS, session, kind, pid, ts, digest8(text));
          return buildEvent({
            eventId: id,
            sender: { session },
            recipient: { session },
            kind: user ? "user_prompt" : "assistant_message",
            body: text,
            at: eventAt(ts, now()),
          });
        });
      }
    },

    task(session, t) {
      push(session, () => {
        return buildEvent({
          eventId: makeEventId(CENTER_EVENT_NS, session, "task", t.taskId),
          sender: { session },
          recipient: { capId: t.capId },
          remoteId: t.capId,
          taskId: t.taskId,
          ...(t.parentRequirementId ? { parentRequirementId: t.parentRequirementId } : {}),
          kind: "task",
          body: formatTaskBody(t),
          at: eventAt(t.at, now()),
        });
      });
    },

    reply(session, r) {
      push(session, () => {
        const t = r.at ?? now();
        return buildEvent({
          eventId: makeEventId(CENTER_EVENT_NS, session, "reply", r.capId, r.workerId, t, digest8(r.text)),
          sender: { session },
          recipient: { workerId: r.workerId },
          remoteId: r.capId,
          ...(r.taskId ? { taskId: r.taskId } : {}),
          kind: "reply",
          body: r.text,
          at: eventAt(t, now()),
        });
      });
    },

    async handoff(session, h, timeoutMs = 20_000) {
      const target = targetOf(session);
      if (!target) return "none";
      const ev = buildEvent({
        eventId: h.id,
        sender: { session },
        recipient: { session },
        kind: "handoff",
        body: h.body,
        at: eventAt(h.at, now()),
      });
      if (!ev) throw new Error("引継ぎの本文が空");
      // 引き渡すのは省略していない本文だけ（切り詰めると続きが失われる）
      if (ev.body !== h.body) throw new Error("引継ぎの本文が長すぎる（65536 文字まで）");
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          sink.send(target, ev),
          new Promise<never>((_, rej) => {
            timer = setTimeout(() => rej(new Error(`memory の受理を ${timeoutMs}ms 待ったが来ない`)), timeoutMs);
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      return "memory";
    },

    async readHandoff(session, id, timeoutMs = 20_000) {
      const target = targetOf(session);
      if (!target || !sink.readHandoff) return "none";
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const r = await Promise.race([
          sink.readHandoff(target, id, timeoutMs),
          new Promise<never>((_, rej) => {
            timer = setTimeout(() => rej(new Error(`memory の応答を ${timeoutMs}ms 待ったが来ない`)), timeoutMs);
            timer.unref?.();
          }),
        ]);
        return r === null ? "missing" : { body: r.body };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },

    drain: (t) => queue.drain(t),
    close: () => queue.close(),
  };
}
