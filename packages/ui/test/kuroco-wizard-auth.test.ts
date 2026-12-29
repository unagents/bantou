// The wizard join (#254): a picked name, a fake MCP App adapter, then the existing add (re-read, then save or not).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addKurocoAgent, type KurocoAddDeps, type KurocoSavedAgent } from "../api/kuroco-agent-add";
import type { KurocoAuthState, KurocoAuthView } from "../api/kuroco-auth-gate";
import { createKurocoWizardAuthApp, type KurocoWizardAuthSession } from "../api/kuroco-wizard-auth";
import type { McpAppAdapter } from "../api/mcp-app-settled";

const view = (agentName: string, state: KurocoAuthState): KurocoAuthView => ({
  agentName,
  state,
  methods: [{ type: "oauth", id: "browser", label: "ブラウザでログイン" }],
  method: null,
  expiresAt: null,
  detail: null,
  confirmable: state === "NOT_REQUIRED" || state === "AUTHENTICATED",
  needsAuth: state === "UNCONFIGURED" || state === "EXPIRED" || state === "INVALID",
});
const row = (name: string, agentName: string): KurocoSavedAgent => ({ id: "k-1", name, agentName, modelKey: null, createdAt: "2026-12-28T12:00:00.000Z" });
const tick = () => new Promise((r) => setTimeout(r, 0));
const done = { structuredContent: { state: "done" } };
const cancelled = { structuredContent: { state: "failed", error: { code: "auth_cancelled" } } };
const failed = { structuredContent: { state: "failed", error: { code: "other" } } };

function fakeHost() {
  const calls: { name: string; args: unknown }[] = [];
  const waits: { done: (r: unknown) => void }[] = [];
  const host: McpAppAdapter = {
    callTool: (name, args) => {
      calls.push({ name, args });
      return new Promise((ok) => void waits.push({ done: ok }));
    },
    close: async () => {},
  };
  return { host, calls, answer: (i: number, r: unknown) => waits[i]!.done(r) };
}

function run(agentName: string, states: KurocoAuthState[], host: McpAppAdapter | null) {
  const calls: string[] = [];
  const rows: KurocoSavedAgent[] = [];
  const shown: KurocoWizardAuthSession[] = [];
  const views: string[] = [];
  let i = 0;
  let n = 0;
  const showAuthApp = createKurocoWizardAuthApp({
    host,
    agentName,
    nextRequestId: () => `open-${++n}`,
    onShown: (s) => void shown.push(s),
  });
  const deps: KurocoAddDeps = {
    readAuth: async (name) => {
      calls.push(`read:${name}`);
      const s = states[i++];
      if (!s) throw new Error("no more states");
      return view(name, s);
    },
    create: async (name, picked) => {
      calls.push("create");
      const a = row(name, picked);
      rows.push(a);
      return a;
    },
    showAuthApp: async (v) => {
      views.push(v.agentName);
      return showAuthApp(v);
    },
  };
  const result = addKurocoAgent(deps, { name: "My Demo", agentName, modelKey: null });
  return { calls, rows, shown, views, result };
}

describe("createKurocoWizardAuthApp", () => {
  test("completed: the picked name is shown, the status is read again, one row is saved", async () => {
    const h = fakeHost();
    const w = run("alpha", ["UNCONFIGURED", "AUTHENTICATED"], h.host);
    await tick();
    const session = w.shown[0]!;
    assert.equal(session.agentName, "alpha");
    assert.deepEqual(w.views, ["alpha"]);
    const p = session.call("kuroco_auth_start", { agent: session.agentName });
    h.answer(0, done);
    assert.equal(await p, done);
    const r = await w.result;
    assert.equal(r.ok, true);
    assert.equal(r.authShown, true);
    assert.deepEqual(w.rows, [row("My Demo", "alpha")]);
    assert.deepEqual(w.calls, ["read:alpha", "read:alpha", "create"]);
    assert.deepEqual(h.calls, [{ name: "kuroco_auth_start", args: { agent: "alpha" } }]);
  });

  test("cancelled: no row", async () => {
    const h = fakeHost();
    const w = run("alpha", ["EXPIRED"], h.host);
    await tick();
    const p = w.shown[0]!.call("kuroco_auth_cancel", {});
    h.answer(0, cancelled);
    await p;
    const r = await w.result;
    assert.deepEqual([r.ok, !r.ok && r.reason], [false, "cancelled"]);
    assert.deepEqual(w.rows, []);
    assert.equal(w.shown[0]!.agentName, "alpha");
  });

  test("failed: no row", async () => {
    const h = fakeHost();
    const w = run("alpha", ["INVALID"], h.host);
    await tick();
    const p = w.shown[0]!.call("kuroco_auth_start", {});
    h.answer(0, failed);
    await p;
    const r = await w.result;
    assert.deepEqual([r.ok, !r.ok && r.reason], [false, "auth-failed"]);
    assert.deepEqual(w.rows, []);
  });

  test("no host: unavailable, nothing shown, no row", async () => {
    const w = run("alpha", ["UNCONFIGURED"], null);
    const r = await w.result;
    assert.deepEqual([r.ok, !r.ok && r.reason, r.authShown], [false, "host-unavailable", false]);
    assert.deepEqual(w.shown, []);
    assert.deepEqual(w.rows, []);
    assert.deepEqual(w.calls, ["read:alpha"]);
  });

  test("a view for another agent is not shown and saves nothing", async () => {
    const h = fakeHost();
    const shown: string[] = [];
    const show = createKurocoWizardAuthApp({
      host: h.host,
      agentName: "alpha",
      nextRequestId: () => "open-1",
      onShown: (s) => void shown.push(s.agentName),
    });
    assert.equal(await show(view("beta", "UNCONFIGURED")), "unavailable");
    assert.deepEqual(shown, []);
    assert.deepEqual(h.calls, []);
  });
});
