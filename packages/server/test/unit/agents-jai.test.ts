// #130: Server の registry に JAI を載せる（既存の createJaiPlugin を node の独立 entry で起こす）。
// SDK は偽の置き場（JAI_SDK_HOME）、実行子は agent-bridge の偽の子（fake-jai-session.mjs）。本物の SDK・鍵は使わない。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RunRequest } from "@agent-hand/bantou-agent-bridge/runtime";
import type { RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime/events";
import { defaultJaiSdkDeps, JAI_SDK_PINNED_VERSION, JAI_SDK_STAMP, jaiAddonName, nodeJaiSessionLaunch } from "@agent-hand/bantou-agent-bridge/plugins/jai";
import { createJaiPlugin, jaiCatalogNow } from "@agent-hand/bantou-agent-bridge/plugins/jai/plugin";
import { createAgentHost, JAI_SESSION_ENTRY_ENV, serverJaiPlugin } from "../../server/worker/agents";
import { DEFAULT_SESSION, DEFAULT_UPDATE } from "../../shared/utils/defaults";
import type { Config } from "../../shared/types/config";

const fixture = fileURLToPath(new URL("../../../agent-bridge/test/plugins/jai/fixtures/fake-jai-session.mjs", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "bantou-server-jai-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const catalog = { schemaVersion: 1, recommendedModelId: "m", models: [{ id: "m", label: "M", value: "mv" }, { id: "m2", label: "M2", value: "mv2" }] };
/** 偽の SDK の置き場を作る（完了の印・版・entry・addon・一覧）。 */
const place = (name: string, o: { models?: boolean; version?: string } = {}): string => {
  const root = join(tmp, name);
  const dir = join(root, JAI_SDK_PINNED_VERSION);
  mkdirSync(join(dir, "dist"), { recursive: true });
  mkdirSync(join(dir, "native"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: o.version ?? JAI_SDK_PINNED_VERSION }));
  writeFileSync(join(dir, "dist", "index.js"), "");
  writeFileSync(join(dir, "native", jaiAddonName()), "");
  if (o.models !== false) writeFileSync(join(dir, "models.json"), JSON.stringify(catalog));
  writeFileSync(join(dir, JAI_SDK_STAMP), "a".repeat(64) + "\n");
  return root;
};
const emptyRoot = (name: string): string => { const d = join(tmp, name); mkdirSync(d, { recursive: true }); return d; };
/** 外の env（開発機の JAI_SDK_DIR・鍵）に左右されないよう、session.env で上書きする。 */
const cfg = (allowed: string[], env: Record<string, string>): Config => ({
  workspace: "", broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" }, mcp: { port: 0, bind: "127.0.0.1" },
  session: { ...structuredClone(DEFAULT_SESSION), claude: "/nonexistent/claude", maxParallel: 2, env: { JAI_SDK_DIR: "", JAI_ADDON_PATH: "", XDG_CONFIG_HOME: join(tmp, "no-config"), HOME: join(tmp, "no-home"), ...env } },
  update: { ...DEFAULT_UPDATE }, extraMcp: {}, agents: { allowed },
});
const host = async (c: Config, entry: string | null | undefined, logs: string[] = []) => {
  const h = createAgentHost({ config: c, log: (m) => logs.push(m), ...(entry === undefined ? {} : { jaiSessionEntry: entry }), builtin: { include: { claude: false, codex: false } } });
  await h.start();
  h.stop();
  return h;
};
const req = (over: Partial<RunRequest> = {}): RunRequest => ({
  mode: "worker", cwd: process.cwd(), profileRef: "p", modelValue: "mv", env: {}, permissionPolicy: { mode: "default" }, input: { text: "hi" }, closeGraceMs: 500, ...over,
});
/** 実行して最後の event（run_end）を返す。起動の前に投げた時は、その error の code を返す。 */
const run = async (h: Awaited<ReturnType<typeof host>>, r: RunRequest): Promise<{ events: RuntimeEvent[]; thrown?: string }> => {
  const events: RuntimeEvent[] = [];
  try {
    const handle = h.registry.create("jai", h.deps).start(r, new AbortController().signal);
    for await (const e of handle.events) events.push(e);
    return { events };
  } catch (e) {
    return { events, thrown: String((e as { code?: unknown }).code ?? (e as Error).message) };
  }
};
const ok = { JAI_PROJECT_API_KEY: "k" };
type End = { kind: string; result: { outcome: string; finalText?: string; error?: { code: string; message: string } } };

test("entry が無い・絶対 path でない・file が無い時は JAI を載せない（server は起きる）", async () => {
  for (const entry of [null, "", "relative/jai-session.mjs", join(tmp, "nope.mjs")]) {
    const logs: string[] = [];
    const h = await host(cfg(["jai"], { ...ok, JAI_SDK_HOME: place("sdk-noentry") }), entry, logs);
    assert.equal(h.registry.ids().includes("jai"), false, `entry=${String(entry)}`);
    const c = h.check("jai", "m", { requireModel: true });
    assert.equal(c.ok === false && c.code, "unknown");
    assert.deepEqual(h.workerCapabilities().agents, []);
    if (entry) assert.ok(logs.some((l) => l.includes("JAI は載せない")) && !logs.some((l) => l.includes(tmp)), "理由を残す・path は出さない");
  }
  assert.equal(serverJaiPlugin(undefined, {}, () => {}), undefined);
});

test("env BANTOU_JAI_SESSION_ENTRY（bin が入れる）を既定で使う", async () => {
  const before = process.env[JAI_SESSION_ENTRY_ENV];
  process.env[JAI_SESSION_ENTRY_ENV] = fixture;
  try {
    const h = await host(cfg(["jai"], { ...ok, JAI_SDK_HOME: place("sdk-env") }), undefined);
    assert.deepEqual(h.workerCapabilities().agents.map((a) => a.pluginId), ["jai"]);
  } finally {
    if (before === undefined) delete process.env[JAI_SESSION_ENTRY_ENV]; else process.env[JAI_SESSION_ENTRY_ENV] = before;
  }
});

test("載せても、agents.allowed に無ければ使えない（既定は許可しない）", async () => {
  const h = await host(cfg(["claude"], { ...ok, JAI_SDK_HOME: place("sdk-notallowed") }), fixture);
  assert.equal(h.registry.ids().includes("jai"), true);
  const c = h.check("jai", "m", { requireModel: true });
  assert.equal(c.ok === false && c.code, "not_allowed");
  assert.deepEqual(h.workerCapabilities().agents, []);
});

test("SDK・鍵・一覧が揃えば能力に載り、model を検査して値へ解く", async () => {
  const h = await host(cfg(["jai"], { ...ok, JAI_SDK_HOME: place("sdk-ok") }), fixture);
  assert.deepEqual(h.workerCapabilities().agents, [{ pluginId: "jai", models: [{ modelId: "m", label: "M" }, { modelId: "m2", label: "M2" }], defaultModelId: "m" }]);
  const c = h.check("jai", "m2", { requireModel: true });
  assert.deepEqual(c, { ok: true, pluginId: "jai", modelId: "m2", modelValue: "mv2" });
  assert.equal(h.check("jai", "nope", { requireModel: true }).ok, false, "一覧に無い model は断る");
  assert.equal(h.check("jai", undefined, { requireModel: true }).ok, false, "launch は model が要る");
});

test("失敗系: SDK が無い・版違い・一覧が無い・鍵が無い時は、理由つきで使えない（path・鍵を出さない）", async () => {
  const cases: [string, Record<string, string>, string[]][] = [
    ["SDK が無い", { ...ok, JAI_SDK_HOME: emptyRoot("sdk-none") }, ["catalog_unavailable", "executable_missing"]],
    ["版違い", { ...ok, JAI_SDK_HOME: place("sdk-wrong", { version: "0.0.1" }) }, ["unsupported_platform", "executable_missing", "catalog_unavailable"]],
    ["一覧が無い", { ...ok, JAI_SDK_HOME: place("sdk-nomodels", { models: false }) }, ["catalog_unavailable"]],
    ["鍵が空", { JAI_PROJECT_API_KEY: "", JAI_SDK_HOME: place("sdk-nokey") }, ["auth_missing"]],
    // 「鍵が無い」（外部の鍵がどこにも無い）は SDK の組込みの鍵の有無で答えが分かれるので、下の test で両方を見る
  ];
  for (const [name, env, codes] of cases) {
    const logs: string[] = [];
    const saved = process.env.JAI_PROJECT_API_KEY;
    delete process.env.JAI_PROJECT_API_KEY;
    try {
      const h = await host(cfg(["jai"], env), fixture, logs);
      const c = h.check("jai", "m", { requireModel: true });
      assert.equal(c.ok, false, name);
      assert.ok(c.ok === false && codes.includes(c.code), `${name}: code=${c.ok === false ? c.code : ""}`);
      assert.ok(c.ok === false && !c.message.includes(tmp), `${name}: 理由に path を出さない`);
      assert.deepEqual(h.workerCapabilities().agents, [], name);
    } finally {
      if (saved !== undefined) process.env.JAI_PROJECT_API_KEY = saved;
    }
  }
});

test("外部の鍵がどこにも無い時: 組込みの鍵を持ち得る SDK（既定）は決めつけず、持たない SDK は auth_missing で使えない", async () => {
  const saved = process.env.JAI_PROJECT_API_KEY;
  delete process.env.JAI_PROJECT_API_KEY;
  try {
    // 既定（serverJaiPlugin。組込みの鍵を持ち得る）: 外部の鍵が無いだけでは auth_missing にしない
    const h = await host(cfg(["jai"], { JAI_SDK_HOME: place("sdk-nokey2") }), fixture);
    const c = h.check("jai", "m", { requireModel: true });
    assert.notEqual(c.ok === false && c.code, "auth_missing", "既定は auth_missing と決めつけない");
    assert.deepEqual(c, { ok: true, pluginId: "jai", modelId: "m", modelValue: "mv" });
    assert.deepEqual(h.workerCapabilities().agents.map((a) => a.pluginId), ["jai"]);

    // 認証の手段が実際に無い（組込みの鍵を持たない SDK・外部の鍵も無い）: auth_missing で使えない
    const conf = cfg(["jai"], { JAI_SDK_HOME: place("sdk-nokey3") });
    const env = { ...process.env, ...conf.session.env };
    const sdk = { ...defaultJaiSdkDeps(), env };
    const plugin = createJaiPlugin({ sdk, launch: nodeJaiSessionLaunch(fixture, env), catalog: () => jaiCatalogNow(sdk), builtinKey: false });
    const h2 = createAgentHost({ config: conf, log: () => {}, builtin: { include: { claude: false, codex: false }, jai: plugin } });
    await h2.start();
    h2.stop();
    const c2 = h2.check("jai", "m", { requireModel: true });
    assert.equal(c2.ok === false && c2.code, "auth_missing");
    assert.ok(c2.ok === false && !c2.message.includes(tmp), "理由に path を出さない");
    assert.deepEqual(h2.workerCapabilities().agents, []);
  } finally {
    if (saved !== undefined) process.env.JAI_PROJECT_API_KEY = saved;
  }
});

test("既存の JAI Worker を node の entry で起こし、完了まで走る。一覧に無い model は実行子を起こす前に断る", async () => {
  const h = await host(cfg(["jai"], { ...ok, JAI_SDK_HOME: place("sdk-run") }), fixture);
  const good = await run(h, req());
  assert.equal(good.thrown, undefined);
  const end = good.events.at(-1) as unknown as End;
  assert.equal(end.kind, "run_end");
  assert.equal(end.result.outcome, "ok");
  assert.equal(end.result.finalText, "echo hi");
  const bad = await run(h, req({ modelValue: "not-in-catalog" }));
  assert.equal(bad.thrown, "invalid_request");
  assert.deepEqual(bad.events, [], "実行子を起こす前に断る");
});

test("失敗系: 実行子が認証で落ちる・すぐ終わる時は、失敗の run_end で終わる（server は落ちない）", async () => {
  for (const [mode, code] of [["auth", "auth_missing"], ["exit-soon", "crashed"]] as const) {
    const h = await host(cfg(["jai"], { ...ok, JAI_SDK_HOME: place(`sdk-fail-${mode}`), FAKE_MODE: mode }), fixture);
    const r = await run(h, req({ input: { text: mode === "exit-soon" ? "swallow" : "hi" } }));
    assert.equal(r.thrown, undefined, mode);
    const end = r.events.at(-1) as unknown as End;
    assert.equal(end.kind, "run_end", mode);
    assert.equal(end.result.outcome, "error", mode);
    assert.equal(end.result.error?.code, code, mode);
    assert.ok(!JSON.stringify(end).includes(tmp), `${mode}: 理由に path を出さない`);
  }
});
