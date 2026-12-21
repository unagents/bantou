import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { validateAgentPlugin, validateAgentInstance, validateAgentHandle, pluginFromModule, AgentRuntimeError, CONVERSATION_EVENT_KINDS } from "../src/index.ts";
import { testDeps, dummyCli, dummySdk, dummyNative, dummyManifest } from "./fixtures/dummy-plugins.ts";

describe("plugin module I/F", () => {
  test("dummy plugins satisfy plugin / instance / handle shapes", () => {
    for (const plugin of [dummyCli(), dummySdk(), dummyNative()]) {
      assert.ok(validateAgentPlugin(plugin).ok, plugin.manifest.id);
      const inst = plugin.create(testDeps());
      assert.ok(validateAgentInstance(inst).ok);
    }
  });
  test("handle shape", async () => {
    const plugin = dummyCli();
    const h = plugin.create(testDeps()).start({ mode: "worker", cwd: "/", profileRef: "p", modelValue: "m1", env: {}, permissionPolicy: { mode: "default" }, input: { text: "hi" } }, new AbortController().signal);
    assert.ok(validateAgentHandle(h).ok);
    await h.close();
  });
  test("rejects malformed", () => {
    assert.ok(!validateAgentPlugin(null).ok);
    assert.ok(!validateAgentPlugin({ manifest: { ...dummyManifest("a", "cli"), id: "A" }, create() {} }).ok);
    assert.ok(!validateAgentPlugin({ manifest: dummyManifest("a", "cli") }).ok);
    assert.ok(!validateAgentInstance({ probe() {} }).ok);
    assert.ok(!validateAgentHandle({}).ok);
  });
  test("pluginFromModule picks plugin / default", () => {
    const p = dummyCli();
    assert.equal(pluginFromModule({ default: p }), p);
    assert.equal(pluginFromModule({ plugin: p }), p);
  });
  test("error and event vocabulary are exported", () => {
    assert.equal(new AgentRuntimeError("run_closed", "x").code, "run_closed");
    assert.ok(CONVERSATION_EVENT_KINDS.includes("ask"));
  });
});
