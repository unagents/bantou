// session のモデルの決まり（#13）: center の再起動（manager を作り直して restore）での起動の引数・画面の項目・一覧に無い物の断り。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { descriptorOf } from "../src/agents/registry.js";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { AGENT_OPTION_MAX_LENGTH, createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import type { ProjectSettings } from "../src/project-settings.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];

function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  const agentConfig = new Map<string, Record<string, unknown> | undefined>();
  const sup = {
    add: (p: ProjectConfig, o?: { agentConfig?: Record<string, unknown> }) => {
      calls.push(`add:${p.name}`);
      agentConfig.set(p.name, o?.agentConfig);
      map.set(p.name, { project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, startedAt: null, restarts: 0, lastError: null, instructions: false, auth: "ok", loginUrl: null, loginError: null } as unknown as RcStatus);
    },
    remove: async (n: string) => {
      calls.push(`remove:${n}`);
      map.delete(n);
    },
    start: async (n: string) => {
      calls.push(`start:${n}`);
      const s = map.get(n)!;
      s.state = "connected";
      return { ...s };
    },
    stop: async (n: string) => {
      calls.push(`stop:${n}`);
      const s = map.get(n)!;
      s.state = "stopped";
      return { ...s };
    },
    setAgentConfig: (n: string, c: Record<string, unknown> | undefined) => {
      calls.push(`setAgentConfig:${n}`);
      agentConfig.set(n, c);
    },
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  return { sup, calls, agentConfig };
}


let dir: string;
let config: Config;
const jai = descriptorOf("jai")!;
const codexD = descriptorOf("codex")!;
const realProbe = jai.probe;
const realCodexProbe = codexD.probe;
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "center-model-gate-"));
  codexD.probe = async () => ({ ok: true, path: "/fake/codex", source: "config" });
  jai.probe = async () => ({ ok: true, path: "/fake/jai-addon.node", source: "config" });
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
});
afterEach(async () => {
  jai.probe = realProbe;
  codexD.probe = realCodexProbe;
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

const defs = { claude: { kind: "claude", name: "claude", defaultModelId: "sonnet" }, gone: { kind: "claude", name: "gone", defaultModelId: "removed-model" } };
/** 読み込みを止められる store。release() で読み終える。 */
function build(events?: { publish(e: { reason: string; name: string }): void }) {
  const fs = fakeSupervisor();
  const logs: string[] = [];
  const inner = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const store = { ...inner, load: async () => { await hold; return inner.load(); }, loadStrict: async () => { await hold; return inner.loadStrict!(); } } as typeof inner;
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const centerStore = createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fs.sup, store, agentStore, centerStore, log: (m: string) => void logs.push(m), waitMs: 0, ...(events ? { events } : {}), namedAgentInfo: (id: string) => (defs as Record<string, never>)[id] ?? null, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  return { ...fs, mgr, logs, inner, release };
}
const row = (name: string, sleeping: boolean, edit: (r: SavedSession) => void): SavedSession => {
  const r = { name, path: join(dir, "ws", name), agentId: "claude", agent: "claude", modelId: "sonnet", agentConfig: { model: "sonnet" }, ...(sleeping ? { sleeping: true } : {}) } as SavedSession;
  edit(r);
  return r;
};
const CASES: Record<string, (r: SavedSession) => void> = {
  listed: () => {},
  removed_with_value: (r) => { r.modelId = "removed-model"; r.agentConfig = { model: "removed-model" }; },
  broken: (r) => { r.agentConfig = { model: "-x" }; },
  unlisted_id_only: (r) => { r.agentId = "gone"; delete r.modelId; delete r.modelOverride; delete r.agentConfig; }, // 起動の値がどこにも無く、定義の既定が一覧に無い
};
/** 起こした回数。会話の道では supervisor.start を通らないので、「会話の道へ引き継ぐ」の log を数える（起こすたびに 1 行）。 */
const starts = (logs: string[], n: string) => logs.filter((l) => l === `session を会話の道へ引き継ぐ: ${n}`).length;
const settle = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof Error ? e.message : String(e)));

for (const op of ["start", "wake", "restartFresh"] as const) {
  test(`読み込み中に届いた ${op}: 読み終えた後に guardModel を通る（記録の起動の値は起動・壊れた値と一覧に無い選択は断る・2 回起こさない）`, async () => {
    const b = build();
    const rows = Object.entries(CASES).map(([k, edit]) => row(`s-${k}`, true, edit));
    await b.inner.save(rows);
    const restoring = b.mgr.restore();
    const results: Record<string, Promise<string | null>> = {};
    for (const k of Object.keys(CASES)) results[k] = settle((b.mgr[op] as (n: string) => Promise<unknown>)(`s-${k}`));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(b.logs.filter((l) => l.includes("会話の道へ引き継ぐ")), [], "読み込み中は何も起こさない");
    b.release();
    await restoring;
    const got: Record<string, string | null> = {};
    for (const k of Object.keys(CASES)) got[k] = await results[k]!;
    // restartFresh は眠っている session には使えない（guardModel の断りとは別の文）。guard を通ったかは、断りの文で見分ける
    const ok = op === "restartFresh" ? /眠っている session は再起動しない/ : null;
    if (ok) { assert.match(got.listed!, ok); assert.match(got.removed_with_value!, ok); } else {
      assert.equal(got.listed, null, JSON.stringify(got));
      assert.equal(got.removed_with_value, null, "D115: 記録に起動の値が在れば、一覧に無くても起動する");
    }
    assert.match(got.broken!, /記録のモデルの値が壊れている/, "D117");
    assert.match(got.unlisted_id_only!, /一覧に無いので起動しない/);
    const n = op === "restartFresh" ? 0 : 1;
    assert.equal(starts(b.logs, "s-listed"), n);
    assert.equal(starts(b.logs, "s-removed_with_value"), n);
    assert.equal(starts(b.logs, "s-broken"), 0);
    assert.equal(starts(b.logs, "s-unlisted_id_only"), 0);
  });
}

test("起動の順（restore）で起こす session も guardModel を通る: 起動の値は起動・壊れた値と一覧に無い選択は理由つきで断る・1 回ずつしか起こさない", async () => {
  const b = build();
  await b.inner.save(Object.entries(CASES).map(([k, edit]) => row(`s-${k}`, false, edit)));
  b.release();
  await b.mgr.restore();
  assert.equal(starts(b.logs, "s-listed"), 1, b.logs.join("\n"));
  assert.equal(starts(b.logs, "s-removed_with_value"), 1);
  assert.equal(starts(b.logs, "s-broken"), 0);
  assert.equal(starts(b.logs, "s-unlisted_id_only"), 0);
  assert.ok(b.logs.some((l) => /session 復帰失敗: s-broken .*記録のモデルの値が壊れている/.test(l)), b.logs.join("\n"));
  assert.ok(b.logs.some((l) => /session 復帰失敗: s-unlisted_id_only .*一覧に無いので起動しない/.test(l)));
  assert.equal(b.agentConfig.get("s-removed_with_value")?.model, "removed-model");
});

test("起動の順（restore）でモデルを断った session は、一覧で「止まっている」・lastError に理由・changed 1 回・記録は残り・選び直すと起きる（D117）。ほかの session は起きる", async () => {
  const events: { reason: string; name: string }[] = [];
  const b = build({ publish: (e) => void events.push(e) });
  await b.inner.save(Object.entries(CASES).map(([k, edit]) => row(`s-${k}`, false, edit)));
  b.release();
  await b.mgr.restore();
  const get = (n: string) => b.mgr.list().find((x: { name: string }) => x.name === n) as { state: string; sleeping: boolean; lastError?: string };
  // 手で起こした時の断りと同じ文
  const manual: Record<string, string | null> = {};
  for (const k of ["broken", "unlisted_id_only"]) manual[k] = await settle(b.mgr.start(`s-${k}`));
  for (const k of ["broken", "unlisted_id_only"]) {
    const v = get(`s-${k}`);
    assert.equal(v.state, "stopped", k);
    assert.equal(v.sleeping, false, k);
    assert.equal(v.lastError, manual[k], k);
    assert.equal(events.filter((e) => e.reason === "changed" && e.name === `s-${k}`).length, 1, JSON.stringify(events));
  }
  assert.match(get("s-broken").lastError!, /記録のモデルの値が壊れている/);
  assert.match(get("s-unlisted_id_only").lastError!, /一覧に無いので起動しない/);
  assert.equal(get("s-listed").lastError, undefined);
  assert.notEqual(get("s-listed").state, "stopped");
  assert.notEqual(get("s-removed_with_value").state, "stopped");
  assert.equal(starts(b.logs, "s-broken"), 0);
  const kept = ((await b.inner.load()) as SavedSession[]).map((r) => r.name);
  assert.ok(kept.includes("s-broken") && kept.includes("s-unlisted_id_only"), "記録は消さない");
  // 選び直すと起きる・理由は消える
  await b.mgr.setModel("s-broken", "opus", { restart: true });
  assert.equal(get("s-broken").lastError, undefined, "選び直すと理由は消える");
  assert.equal(await settle(b.mgr.start("s-broken")), null);
  assert.equal(starts(b.logs, "s-broken"), 1, b.logs.join("\n"));
  assert.notEqual(get("s-broken").state, "stopped");
});
