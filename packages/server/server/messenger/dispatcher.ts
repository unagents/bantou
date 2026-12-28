import { randomBytes, randomUUID } from "node:crypto";
import type { InboundMessage } from "@unagents/messenger-client";
import {
  MESSENGER_PROTOCOL,
  PROTOCOL_NAME,
  SERVER_VERSION_PATTERN,
  parseServerMessage,
  isCenterEndpoint,
  parseLaunch,
  checkAgentSelection,
  type CenterEndpoint,
  type WorkerCapabilities,
  type MaxParallelState,
  type ServerMessage,
} from "@agent-hand/bantou-protocol";
import { describeCenter } from "../stores/centers";
import type { CatalogSync } from "../catalog/catalog-sync";
import { DEFAULT_MAX_PARALLEL, isValidMaxParallel, MAX_PARALLEL_LIMIT } from "../config/config";
import { redactUrl } from "../utils/log";
import { isValidCapName, workerDir } from "../utils/paths";
import { ignoreText } from "../utils/text";
import { replyPrompt } from "../worker/prompts";
import type { Job, WorkQueue } from "../worker/queue";
import { stateStore } from "../stores/state";
import { resumeInput, type WorkerRunInput } from "../worker/worker";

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

/** worker の id（worker の dir の名前）。 */
export const newWorkerId = (): string => `w-${randomBytes(5).toString("hex")}`;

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
  const rejectLaunch = async (parentId: string, reason: string, detail: string): Promise<void> => {
    // parent-id が cap の名前として読める時だけ送る。読めなければ log だけ
    if (!isValidCapName(parentId) || d.sendToCap === undefined) { d.log(`断りの送り先（parent-id）が読めない: reason=${reason}`); return; }
    await d.sendToCap(parentId, { status: "failed", content: `worker を起こさなかった: ${detail}` }).catch((e: unknown) => d.log(`断りの report を送れない: ${e instanceof Error ? e.message : String(e)}`));
  };
  const handle: Dispatcher["handle"] = async (m) => {
    if (m.mode === "ping") return;
    const from = `${m.from_name}(${m.from_id})`;
    if (classifyMeta(m.meta) === "other") {
      d.log(`無視(他 protocol): from=${from} protocol=${String(m.meta?.protocol)}`);
      return;
    }
    // agentSelection が不正な launch は、待ちに入れる前に、親へ理由つきの失敗を 1 回だけ返す（worker は起こさない）
    const cl = parseLaunch(m.text);
    if (cl.kind === "invalid-selection") {
      d.log(`launch を断る（agentSelection が不正）: from=${from} reason=${cl.reason}`);
      await rejectLaunch(cl.parentId, cl.reason, `agentSelection が不正（${cl.reason}）`);
      return;
    }
    const msg = parseServerMessage(m.text);
    if (!msg) {
      d.log(`無視: from=${from} text=${ignoreText(m.text)}`);
      return;
    }
    d.log(`指示受信: ${msg.callType}/${msg.order} from=${from} ${describeMessage(msg)}`.trimEnd());
    const sender = m.from_name || m.from_id;
    // center の居場所の覚えの鍵は、送り主の名前だけ（名前が空の送り主の id は登録し直しで変わるので、覚えない）
    const centerName = m.from_name ? m.from_name : undefined;
    switch (msg.order) {
      case "launch": {
        // parent-id は cap の path の名前になる。英数字・_・- だけでない物は launch として扱わない（形に合わない物と同じく無視する。center の覚えも変えない）
        if (!isValidCapName(msg["parent-id"])) {
          d.log(`無視(parent-id が cap の名前の形でない): from=${from} parent-id=${ignoreText(msg["parent-id"])}`);
          return;
        }
        // 2.5.0: agentSelection は自分の今の能力で確かめ、知らない plugin / model は待ちに入れる前に断る（別のモデルには替えない）。能力に載せた後で使えなくなった物は起動の時点で断る
        const sel = msg.agentSelection;
        if (sel !== undefined) {
          const chk = d.capabilities === undefined ? ({ ok: false, reason: "unsupported-server" } as const) : checkAgentSelection(d.capabilities(), sel);
          if (!chk.ok) {
            const reason = chk.reason === "unsupported-server" ? "unavailable-plugin" : chk.reason;
            d.log(`launch を断る（agentSelection が今の能力に無い）: from=${from} reason=${reason} plugin=${sel.pluginId}`);
            await rejectLaunch(msg["parent-id"], reason, `agentSelection を受けられない（${reason}）: plugin=${sel.pluginId} model=${sel.modelId}`);
            return;
          }
        }
        const workerId = newWorkerId();
        // center の居場所: launch に `center` が在れば覚えを置き換える。無ければ旧い center（2.0.0）なので覚えを消し、ws 1 個で動く。
        // 形が崩れた `center` は launch を捨てない: log を出して `center` 無しとして扱う（必須の ws で動かす。覚えも、center の無い launch と同じく消す）。
        // 名前の無い送り主（centerName が無い）の `center` は覚えない（消えない項目を溜めない）。launch は ws・その launch の center で動かす
        const center = isCenterEndpoint(msg.center) ? msg.center : undefined;
        if (msg.center !== undefined && center === undefined) d.log(`launch の center の形が不正（center 無しとして扱い、ws で動かす）: from=${from} parent-id=${msg["parent-id"]}`);
        if (centerName !== undefined) {
          if (center !== undefined) d.centers?.set(centerName, center);
          else d.centers?.forget(centerName);
        }
        const input: WorkerRunInput = {
          workerId,
          dir: workerDir(d.workspace, msg["parent-id"], workerId),
          parentId: msg["parent-id"],
          ws: msg.ws,
          ...(centerName !== undefined ? { centerName } : {}),
          ...(center !== undefined ? { center } : {}),
          ...(msg.schema !== undefined ? { schema: msg.schema } : {}),
          ...(msg.model !== undefined ? { model: msg.model } : {}),
          ...(msg.workerArgs !== undefined ? { workerArgs: msg.workerArgs } : {}),
          ...(sel !== undefined ? { agentSelection: { version: 1 as const, pluginId: sel.pluginId, modelId: sel.modelId, agentOptions: {} } } : {}),
          mode: "new",
          sessionId: randomUUID(),
          prompt: msg.prompt,
        };
        d.queue.submit(d.makeJob(input, "launch", () => {}));
        return;
      }
      case "stop": {
        const r = d.queue.stop(msg["parent-id"]);
        d.log(`停止: parent-id=${msg["parent-id"]} running=${r.running} queued=${r.queued}`);
        return;
      }
      case "answer":
      case "approve":
      case "reject": {
        const sessionId = msg["session-id"];
        // 全部の cap の state.json から探す（旧い workers/ の worker は見ない）
        const found = await stateStore(d.workspace, d.log).findBySession(sessionId);
        if (!found) {
          d.log(`無視(session-id の worker が無い): session-id=${sessionId}`);
          return;
        }
        const input = resumeInput(found, replyPrompt(msg.order, msg.order === "answer" ? msg.content : undefined), centerName);
        d.queue.submit(d.makeJob(input, "reply", () => {}));
        return;
      }
      case "center-info": {
        // center の居場所の知らせ（center の起動時・address の変化・聞き直しの答え）。動いている worker の tracker は次の繋ぎ直しから新しい候補を使う。答えない
        if (centerName !== undefined) {
          d.centers?.set(centerName, msg.center);
          void d.catalog?.queryCenter(centerName, "center-info（Center の再接続）").catch((e: unknown) => d.log(`カタログの照会でエラー: ${e instanceof Error ? e.message : String(e)}`));
        } else d.log(`center-info を覚えない（送り主の名前が無い）: from=${from}`);
        return;
      }
      case "catalog-sync": {
        if (centerName === undefined || d.catalog === undefined) {
          d.log(`catalog-sync を受けない: from=${from}`);
          return;
        }
        await d.catalog.onNotice(centerName, msg);
        return;
      }
      case "catalog-response": {
        if (centerName === undefined || d.catalog === undefined) {
          d.log(`catalog-response を受けない: from=${from}`);
          return;
        }
        await d.catalog.onResponse(centerName, msg);
        return;
      }
      case "server-info": {
        if (!SERVER_VERSION_PATTERN.test(d.serverVersion)) {
          d.log(`server-info に答えられない（版が x.y.z でない）: ${d.serverVersion}`);
          return;
        }
        const body = {
          protocol: PROTOCOL_NAME,
          callType: "status",
          order: "server-info",
          version: d.serverVersion,
          ...(d.maxParallel !== undefined ? { maxParallel: d.maxParallel.state() } : {}),
          ...(d.capabilities !== undefined ? { workerCapabilities: d.capabilities() } : {}),
        };
        try {
          await d.replyToSender(sender, JSON.stringify(body));
          d.log(`返信: to=${sender} server-info version=${d.serverVersion}`);
        } catch (e) {
          d.log(`返信失敗: to=${sender} ${e instanceof Error ? e.message : String(e)}`);
        }
        return;
      }
      case "max-parallel": {
        const value: unknown = msg.maxParallel;
        let reply: Record<string, unknown>;
        const base = { protocol: PROTOCOL_NAME, callType: "invoke", order: "max-parallel", requestId: msg.requestId };
        if (d.maxParallel === undefined) {
          reply = { ...base, ok: false, error: "この server は同時実行数を変えられない", maxParallel: { setting: null, default: DEFAULT_MAX_PARALLEL, effective: DEFAULT_MAX_PARALLEL } };
        } else if (value !== null && !isValidMaxParallel(value)) {
          reply = { ...base, ok: false, error: `maxParallel は 1〜${MAX_PARALLEL_LIMIT} の整数か null: ${ignoreText(JSON.stringify(value) ?? String(value)).slice(0, 40)}`, maxParallel: d.maxParallel.state() };
        } else {
          try {
            const state = await d.maxParallel.set(value);
            reply = { ...base, ok: true, maxParallel: state };
          } catch (e) {
            reply = { ...base, ok: false, error: `config.json を書けない: ${e instanceof Error ? e.message : String(e)}`, maxParallel: d.maxParallel.state() };
          }
        }
        d.log(`同時実行数の指示: from=${from} requestId=${ignoreText(msg.requestId).slice(0, 64)} ${reply.ok === true ? "ok" : `error=${String(reply.error)}`} ${JSON.stringify(reply.maxParallel)}`);
        try {
          await d.replyToSender(sender, JSON.stringify(reply));
        } catch (e) {
          d.log(`返信失敗: to=${sender} ${e instanceof Error ? e.message : String(e)}`);
        }
        return;
      }
    }
  };
  return { handle };
}
