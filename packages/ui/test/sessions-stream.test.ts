import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { GraphqlClient, SubscribeHandlers } from "../api/graphql-client";
import { S_SESSIONS_CHANGED, S_SESSIONS_CHANGED_NO_DETAIL } from "../api/graphql-docs";
import { subscribeSessionsChanged } from "../api/sessions-stream";
import type { SessionsChange } from "../api/sessions";

/** A client whose subscribe calls are recorded; the test drives each stream's handlers. */
function fakeClient() {
  const subs: { query: string; h: SubscribeHandlers<never>; stopped: boolean }[] = [];
  const client: GraphqlClient = {
    request: async () => {
      throw new Error("unused");
    },
    subscribe: ((query: string, _v: unknown, h: SubscribeHandlers<never>) => {
      const s = { query, h, stopped: false };
      subs.push(s);
      return () => void (s.stopped = true);
    }) as never,
  };
  return { client, subs };
}

describe("subscribeSessionsChanged", () => {
  test("opens with the document that asks for detail", () => {
    const { client, subs } = fakeClient();
    subscribeSessionsChanged(client, () => {});
    assert.equal(subs.length, 1);
    assert.equal(subs[0]!.query, S_SESSIONS_CHANGED);
  });
  test("a validation error about detail (older center) re-opens without detail and keeps delivering", () => {
    const { client, subs } = fakeClient();
    const got: SessionsChange[] = [];
    subscribeSessionsChanged(client, (c) => got.push(c));
    subs[0]!.h.onStatus?.("retrying", 'Cannot query field "detail" on type "SessionsChange".');
    assert.equal(subs[0]!.stopped, true);
    assert.equal(subs.length, 2);
    assert.equal(subs[1]!.query, S_SESSIONS_CHANGED_NO_DETAIL);
    assert.ok(!S_SESSIONS_CHANGED_NO_DETAIL.includes("detail"));
    (subs[1]!.h.onNext as (d: unknown) => void)({ sessionsChanged: { reason: "sleep", name: "a" } });
    subs[1]!.h.onOpen?.(false);
    assert.deepEqual(got, [{ reason: "sleep", name: "a" }, { reason: "changed", name: "" }]);
  });
  test("other failures (a drop, HTTP status) do not switch documents; the fallback does not loop", () => {
    const { client, subs } = fakeClient();
    const off = subscribeSessionsChanged(client, () => {});
    subs[0]!.h.onStatus?.("retrying", "stream closed");
    subs[0]!.h.onStatus?.("retrying", "HTTP 502");
    assert.equal(subs.length, 1);
    subs[0]!.h.onStatus?.("rejected", 'Cannot query field "detail" on type "SessionsChange".');
    subs[1]!.h.onStatus?.("rejected", 'Cannot query field "detail" on type "SessionsChange".');
    assert.equal(subs.length, 2);
    off();
    assert.equal(subs[1]!.stopped, true);
  });
});
