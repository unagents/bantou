import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Model, Options } from "@kuroco/contract";
import type { AgentExports, AgentInfo, SdkConfig } from "@kuroco/runtime";
import { configureKurocoSdk, createKurocoModel, loadKurocoAgents, createKurocoAgentPlacer, createKurocoReleasePins, kurocoReleaseUrl, placeReadyKurocoArtifact, KUROCO_SDK_DEFAULT_LIMITS } from "../../src/kuroco/index.ts";

// SDK を呼ぶ結線の確かめ。SDK の代わりの物を渡す（singleton の kuroco の設定を試験から書き換えない。通信・配置もしない）。
const DIR = join(import.meta.dirname, ".kuroco-connect-never-created");
const model = (): Model => ({ query: async function* () {}, abort: async () => {} });
const AGENTS: Record<string, AgentInfo> = {
  claude: { models: [{ key: "opus", value: "claude-opus" }, { key: "sonnet", value: "claude-sonnet" }], defaultModel: "sonnet" },
};

function fakeSdk(exportsOf: (name: string) => AgentExports) {
  const calls: { name: string; options: Options }[] = [];
  return {
    calls,
    agents: AGENTS,
    async createAgent(name: string, options: Options): Promise<AgentExports> {
      calls.push({ name, options });
      return exportsOf(name);
    },
  };
}

test("configureKurocoSdk: 方針から作った設定を configure へ 1 回渡し、配置先は作らない", () => {
  const got: SdkConfig[] = [];
  configureKurocoSdk({ manifestPath: join(DIR, "agents.json"), agentsDir: join(DIR, "agents"), allowedOrigins: ["https://dist.example.com"] }, { configure: (c) => { got.push(c); } });
  assert.equal(got.length, 1);
  assert.equal(got[0]?.manifestPath, join(DIR, "agents.json"));
  assert.equal(got[0]?.agentsDir, join(DIR, "agents"));
  assert.deepEqual(got[0]?.limits, { ...KUROCO_SDK_DEFAULT_LIMITS });
  assert.equal(typeof got[0]?.resolveSourceAccess, "function");
  assert.equal(existsSync(DIR), false);
});

test("configureKurocoSdk: 方針が誤りなら configure を呼ばずに投げる", () => {
  let called = 0;
  assert.throws(() => configureKurocoSdk({ manifestPath: "relative/agents.json", agentsDir: join(DIR, "agents"), allowedOrigins: [] }, { configure: () => { called++; } }), /manifestPath/);
  assert.equal(called, 0);
});

test("createKurocoModel: modelKey を省くと defaultModel の Model を返し、options をそのまま createAgent へ渡す", async () => {
  const opus = model();
  const sonnet = model();
  const sdk = fakeSdk(() => ({ opus: () => opus, sonnet: () => sonnet }));
  const options: Options = { cwd: "/work", permissionMode: "default" };
  assert.equal(await createKurocoModel({ agent: "claude", options }, sdk), sonnet);
  assert.equal(await createKurocoModel({ agent: "claude", modelKey: "opus", options }, sdk), opus);
  assert.equal(sdk.calls.length, 2, "Model を作るたびに createAgent を呼ぶ（設定を持ち回らない）");
  assert.equal(sdk.calls[0]?.name, "claude");
  assert.equal(sdk.calls[0]?.options, options);
});

test("createKurocoModel: 配置されていないエージェント・一覧に無いモデルは createAgent を呼ばずに断る", async () => {
  const sdk = fakeSdk(() => ({ sonnet: model }));
  await assert.rejects(createKurocoModel({ agent: "codex", options: {} }, sdk), /配置されていないエージェント: codex/);
  await assert.rejects(createKurocoModel({ agent: "toString", options: {} }, sdk), /配置されていないエージェント/);
  await assert.rejects(createKurocoModel({ agent: "claude", modelKey: "haiku", options: {} }, sdk), /無いモデル: haiku/);
  assert.equal(sdk.calls.length, 0);
});

test("createKurocoModel: manifest に在るのに export が無いモデルは断る（別のモデルへ替えない）", async () => {
  const sdk = fakeSdk(() => ({ opus: model }));
  await assert.rejects(createKurocoModel({ agent: "claude", options: {} }, sdk), /モデル sonnet を export していない/);
  assert.equal(sdk.calls.length, 1);
});

// loadKurocoAgents: SDK の代わりの物。fail(n) が値を返した回の loadAgent はそれを投げる。台帳から外す口は持たせない（呼べば型で落ちる）。
function fakeLoader(fail: (n: number) => unknown) {
  const log: string[] = [];
  let n = 0;
  return {
    log,
    async loadAgent(url: string, o?: { sha256?: string }): Promise<void> {
      log.push(`load ${url} ${o?.sha256 ?? ""}`);
      const e = fail(++n);
      if (e !== undefined) throw e;
    },
  };
}
const SHA = "a".repeat(64);
const URL2 = "https://dist.example.com/0.2.0/p.tar.gz";
const sdkError = (code: string): Error => Object.assign(new Error(code), { code });

test("loadKurocoAgents: url と sha256 を loadAgent へ 1 回渡す", async () => {
  const sdk = fakeLoader(() => undefined);
  assert.equal(await loadKurocoAgents({ url: URL2, sha256: SHA }, sdk), undefined);
  assert.deepEqual(sdk.log, [`load ${URL2} ${SHA}`]);
});

test("loadKurocoAgents: agent_name_taken はそのまま投げ、入れ直さない（loadAgent は 1 回）", async () => {
  const err = sdkError("agent_name_taken");
  const sdk = fakeLoader(() => err);
  await assert.rejects(loadKurocoAgents({ url: URL2, sha256: SHA }, sdk), (e) => e === err);
  assert.deepEqual(sdk.log, [`load ${URL2} ${SHA}`]);
});

test("loadKurocoAgents: 他の失敗（sha256 の不一致など）もそのまま投げる", async () => {
  const err = sdkError("sha256_mismatch");
  const sdk = fakeLoader(() => err);
  await assert.rejects(loadKurocoAgents({ url: URL2, sha256: SHA }, sdk), (e) => e === err);
  assert.deepEqual(sdk.log, [`load ${URL2} ${SHA}`]);
});

// createKurocoAgentPlacer: 台帳の代わりの物。アーカイブは codex を 1 つ登録する。別の source から登録済みなら agent_name_taken で、台帳は変えない。
// loadAgent は、その時点で pin されたリリース記述の URL を記録する（実 SDK が resolveReleaseUrl で引くのと同じ時点）。
function fakeLedger(init: Record<string, string> = {}, fail: (n: number) => unknown = () => undefined) {
  const log: string[] = [];
  const reg = new Map<string, string>(Object.entries(init));
  const pins = createKurocoReleasePins();
  let n = 0;
  return {
    log,
    pins,
    sourceOf: (name: string): string | undefined => reg.get(name),
    listAgents: (): string[] => [...reg.keys()],
    async loadAgent(source: string, o?: { sha256?: string; asset?: string }): Promise<void> {
      log.push(`load ${source} release=${pins.resolve(source)} asset=${o?.asset ?? ""} sha256=${o?.sha256 ?? ""}`);
      const e = fail(++n);
      if (e !== undefined) throw e;
      const cur = reg.get("codex");
      if (cur !== undefined && cur !== source) throw sdkError("agent_name_taken");
      reg.set("codex", source);
    },
  };
}
const SRC = "https://dist.example.com/list/versions.json";
const REL1 = "https://dist.example.com/list/releases/0.1.0.json";
const REL2 = "https://dist.example.com/list/releases/0.2.0.json";
const SHA2 = "b".repeat(64);
const REQ1 = { pluginId: "p", source: SRC, releaseUrl: REL1, asset: "p.tar.gz", sha256: SHA };
const REQ2 = { pluginId: "p", source: SRC, releaseUrl: REL2, asset: "p.tar.gz", sha256: SHA2 };
const loadLine = (q: typeof REQ1): string => `load ${q.source} release=${q.releaseUrl} asset=${q.asset} sha256=${q.sha256}`;

test("createKurocoReleasePins: pin した source だけ解き、pin の無い source・URL でない値は投げる", () => {
  const pins = createKurocoReleasePins();
  pins.pin(SRC, REL1);
  assert.equal(pins.resolve(SRC), REL1);
  pins.pin(SRC, REL2);
  assert.equal(pins.resolve(SRC), REL2);
  assert.throws(() => pins.resolve("https://dist.example.com/other/versions.json"), /採用版のリリース記述が決まっていない/);
  assert.throws(() => pins.resolve("not a url"), /採用版のリリース記述が決まっていない/);
});

test("kurocoReleaseUrl: 版一覧の URL を基準に releases/<version>.json を作る", () => {
  assert.equal(kurocoReleaseUrl(SRC, "0.2.0"), REL2);
});

test("createKurocoAgentPlacer: 配置で増えた名前を返し、同じ成果物の 2 回目は loadAgent を呼ばない", async () => {
  const sdk = fakeLedger({ other: "https://dist.example.com/x/versions.json" });
  const placer = createKurocoAgentPlacer(sdk, sdk.pins);
  assert.deepEqual(await placer.place(REQ1), { agents: ["codex"], skipped: false });
  assert.deepEqual(await placer.place({ ...REQ1 }), { agents: ["codex"], skipped: true });
  assert.deepEqual(sdk.log, [loadLine(REQ1)]);
});

test("createKurocoAgentPlacer: 版が変わった配置は、同じ source・新しいリリース記述で loadAgent を 1 回呼び、agent_name_taken にならない", async () => {
  const sdk = fakeLedger({ other: "https://dist.example.com/x/versions.json" });
  const placer = createKurocoAgentPlacer(sdk, sdk.pins);
  await placer.place(REQ1);
  assert.deepEqual(await placer.place(REQ2), { agents: [], skipped: false });
  assert.deepEqual(sdk.log, [loadLine(REQ1), loadLine(REQ2)]);
  assert.equal(sdk.sourceOf("codex"), SRC);
  assert.deepEqual(sdk.listAgents().sort(), ["codex", "other"]);
  assert.deepEqual(await placer.place(REQ2), { agents: [], skipped: true });
});

test("createKurocoAgentPlacer: 失敗した版は配置済みとして覚えず、前の版は配置済みのまま。失敗の後も次の配置は進む", async () => {
  const err = sdkError("digest_mismatch");
  const sdk = fakeLedger({}, (n) => (n === 2 ? err : undefined));
  const placer = createKurocoAgentPlacer(sdk, sdk.pins);
  await placer.place(REQ1);
  await assert.rejects(placer.place(REQ2), (e) => e === err);
  assert.deepEqual(await placer.place(REQ1), { agents: ["codex"], skipped: true });
  assert.deepEqual(await placer.place(REQ2), { agents: [], skipped: false });
  assert.deepEqual(sdk.log, [loadLine(REQ1), loadLine(REQ2), loadLine(REQ2)]);
});

test("createKurocoAgentPlacer: 別の source から登録済みの同名は agent_name_taken のまま投げ、前の登録を外さない", async () => {
  const OTHER = "https://dist.example.com/elsewhere/versions.json";
  const sdk = fakeLedger({ codex: OTHER });
  const placer = createKurocoAgentPlacer(sdk, sdk.pins);
  await assert.rejects(placer.place(REQ1), (e) => (e as { code?: string }).code === "agent_name_taken");
  assert.deepEqual(sdk.log, [loadLine(REQ1)]);
  assert.equal(sdk.sourceOf("codex"), OTHER);
});

// placeReadyKurocoArtifact: 配置の代わりの物を渡す。
const READY = { pluginId: "p", pluginVersion: "0.2.0", sourceUrl: SRC, archive: "../0.2.0/p.tar.gz", sha256: SHA };

test("placeReadyKurocoArtifact: 版一覧の URL を source に、採用版のリリース記述と archive の file 名で配置し、増えた名前を記録する", async () => {
  const got: unknown[] = [];
  const logs: string[] = [];
  await placeReadyKurocoArtifact(READY, async (q) => { got.push(q); return { agents: ["codex"], skipped: false }; }, (m) => void logs.push(m));
  assert.deepEqual(got, [{ pluginId: "p", source: SRC, releaseUrl: REL2, asset: "p.tar.gz", sha256: SHA }]);
  assert.deepEqual(logs, ["p@0.2.0 を SDK へ配置した（増えたエージェント: codex）"]);
});

test("placeReadyKurocoArtifact: 絶対の archive も file 名だけをアセット名に使い、配置済み（skipped）なら記録しない", async () => {
  const got: { source: string; asset: string }[] = [];
  const logs: string[] = [];
  await placeReadyKurocoArtifact({ ...READY, archive: "https://cdn.example.com/0.2.0/q.tgz" }, async (q) => { got.push(q); return { agents: ["codex"], skipped: true }; }, (m) => void logs.push(m));
  assert.deepEqual(got.map((q) => [q.source, q.asset]), [[SRC, "q.tgz"]]);
  assert.deepEqual(logs, []);
});

test("placeReadyKurocoArtifact: source を作れない時は配置を呼ばずに記録する", async () => {
  let called = 0;
  const logs: string[] = [];
  await placeReadyKurocoArtifact({ ...READY, sourceUrl: "not a url", archive: "p.tar.gz" }, async () => { called++; return { agents: [], skipped: false }; }, (m) => void logs.push(m));
  assert.equal(called, 0);
  assert.deepEqual(logs, ["p@0.2.0 を SDK へ配置できない: source・リリース記述・アセット名を作れない"]);
});

test("placeReadyKurocoArtifact: agent_name_taken は投げずに、前の登録を残す旨を記録する", async () => {
  const logs: string[] = [];
  await placeReadyKurocoArtifact(READY, async () => { throw sdkError("agent_name_taken"); }, (m) => void logs.push(m));
  assert.deepEqual(logs, ["p@0.2.0 を SDK へ配置できない: 同名のエージェントが別の配布元（別の source）から登録済み。前の登録のまま残す（agent_name_taken）"]);
});

test("placeReadyKurocoArtifact: 他の配置の失敗も投げずに記録する", async () => {
  const logs: string[] = [];
  await placeReadyKurocoArtifact(READY, async () => { throw sdkError("digest_mismatch"); }, (m) => void logs.push(m));
  assert.deepEqual(logs, ["p@0.2.0 を SDK へ配置できない: digest_mismatch（前の版の登録は残る）"]);
});

test("createKurocoModel: env を未対応と明示する plugin では、空の env だけ外して作り直し、値の入った env は断る", async () => {
  const info = { models: [{ key: "m", value: "v" }], defaultModel: "m" };
  const model = { query: async function* () {}, abort: async () => {} } as unknown as Model;
  const mk = (fail: (o: Options) => string | null) => {
    const calls: Options[] = [];
    const sdk = { agents: { a: info }, async createAgent(_n: string, o: Options) { calls.push(o); const m = fail(o); if (m) throw new Error(m); return { m: () => model }; } };
    return { calls, sdk: sdk as never };
  };
  const noEnv = (o: Options): string | null => ("env" in o ? "create_failed: Unsupported option: env" : null);
  // 空の env: 外して 1 回だけ作り直す。他の option は残り、渡した options は書き換えない
  const a = mk(noEnv);
  const dropped: string[] = [];
  const empty: Options = { cwd: "/w", env: {}, permissionMode: "default" };
  assert.equal(await createKurocoModel({ agent: "a", options: empty, onDroppedOption: (k) => dropped.push(k) }, a.sdk), model);
  assert.equal(a.calls.length, 2);
  assert.deepEqual(a.calls[1], { cwd: "/w", permissionMode: "default" });
  assert.equal("env" in a.calls[1]!, false);
  assert.deepEqual(empty.env, {});
  assert.deepEqual(dropped, ["env"]);
  // 値の入った env: 作り直さず、エージェント・モデル・option を添えて断る
  const b = mk(noEnv);
  const droppedB: string[] = [];
  const options: Options = { cwd: "/w", env: { A: "1" }, permissionMode: "default" };
  await assert.rejects(createKurocoModel({ agent: "a", options, onDroppedOption: (k) => droppedB.push(k) }, b.sdk), (e: unknown) => {
    const x = e as Error & { code?: string; agent?: string; modelKey?: string; option?: string; cause?: unknown };
    assert.equal(x.code, "kuroco_env_unsupported");
    assert.equal(x.agent, "a");
    assert.equal(x.modelKey, "m");
    assert.equal(x.option, "env");
    assert.match(x.message, /Unsupported option: env/);
    assert.ok(x.cause instanceof Error);
    return true;
  });
  assert.equal(b.calls.length, 1);
  assert.deepEqual(droppedB, []);
  assert.deepEqual(options.env, { A: "1" });
  // env を受ける plugin: 1 回だけ、env 付きのまま
  const ok = mk(() => null);
  await createKurocoModel({ agent: "a", options }, ok.sdk);
  assert.equal(ok.calls.length, 1);
  assert.deepEqual(ok.calls[0]!.env, { A: "1" });
  // 他の option の未対応・env で始まる別の名前・他の失敗は、作り直さずにそのまま投げる
  for (const msg of ["Unsupported option: sandbox", "Unsupported option: environment", "boom"]) {
    const c = mk(() => msg);
    await assert.rejects(createKurocoModel({ agent: "a", options: empty }, c.sdk), new RegExp(msg));
    assert.equal(c.calls.length, 1, msg);
  }
  // env を渡していない時は作り直さない
  const d = mk(() => "Unsupported option: env");
  await assert.rejects(createKurocoModel({ agent: "a", options: { cwd: "/w" } }, d.sdk), /Unsupported option: env/);
  assert.equal(d.calls.length, 1);
  // 作り直しは 1 回だけ（空の env を外しても同じ失敗なら投げる）
  const f = mk(() => "Unsupported option: env");
  await assert.rejects(createKurocoModel({ agent: "a", options: empty }, f.sdk), /Unsupported option: env/);
  assert.equal(f.calls.length, 2);
});
