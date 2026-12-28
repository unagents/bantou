// 認証の接合の通し（#143）。画面の実物の関門と文書（packages/ui/api/kuroco-auth-gate.ts）を、center の実物の schema・照会へつなぐ。
// - 画面 → center: 画面が送る文書（KUROCO_AGENT_AUTH_QUERY）を、本物の schema（buildSchema）へ graphql の execute で流す（HTTP は起こさない）。
// - center → Kuroco: 照会（readAgentAuth）の先は fixture の Kuroco（fake-kuroco-auth.ts）。
// - 認証の App: 呼び出し側の fixture（Host の代わり）。完了なら fixture の Kuroco の状態を替える（認証は plugin 側で起きる事の見立て）。
// - 行の作成: 配列へ足すだけの fixture。「行が残らない」を配列の長さで確かめる。
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { graphql } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";
import type { GraphqlContext, GraphqlServices } from "../src/graphql/context.js";
import { readAgentAuth } from "../src/kuroco-auth.ts";
import { confirmAfterKurocoAuth, KUROCO_AGENT_AUTH_QUERY, kurocoAuthAppUnavailable, kurocoAuthViewOf, type KurocoAuthAppOutcome, type KurocoAuthView, type KurocoAuthWire } from "../../ui/api/kuroco-auth-gate.ts";
import { AGENT } from "./fake-kuroco.ts";
import { ALL, DEVICE, FORM, NONE, OAUTH, SECRET, agentsPort, authAgent } from "./fake-kuroco-auth.ts";

const schema = buildSchema();

/** 通しの場。agents は fixture の Kuroco の台帳。rows は作られた行。reads は center へ届いた照会の数。 */
function stage(agents: Record<string, unknown>) {
  const rows: string[] = [];
  const shown: KurocoAuthView[] = [];
  let reads = 0;
  const services: Partial<GraphqlServices> = { kurocoAuth: (n) => { reads++; return readAgentAuth(agentsPort(agents), n); } };
  /** 画面の照会（ui の fetchKurocoAgentAuth と同じ文書・同じ写し。transport だけを execute に替えた物）。 */
  const read = async (agentName: string): Promise<KurocoAuthView> => {
    const r = await graphql({ schema, source: KUROCO_AGENT_AUTH_QUERY, variableValues: { agentName }, contextValue: { services: services as GraphqlServices, launcher: false } satisfies GraphqlContext });
    assert.equal(r.errors, undefined);
    return kurocoAuthViewOf((r.data as { kurocoAgentAuth: KurocoAuthWire }).kurocoAgentAuth);
  };
  /** 追加の確定（関門つき）。host は認証の App の代わり。無ければ「出せない」の既定。 */
  const add = (agentName: string, host?: (v: KurocoAuthView) => Promise<KurocoAuthAppOutcome>) =>
    confirmAfterKurocoAuth({
      read: () => read(agentName),
      showAuthApp: host ? async (v) => { shown.push(v); return host(v); } : kurocoAuthAppUnavailable,
      confirm: async () => { rows.push(agentName); return agentName; },
    });
  return { rows, shown, add, reads: () => reads };
}

describe("認証の接合の通し: 行が出来る", () => {
  it("認証不要（methods が空）: 認証の App を出さずに行が出来る", async () => {
    const s = stage({ free: authAgent(NONE).info });
    assert.deepEqual(await s.add("free", async () => "completed"), { ok: true, value: "free", authShown: false });
    assert.deepEqual(s.rows, ["free"]);
    assert.equal(s.shown.length, 0);
    assert.equal(s.reads(), 1);
  });

  it("認証済み: 認証の App を出さずに行が出来る", async () => {
    const s = stage({ ok: authAgent(OAUTH, "authenticated").info });
    assert.deepEqual(await s.add("ok", async () => "completed"), { ok: true, value: "ok", authShown: false });
    assert.deepEqual(s.rows, ["ok"]);
  });

  for (const [name, schemaOf, before] of [["oauth・未設定", OAUTH, "unconfigured"], ["deviceCode・期限切れ", DEVICE, "expired"], ["form・無効", FORM, "invalid"]] as const) {
    it(`${name}: 認証の App が完了し、読み直して認証済みになってから行が出来る`, async () => {
      const a = authAgent(schemaOf, before);
      const s = stage({ demo: a.info });
      const r = await s.add("demo", async () => { assert.deepEqual(s.rows, [], "認証の前に行を作らない"); a.set("authenticated"); return "completed"; });
      assert.deepEqual(r, { ok: true, value: "demo", authShown: true });
      assert.deepEqual(s.rows, ["demo"]);
      assert.equal(s.shown.length, 1);
      assert.equal(s.reads(), 2);
      assert.equal(a.calls.status, 2);
    });
  }

  it("認証の App へ渡るのは方式の種類・id・表示名と状態だけ（form の項目は渡らない）", async () => {
    const a = authAgent(ALL, "unconfigured");
    const s = stage({ demo: a.info });
    await s.add("demo", async () => { a.set("authenticated"); return "completed"; });
    assert.deepEqual(s.shown[0], {
      agentName: "demo", state: "UNCONFIGURED", method: null, expiresAt: null, detail: null, confirmable: false, needsAuth: true,
      methods: [{ type: "oauth", id: "browser", label: "ブラウザでログイン" }, { type: "deviceCode", id: "device", label: "デバイスコード" }, { type: "form", id: "api-key", label: "API キー" }],
    });
  });
});

describe("認証の接合の通し: 行が残らない", () => {
  it("取消: 行が無く、読み直しもしない", async () => {
    const a = authAgent(OAUTH, "unconfigured");
    const s = stage({ demo: a.info });
    assert.deepEqual(await s.add("demo", async () => "cancelled"), { ok: false, reason: "cancelled", state: "UNCONFIGURED", authShown: true });
    assert.deepEqual(s.rows, []);
    assert.equal(s.reads(), 1);
  });

  it("認証の App を出した後の失敗: auth-failed で行が無い（Host で出せない、とは扱わない。読み直しもしない）", async () => {
    const s = stage({ demo: authAgent(OAUTH, "unconfigured").info });
    assert.deepEqual(await s.add("demo", async () => "failed"), { ok: false, reason: "auth-failed", state: "UNCONFIGURED", authShown: true });
    assert.deepEqual(s.rows, []);
    assert.equal(s.reads(), 1);
  });

  it("完了と言われても、読み直して未認証のままなら行が無い（App の言い分だけで確定しない）", async () => {
    const s = stage({ demo: authAgent(OAUTH, "unconfigured").info });
    assert.deepEqual(await s.add("demo", async () => "completed"), { ok: false, reason: "not-authenticated", state: "UNCONFIGURED", authShown: true });
    assert.deepEqual(s.rows, []);
  });

  it("Host が認証の App を出せない（既定の口）: host-unavailable で行が無い", async () => {
    const s = stage({ demo: authAgent(OAUTH, "expired").info });
    assert.deepEqual(await s.add("demo"), { ok: false, reason: "host-unavailable", state: "EXPIRED", authShown: false });
    assert.deepEqual(s.rows, []);
  });

  it("Host が出せなくても、認証不要・認証済みの agent は行が出来る", async () => {
    const s = stage({ free: authAgent(NONE).info, ok: authAgent(DEVICE, "authenticated").info });
    assert.equal((await s.add("free")).ok, true);
    assert.equal((await s.add("ok")).ok, true);
    assert.deepEqual(s.rows, ["free", "ok"]);
  });

  it("宣言の無い plugin（schema が null）は unsupported で行が無い。認証不要として通さない", async () => {
    const a = authAgent(null, "authenticated");
    const s = stage({ undeclared: a.info });
    assert.deepEqual(await s.add("undeclared", async () => "completed"), { ok: false, reason: "unsupported", state: "UNSUPPORTED", authShown: false });
    assert.deepEqual(s.rows, []);
    assert.equal(a.calls.status, 0);
  });

  it("auth の無い agent（公式 SDK 0.1.0-rc.2 の形）は unsupported で行が無い。認証不要として通さず、認証の App も出さない", async () => {
    const s = stage({ legacy: AGENT });
    assert.deepEqual(await s.add("legacy", async () => "completed"), { ok: false, reason: "unsupported", state: "UNSUPPORTED", authShown: false });
    assert.deepEqual(s.rows, []);
    assert.equal(s.shown.length, 0);
  });

  it("登録名が無い・宣言が契約に合わない・状態を読めない: どれも行が無く、認証の App も出さない", async () => {
    const s = stage({ broken: authAgent({ methods: [{}] }).info, down: authAgent(OAUTH, () => { throw new Error(SECRET); }).info });
    assert.deepEqual(await s.add("ghost", async () => "completed"), { ok: false, reason: "unknown-agent", state: "UNKNOWN_AGENT", authShown: false });
    assert.deepEqual(await s.add("broken", async () => "completed"), { ok: false, reason: "bad-contract", state: "BAD_CONTRACT", authShown: false });
    const r = await s.add("down", async () => "completed");
    assert.deepEqual(r, { ok: false, reason: "status-failed", state: "STATUS_FAILED", authShown: false });
    assert.ok(!JSON.stringify(r).includes(SECRET));
    assert.deepEqual(s.rows, []);
    assert.equal(s.shown.length, 0);
  });

  it("認証の後に状態を読めなくなったら行が無い", async () => {
    const a = authAgent(OAUTH, "unconfigured");
    const s = stage({ demo: a.info });
    const r = await s.add("demo", async () => { a.set(() => { throw new Error("store"); }); return "completed"; });
    assert.deepEqual(r, { ok: false, reason: "status-failed", state: "STATUS_FAILED", authShown: true });
    assert.deepEqual(s.rows, []);
  });

  it("別の agent の認証済みは、他の agent の確定に使われない", async () => {
    const s = stage({ a: authAgent(OAUTH, "authenticated").info, b: authAgent(OAUTH, "unconfigured").info });
    assert.equal((await s.add("b", async () => "completed")).ok, false);
    assert.equal((await s.add("a", async () => "completed")).ok, true);
    assert.deepEqual(s.rows, ["a"]);
  });
});
