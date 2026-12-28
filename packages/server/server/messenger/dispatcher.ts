import type { InboundMessage } from "@unagents/messenger-client";
import {
  MESSENGER_PROTOCOL,
  parseServerMessage,
  isCenterEndpoint,
  parseLaunch,
  type CenterEndpoint,
  type WorkerCapabilities,
  type MaxParallelState,
  type ServerMessage,
} from "@agent-hand/bantou-protocol";
import { describeCenter } from "../stores/centers";
import type { CatalogSync } from "../catalog/catalog-sync";
import { redactUrl } from "../../shared/utils/redact";
import { ignoreText } from "../utils/text";
import type { Job, WorkQueue } from "../worker/queue";
import type { WorkerRunInput } from "../worker/worker";
import { deriveSender } from "./lib/sender";
import { rejectLaunch } from "./lib/launch-refusal";
import { launch } from "./commands/launch";
import { stop } from "./commands/stop";
import { answer } from "./commands/answer";
import { approve } from "./commands/approve";
import { reject } from "./commands/reject";
import { centerInfo } from "./commands/center-info";
import { catalogSync } from "./commands/catalog-sync";
import { catalogResponse } from "./commands/catalog-response";
import { serverInfo } from "./commands/server-info";
import { maxParallel } from "./commands/max-parallel";

export { newWorkerId } from "./commands/launch";

/** 受信 message の meta の扱い。bantou = bantou protocol、legacy = meta 無し、other = 他 protocol。 */
export function classifyMeta(meta: { protocol?: unknown; version?: unknown } | null | undefined): "bantou" | "legacy" | "other" {
  if (meta === undefined || meta === null) return "legacy";
  return meta.protocol === MESSENGER_PROTOCOL.protocol ? "bantou" : "other";
}

/** 指示の概要（ログ用）。prompt・content は先頭 80 文字のみ。 */
export function describeMessage(msg: ServerMessage): string {
  switch (msg.order) {
    case "launch":
      return `parent-id=${msg["parent-id"]} model=${msg.model ?? "(指定なし)"} ws=${redactUrl(msg.ws)}${isCenterEndpoint(msg.center) ? ` center=${describeCenter(msg.center)}` : msg.center !== undefined ? " center=(形が不正)" : ""}${msg.schema !== undefined ? ` schema=${redactUrl(msg.schema.url)}` : ""} prompt=${ignoreText(msg.prompt).slice(0, 80)}`;
    case "stop":
      return `parent-id=${msg["parent-id"]}`;
    case "answer":
      return `session-id=${msg["session-id"]} content=${ignoreText(msg.content).slice(0, 80)}`;
    case "approve":
    case "reject":
      return `session-id=${msg["session-id"]}`;
    case "center-info":
      return `center=${describeCenter(msg.center)}`;
    case "max-parallel":
      return `maxParallel=${ignoreText(JSON.stringify(msg.maxParallel) ?? "undefined").slice(0, 40)}`;
    default:
      return "";
  }
}

export interface DispatchDeps {
  workspace: string;
  /** server-info の答えの版（npm bantou の版）。 */
  serverVersion: string;
  queue: Pick<WorkQueue, "submit" | "stop">;
  /** worker の実行を Job にする（onSettled は Job が終わった・外された時に 1 回呼ぶ）。 */
  makeJob: (input: WorkerRunInput, kind: "launch" | "reply", onSettled: () => void) => Job;
  /**
   * center の居場所の覚え（center の名前 = message の送り主ごと）。launch の `center` と center-info で置き換え、`center` の無い launch で消す。
   * 省略時は覚えない（launch の時の物だけで動く）。
   */
  centers?: {
    set(name: string, center: CenterEndpoint): void;
    forget(name: string): void;
  };
  /** カタログ同期（2.6.0）。省略時は catalog-sync・catalog-response を無視する。center-info を受けたら照会する（Center の起動・再接続）。 */
  catalog?: Pick<CatalogSync, "onNotice" | "onResponse" | "queryCenter">;
  /**
   * 同時実行数（session.maxParallel）の見方と変え方。set は config.json を書き換えて queue に効かせ、新しい状態を返す（範囲の確かめは dispatcher がする）。
   * 省略時は server-info に maxParallel を入れず、max-parallel には ok: false で答える。
   */
  /** server-info の workerCapabilities（キャッシュから。答える度に probe しない）。省略時は載せず、選択つきの launch は断る。 */
  capabilities?: () => WorkerCapabilities;
  maxParallel?: {
    state(): MaxParallelState;
    set(value: number | null): Promise<MaxParallelState>;
  };
  /** protocol の message（meta 付き）を、送ってきた名前へ返す。 */
  replyToSender: (to: string, text: string) => Promise<void>;
  /** cap（parent-id の名前）へ failed の report を送る。崩れた launch への答えに使う。省略時は log だけ。 */
  sendToCap?: (to: string, body: { status: "failed"; content: string }) => Promise<void>;
  log: (msg: string) => void;
}

export interface Dispatcher {
  /** center → server の 1 通を処理する。guard に通らない物（exec を含む）は無視する。 */
  handle(m: Pick<InboundMessage, "text" | "meta" | "from_id" | "from_name" | "mode">): Promise<void>;
}

/** center → server の message を処理する。server は断らない（空きが無ければ queue で待たせる）。 */
export function createDispatcher(d: DispatchDeps): Dispatcher {
  const handle: Dispatcher["handle"] = async (m) => {
    if (m.mode === "ping") return;
    const ctx = deriveSender(m);
    const { from } = ctx;
    if (classifyMeta(m.meta) === "other") {
      d.log(`無視(他 protocol): from=${from} protocol=${String(m.meta?.protocol)}`);
      return;
    }
    // agentSelection が不正な launch は、待ちに入れる前に、親へ理由つきの失敗を 1 回だけ返す（worker は起こさない）
    const cl = parseLaunch(m.text);
    if (cl.kind === "invalid-selection") {
      d.log(`launch を断る（agentSelection が不正）: from=${from} reason=${cl.reason}`);
      await rejectLaunch(d, cl.parentId, cl.reason, `agentSelection が不正（${cl.reason}）`);
      return;
    }
    const msg = parseServerMessage(m.text);
    if (!msg) {
      d.log(`無視: from=${from} text=${ignoreText(m.text)}`);
      return;
    }
    d.log(`指示受信: ${msg.callType}/${msg.order} from=${from} ${describeMessage(msg)}`.trimEnd());
    switch (msg.order) {
      case "launch":
        await launch(d, msg, ctx);
        return;
      case "stop":
        await stop(d, msg);
        return;
      case "answer":
        await answer(d, msg, ctx);
        return;
      case "approve":
        await approve(d, msg, ctx);
        return;
      case "reject":
        await reject(d, msg, ctx);
        return;
      case "center-info":
        await centerInfo(d, msg, ctx);
        return;
      case "catalog-sync":
        await catalogSync(d, msg, ctx);
        return;
      case "catalog-response":
        await catalogResponse(d, msg, ctx);
        return;
      case "server-info":
        await serverInfo(d, msg, ctx);
        return;
      case "max-parallel":
        await maxParallel(d, msg, ctx);
        return;
    }
  };
  return { handle };
}
