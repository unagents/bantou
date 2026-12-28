// Kuroco の agent ごとの認証の照会（#143。契約候補の写し）。Kuroco の口は fixture（fake-kuroco-auth.ts）。
// 確かめる事: form / oauth / deviceCode、未対応・認証不要・未設定・期限切れ・無効の区別、形の合わない宣言と状態、status() の失敗と時間切れ、秘密を通さない事、
// 写しの検査が Kuroco の契約候補の fixture（test/fixtures/kuroco-auth/。unagents/kuroco commit c95433a3e1e52b7366859b15a72dbe4fbd66514a の packages/contract/fixtures/auth/ の写し）と同じ合否になる事。
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { authMethodsOf, authRefusal, authStatusOf, readAgentAuth, type AgentAuthState } from "../src/kuroco-auth.ts";
import { AGENT } from "./fake-kuroco.ts";
import { ALL, DEVICE, FORM, NONE, OAUTH, SECRET, agentsPort, authAgent } from "./fake-kuroco-auth.ts";

type Fixture = { valid: unknown[]; invalid: { description: string; expect: string[]; input: unknown }[] };
const fixture = (name: string): Fixture => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "kuroco-auth", name), "utf8")) as Fixture;

describe("契約候補の fixture と同じ合否（写しのずれの検出）", () => {
  const schema = fixture("schema.json");
  const status = fixture("status.json");

  it("fixture が読めていて、件数が在る", () => {
    assert.ok(schema.valid.length >= 2 && schema.invalid.length >= 18);
    assert.ok(status.valid.length >= 8 && status.invalid.length >= 10);
  });
  for (const [i, v] of schema.valid.entries()) it(`schema の valid[${i}] を受ける`, () => assert.notEqual(authMethodsOf(v), null));
  for (const x of schema.invalid) it(`schema の invalid（${x.description}）を断る`, () => assert.equal(authMethodsOf(x.input), null));
  for (const [i, v] of status.valid.entries()) it(`status の valid[${i}] を受け、欄をそのまま写す`, () => assert.deepEqual(authStatusOf(v), v));
  for (const x of status.invalid) it(`status の invalid（${x.description}）を断る`, () => assert.equal(authStatusOf(x.input), null));

  it("schema の valid[0] は 3 方式を宣言の順に、種類・id・表示名だけで出す。valid[1]（methods が空）は空の一覧", () => {
    assert.deepEqual(authMethodsOf(schema.valid[0]), [
      { type: "form", id: "api-key", label: "API key" },
      { type: "oauth", id: "browser", label: "Sign in with browser" },
      { type: "deviceCode", id: "device", label: "Sign in with a device code" },
    ]);
    assert.deepEqual(authMethodsOf(schema.valid[1]), []);
  });
});

describe("readAgentAuth: 状態の区別", () => {
  it("登録名が無ければ UNKNOWN_AGENT", async () => {
    const v = await readAgentAuth(agentsPort({}), "nope");
    assert.deepEqual(v, { agentName: "nope", state: "UNKNOWN_AGENT", methods: [], method: null, expiresAt: null, detail: null, confirmable: false, needsAuth: false });
  });

  it("Object の継承の名前（constructor など）は登録名として扱わない", async () => {
    assert.equal((await readAgentAuth(agentsPort({}), "constructor")).state, "UNKNOWN_AGENT");
  });

  it("auth が無い agent（公式 SDK 0.1.0-rc.2 の形）は UNSUPPORTED。確定できず、認証の画面も出さない", async () => {
    const v = await readAgentAuth(agentsPort({ demo: AGENT }), "demo");
    assert.deepEqual([v.state, v.confirmable, v.needsAuth], ["UNSUPPORTED", false, false]);
  });

  it("schema が null（宣言なし）は UNSUPPORTED。認証不要にしない。status() も呼ばない", async () => {
    const a = authAgent(null, "authenticated");
    const v = await readAgentAuth(agentsPort({ demo: a.info }), "demo");
    assert.deepEqual([v.state, v.confirmable, v.needsAuth], ["UNSUPPORTED", false, false]);
    assert.equal(a.calls.status, 0);
  });

  it("methods が空は NOT_REQUIRED。status() を呼ばずに確定できる", async () => {
    const a = authAgent(NONE, "unconfigured");
    const v = await readAgentAuth(agentsPort({ demo: a.info }), "demo");
    assert.deepEqual([v.state, v.confirmable, v.needsAuth, v.methods.length], ["NOT_REQUIRED", true, false, 0]);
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

  it("方式を宣言した agent の status() が unsupported・not_required を返したら、宣言と食い違うので BAD_CONTRACT（確定させない）", async () => {
    for (const plan of ["unsupported", "not_required"] as const) {
      const v = await readAgentAuth(agentsPort({ demo: authAgent(OAUTH, plan).info }), "demo");
      assert.deepEqual([v.state, v.confirmable], ["BAD_CONTRACT", false]);
    }
  });

  it("status() の方式の id・期限・非機密の説明を出す", async () => {
    const a = authAgent(ALL, () => ({ state: "expired", method: "browser", expiresAt: "2026-01-01T00:00:00.000Z", detail: "sign in again" }));
    const v = await readAgentAuth(agentsPort({ demo: a.info }), "demo");
    assert.deepEqual([v.state, v.method, v.expiresAt, v.detail], ["EXPIRED", "browser", "2026-01-01T00:00:00.000Z", "sign in again"]);
  });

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
      { type: "oauth", id: "browser", label: "ブラウザでログイン" },
      { type: "deviceCode", id: "device", label: "デバイスコード" },
      { type: "form", id: "api-key", label: "API キー" },
    ]);
  });

  it("形が合わない宣言は BAD_CONTRACT。status() は呼ばない", async () => {
    for (const schema of [{ methods: "oauth" }, { methods: [{ type: "password", id: "p", label: "P" }] }, { methods: [{ type: "oauth", id: "a", label: "A", authorizationUrl: `https://auth.example.invalid/${SECRET}` }] }, [FORM]]) {
      const a = authAgent(schema, "authenticated");
      const v = await readAgentAuth(agentsPort({ demo: a.info }), "demo");
      assert.deepEqual([v.state, v.confirmable], ["BAD_CONTRACT", false]);
      assert.equal(a.calls.status, 0);
      assert.ok(!JSON.stringify(v).includes(SECRET));
    }
  });

  it("auth が object でない・status が関数でない・schema の key が無い物は BAD_CONTRACT", async () => {
    for (const auth of ["yes", { schema: OAUTH }, { status: async () => ({ state: "authenticated" }) }]) {
      const v = await readAgentAuth(agentsPort({ demo: { ...AGENT, auth } }), "demo");
      assert.equal(v.state, "BAD_CONTRACT");
    }
  });

  it("status() の答えが契約に合わなければ BAD_CONTRACT（認証済みに読み替えない）", async () => {
    for (const ans of [{ state: "ok" }, { state: true }, null, "authenticated", {}, { state: "authenticated", token: SECRET }]) {
      const v = await readAgentAuth(agentsPort({ demo: authAgent(OAUTH, () => ans).info }), "demo");
      assert.deepEqual([v.state, v.confirmable], ["BAD_CONTRACT", false]);
      assert.ok(!JSON.stringify(v).includes(SECRET));
    }
  });
});

describe("readAgentAuth: 失敗と秘密", () => {
  it("status() が投げたら STATUS_FAILED。error の本文は結果にも log にも出さず、code だけを記録する", async () => {
    const logs: string[] = [];
    const a = authAgent(FORM, () => { throw Object.assign(new Error(`token=${SECRET}`), { code: "auth_store_unavailable" }); });
    const v = await readAgentAuth(agentsPort({ demo: a.info }), "demo", { log: (m) => logs.push(m) });
    assert.deepEqual([v.state, v.confirmable, v.needsAuth], ["STATUS_FAILED", false, false]);
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, /auth_store_unavailable/);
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
});

describe("authRefusal", () => {
  it("確定できる状態は null、それ以外は固定の文（登録名つき）", async () => {
    const port = agentsPort({ none: authAgent(NONE).info, ok: authAgent(OAUTH, "authenticated").info, todo: authAgent(OAUTH, "unconfigured").info, old: authAgent(OAUTH, "expired").info, ng: authAgent(OAUTH, "invalid").info, legacy: AGENT, undeclared: authAgent(null).info, broken: authAgent({ methods: [{}] }).info, down: authAgent(OAUTH, () => { throw new Error(SECRET); }).info });
    const text = async (n: string) => authRefusal(await readAgentAuth(port, n));
    assert.equal(await text("none"), null);
    assert.equal(await text("ok"), null);
    assert.equal(await text("todo"), "todo: 認証が済んでいない");
    assert.equal(await text("old"), "old: 認証の期限が切れている");
    assert.equal(await text("ng"), "ng: 認証が無効");
    assert.equal(await text("legacy"), "legacy: 認証の契約に未対応");
    assert.equal(await text("undeclared"), "undeclared: 認証の契約に未対応");
    assert.equal(await text("broken"), "broken: 認証の宣言・状態が契約に合わない");
    assert.equal(await text("down"), "down: 認証の状態を読めない");
    assert.equal(await text("ghost"), "ghost: Kuroco に登録されていない");
  });
});
