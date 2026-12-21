// D136: 起動の前のモデルの門（launchRefusal）は create と一時チャットも同じ。
// - create: 定義の既定が一覧に無く起動の値が決まらない時は、何も作らずに（記録・作業 dir・event・起動なし）理由つきで断る。
// - 一時チャット: canOpen は main の次の起動と同じ判定（modelRefusalNow = 今の記録の写しに pinModel → launchRefusal）。
// 本物の会話の supervisor + 偽の claude まで通す（偽の claude が受けた argv で起動の有無を見る）。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { parseConfig } from "../src/config.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { SessionModelError } from "../src/session-model.js";
import { type SavedSession, type SessionManager } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { createCore } from "../src/core.js";
import { createSessionTokens } from "../src/session-auth.js";
import { waitUntil } from "./helpers/wait-until.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-modelgateholes-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups.reverse()) await c().catch(() => {});
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});
type Def = { kind: string; name: string; defaultModelId?: string };
type Launch = { argv: string[]; pid: number };
let n = 0;
function world(defs: Record<string, Def>) {
  const dir = join(ROOT, `w${++n}`);
  const ws = join(dir, "ws");
  const argvLog = join(dir, "argv.log");
  const config = parseConfig({ workspace: ws, projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const logs: string[] = [];
  const events: { reason: string; name?: string }[] = [];
  const log = (m: string) => void logs.push(m);
  let mgr!: SessionManager;
  const sup = createRemoteControlSupervisor({
    config, log,
    spawnImpl: () => { throw new Error("端末の道の起動はしない"); },
    memoryOf: (name) => mgr.memoryOf(name),
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
  });
  mgr = createSessionManager({
    config, supervisor: sup,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log),
    agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), log),
    centerStore: createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), log),
    log, waitMs: 0, tempGateUrl: () => "http://127.0.0.1:9/gate",
    events: { publish: (e: { reason: string; name?: string }) => void events.push(e) },
    namedAgentInfo: (id: string) => defs[id] ?? null,
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_ARGV_LOG: argvLog } },
  } as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => { for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {}); await sup.shutdown(); });
  const launches = (): Launch[] => (existsSync(argvLog) ? readFileSync(argvLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Launch) : []);
  const savedNames = (): string[] => (existsSync(join(dir, "sessions.json")) ? (JSON.parse(readFileSync(join(dir, "sessions.json"), "utf8")) as { name: string }[]).map((r) => r.name) : []);
  return { mgr, launches, logs, events, ws, savedNames };
}
const UNLISTED = /一覧に無いので起動しない/;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (const start of [undefined, false] as const) {
  test(`D136 create（start: ${String(start)}）: 定義の既定が一覧に無い時は、何も作らずに理由つきで断る（記録・作業 dir・event・起動なし）`, async () => {
    const w = world({ claude: { kind: "claude", name: "claude", defaultModelId: "removed-model" } });
    const err = await w.mgr.create({ name: "a", ...(start === false ? { start } : {}) } as never).then(() => null, (e: unknown) => e);
    assert.ok(err instanceof SessionModelError, `理由つきで断る: ${String(err)}`);
    assert.equal(err.code, "unknown_model");
    assert.match(err.message, UNLISTED);
    assert.match(err.message, /エージェントの設定で既定のモデルを選び直すか、作る時にモデルを選ぶ/);
    assert.doesNotMatch(err.message, /session の設定/);
    // 起動しない（遅れて起きる物も無い）
    await wait(300);
    assert.equal(w.launches().length, 0, `起動した: ${JSON.stringify(w.launches())}`);
    assert.equal(w.mgr.list().some((s) => s.name === "a"), false, "一覧に残さない");
    assert.equal(w.savedNames().includes("a"), false, "記録を残さない");
    assert.equal(existsSync(join(w.ws, "a")), false, "作業 dir を作らない");
    assert.deepEqual(w.events.filter((e) => e.name === "a"), [], "event を出さない");
  });
}

test("D136 の比べ: 定義の既定が一覧に無くても、一覧に在るモデルを明示した create は作って、その値で起動する", async () => {
  const w = world({ claude: { kind: "claude", name: "claude", defaultModelId: "removed-model" } });
  await w.mgr.create({ name: "a", model: "sonnet" });
  const l = await waitUntil("起動する", () => w.launches()[0], { state: () => [w.mgr.list().map((x) => [x.name, x.state, x.lastError]), w.logs.slice(-5)] });
  const i = l.argv.indexOf("--model");
  assert.ok(i >= 0 && l.argv[i + 1], `--model が載る: ${JSON.stringify(l.argv)}`);
  assert.equal(w.mgr.list().find((x) => x.name === "a")?.modelId, "sonnet");
});

test("D136 の比べ: 明示で一覧に無いモデルを送った create も、何も作らずに理由つきで断る（unknown_model）", async () => {
  const w = world({ claude: { kind: "claude", name: "claude", defaultModelId: "removed-model" } });
  const err = await w.mgr.create({ name: "a", model: "removed-model" }).then(() => null, (e: unknown) => e);
  assert.ok(err instanceof SessionModelError && err.code === "unknown_model", String(err));
  assert.equal(w.savedNames().includes("a"), false);
  assert.equal(existsSync(join(w.ws, "a")), false);
});

/** 値の無い記録で動く main（作った時は定義に既定が無かった）。 */
async function runningWithoutValue() {
  const defs: Record<string, Def> = { claude: { kind: "claude", name: "claude" } };
  const w = world(defs);
  await w.mgr.create({ name: "a" });
  await waitUntil("main が起きる", () => (w.mgr.list().find((x) => x.name === "a")?.state === "connected" && w.launches().length >= 1 ? true : null), { state: () => [w.launches().length, w.mgr.list().map((x) => [x.state, x.lastError])] });
  assert.equal(w.launches()[0]!.argv.includes("--model"), false, "値の無い記録（--model 無し）で動く");
  return { ...w, defs };
}

test("D136 一時チャット: 値の無い記録で動く main の定義の既定が後で一覧から消えたら、main の次の起動と同じ理由で断る", async () => {
  const w = await runningWithoutValue();
  w.defs.claude!.defaultModelId = "removed-model";
  const r = (await w.mgr.temp!.open("a")) as { ok?: boolean; reason?: string };
  await w.mgr.temp!.close("a").catch(() => {});
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.match(String(r.reason), UNLISTED, JSON.stringify(r));
  assert.equal(w.launches().length, 1, "main の 1 回だけ（一時チャットを起こさない）");
});

test("D136 一時チャットの比べ: 同じ状態で main を止めて start すると、同じ理由で断る", async () => {
  const w = await runningWithoutValue();
  w.defs.claude!.defaultModelId = "removed-model";
  await w.mgr.stop("a");
  await assert.rejects(async () => w.mgr.start("a"), UNLISTED);
  assert.equal(w.launches().length, 1);
});
