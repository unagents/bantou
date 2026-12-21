import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { blockedText, choiceNames, kindOf, loadErrorText, noServersText, plainText, remoteSendReason, removeErrorText, rowLine, saveErrorText, serverLine, stalledText } from "../api/remote-agent-text";
import type { RemoteAgentSelection, RemoteAgentServer } from "../api/remote-agents";

const centerSource = (f: string) => readFileSync(new URL(`../../center/src/${f}`, import.meta.url), "utf8");
/** The string members of a union type in the Center's source. */
const union = (src: string, name: string): string[] => [...new RegExp(`export type ${name} =([^;]*);`).exec(src)![1]!.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]!);
const agents = centerSource("remote-agents.ts");
const STATES = [...new Set([...union(agents, "JudgedState"), ...union(agents, "RemoteAgentState")])];
const KINDS = [...new Set([...union(agents, "JudgedState"), ...union(agents, "RemoteAgentRefusalKind")])].filter((k) => k !== "usable");

/** What a user must not read: the Center's internal words, marks, transport English, settings keys. */
const INTERNAL = /\[[a-z-]+\]|server-info|能力|settings\.|servers=|plugin|unknown|unreachable|unsupported|unreadable|Failed|fetch|broker|launch|Server|Center/;
const sel = (state: string, o: Partial<RemoteAgentSelection> = {}) => ({ server: "srv1", pluginId: "claude", modelId: "sonnet", message: `[${state}] server「srv1」の server-info の答えが無い`, ...o, state }) as RemoteAgentSelection;

describe("the rows", () => {
  test("every state of the Center has the screen's own short sentence, without the Center's words", () => {
    assert.ok(STATES.length >= 8);
    for (const st of STATES) for (const ctx of [{}, { stalled: true }, { brokerDown: true }, { nameless: true }]) {
      const l = rowLine(sel(st), ctx);
      assert.doesNotMatch(l.text, INTERNAL, st);
      assert.ok(l.text.length <= 48, `${st}: ${l.text}`);
      assert.equal(l.tone, st === "usable" || st === "checking" ? "muted" : "warning");
    }
  });
  test("a state this screen does not know shows the Center's sentence without its mark; without one, what to do", () => {
    assert.equal(rowLine(sel("future", { message: "[future] 新しい状態になった" })).text, "新しい状態になった");
    assert.match(rowLine(sel("future", { message: null })).text, /アプリを新しくしてください/);
  });
  test("what is not known is not asserted: checking that gave up, the servers cannot be asked", () => {
    assert.equal(rowLine(sel("checking"), { stalled: true }).text, "まだ分かりません");
    assert.equal(rowLine(sel("unreachable"), { brokerDown: true }).text, "今は使えるか分かりません");
  });
  test("a record without a readable server can only be removed; the others wait for that", () => {
    const l = rowLine(sel("unreadable", { server: "" }));
    assert.match(l.text, /消すまで/);
    assert.doesNotMatch(l.text, /選び直/);
    assert.match(rowLine(sel("unreadable"), { nameless: true }).text, /上の読めない設定を消すまで/);
  });
  test("the work is not given: said once, only when a row is blocked and nothing else says it", () => {
    const r = (server: string, state: string) => ({ server, state }) as RemoteAgentSelection;
    assert.equal(blockedText([r("a", "usable"), r("b", "checking")]), null);
    assert.match(blockedText([r("a", "usable"), r("b", "unknown-model")])!, /仕事を渡しません/);
    assert.equal(blockedText([r("", "unreadable"), r("b", "unreadable")]), null);
    assert.equal(blockedText([r("b", "unreachable")], true), null);
    assert.ok(blockedText([r("b", "unreachable"), r("c", "unknown-model")], true));
  });
  test("names, not ids: the server's own list, another server's list, else the id", () => {
    const list = [
      { name: "srv1", agents: null },
      { name: "srv2", agents: [{ pluginId: "claude", defaultModelId: null, models: [{ modelId: "sonnet", label: "Sonnet" }] }] },
    ] as unknown as RemoteAgentServer[];
    assert.deepEqual(choiceNames(sel("usable"), list), { agent: "Claude", model: "Sonnet" });
    assert.deepEqual(choiceNames(sel("usable", { pluginId: "codex", modelId: "gone-1" }), list), { agent: "Codex", model: "gone-1" });
    assert.deepEqual(choiceNames(sel("unreachable"), [list[0]!], [{ id: "claude", models: [{ id: "sonnet", label: "Sonnet" }] }]), { agent: "Claude", model: "Sonnet" });
  });
});

describe("under the server choice", () => {
  const s = (state: string, o: object = {}) => ({ state, agents: null, message: "[x] server「srv1」の server-info の答えが無い", ...o }) as never;
  test("each state, without the Center's words; nothing when the agents can be picked", () => {
    assert.equal(serverLine(s("known", { agents: [{ pluginId: "claude", defaultModelId: null, models: [] }] })), null);
    for (const st of ["known", "checking", "unsupported", "unknown"]) assert.doesNotMatch(serverLine(s(st))!.text, INTERNAL, st);
    assert.equal(serverLine(s("later", { message: "[later] 入れ替え中" }))!.text, "入れ替え中");
  });
  test("checking is said once: not when the row or the gave-up line says it", () => {
    assert.match(serverLine(s("checking"))!.text, /^確かめています/);
    assert.doesNotMatch(serverLine(s("checking"), { rowSays: true })!.text, /確かめています/);
    assert.doesNotMatch(serverLine(s("checking"), { stalled: true })!.text, /確かめています/);
  });
  test("no server: which reason it is", () => {
    assert.match(noServersText(0, null), /つながっている server がありません/);
    assert.match(noServersText(2, []), /1 つも選ばれていません/);
    assert.match(noServersText(2, ["x"]), /今つながっていません/);
  });
  test("who did not answer, each once", () => assert.equal(stalledText(["srv1", "srv1", "srv2"]), "srv1、srv2 から答えが来ません"));
});

describe("errors", () => {
  test("a refused save: not saved + what to do, by the kind; an unknown reason is the Center's sentence", () => {
    for (const k of ["unreachable", "unsupported-server", "unknown-plugin", "unknown-model", "out-of-scope"]) {
      const t = saveErrorText(new Error(`[${k}] server「srv1」の能力の通知が無い`));
      assert.match(t, /^保存していません。/);
      assert.doesNotMatch(t, INTERNAL, k);
    }
    assert.equal(saveErrorText(new Error("記録を書けない")), "保存していません。記録を書けない");
  });
  test("a cut connection: whether it was saved / removed is not known, and no English", () => {
    for (const f of [saveErrorText, removeErrorText]) {
      const t = f(new Error("つながらない: Failed to fetch"));
      assert.match(t, /分かりません。もう一度/);
      assert.doesNotMatch(t, /していません|Failed/);
    }
    assert.doesNotMatch(loadErrorText(new Error("つながらない: Failed to fetch")), /Failed/);
    // something in between answered (the web backend's 502): the same; the center's own error (with its code) is a refusal
    assert.match(saveErrorText(Object.assign(new Error("center につながらない"), { status: 502 })), /分かりません。もう一度/);
    assert.equal(saveErrorText(Object.assign(new Error("記録を書けない"), { status: 500, code: "OPERATION_FAILED" })), "保存していません。記録を書けない");
    assert.equal(loadErrorText(new Error("center に届かない")), "読めませんでした。center に届かない");
  });
});

describe("the conversation: the folded reason of a refused remote_send", () => {
  const call = { name: "mcp__bantou__remote_send", input: { server: "srv3", prompt: "x" } };
  const err = { isError: true };
  test("every kind of the Center: what to do first, no mark, no internal word, short enough for 3 lines at 320", () => {
    assert.ok(KINDS.length >= 8);
    for (const k of KINDS) {
      const t = remoteSendReason(call, err, `[${k}] server「srv3」の server-info の答えが無い（settings.servers）`)!;
      assert.doesNotMatch(t, INTERNAL, k);
      assert.ok(t.length <= 62, `${k}: ${t.length} ${t}`);
      assert.match(t.slice(0, 50), /ください/, k);
      assert.ok(t.endsWith("（srv3）"));
    }
  });
  test("the two refusals without a mark are known by the Center's sentence (held to its source)", () => {
    const src = centerSource("remotes.ts");
    assert.ok(src.includes("`この session の servers に無い: "));
    assert.ok(src.includes("」が、center が今つないでいる broker（agent-messenger）の表に居ない"));
    assert.ok(src.includes("届いている事も在る"));
    assert.match(remoteSendReason(call, err, "この session の servers に無い: srv3（session=a, servers=[x]）")!, /「使う server」に入れてください/);
    assert.match(remoteSendReason(call, err, "server「srv3」が、center が今つないでいる broker（agent-messenger）の表に居ない（…）")!, /動いているか確かめて/);
  });
  test("it may have arrived: says so", () => assert.match(remoteSendReason(call, err, "[unreachable] server「srv3」へ起動を送れたか確かめられない: …（途中で切れた時は、届いている事も在る）")!, /届いたか分かりません/));
  test("an unknown reason is the sentence as it is (3 lines); not an error / another tool: nothing", () => {
    assert.equal(remoteSendReason(call, err, "server が受けた後で断った: a\nb\nc\nd"), "server が受けた後で断った: a\nb\nc");
    assert.equal(remoteSendReason(call, err, "[new-kind] 新しい理由"), "新しい理由");
    assert.equal(remoteSendReason(call, {}, "[unreachable] x"), null);
    assert.equal(remoteSendReason({ name: "Bash" }, err, "[unreachable] x"), null);
  });
  test("marks", () => {
    assert.equal(kindOf("Error: [unknown-model] x"), "unknown-model");
    assert.equal(kindOf("x [unknown-model]"), null);
    assert.equal(plainText("[a-b] [c] 文"), "文");
  });
});

import { launchReadinessLine } from "../api/remote-agent-text";
test("launchReadinessLine: 準備済み・準備中・失敗（理由）・同期前・未対応・何も言わない", () => {
  const sync = [{ server: "s1", applied: { revision: 1 }, plugins: [
    { pluginId: "a", pluginVersion: "1", state: "ready" as const, reason: null },
    { pluginId: "b", pluginVersion: "1", state: "preparing" as const, reason: null },
    { pluginId: "c", pluginVersion: null, state: "failed" as const, reason: "取得できない" },
  ] }];
  const t = (pluginId: string | null, o: Partial<Parameters<typeof launchReadinessLine>[0]> = {}) => launchReadinessLine({ sync, server: "s1", pluginId, launchV2: true, ...o });
  assert.match(t("a")!.text, /準備済み/);
  assert.match(t("b")!.text, /準備中.*初回の取得.*server が準備してから始める/);
  assert.match(t("c")!.text, /失敗.*取得できない/);
  assert.equal(t("c")!.tone, "warning");
  assert.match(t("zz")!.text, /同期されていません/);
  assert.match(t("a", { server: "s2" })!.text, /同期されていません/);
  assert.match(t("a", { launchV2: false })!.text, /新しい起動に未対応/);
  assert.equal(t("a", { sync: null }), null);
  assert.equal(t(null), null);
});
