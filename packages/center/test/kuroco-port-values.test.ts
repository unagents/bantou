import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { settingDefProblem } from "../src/kuroco-port.ts";

describe("settingDefProblem の values（Kuroco manifest.ts と同じ規則）", () => {
  it("1 件以上・重複なし・同型・default は values 内", () => {
    assert.equal(settingDefProblem("e", { type: "string", values: ["a", "b"], default: "a" }), null);
    assert.match(settingDefProblem("e", { type: "string", values: [] })!, /1 件以上/);
    assert.match(settingDefProblem("e", { type: "string", values: ["a", "a"] })!, /重複/);
    assert.match(settingDefProblem("e", { type: "string", values: ["a", 1] })!, /型違い/);
    assert.match(settingDefProblem("e", { type: "string", values: ["a"], default: "b" })!, /default/);
  });
});
