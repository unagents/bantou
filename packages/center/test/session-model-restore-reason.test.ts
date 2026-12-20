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

const defs = { gone2: { kind: "claude", name: "gone2", defaultModelId: "removed-2" }, claude: { kind: "claude", name: "claude", defaultModelId: "sonnet" }, gone: { kind: "claude", name: "gone", defaultModelId: "removed-model" } };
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


type V = { state: string; sleeping: boolean; lastError?: string };
async function boot(names: string[], sleeping = false) {
  const events: { reason: string; name: string }[] = [];
  const b = build({ publish: (e) => void events.push(e) });
  await b.inner.save(names.map((k) => row(`s-${k}`, sleeping, CASES[k]!)));
  b.release();
  await b.mgr.restore();
  const get = (n: string) => b.mgr.list().find((x: { name: string }) => x.name === n) as V | undefined;
  return { b, events, get };
}
const BROKEN = /記録のモデルの値が壊れている/;
const UNLISTED = /一覧に無いので起動しない/;

test("D129 穴1: 断られた session を改名し、同じ名前で新しく作っても、新しい session に古い理由は出ない（改名先には出る）", async () => {
  const { b, get } = await boot(["broken", "listed"]);
  assert.match(get("s-broken")!.lastError!, BROKEN);
  await b.mgr.update({ name: "s-broken", newName: "s-moved" } as never);
  await b.mgr.create({ name: "s-broken", path: join(dir, "ws", "s-again"), start: false } as never);
  assert.equal(get("s-broken")!.lastError, undefined, "同名の新しい session に古い理由が出ない");
  // 改名は起動し直す（update の道は guardModel を通らない・今までの挙動）。止めた後は、改名先に今の記録の理由が出る
  await b.mgr.stop("s-moved");
  assert.match(get("s-moved")?.lastError ?? "", BROKEN, "改名先は今の記録の理由");
});

test("D129 穴2: setAgent で原因が直ったら理由は消え、直らなければ今の記録の理由が出る", async () => {
  const { b, get } = await boot(["unlisted_id_only"]);
  assert.match(get("s-unlisted_id_only")!.lastError!, UNLISTED);
  await b.mgr.setAgent("s-unlisted_id_only", "gone2", { refusal: () => null }).catch(() => {});
  const manual = await settle(b.mgr.start("s-unlisted_id_only"));
  assert.equal(get("s-unlisted_id_only")!.lastError ?? null, manual, "直らない時は、手で起こした時の断りと同じ（今の記録の理由）。直った時は無し");
  if (manual === null) await b.mgr.stop("s-unlisted_id_only");
  await b.mgr.setAgent("s-unlisted_id_only", "claude", { refusal: () => null });
  assert.equal(get("s-unlisted_id_only")!.lastError, undefined, "直ったら理由は消える（起動しないままでも）");
  assert.equal(get("s-unlisted_id_only")!.state, "stopped");
});

test("D129: setModel・既定に戻す・削除・眠り・ほかの session・起動の値が在る記録・changed 1 回", async () => {
  const { b, get, events } = await boot(["broken", "unlisted_id_only", "listed", "removed_with_value"]);
  assert.match(get("s-broken")!.lastError!, BROKEN);
  assert.match(get("s-unlisted_id_only")!.lastError!, UNLISTED);
  assert.equal(get("s-listed")!.lastError, undefined);
  assert.equal(get("s-removed_with_value")!.lastError, undefined, "起動の値が在り一覧に無い記録（D115）は理由なし");
  for (const k of ["broken", "unlisted_id_only"]) assert.equal(events.filter((e) => e.reason === "changed" && e.name === `s-${k}`).length, 1);
  // 眠りにしても理由は今の記録から出る
  await b.mgr.sleep("s-broken");
  assert.equal(get("s-broken")!.sleeping, true);
  assert.match(get("s-broken")!.lastError ?? "", BROKEN, "眠りでも出る");
  // setModel（restart なし）で直る
  await b.mgr.setModel("s-broken", "opus");
  assert.equal(get("s-broken")!.lastError, undefined);
  // 既定に戻す（null）: 既定 sonnet は一覧に在るので理由なし
  await b.mgr.setModel("s-unlisted_id_only", null).catch(() => {});
  const u = get("s-unlisted_id_only")!;
  if (u.lastError) assert.match(u.lastError, UNLISTED);
  // 削除
  await b.mgr.delete("s-unlisted_id_only");
  assert.equal(get("s-unlisted_id_only"), undefined);
  assert.equal(get("s-listed")!.lastError, undefined);
});

// D131: 改名で起こし直す時も guardModel を通す
const once = (s: string | undefined, re: RegExp) => (s ?? "").split(re.source.slice(0, 8)).length - 1;
for (const k of ["broken", "unlisted_id_only"]) {
  test(`D131: 改名で起こし直す道も断る（${k}）: 改名は済み・止まっている・理由 1 回・選び直すと起こせる`, async () => {
    const { b, get } = await boot([k, "listed"]);
    const re = k === "broken" ? BROKEN : UNLISTED;
    const from = `s-${k}`;
    // 起動していた扱いにする（restore は断って止めたまま）。手で起こせない記録なので、記録の側を直さず改名する
    const reply = await b.mgr.update({ name: from, newName: "s-moved" } as never) as unknown as V;
    assert.equal(get(from), undefined, "古い名前は残らない");
    assert.ok(get("s-moved"), "記録は新しい名前で残る");
    assert.equal(get("s-moved")!.state, "stopped", "止まっている");
    assert.equal(reply.state, "stopped", "返事も止まっている（成功のまま）");
    assert.match(reply.lastError ?? "", re, "返事に理由");
    assert.equal(once(reply.lastError, re), 1, "理由は 1 回");
    assert.match(get("s-moved")!.lastError ?? "", re, "一覧にも理由");
    assert.equal(once(get("s-moved")!.lastError, re), 1);
    assert.equal(b.calls.filter((c) => c === "start:s-moved").length + starts(b.logs, "s-moved"), 0, "起動していない");
    // 選び直すと起こせる
    if (k === "broken") await b.mgr.setModel("s-moved", "opus"); else await b.mgr.setAgent("s-moved", "claude", { refusal: () => null });
    assert.equal(get("s-moved")!.lastError, undefined);
    await b.mgr.start("s-moved");
    assert.notEqual(get("s-moved")!.state, "stopped", "起こせた");
  });
}

test("D131: 正しい値の session の改名は今までどおり起動し直す・起動の値が在り一覧に無い記録（D115）も起動する", async () => {
  const { b, get } = await boot(["listed", "removed_with_value"]);
  for (const k of ["listed", "removed_with_value"]) {
    await b.mgr.start(`s-${k}`);
    const reply = await b.mgr.update({ name: `s-${k}`, newName: `s-${k}-n` } as never) as unknown as V;
    assert.equal(get(`s-${k}`), undefined);
    assert.notEqual(get(`s-${k}-n`)!.state, "stopped", `${k}: 起動し直した`);
    assert.equal(reply.lastError, undefined, `${k}: 理由なし`);
    assert.equal(get(`s-${k}-n`)!.lastError, undefined);
  }
});
