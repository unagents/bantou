// session のモデルの決まり（#13）: center の再起動（manager を作り直して restore）での起動の引数・画面の項目・一覧に無い物の断り。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { setJaiModelsReaderForTest } from "../src/agent-catalogs.js";
import { descriptorOf } from "../src/agents/registry.js";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { AGENT_OPTION_MAX_LENGTH, type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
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
// JAI の一覧は置き場の models.json から読む（#112）。この host に SDK が在っても結果が変わらない様、無い物として固定する
beforeEach(() => { setJaiModelsReaderForTest(() => null); });
afterEach(() => { setJaiModelsReaderForTest(null); });
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "center-agent-option-"));
  // JAI の SDK（非公開）は無い host が在る。ここで見るのは設定の保存なので、JAI は使える物とする。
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



const defs: Record<string, { kind: string; name: string; defaultModelId?: string }> = {};
const resetDefs = () => {
  for (const k of Object.keys(defs)) delete defs[k];
  Object.assign(defs, {
    claude: { kind: "claude", name: "claude", defaultModelId: "sonnet" },
    codex: { kind: "codex", name: "codex", defaultModelId: "gpt-5.4" },
    "a-old": { kind: "claude", name: "old" },
    jai: { kind: "jai", name: "jai", defaultModelId: "whatever-jai" },
  });
};
const build = () => {
  const fs = fakeSupervisor();
  const logs: string[] = [];
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const centerStore = createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fs.sup, store, agentStore, centerStore, log: (m: string) => void logs.push(m), waitMs: 0, namedAgentInfo: (id: string) => defs[id] ?? null, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  return { ...fs, mgr, logs, store, agentStore };
};
type V = { model: string | null; modelId: string | null; modelListed: boolean | null; modelSource: string | null; state?: string; lastError?: string | null };
const restoredLog = (b: { logs: string[] }, n: string) => b.logs.some((l) => l.startsWith(`session 復帰: ${n} `));
const view = (m: { list(): { name: string }[] }, n: string) => m.list().find((s) => s.name === n) as unknown as V;
/** 1 回目の center で session を作って止め、記録を返す。 */
async function seed(make: (m: ReturnType<typeof build>["mgr"]) => Promise<void>, edit?: (rows: SavedSession[]) => void) {
  resetDefs();
  const a = build();
  await make(a.mgr);
  const rows = ((await a.store.load()) as SavedSession[]).concat((await a.agentStore.load()) as SavedSession[]);
  edit?.(rows);
  return rows;
}
async function reboot(rows: SavedSession[]) {
  const claude = rows.filter((r) => !r.agent || r.agent === "claude");
  const b = build();
  await b.store.save(claude);
  await b.agentStore.save(rows.filter((r) => !claude.includes(r)));
  await b.mgr.restore();
  return b;
}

test("再起動（restore）: 明示・既定・旧い記録・定義の既定が替わった後の、起動の引数と画面の項目", async () => {
  const rows = await seed(async (m) => {
    await m.create({ name: "ex", agentId: "claude", model: "opus", start: false });
    await m.create({ name: "df", agentId: "claude", start: false });
    await m.create({ name: "ol", agentId: "claude", start: false });
  }, (rs) => { for (const r of rs) if (r.name === "ol") { delete r.modelId; delete r.modelOverride; delete r.agentConfig; } });
  resetDefs();
  defs.claude!.defaultModelId = "haiku"; // 定義の既定が替わった後
  const b = await reboot(rows);
  const f = (n: string) => b.agentConfig.get(n)?.model;
  assert.equal(f("ex"), "opus");
  assert.deepEqual([view(b.mgr, "ex").modelId, view(b.mgr, "ex").modelSource], ["opus", "OVERRIDE"]);
  assert.equal(f("df"), "sonnet", "作った時の既定のまま");
  assert.deepEqual([view(b.mgr, "df").modelId, view(b.mgr, "df").modelSource, view(b.mgr, "df").modelListed], ["sonnet", "DEFAULT", true]);
  // 旧い記録は今の定義の既定で解決（起動の時に固定）
  assert.equal(f("ol"), "haiku", "旧い記録は今の定義の既定が起動の引数に載る");
  assert.deepEqual([view(b.mgr, "ol").modelId, view(b.mgr, "ol").modelSource], ["haiku", "DEFAULT"]);
  assert.ok(restoredLog(b, "ex") && restoredLog(b, "df"));
});

test("再起動: 一覧から消えたモデルでも、記録に起動の値が在れば今までの値で起動する（D115。表示は「一覧に無い」・消さず・眠らせず。可否は provider が判定する）", async () => {
  const rows = await seed(async (m) => {
    await m.create({ name: "bad", agentId: "claude", model: "opus", start: false });
    await m.create({ name: "good", agentId: "claude", model: "haiku", start: false });
  }, (rs) => { for (const r of rs) if (r.name === "bad") { r.modelId = "removed-model"; r.agentConfig = { ...(r.agentConfig ?? {}), model: "removed-model" }; } });
  const b = await reboot(rows);
  assert.ok(restoredLog(b, "bad"), "起動の値が在るので、一覧に無くても今までの値で起動する");
  assert.ok(restoredLog(b, "good"), "ほかの session の復帰は止めない");
  const v = view(b.mgr, "bad");
  assert.ok(v, "一覧には残る");
  assert.equal(v.modelListed, false);
  const saved = (await b.store.load()) as SavedSession[];
  const rec = saved.find((r) => r.name === "bad");
  assert.ok(rec, "記録は消さない");
  assert.notEqual(rec!.sleeping, true, "眠らせない");
  assert.ok(!b.logs.some((l) => /復帰失敗: bad/.test(l)));
  assert.equal(b.agentConfig.get("bad")?.model, "removed-model");
});

test("再起動: 旧い記録専用の値・一覧の無い JAI は、今までどおり起動する", async () => {
  const rows = await seed(async (m) => {
    await m.create({ name: "lg", agentId: "claude", start: false });
    await m.create({ name: "jj", agentId: "jai", start: false });
  }, (rs) => { for (const r of rs) if (r.name === "lg") { delete r.modelId; delete r.modelOverride; r.agentConfig = { model: "claude-legacy-x" }; } });
  const b = await reboot(rows);
  assert.ok(restoredLog(b, "lg"));
  assert.equal(b.agentConfig.get("lg")?.model, "claude-legacy-x");
  assert.ok(restoredLog(b, "jj"));
});

test("前の版が記録を書き直した後（agentConfig.model だけ替え・modelId の項目を落とす）の再起動", async () => {
  const rows = await seed(async (m) => {
    await m.create({ name: "p1", agentId: "claude", model: "opus", start: false });
    await m.create({ name: "p2", agentId: "claude", model: "opus", start: false });
  }, (rs) => {
    for (const r of rs) {
      if (r.name === "p1") r.agentConfig = { ...(r.agentConfig ?? {}), model: "haiku" }; // modelId は opus のまま
      if (r.name === "p2") { delete r.modelId; delete r.modelOverride; r.agentConfig = { ...(r.agentConfig ?? {}), model: "haiku" }; }
    }
  });
  const b = await reboot(rows);
  assert.ok(restoredLog(b, "p1") && restoredLog(b, "p2"));
  assert.equal(b.agentConfig.get("p2")?.model, "haiku", "modelId の無い記録は agentConfig の値");
  assert.equal(view(b.mgr, "p2").modelId, "haiku");
  assert.equal(b.agentConfig.get("p1")?.model, "haiku", "値が正（modelId は opus のまま食い違っても）");
  assert.equal(view(b.mgr, "p1").modelId, "haiku", "id も値に合わせて直る");
  assert.equal(view(b.mgr, "p1").modelListed, true);
});

test("modelId が在り agentConfig.model が無い記録（前の版が値だけ消した）は、定義の既定へ解決し直し、画面と起動の引数が一致する", async () => {
  const rows = await seed(async (m) => {
    await m.create({ name: "nv", agentId: "claude", model: "opus", start: false });
  }, (rs) => { for (const r of rs) if (r.name === "nv") { r.agentConfig = {}; delete r.agentConfig; } });
  assert.equal(rows.find((r) => r.name === "nv")?.modelId, "opus");
  const b = await reboot(rows);
  assert.ok(restoredLog(b, "nv"));
  const arg = b.agentConfig.get("nv")?.model;
  assert.equal(arg, "sonnet", "上書きは無かった物として既定（sonnet）");
  const v = view(b.mgr, "nv");
  assert.deepEqual([v.modelId, v.modelSource], ["sonnet", "DEFAULT"]);
  // 固定の保存は起動の裏で行う: 保存された事を条件に待つ
  let rec: SavedSession | undefined;
  for (let i = 0; i < 500; i++) {
    rec = ((await b.store.load()) as SavedSession[]).find((r) => r.name === "nv");
    if (rec?.modelId === "sonnet") break;
    await new Promise((r) => setImmediate(r));
  }
  assert.equal(rec?.modelId, "sonnet");
});

test("名前の形: 一覧の無い種類（JAI）は 200 文字・変わった文字（. _ [ ] -）の名前を値のまま通し・起こし直しても保つ。形が不正・201 文字は全ての種類で断る", async () => {
  resetDefs();
  const a = build();
  await a.mgr.create({ name: "j", agentId: "jai", start: false });
  await a.mgr.create({ name: "c", agentId: "claude", start: false });
  const odd = "m.o_d[1m]-x" + "y".repeat(189);
  assert.equal(odd.length, 200);
  await a.mgr.setModel("j", odd);
  assert.equal(a.agentConfig.get("j")?.model, odd);
  await a.mgr.setModel("j", "v1.5_[1m]-z");
  assert.equal(a.agentConfig.get("j")?.model, "v1.5_[1m]-z");
  for (const n of ["j", "c"]) {
    await assert.rejects(a.mgr.setModel(n, "m".repeat(201)), /長すぎる/);
    for (const bad of ["-x", "a b", "a;rm", "a\nb", "日本語"]) await assert.rejects(a.mgr.setModel(n, bad), /英数字と/, `${n}: ${JSON.stringify(bad)}`);
  }
  assert.equal(a.agentConfig.get("j")?.model, "v1.5_[1m]-z", "断った後も値は変わらない");
  // 再起動の後も保つ
  const rows = ((await a.store.load()) as SavedSession[]).concat((await a.agentStore.load()) as SavedSession[]);
  const b = await reboot(rows);
  assert.equal(b.agentConfig.get("j")?.model, "v1.5_[1m]-z");
  assert.ok(restoredLog(b, "j"));
});

test("再起動: 起動の値の形が壊れた記録は理由つきで断る・ほかの 2 件は復帰・記録は残り・起こし直しを繰り返さない・選び直すと起きる（D115 の例外）", async () => {
  for (const bad of ["   ", "--dangerously-skip-permissions", "opus\nsonnet", "a\u0000b", "x".repeat(201)]) {
    await Promise.all(["sessions.json", "agent-sessions.json"].map((f) => rm(join(dir, f), { force: true }))); // 前の組の記録を引かない
    const rows = await seed(async (m) => {
      await m.create({ name: "bad", agentId: "claude", model: "opus", start: false });
      await m.create({ name: "g1", agentId: "claude", model: "haiku", start: false });
      await m.create({ name: "g2", agentId: "claude", model: "sonnet", start: false });
    }, (rs) => { for (const r of rs) if (r.name === "bad") r.agentConfig = { ...(r.agentConfig ?? {}), model: bad }; });
    const b = await reboot(rows);
    assert.ok(!restoredLog(b, "bad"), "起動しない");
    assert.ok(restoredLog(b, "g1") && restoredLog(b, "g2"), "ほかの session の復帰は止めない");
    assert.equal(b.logs.filter((l) => /復帰失敗: bad/.test(l)).length, 1, "起こし直しを繰り返さない");
    const why = b.logs.find((l) => /復帰失敗: bad/.test(l))!;
    assert.match(why, /記録のモデルの値が壊れている/);
    assert.match(why, /選び直す/);
    assert.doesNotMatch(why, /[\u0000]/);
    assert.ok(!why.includes("x".repeat(41)), "値は 40 字まで");
    assert.ok(b.calls.every((c) => c !== "start:bad"), "提供元に渡さない");
    assert.ok(((await b.store.load()) as SavedSession[]).some((r) => r.name === "bad"), "記録は消さない");
    await b.mgr.setModel("bad", "opus", { restart: true });
    assert.notEqual(b.agentConfig.get("bad")?.model, bad, "選び直すと普通の値になる");
  }
});
