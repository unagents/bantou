import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { GraphqlError } from "../api/graphql-client";
import { M_STOP_SESSION } from "../api/graphql-docs";
import { STOP_NEEDS_UPDATE, stopSessionWith } from "../api/stop-session";
import { clickStop, STOP_CONFIRM_MESSAGE, stopButtonState, wakeButtonShown } from "../composables/stopButton";

const row = (o: Record<string, unknown> = {}) => ({ name: "pm1", sleeping: false, state: "connected" as const, ...o });

describe("止める釦", () => {
  test("動いている session では押せる。眠り・停止済み・つながらない時は押せない", () => {
    assert.equal(stopButtonState(row()).disabled, false);
    assert.equal(stopButtonState(row({ sleeping: true })).disabled, true);
    assert.equal(stopButtonState(row({ state: "stopped" })).disabled, true);
    assert.equal(stopButtonState(row({ unreachable: true })).disabled, true);
  });
  test("押すとまず確かめを出し、承諾で stop が呼ばれる", () => {
    const stopped: string[] = [];
    let msg = "";
    let go: (() => void) | undefined;
    clickStop(row(), (n) => void stopped.push(n), (_n, m, p) => ((msg = m), (go = p)));
    assert.equal(msg, STOP_CONFIRM_MESSAGE);
    assert.match(msg, /引継ぎを作らずに process を止める。作業中ならその作業は止まる。起こすと前の会話の続きで起きる/);
    assert.deepEqual(stopped, []);
    go!();
    assert.deepEqual(stopped, ["pm1"]);
  });
  test("止められない行では確かめも出さない", () => {
    let asked = false;
    clickStop(row({ state: "stopped" }), () => {}, () => (asked = true));
    assert.equal(asked, false);
  });
  test("起こす釦は止まっている（眠っていない）session だけに出る", () => {
    assert.equal(wakeButtonShown(row({ state: "stopped" })), true);
    assert.equal(wakeButtonShown(row()), false);
    assert.equal(wakeButtonShown(row({ state: "stopped", sleeping: true })), false);
  });
});

describe("stopSession API", () => {
  test("stopSession の mutation を name つきで送る", async () => {
    let got: unknown[] = [];
    await stopSessionWith(async (d, v) => void (got = [d, v]), "pm1");
    assert.deepEqual(got, [M_STOP_SESSION, { name: "pm1" }]);
    assert.match(M_STOP_SESSION, /stopSession\(name: \$name\)/);
  });
  test("旧い Center（mutation が無い）は「center を更新すると使えます」", async () => {
    const old = async () => {
      throw new GraphqlError('Cannot query field "stopSession" on type "Mutation".', "GRAPHQL_VALIDATION_FAILED");
    };
    await assert.rejects(stopSessionWith(old, "pm1"), { message: STOP_NEEDS_UPDATE });
    assert.equal(STOP_NEEDS_UPDATE, "center を更新すると使えます");
  });
  test("他の失敗はそのまま", async () => {
    await assert.rejects(stopSessionWith(async () => { throw new Error("boom"); }, "pm1"), { message: "boom" });
  });
});

