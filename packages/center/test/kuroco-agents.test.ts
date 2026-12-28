// Kuroco の agent を名前をつけて保存する store（#238）。認証の照会は本物（readAgentAuth）で、その先の Kuroco は fixture（fake-kuroco-auth.ts）。
// 「行が出来ない」は kuroco-agents.json を読んで確かめる（断った時は file が無い・変わらない）。
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readAgentAuth, type AgentAuthState } from "../src/kuroco-auth.ts";
import { checkKurocoChoice, createKurocoAgentStore, KUROCO_AGENTS_FILE, KurocoAgentAuthError, KurocoAgentError, MAX_KUROCO_AGENTS, type RegisteredKurocoAgent } from "../src/kuroco-agents.ts";
import { AGENT } from "./fake-kuroco.ts";
import { DEVICE, FORM, NONE, OAUTH, SECRET, agentsPort, authAgent } from "./fake-kuroco-auth.ts";

const ROOT = mkdtempSync(join(process.cwd(), ".tmp-ka-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const dir = (): string => { const d = join(ROOT, `t${n++}`); mkdirSync(d); return d; };

/** fixture の Kuroco の台帳から、store と、file を読む手を作る。登録の一覧は台帳から作る（models は AGENT の m1・m2、既定は m2）。 */
function stage(agents: Record<string, unknown>, over: { otherNames?: string[]; registered?: () => RegisteredKurocoAgent[] } = {}) {
  const d = dir();
  const logs: string[] = [];
  let reads = 0;
  let i = 0;
  const registered = over.registered ?? (() => Object.keys(agents).map((agentName) => ({ agentName, models: AGENT.models, defaultModel: AGENT.defaultModel })));
  const store = createKurocoAgentStore({
    dir: d,
    readAuth: (name) => { reads++; return readAgentAuth(agentsPort(agents), name); },
    registered,
    ...(over.otherNames ? { otherNames: async () => over.otherNames! } : {}),
    now: () => new Date("2026-12-28T12:00:00.000Z"),
    newId: () => `k-${++i}`,
    log: (m) => logs.push(m),
  });
  const file = join(d, KUROCO_AGENTS_FILE);
  const rows = (): unknown[] => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { agents: unknown[] }).agents : []);
  return { store, file, rows, logs, reads: () => reads };
}

describe("create: 認証の関門を通った時だけ行が出来る", () => {
  it("認証済み: 行が出来て、file に書かれる（model の key は指定した時だけ持つ）", async () => {
    const s = stage({ demo: authAgent(OAUTH, "authenticated").info });
    const a = await s.store.create({ name: "My Demo", agentName: "demo" });
    assert.deepEqual(a, { id: "k-1", name: "My Demo", agentName: "demo", createdAt: "2026-12-28T12:00:00.000Z" });
    const b = await s.store.create({ name: "Demo m1", agentName: "demo", modelKey: "m1" });
    assert.deepEqual(b, { id: "k-2", name: "Demo m1", agentName: "demo", modelKey: "m1", createdAt: "2026-12-28T12:00:00.000Z" });
    assert.deepEqual(s.rows(), [a, b]);
    assert.deepEqual(await s.store.list(), [a, b]);
    assert.deepEqual(await s.store.get("k-2"), b);
    assert.deepEqual(JSON.parse(readFileSync(s.file, "utf8")).version, 1);
  });

  it("認証不要（methods が空）: 行が出来る", async () => {
    const s = stage({ free: authAgent(NONE).info });
    await s.store.create({ name: "Free", agentName: "free" });
    assert.equal(s.rows().length, 1);
  });

  const refused: [string, unknown, AgentAuthState, RegExp][] = [
    ["未設定", authAgent(OAUTH, "unconfigured").info, "UNCONFIGURED", /認証が済んでいない/],
    ["期限切れ", authAgent(DEVICE, "expired").info, "EXPIRED", /期限が切れている/],
    ["無効", authAgent(FORM, "invalid").info, "INVALID", /認証が無効/],
    ["auth の無い agent（公式 SDK 0.1.0-rc.2）", AGENT, "UNSUPPORTED", /未対応/],
    ["宣言の無い plugin（schema が null）", authAgent(null, "authenticated").info, "UNSUPPORTED", /未対応/],
    ["宣言が契約に合わない", authAgent({ methods: [{}] }).info, "BAD_CONTRACT", /契約に合わない/],
    ["状態を読めない", authAgent(OAUTH, () => { throw new Error(SECRET); }).info, "STATUS_FAILED", /読めない/],
  ];
  for (const [name, info, state, text] of refused) {
    it(`${name}: ${state} で断り、file を作らない`, async () => {
      const s = stage({ demo: info });
      await assert.rejects(s.store.create({ name: "X", agentName: "demo" }), (e: unknown) => {
        assert.ok(e instanceof KurocoAgentAuthError);
        assert.equal(e.state, state);
        assert.equal(e.code, "KUROCO_AUTH_REQUIRED");
        assert.match(e.message, text);
        assert.ok(!e.message.includes(SECRET));
        return true;
      });
      assert.equal(existsSync(s.file), false);
      assert.deepEqual(await s.store.list(), []);
      assert.ok(!s.logs.join("\n").includes(SECRET));
    });
  }

  it("断った後も、前から在る行は変わらない", async () => {
    const a = authAgent(OAUTH, "authenticated");
    const s = stage({ demo: a.info });
    await s.store.create({ name: "Keep", agentName: "demo" });
    const before = readFileSync(s.file, "utf8");
    a.set("expired");
    await assert.rejects(s.store.create({ name: "Late", agentName: "demo" }), KurocoAgentAuthError);
    assert.equal(readFileSync(s.file, "utf8"), before);
  });

  it("認証の状態は保存のたびに読む（覚えない）。書く直前にも読み直す", async () => {
    const a = authAgent(OAUTH, "unconfigured");
    const s = stage({ demo: a.info });
    await assert.rejects(s.store.create({ name: "A", agentName: "demo" }), KurocoAgentAuthError);
    assert.equal(s.reads(), 1);
    a.set("authenticated");
    await s.store.create({ name: "A", agentName: "demo" });
    assert.equal(s.reads(), 3);
    assert.equal(s.rows().length, 1);
  });

  it("先の確かめの後、書く前に認証が切れたら行が出来ない", async () => {
    let calls = 0;
    const a = authAgent(OAUTH, () => ({ state: ++calls === 1 ? "authenticated" : "expired" }));
    const s = stage({ demo: a.info });
    await assert.rejects(s.store.create({ name: "A", agentName: "demo" }), (e: unknown) => e instanceof KurocoAgentAuthError && e.state === "EXPIRED");
    assert.equal(existsSync(s.file), false);
  });

  it("別の agent の認証済みは、他の agent の保存に使われない", async () => {
    const s = stage({ a: authAgent(OAUTH, "authenticated").info, b: authAgent(OAUTH, "unconfigured").info });
    await assert.rejects(s.store.create({ name: "B", agentName: "b" }), KurocoAgentAuthError);
    await s.store.create({ name: "A", agentName: "a" });
    assert.deepEqual(s.rows().map((r) => (r as { agentName: string }).agentName), ["a"]);
  });
});

describe("create: 登録名・model・名前の検査（認証の照会の前に断る）", () => {
  const ok = { demo: authAgent(OAUTH, "authenticated").info };

  it("登録されていない agent 名・空の agent 名は断り、認証を読まない", async () => {
    const s = stage(ok);
    await assert.rejects(s.store.create({ name: "X", agentName: "ghost" }), /登録されていない agent: ghost/);
    await assert.rejects(s.store.create({ name: "X", agentName: "" }), /agent 名が空/);
    assert.equal(s.reads(), 0);
    assert.equal(existsSync(s.file), false);
  });

  it("その agent に無い model の key・空の key は断る", async () => {
    const s = stage(ok);
    await assert.rejects(s.store.create({ name: "X", agentName: "demo", modelKey: "nope" }), /無い model の key: nope/);
    await assert.rejects(s.store.create({ name: "X", agentName: "demo", modelKey: "" }), /key が空/);
    assert.equal(s.reads(), 0);
  });

  it("名前は名前つきの agent と同じ規則（空・長すぎ・/ を断る）", async () => {
    const s = stage(ok);
    for (const name of ["", "x".repeat(41), "a/b", " lead"]) await assert.rejects(s.store.create({ name, agentName: "demo" }), KurocoAgentError);
    assert.equal(s.reads(), 0);
  });

  it("同じ名前の行・名前つきの agent と同じ名前は断る", async () => {
    const s = stage(ok, { otherNames: ["claude"] });
    await s.store.create({ name: "Demo", agentName: "demo" });
    await assert.rejects(s.store.create({ name: "Demo", agentName: "demo" }), /名前「Demo」は使われている/);
    await assert.rejects(s.store.create({ name: "claude", agentName: "demo" }), /名前「claude」は使われている/);
    assert.equal(s.rows().length, 1);
  });

  it("上限の数を超えて保存できない", async () => {
    const s = stage(ok);
    writeFileSync(s.file, JSON.stringify({ version: 1, agents: Array.from({ length: MAX_KUROCO_AGENTS }, (_, i) => ({ id: `p-${i}`, name: `n${i}`, agentName: "demo", createdAt: "2026-01-01T00:00:00.000Z" })) }));
    await assert.rejects(s.store.create({ name: "one more", agentName: "demo" }), /個までしか保存できない/);
    assert.equal(s.rows().length, MAX_KUROCO_AGENTS);
  });

  it("書く前に登録から外れたら行が出来ない", async () => {
    let calls = 0;
    const s = stage(ok, { registered: () => (++calls === 1 ? [{ agentName: "demo", models: AGENT.models, defaultModel: AGENT.defaultModel }] : []) });
    await assert.rejects(s.store.create({ name: "X", agentName: "demo" }), /登録されていない agent: demo/);
    assert.equal(existsSync(s.file), false);
  });
});

describe("checkKurocoChoice（#207 の resolveKurocoSelection と同じ規則）", () => {
  const reg: RegisteredKurocoAgent[] = [{ agentName: "demo", models: [{ key: "m1" }, { key: "m2" }], defaultModel: "m2" }];
  it("key の指定が無ければ model の key を持たない（起動の時の既定）。既定が一覧に無ければ断る", () => {
    assert.deepEqual(checkKurocoChoice("demo", undefined, reg), { agentName: "demo" });
    assert.deepEqual(checkKurocoChoice("demo", null, reg), { agentName: "demo" });
    assert.deepEqual(checkKurocoChoice("demo", "m1", reg), { agentName: "demo", modelKey: "m1" });
    assert.throws(() => checkKurocoChoice("demo", undefined, [{ agentName: "demo", models: [{ key: "m1" }], defaultModel: "gone" }]), /既定の model（gone）が model の一覧に無い/);
  });
  it("同じ登録名が複数在れば断る", () => {
    assert.throws(() => checkKurocoChoice("demo", undefined, [...reg, ...reg]), /同じ agent 名が複数在る/);
  });
});

describe("list・remove・file", () => {
  it("remove: 在れば消して true、無ければ false", async () => {
    const s = stage({ demo: authAgent(NONE).info });
    const a = await s.store.create({ name: "A", agentName: "demo" });
    await s.store.create({ name: "B", agentName: "demo" });
    assert.equal(await s.store.remove(a.id), true);
    assert.equal(await s.store.remove(a.id), false);
    assert.deepEqual((await s.store.list()).map((r) => r.name), ["B"]);
  });

  it("同時の create で行が消えない", async () => {
    const s = stage({ demo: authAgent(NONE).info });
    await Promise.all(Array.from({ length: 8 }, (_, i) => s.store.create({ name: `n${i}`, agentName: "demo" })));
    assert.equal(s.rows().length, 8);
    assert.equal(new Set((await s.store.list()).map((r) => r.id)).size, 8);
  });

  it("知らない top-level の key は書き戻しで残し、形の合わない行は読まない", async () => {
    const s = stage({ demo: authAgent(NONE).info });
    writeFileSync(s.file, JSON.stringify({ version: 1, future: { x: 1 }, agents: [{ id: "k-9", name: "Old", agentName: "demo", createdAt: "2026-01-01T00:00:00.000Z" }, { id: 1 }, "x"] }));
    assert.deepEqual((await s.store.list()).map((r) => r.id), ["k-9"]);
    await s.store.create({ name: "New", agentName: "demo" });
    const j = JSON.parse(readFileSync(s.file, "utf8")) as { future: unknown; agents: { name: string }[] };
    assert.deepEqual(j.future, { x: 1 });
    assert.deepEqual(j.agents.map((a) => a.name), ["Old", "New"]);
  });

  it("壊れた file は理由つきで断り、上書きしない", async () => {
    const s = stage({ demo: authAgent(NONE).info });
    writeFileSync(s.file, "{ broken");
    await assert.rejects(s.store.list(), /壊れている/);
    await assert.rejects(s.store.create({ name: "A", agentName: "demo" }), /壊れている/);
    assert.equal(readFileSync(s.file, "utf8"), "{ broken");
  });
});
