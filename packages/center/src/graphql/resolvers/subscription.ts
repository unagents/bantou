import { CONVERSATION_VIEW_NOTICE, PROTOCOL_FEATURES } from "../../conversation-compat.js";
import { GraphQLError } from "graphql";
import { CORE_QUEUE_MAX_BYTES, type CoreEvent } from "../../core.js";
import { appVersion } from "../../version.js";
import type { GraphqlContext } from "../context.js";
import { namedAgentView } from "./query.js";

/**
 * Subscription の resolver（schema-subscription.ts の field と 1 対 1）。
 * center の既存の仕組み（EventHub・core の subscribe）に購読するだけで、既存の経路（/events・/sessions/<n>/output）は変えない。
 * subscribe は AsyncIterable を返し、client の切断・購読解除で yoga が return() を呼ぶ → 元の購読を外す。
 */
interface SubscriptionField {
  subscribe: (parent: unknown, args: Record<string, unknown>, ctx: GraphqlContext) => AsyncIterable<unknown> | Promise<AsyncIterable<unknown>>;
  resolve?: (payload: unknown, args: Record<string, unknown>, ctx: GraphqlContext) => unknown;
}

/**
 * push 型の購読（listener）を AsyncIterator にする。`attach` は元の購読を張り、解除関数を返す
 * （張れない時は null）。attach の途中（同期）で届いた物も取りこぼさず queue に積む。
 * return()（購読解除・切断）と、元が終わった（end）時に、必ず 1 度だけ解除する。
 * 守り: 読み手が来ないまま積もった物が上限（件数、または sizeOf で量った量）を超えたら、buffer を空にして
 * 購読を終える（stream は complete で閉じ、client は after を付けて続きから張り直す）。
 * attach の中で同期で届いた分（core の積んである分の再生。量は core が抑えている）は上限に数えない
 * （数えると、積んである分が多い session で張り直す度にすぐ終わる）。
 */
export const LISTEN_MAX_ITEMS = 10_000;
/** terminalOutput の buffer の上限（data の base64 の文字数）。core が積んでおく量（CORE_QUEUE_MAX_BYTES）の base64 と同じ程度。 */
export const TERMINAL_BUFFER_MAX_CHARS = Math.ceil((CORE_QUEUE_MAX_BYTES * 4) / 3);

export function listen<T>(
  attach: (emit: (v: T) => void, end: () => void) => (() => void) | null,
  limit: { maxItems?: number; maxSize?: number; sizeOf?: (v: T) => number } = {},
): AsyncIterableIterator<T> {
  const maxItems = limit.maxItems ?? LISTEN_MAX_ITEMS;
  const maxSize = limit.maxSize ?? Infinity;
  const sizeOf = limit.sizeOf;
  let size = 0;
  // attach 中に積んだ分（上限に数えない）。読まれた分だけ減る
  let replayItems = 0;
  let replaySize = 0;
  let attaching = true;
  const buffer: T[] = [];
  const waiting: ((r: IteratorResult<T>) => void)[] = [];
  let done = false;
  let unsub: (() => void) | null = null;
  const release = () => {
    const u = unsub;
    unsub = null;
    u?.();
  };
  const finish = () => {
    if (done) return;
    done = true;
    release();
    for (const w of waiting.splice(0)) w({ value: undefined, done: true });
  };
  const emit = (v: T) => {
    if (done) return;
    const w = waiting.shift();
    if (w) {
      w({ value: v, done: false });
      return;
    }
    buffer.push(v);
    const n = sizeOf ? sizeOf(v) : 0;
    size += n;
    if (attaching) {
      replayItems++;
      replaySize += n;
      return;
    }
    if (buffer.length - replayItems > maxItems || size - replaySize > maxSize) {
      buffer.length = 0;
      size = 0;
      replayItems = 0;
      replaySize = 0;
      finish();
    }
  };
  // attach 中に end が同期で来ても、解除関数を受け取った後に外せるようにする
  const u = attach(emit, finish);
  attaching = false;
  if (u === null) done = true;
  else if (done) u();
  else unsub = u;
  return {
    next() {
      if (buffer.length > 0) {
        const v = buffer.shift() as T;
        const n = sizeOf ? sizeOf(v) : 0;
        size -= n;
        if (replayItems > 0) {
          replayItems--;
          replaySize = Math.max(0, replaySize - n);
        }
        return Promise.resolve({ value: v, done: false });
      }
      if (done) return Promise.resolve({ value: undefined, done: true });
      return new Promise((resolve) => waiting.push(resolve));
    },
    return() {
      buffer.length = 0;
      size = 0;
      finish();
      return Promise.resolve({ value: undefined, done: true });
    },
    throw(e) {
      finish();
      return Promise.reject(e);
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
}


/** Core の event を schema の TerminalEvent にする。end は status "end"（その後 stream は閉じる）。 */
function terminalEvent(ev: CoreEvent) {
  if (ev.type === "chunk") return { type: "output", id: ev.id, data: ev.data.toString("base64"), status: null };
  if (ev.type === "reset") return { type: "reset", id: null, data: null, status: null };
  return { type: "status", id: null, data: null, status: "end" };
}

/** payload（iterator が流した値）をそのまま field の値にする。無いと graphql-js は payload[field名] を探す。 */
const asValue = (payload: unknown) => payload;

const fields: Record<string, SubscriptionField> = {
  sessionsChanged: {
    subscribe: (_p, _a, { services }) => listen((emit) => services.events.subscribe(emit)),
  },
  sessionMessage: {
    subscribe: (_p, _a, { services }) => listen((emit) => services.events.subscribeMessage(emit)),
  },
  terminalOutput: {
    subscribe: (_p, args, { services }) => {
      const session = String(args.session);
      const after = typeof args.after === "number" ? args.after : undefined;
      // E2-1: どの session にも案内の 1 行（ANSI 無し）を 1 回流し、end せず開いたままにする（0.1.100 の client は complete の 1 秒後に再接続する）。
      // after が付いた購読（再接続）には案内を出し直さない
      return listen<ReturnType<typeof terminalEvent>>((emit) => {
        if (after === undefined) emit({ type: "output", id: 0, data: Buffer.from(`${CONVERSATION_VIEW_NOTICE}\r\n`).toString("base64"), status: null });
        return () => {};
      });
    },
  },
  // 画面が remote_list を取り直す契機。reason = remote は RemoteManager の onSummaryChange（running の件数が変わった時）で、
  // worker の ws（/ws/worker）がつながった・書き込みで running になった時と、ws が切れて 15 秒・最後の書き込みから 60 秒が過ぎて止まっている（stopped）になった時（周期の確認）を含む。
  // reason = activity は session の作業状態（hook）で remote と関係が無いので流さない。
  remotesChanged: {
    subscribe: (_p, _a, { services }) =>
      listen((emit) =>
        services.events.subscribe((ev) => {
          if (ev.reason === "remote") emit(ev);
        }),
      ),
  },
  approvalsChanged: {
    // 付け替え（renamed）は画面には状態そのままで届ける（GraphQL の reason は状態の enum）
    subscribe: (_p, _a, { services }) => listen((emit) => services.approvals.subscribe((c) => emit({ ...c, reason: c.reason === "renamed" ? c.approval.status : c.reason }))),
  },
  // center の更新。購読した時に今の状態を 1 回、以降は変わった時だけ（socket の status を見直す。外へ通信しない）。切断で見直しを止める
  centerUpdateChanged: {
    subscribe: (_p, _a, { services }) => listen((emit) => services.centerUpdate.subscribe(emit)),
  },
  // agent の状態の変化（A.5）。agent を足す・変える・外す・login の進みで agentAuth.notify が呼ばれる。削除は removed=true
  namedAgentChanged: {
    subscribe: (_p, _a, { services }) => {
      const auth = services.agentAuth;
      const store = services.namedAgents;
      // 最後に流した中身（id ごと）と同じなら流さない（ログインの後に同じ SIGNED_IN が重なって届くのを 1 回にする）。この 1 か所だけで見る
      return listen((emit) => {
        const last = new Map<string, string>();
        const send = (id: string, payload: { id: string; removed: boolean; agent: unknown }): void => {
          const key = JSON.stringify(payload);
          if (last.get(id) === key) return;
          last.set(id, key);
          emit(payload);
        };
        return auth?.onChange((id) => {
          void (async () => {
            const a = store ? await store.get(id).catch(() => null) : null;
            if (!a) { send(id, { id, removed: true, agent: null }); return; }
            send(id, { id, removed: false, agent: namedAgentView(a, services.namedAgentSessions?.(a.id) ?? [], { version: null, versionReason: null }, auth?.statusOf(a.id)) });
          })();
        }) ?? null;
      });
    },
  },
  // center 自身の状態。購読した時点の状態を 1 つ返し、以降は client が切るまで開いておく（center が止まれば接続が切れる）。
  // authRequired は center 単位の認証状態を持たないので null（nullable）。
  centerStatus: {
    subscribe: () =>
      listen((emit) => {
        emit({ version: appVersion() ?? null, running: true, authRequired: null, protocolFeatures: [...PROTOCOL_FEATURES] });
        return () => {};
      }),
  },
};

export const subscriptionResolvers: Record<string, SubscriptionField> = Object.fromEntries(
  Object.entries(fields).map(([k, f]) => [k, { ...f, resolve: asValue }]),
);
