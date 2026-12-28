// Kuroco の agent ごとの認証の照会（#143。暫定の契約）。Kuroco の口は fixture（fake-kuroco-auth.ts）。
// 確かめる事: form / oauth / deviceCode、未対応・認証不要・未設定・期限切れ・無効の区別、形の合わない宣言、status() の失敗と時間切れ、秘密を通さない事。
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { authMethodsOf, authRefusal, readAgentAuth, type AgentAuthState } from "../src/kuroco-auth.ts";
import { AGENT } from "./fake-kuroco.ts";
import { ALL, DEVICE, FORM, OAUTH, SECRET, agentsPort, authAgent } from "./fake-kuroco-auth.ts";

describe("readAgentAuth: 状態の区別", () => {
  it("登録名が無ければ UNKNOWN_AGENT", async () => {
    const v = await readAgentAuth(agentsPort({}), "nope");
    assert.deepEqual(v, { agentName: "nope", state: "UNKNOWN_AGENT", methods: [], confirmable: false, needsAuth: false });
  });

  it("Object の継承の名前（constructor など）は登録名として扱わない", async () => {
    assert.equal((await readAgentAuth(agentsPort({}), "constructor")).state, "UNKNOWN_AGENT");
  });

  it("auth が無い agent（公式 SDK 0.1.0-rc.2 の形）は UNSUPPORTED。確定できず、認証の画面も出さない", async () => {
    const v = await readAgentAuth(agentsPort({ demo: AGENT }), "demo");
    assert.equal(v.state, "UNSUPPORTED");
    assert.equal(v.confirmable, false);
    assert.equal(v.needsAuth, false);
  });

  it("schema が null は NOT_REQUIRED。status() を呼ばずに確定できる", async () => {
    const a = authAgent(null, "unconfigured");
    const v = await readAgentAuth(agentsPort({ demo: a.info }), "demo");
    assert.equal(v.state, "NOT_REQUIRED");
    assert.equal(v.confirmable, true);
    assert.equal(a.calls.status, 0);
  });

  const cases: [string, AgentAuthState, boolean, boolean][] = [
    ["authenticated", "AUTHENTICATED", true, false],
    ["unconfigured", "UNCONFIGURED", false, true],
    ["expired", "EXPIRED", false, true],
    ["invalid", "INVALID", false, true],
  ];
  for (const [plan, state, confirmable, needsAuth] of cases) {
    it(`status() が ${plan} なら ${state}`, async () => {
      const a = authAgent(OAUTH, plan as "authenticated");
      const v = await readAgentAuth(agentsPort({ demo: a.info }), "demo");
      assert.deepEqual({ state: v.state, confirmable: v.confirmable, needsAuth: v.needsAuth }, { state, confirmable, needsAuth });
      assert.equal(a.calls.status, 1);
    });
  }

  it("認証の後に読み直すと、新しい状態になる（結果を覚えない）", async () => {
    const a = authAgent(DEVICE, "unconfigured");
    const port = agentsPort({ demo: a.info });
    assert.equal((await readAgentAuth(port, "demo")).state, "UNCONFIGURED");
    a.set("authenticated");
    assert.equal((await readAgentAuth(port, "demo")).state, "AUTHENTICATED");
    assert.equal(a.calls.status, 2);
  });
});

describe("readAgentAuth: 方式の宣言", () => {
  it("form / oauth / deviceCode を宣言の順に、種類・id・表示名だけで出す（form の項目は出さない）", async () => {
    const v = await readAgentAuth(agentsPort({ demo: authAgent(ALL, "unconfigured").info }), "demo");
    assert.deepEqual(v.methods, [
      { kind: "oauth", id: "browser", label: "ブラウザでログイン" },
      { kind: "deviceCode", id: "device", label: "デバイスコード" },
      { kind: "form", id: "api-key", label: "API キー" },
    ]);
  });

  const bad: [string, unknown][] = [
    ["methods が空", { methods: [] }],
    ["methods が配列でない", { methods: "oauth" }],
    ["知らない種類", { methods: [{ kind: "password", id: "p", label: "P" }] }],
    ["id が無い", { methods: [{ kind: "oauth", label: "L" }] }],
    ["label が空", { methods: [{ kind: "oauth", id: "a", label: "" }] }],
    ["id の重複", { methods: [{ kind: "oauth", id: "a", label: "A" }, { kind: "deviceCode", id: "a", label: "B" }] }],
    ["form に fields が無い", { methods: [{ kind: "form", id: "f", label: "F" }] }],
    ["form の項目の型が違う", { methods: [{ kind: "form", id: "f", label: "F", fields: [{ key: "k", label: "K", type: "password" }] }] }],
    ["form の項目の key の重複", { methods: [{ kind: "form", id: "f", label: "F", fields: [{ key: "k", label: "K", type: "string" }, { key: "k", label: "K2", type: "string" }] }] }],
    ["schema が配列", [FORM]],
  ];
  for (const [name, schema] of bad) {
    it(`形が合わない宣言（${name}）は BAD_CONTRACT。status() は呼ばない`, async () => {
      assert.equal(authMethodsOf(schema), null);
      const a = authAgent(schema, "authenticated");
      const v = await readAgentAuth(agentsPort({ demo: a.info }), "demo");
      assert.equal(v.state, "BAD_CONTRACT");
      assert.equal(v.confirmable, false);
      assert.equal(a.calls.status, 0);
    });
  }

  it("auth が object でない・status が関数でない・schema の key が無い物は BAD_CONTRACT", async () => {
    for (const auth of ["yes", { schema: null }, { status: async () => ({ state: "authenticated" }) }]) {
      const v = await readAgentAuth(agentsPort({ demo: { ...AGENT, auth } }), "demo");
      assert.equal(v.state, "BAD_CONTRACT");
    }
  });

  it("status() の答えが契約に無い状態なら BAD_CONTRACT（認証済みに読み替えない）", async () => {
    for (const ans of [{ state: "ok" }, { state: true }, null, "authenticated", {}]) {
      const v = await readAgentAuth(agentsPort({ demo: authAgent(OAUTH, () => ans).info }), "demo");
      assert.equal(v.state, "BAD_CONTRACT");
      assert.equal(v.confirmable, false);
    }
  });
});

describe("readAgentAuth: 失敗と秘密", () => {
  it("status() が投げたら STATUS_FAILED。error の本文は結果にも log にも出さず、code だけを記録する", async () => {
    const logs: string[] = [];
    const a = authAgent(FORM, () => { throw Object.assign(new Error(`token=${SECRET}`), { code: "auth_store_locked" }); });
    const v = await readAgentAuth(agentsPort({ demo: a.info }), "demo", { log: (m) => logs.push(m) });
    assert.equal(v.state, "STATUS_FAILED");
    assert.equal(v.confirmable, false);
    assert.equal(v.needsAuth, false);
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, /auth_store_locked/);
    assert.ok(!JSON.stringify([v, logs]).includes(SECRET));
  });

  it("code が文字列でない・形が合わない時は「code なし」と記録する（値をそのまま出さない）", async () => {
    const logs: string[] = [];
    for (const code of [undefined, 42, `x ${SECRET}`]) {
      const a = authAgent(OAUTH, () => { throw Object.assign(new Error("boom"), { code }); });
      await readAgentAuth(agentsPort({ demo: a.info }), "demo", { log: (m) => logs.push(m) });
    }
    assert.equal(logs.length, 3);
    for (const l of logs) assert.match(l, /code なし/);
    assert.ok(!logs.join("\n").includes(SECRET));
  });

  it("status() が同期に投げても STATUS_FAILED", async () => {
    const info = { ...AGENT, auth: { schema: OAUTH, status() { throw new Error("sync"); } } };
    assert.equal((await readAgentAuth(agentsPort({ demo: info }), "demo")).state, "STATUS_FAILED");
  });

  it("status() が返らなければ、上限の時間で STATUS_FAILED", async () => {
    const a = authAgent(OAUTH, () => new Promise(() => {}));
    const t0 = Date.now();
    const v = await readAgentAuth(agentsPort({ demo: a.info }), "demo", { timeoutMs: 30 });
    assert.equal(v.state, "STATUS_FAILED");
    assert.ok(Date.now() - t0 < 2000);
  });

  it("status() の答えに余分な値（秘密に見立てた語）が在っても、結果に出さない", async () => {
    const a = authAgent(FORM, () => ({ state: "authenticated", token: SECRET, account: SECRET }));
    const v = await readAgentAuth(agentsPort({ demo: a.info }), "demo");
    assert.equal(v.state, "AUTHENTICATED");
    assert.ok(!JSON.stringify(v).includes(SECRET));
  });
});

describe("authRefusal", () => {
  it("確定できる状態は null、それ以外は固定の文（登録名つき）", async () => {
    const port = agentsPort({ none: authAgent(null).info, ok: authAgent(OAUTH, "authenticated").info, todo: authAgent(OAUTH, "unconfigured").info, old: authAgent(OAUTH, "expired").info, ng: authAgent(OAUTH, "invalid").info, legacy: AGENT, broken: authAgent({ methods: [] }).info, down: authAgent(OAUTH, () => { throw new Error(SECRET); }).info });
    const text = async (n: string) => authRefusal(await readAgentAuth(port, n));
    assert.equal(await text("none"), null);
    assert.equal(await text("ok"), null);
    assert.equal(await text("todo"), "todo: 認証が済んでいない");
    assert.equal(await text("old"), "old: 認証の期限が切れている");
    assert.equal(await text("ng"), "ng: 認証が無効");
    assert.equal(await text("legacy"), "legacy: 認証の契約に未対応（auth が無い）");
    assert.equal(await text("broken"), "broken: 認証の宣言が契約に合わない");
    assert.equal(await text("down"), "down: 認証の状態を読めない");
    assert.equal(await text("ghost"), "ghost: Kuroco に登録されていない");
  });
});
