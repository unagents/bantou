/**
 * 「起動し終えた center」の session manager・リモートの控え。daemon は起動で必ず restore を呼び、呼ばれるまでは記録を読み込み中として操作を待たせる（#11、決め D106）。
 * restore を書いていない test の為に、最初の操作の前に 1 回だけ呼ぶ。test が自分で restore を呼ぶ時は、それを使う（2 回呼ばない）。
 */
import { createRemoteManager, type RemoteManager } from "../../src/remotes.js";
import { createSessionManager, type SessionManager } from "../../src/sessions.js";

function started<T extends { restore(...a: never[]): Promise<void> }>(m: T, keys: readonly (keyof T)[]): T {
  let called = false;
  const restore = m.restore.bind(m) as (...a: unknown[]) => Promise<void>;
  const o = m as unknown as Record<string, (...a: unknown[]) => unknown>;
  o.restore = (...a) => { called = true; return restore(...a); };
  for (const k of keys as readonly string[]) {
    const f = o[k];
    if (typeof f === "function") o[k] = (...a) => { if (!called) void o.restore!(); return f(...a); };
  }
  return m;
}
const SESSION_OPS = ["create", "publishRepository", "update", "delete", "updateSettings", "updateCenterSettings", "setModel", "setAgent", "setAgentOption", "setRemoteAgent", "sleep", "wake", "clearSleepHandoff", "restartFresh", "start", "stop", "noteConversation", "runHandover", "settleFor", "applyDeferred", "beforeSend", "whenLoaded"] as const satisfies readonly (keyof SessionManager)[];
export const createStartedManager = (opts: Parameters<typeof createSessionManager>[0]): SessionManager => started(createSessionManager(opts), SESSION_OPS);
export const createStartedRemotes = (opts: Parameters<typeof createRemoteManager>[0]): RemoteManager => started(createRemoteManager(opts), ["send", "stop", "reply", "wait", "renameSession", "whenLoaded"]);
