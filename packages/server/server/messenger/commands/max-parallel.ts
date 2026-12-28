import { PROTOCOL_NAME, type ServerMessage } from "@agent-hand/bantou-protocol";
import { DEFAULT_MAX_PARALLEL, MAX_PARALLEL_LIMIT } from "../../../shared/utils/defaults";
import { isValidMaxParallel } from "../../../shared/utils/validators";
import { ignoreText } from "../../utils/text";
import type { DispatchDeps } from "../dispatcher";
import type { SenderInfo } from "../lib/sender";
import { replyJson } from "../lib/sender-reply";

export async function maxParallel(d: DispatchDeps, msg: Extract<ServerMessage, { order: "max-parallel" }>, ctx: SenderInfo): Promise<void> {
  const { from, sender } = ctx;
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
  await replyJson(d, sender, reply);
}
