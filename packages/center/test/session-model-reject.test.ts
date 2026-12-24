// #13: 画面に出るモデル（一覧: modelId・modelLabel・modelListed・modelSource）と、実際に起動した claude の --model（偽の claude が受けた argv）が一致する事を、
// 本物の会話の supervisor + 偽の claude まで通して確かめる。center を作り直した後（restore）の表示と、次の起動の引数も並べる。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { parseConfig } from "../src/config.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { type SavedSession, type SessionManager } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { createCore } from "../src/core.js";
import { createSessionTokens } from "../src/session-auth.js";
import { catalogFor, catalogRefreshIdle, refreshCodexCatalog, resetCatalogsForTest } from "../src/agent-catalogs.js";
import { descriptorOf } from "../src/agents/registry.js";
import { waitUntil } from "./helpers/wait-until.js";
import { execute, parse } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";
import type { GraphqlContext } from "../src/graphql/context.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-modelreject-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("../../agent-bridge/test/plugins/codex/fixtures/fake-interactive-app-server.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups.reverse()) await c().catch(() => {});
  rmSync(ROOT, { recursive: true, force: true });
});

type Def = { kind: string; name: string; defaultModelId?: string };
type View = { modelId: string | null; modelLabel: string | null; modelListed: boolean | null; modelSource: string | null };
type Launch = { argv: string[]; pid: number };

const codexD = descriptorOf("codex")!;
const realCodexProbe = codexD.probe;
codexD.probe = async () => ({ ok: true, path: "/fake/codex", source: "config" });
after(() => { codexD.probe = realCodexProbe; });
let n = 0;
/** 1 つの center。center を作り直す時は同じ dir・定義で newCenter を呼ぶ（記録は file に残る）。 */
function world(defs: Record<string, Def> = { claude: { kind: "claude", name: "claude", defaultModelId: "sonnet" }, "a-c2": { kind: "claude", name: "claude2", defaultModelId: "haiku" }, codex: { kind: "codex", name: "codex", defaultModelId: "gpt-6.3-astra" } }) {
  const dir = join(ROOT, `w${++n}`);
  const argvLog = join(dir, "argv.log");
  const codexLog = join(dir, "codex.log");
  let closeCur: () => Promise<unknown> = async () => {};
  const build = () => {
    const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs") }, join(dir, "c.json"));
    const log = () => {};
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
      namedAgentInfo: (id: string) => defs[id] ?? null,
      conversation: { claudePath: process.execPath, prefixArgs: [FAKE], codexPath: process.execPath, codexPrefixArgs: [FAKE_CODEX], env: { FAKE_LOG: codexLog, FAKE_ARGV_LOG: argvLog, FAKE_SLOW_MARK: "SLOW", FAKE_SLOW_MS: "3000" } },
    } as Parameters<typeof createSessionManager>[0]);
    // center の終了の再現: 実際の終了（supervisor.shutdown）は止めた印を残さない。mgr.stop は利用者の stop（D149 で印を残す）なので、止めた後に印を外して「終了しただけ」の記録にする
    const close = async () => {
      for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {});
      await sup.shutdown();
      for (const f of ["sessions.json", "agent-sessions.json"]) {
        const p = join(dir, f);
        if (!existsSync(p)) continue;
        const rows = JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>[];
        for (const r of rows) delete r.userStopped;
        writeFileSync(p, JSON.stringify(rows));
      }
    };
    cleanups.push(close);
    closeCur = close;
    return mgr;
  };
  const launches = (): Launch[] => (existsSync(argvLog) ? readFileSync(argvLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Launch) : []);
  /** center を作り直す: 古い center を閉じ、同じ記録で新しい center を作って restore（起きていた物は起動し直される） */
  const rebuild = async () => {
    await closeCur();
    const m = build();
    await m.restore?.();
    return m;
  };
  /** 閉じた center の記録を書き換えてから作り直す（旧い版の記録の再現） */
  const rebuildWith = async (edit: (rows: Record<string, unknown>[]) => void, file = "sessions.json") => {
    await closeCur();
    const f = join(dir, file);
    const rows = JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown>[];
    edit(rows);
    writeFileSync(f, JSON.stringify(rows));
    const m = build();
    await m.restore?.();
    return m;
  };
  type CodexRec = { spawn?: number; argv?: string[]; method?: string; params?: { model?: string | null } };
  const codexRecs = (): CodexRec[] => (existsSync(codexLog) ? readFileSync(codexLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as CodexRec) : []);
  /** 偽の codex の app-server が受けた thread/start（再開は thread/resume）の model（起動ごと）と turn/start の model（発言ごと） */
  const codexThreadModels = () => codexRecs().filter((r) => (r.method === "thread/start" || r.method === "thread/resume")).map((r) => r.params?.model ?? null);
  const codexTurnModels = () => codexRecs().filter((r) => r.method === "turn/start").map((r) => r.params?.model ?? null);
  return { defs, build, rebuild, rebuildWith, launches, codexRecs, codexThreadModels, codexTurnModels };
}
const modelArg = (l: Launch | undefined): string | null => {
  if (!l) return null;
  const i = l.argv.indexOf("--model");
  return i >= 0 ? l.argv[i + 1]! : null;
};
const view = (m: SessionManager, name: string): View => {
  const s = m.list().find((x) => x.name === name) as unknown as View | undefined;
  assert.ok(s, `session ${name}`);
  return { modelId: s.modelId, modelLabel: s.modelLabel, modelListed: s.modelListed, modelSource: s.modelSource };
};
const connected = (m: SessionManager, name: string) => m.list().find((x) => x.name === name)?.state === "connected";

/** 起動を数えて、最後の起動の --model を返す */
async function lastLaunch(w: ReturnType<typeof world>, count: number): Promise<Launch> {
  return waitUntil(`起動が ${count} 回になる`, () => (w.launches().length >= count ? w.launches()[count - 1] : null), { state: () => w.launches().length });
}
// codex: 実際 = 偽の app-server が受けた thread/start の model（起動ごと）と turn/start の model（発言ごと）
/** 取り直した一覧（固定の一覧に別のモデルを足す）を入れる */
async function extendCodexCatalog(extra: string[]): Promise<void> {
  const fixed = catalogFor("codex")!;
  const extended = { ...fixed, models: [...fixed.models, ...extra.map((id) => ({ ...fixed.models[0]!, id, label: id, value: id }))] };
  refreshCodexCatalog({ codexPath: "/x/codex", now: () => 1, connect: (async () => ({ catalog: extended })) as never });
  await catalogRefreshIdle();
}
const codexIds = (): string[] => (catalogFor("codex")?.models ?? []).map((m) => m.id);
const codexShown = (m: SessionManager, name: string) => { const v = view(m, name); return [v.modelId, v.modelSource, v.modelListed]; };
const codexStarted = (w: ReturnType<typeof world>, count: number) => waitUntil(`codex の thread/start が ${count} 回`, () => (w.codexThreadModels().length >= count ? true : null), { state: () => w.codexRecs().map((r) => r.method ?? "spawn") });
/** 発言を 1 回送り、偽の codex が turn/start で受けた model を返す */
async function codexTurn(w: ReturnType<typeof world>, m: SessionManager, name: string): Promise<string | null> {
  const before = w.codexTurnModels().length;
  await waitUntil("codex が接続", () => connected(m, name));
  assert.equal(await m.conversationSend?.(name, "MODEL"), true);
  await waitUntil("turn/start を受けた", () => (w.codexTurnModels().length > before ? true : null), { state: () => w.codexRecs().map((r) => r.method ?? "spawn") });
  return w.codexTurnModels()[before] ?? null;
}

const pidOf = (m: SessionManager, name: string) => m.list().find((x) => x.name === name)?.pid ?? null;
const settle = (w: ReturnType<typeof world>, m: SessionManager, name: string, count: number) =>
  waitUntil(`起動 ${count} 回目で接続`, () => (w.launches().length === count && connected(m, name) && pidOf(m, name) === w.launches()[count - 1]!.pid ? true : null), { state: () => [w.launches().length, m.list().map((x) => [x.state, x.pid])] });

const eventsOf = (m: SessionManager, name: string) => (m.conversationOf?.(name)?.hub.page(name, { latest: true }, 200).events ?? []) as unknown as Record<string, unknown>[];
const dump = (m: SessionManager, name: string) => JSON.stringify({ ev: eventsOf(m, name).map((e) => [e.kind, e.level, e.code, e.text ?? e.reason ?? e.result]), st: m.list().filter((x) => x.name === name).map((x) => [x.state, x.activity, (x as any).sleepReason, x.lastError]) });


const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errNotices = (m: SessionManager, name: string) => eventsOf(m, name).filter((e) => e.kind === "notice" && e.level === "error");
const userMsgs = (m: SessionManager, name: string) => eventsOf(m, name).filter((e) => e.kind === "user_message").map((e) => e.text);
const stateOf = (m: SessionManager, name: string) => m.list().find((x) => x.name === name)?.state;

// 提供元が断った時の理由が利用者に見える事（#13）。偽の codex の FAKE_REJECT_MODEL・FAKE_REJECT_TURN_MODEL、偽の claude の FAKE_REJECT_MODEL・FAKE_REJECT_MODE=exit
test("codex thread/start を断られる: 理由の notice が 1 件（提供元の文）・state は error で起こし直しを繰り返さない・一覧の物へ替えると次の送信で普通に動く", async () => {
  resetCatalogsForTest();
  after(() => resetCatalogsForTest());
  await extendCodexCatalog(["gpt-x1"]);
  const w = world();
  process.env.FAKE_REJECT_MODEL = "gpt-x1";
  try {
    const mgr = w.build();
    await mgr.create({ name: "c", agentId: "codex", model: "gpt-x1" });
    await waitUntil("state が error", () => (stateOf(mgr, "c") === "error" ? true : null), { state: () => dump(mgr, "c") });
    const ns = errNotices(mgr, "c");
    assert.equal(ns.length, 1, dump(mgr, "c"));
    assert.match(String(ns[0]!.text), /model gpt-x1 is not available/);
    assert.match(String(mgr.list().find((x) => x.name === "c")?.lastError), /model gpt-x1 is not available/);
    // 送れない（false）。発言は会話に積まれない = 送れなかった事が呼んだ側に分かる
    assert.equal(await mgr.conversationSend?.("c", "MODEL"), false);
    await wait(500);
    assert.equal(w.codexThreadModels().length, 1, "起こし直しを繰り返さない");
    assert.equal(stateOf(mgr, "c"), "error");
    assert.equal(errNotices(mgr, "c").length, 1);
    // 一覧の物へ替える → 次の送信で普通に動く
    await mgr.setModel("c", "gpt-6.3-astra", { restart: true, interrupt: true });
    assert.equal(await codexTurn(w, mgr, "c"), "gpt-6.3-astra");
    assert.deepEqual(w.codexThreadModels(), ["gpt-x1", "gpt-6.3-astra"]);
    assert.deepEqual(userMsgs(mgr, "c"), ["MODEL"]);
  } finally { delete process.env.FAKE_REJECT_MODEL; }
});

test("codex turn/start を断られる: 理由の notice が 1 件（提供元の文）・発言は残る・session は動いたまま・替えた後の送信は普通に動く", async () => {
  resetCatalogsForTest();
  after(() => resetCatalogsForTest());
  await extendCodexCatalog(["gpt-x1"]);
  const w = world();
  process.env.FAKE_REJECT_TURN_MODEL = "gpt-x1";
  try {
    const mgr = w.build();
    await mgr.create({ name: "c", agentId: "codex", model: "gpt-x1" });
    await codexStarted(w, 1);
    await waitUntil("codex が接続", () => connected(mgr, "c"));
    assert.equal(await mgr.conversationSend?.("c", "MODEL"), true);
    await waitUntil("断りの notice", () => (errNotices(mgr, "c").length >= 1 ? true : null), { state: () => dump(mgr, "c") });
    await wait(300);
    const ns = errNotices(mgr, "c");
    assert.equal(ns.length, 1, dump(mgr, "c"));
    assert.equal(ns[0]!.code, "turn_start_failed");
    assert.match(String(ns[0]!.text), /model gpt-x1 is not available/);
    assert.deepEqual(userMsgs(mgr, "c"), ["MODEL"], "発言は消えない");
    assert.equal(w.codexThreadModels().length, 1, "起こし直さない");
    await mgr.setModel("c", "gpt-6.3-astra", { restart: true, interrupt: true });
    assert.equal(await codexTurn(w, mgr, "c"), "gpt-6.3-astra");
    assert.deepEqual(userMsgs(mgr, "c"), ["MODEL", "MODEL"]);
    assert.equal(errNotices(mgr, "c").length, 1);
  } finally { delete process.env.FAKE_REJECT_TURN_MODEL; }
});

test("claude 起動後の最初の turn が「モデルが無い」の error の result: 理由（提供元の文）は turn_end の reason に残る・発言は消えない・起こし直さない・替えると次の送信で普通に動く", async () => {
  const w = world();
  process.env.FAKE_REJECT_MODEL = "sonnet";
  try {
    const mgr = w.build();
    await mgr.create({ name: "a" });
    await settle(w, mgr, "a", 1);
    assert.equal(await mgr.conversationSend?.("a", "hello"), true);
    const te = () => eventsOf(mgr, "a").filter((e) => e.kind === "turn_end");
    await waitUntil("turn_end", () => (te().length >= 1 ? true : null), { state: () => dump(mgr, "a") });
    assert.equal(te().length, 1);
    assert.equal(te()[0]!.result, "error");
    assert.equal(te()[0]!.reason, "model_refused:not_found", "D122: 提供元の文は reason に載せない（種類の token だけ）");
    assert.deepEqual(userMsgs(mgr, "a"), ["hello"]);
    assert.equal(w.launches().length, 1, "起こし直さない");
    delete process.env.FAKE_REJECT_MODEL;
    await mgr.setModel("a", "opus", { restart: true, interrupt: true });
    await settle(w, mgr, "a", 2);
    assert.equal(modelArg(w.launches()[1]), "opus");
    assert.equal(await mgr.conversationSend?.("a", "again"), true);
    await waitUntil("成功の turn_end", () => (te().some((e) => e.result === "success") ? true : null), { state: () => dump(mgr, "a") });
    assert.deepEqual(userMsgs(mgr, "a"), ["hello", "again"]);
  } finally { delete process.env.FAKE_REJECT_MODEL; }
});

test("claude 起動そのものが失敗: notice 1 件・state は error・起こし直しを繰り返さない・替えると次の送信で普通に動く", async () => {
  const w = world();
  process.env.FAKE_REJECT_MODEL = "sonnet"; process.env.FAKE_REJECT_MODE = "exit";
  try {
    const mgr = w.build();
    await mgr.create({ name: "a" });
    await waitUntil("state が error", () => (stateOf(mgr, "a") === "error" ? true : null), { state: () => dump(mgr, "a") });
    assert.equal(errNotices(mgr, "a").length, 1, dump(mgr, "a"));
    assert.match(String(mgr.list().find((x) => x.name === "a")?.lastError), /起動失敗/);
    assert.equal(await mgr.conversationSend?.("a", "hello"), false);
    await wait(500);
    assert.equal(w.launches().length, 1, "起こし直しを繰り返さない");
    assert.equal(errNotices(mgr, "a").length, 1);
    delete process.env.FAKE_REJECT_MODEL; delete process.env.FAKE_REJECT_MODE;
    await mgr.setModel("a", "opus", { restart: true, interrupt: true });
    await settle(w, mgr, "a", 2);
    assert.equal(modelArg(w.launches()[1]), "opus");
    assert.equal(await mgr.conversationSend?.("a", "again"), true);
    await waitUntil("返事", () => (eventsOf(mgr, "a").some((e) => e.kind === "turn_end" && e.result === "success") ? true : null), { state: () => dump(mgr, "a") });
  } finally { delete process.env.FAKE_REJECT_MODEL; delete process.env.FAKE_REJECT_MODE; }
});

// ---- 2: 一時チャットのモデル = 親と同じ（session の manager の temp.open で、本物の起動の組み立て → temp-launch → 偽の claude が受けた --model）----
const openTemp = async (w: ReturnType<typeof world>, m: SessionManager, name: string) => {
  const before = w.launches().length;
  const r = await m.temp!.open(name);
  assert.equal((r as { ok?: boolean }).ok, true, JSON.stringify(r));
  const l = await lastLaunch(w, before + 1);
  assert.ok(l.argv.includes("--session-id") || l.argv.includes("--model"), JSON.stringify(l.argv));
  await m.temp!.close(name);
  return modelArg(l);
};
const parentLaunch = (w: ReturnType<typeof world>, n: number) => modelArg(w.launches()[n - 1]);

test("一時チャットのモデル: setModel・既定に戻す・エージェントの切り替え・一覧に無い旧い値の後に開くと、親の表示・親の次の起動と同じ", async () => {
  const w = world();
  let mgr = w.build();
  await mgr.create({ name: "a" });
  await settle(w, mgr, "a", 1);
  assert.equal(await openTemp(w, mgr, "a"), "sonnet");
  await mgr.setModel("a", "opus", { restart: true, interrupt: true });
  await settle(w, mgr, "a", 3);
  assert.equal(view(mgr, "a").modelId, "opus");
  assert.equal(await openTemp(w, mgr, "a"), "opus");
  await mgr.setModel("a", null, { restart: true, interrupt: true });
  await settle(w, mgr, "a", 5);
  assert.equal(view(mgr, "a").modelId, "sonnet");
  assert.equal(await openTemp(w, mgr, "a"), "sonnet");
  await mgr.setAgent("a", "a-c2", { refusal: () => null });
  await waitUntil("起動し直して接続", () => (connected(mgr, "a") && w.launches().length >= 7 ? true : null), { state: () => [w.launches().length, m2(mgr)] });
  assert.equal(view(mgr, "a").modelId, "haiku");
  assert.equal(await openTemp(w, mgr, "a"), "haiku");
  // 一覧に無い旧い値
  mgr = await w.rebuildWith((rows) => { for (const r of rows) { delete r.modelId; delete r.modelOverride; r.agentConfig = { model: "claude-legacy-x" }; } });
  await waitUntil("接続", () => (connected(mgr, "a") ? true : null));
  const n = w.launches().length;
  assert.equal(parentLaunch(w, n), "claude-legacy-x");
  assert.equal(await openTemp(w, mgr, "a"), "claude-legacy-x");
});

const m2 = (m: SessionManager) => m.list().map((x) => [x.name, x.state]);

test("一時チャットのモデル: 親が作業中でも、親と同じ値で開ける。眠っている間は開けない（断りの文が出る）", async () => {
  const w = world();
  const mgr = w.build();
  await mgr.create({ name: "a", model: "opus" });
  await settle(w, mgr, "a", 1);
  assert.equal(await mgr.conversationSend?.("a", "SLOW work"), true);
  await waitUntil("working", () => mgr.list()[0]!.activity === "working");
  assert.equal(await openTemp(w, mgr, "a"), "opus");
  await mgr.sleep("a");
  const r = await mgr.temp!.open("a");
  assert.equal((r as { ok?: boolean }).ok, false, JSON.stringify(r));
});

// ---- #13 追補・D118: claude の断りの理由は、提供元の文を出さず、決まった文と理由の種類だけが lastError・起動失敗の理由に出る（2 重にしない） ----
const FIXED = "claude がモデル「sonnet」を使えないと答えた（見つからない）。session の設定でモデルを選び直す";
/** GraphQL の sessions { lastError }（resolver まで通す） */
const gqlLastError = async (m: SessionManager, name: string): Promise<string> => {
  const r = (await execute({ schema: buildSchema(), document: parse("{ sessions { sessions { name lastError } } }"), contextValue: { services: { sessions: m }, launcher: false, client: { kind: "desktop", id: "d1" } } as unknown as GraphqlContext })) as { data?: { sessions: { sessions: { name: string; lastError: string | null }[] } }; errors?: unknown };
  assert.ok(r.data, JSON.stringify(r.errors));
  return String(r.data.sessions.sessions.find((x) => x.name === name)?.lastError ?? "");
};
const countOf = (t: string, x: string) => t.split(x).length - 1;
const SECRETS = "\nANTHROPIC_API_KEY=sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWX token=abcd1234 Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig https://example.com/x?k=1";
const lastErrorOf = (m: SessionManager, name: string) => String(m.list().find((x) => x.name === name)?.lastError ?? "");
const noLeak = (t: string) => assert.doesNotMatch(t, /sk-ant|ABCDEFGHIJKLMNOP|abcd1234|eyJhbGci|example\.com/);

test("claude 最初の turn が error の result: lastError は決まった文だけ（提供元の文は出ない）・会話は turn_end の 1 回だけ（notice を足さない）・選び直すと動く", async () => {
  const w = world();
  process.env.FAKE_REJECT_MODEL = "sonnet"; process.env.FAKE_REJECT_EXTRA = SECRETS;
  try {
    const mgr = w.build();
    await mgr.create({ name: "a" });
    await settle(w, mgr, "a", 1);
    assert.equal(await mgr.conversationSend?.("a", "hello"), true);
    await waitUntil("turn_end の error", () => (eventsOf(mgr, "a").some((e) => e.kind === "turn_end" && e.result === "error") ? true : null), { state: () => dump(mgr, "a") });
    // D122: result 行の文は種類の token（model_refused:*）になり、center が決まった文にする。提供元の文・秘密は出ない
    const le = lastErrorOf(mgr, "a");
    assert.equal(le, FIXED);
    assert.doesNotMatch(le, /issue with|selected model|may not exist|access/);
    assert.equal(await gqlLastError(mgr, "a"), FIXED, "GraphQL の lastError");
    assert.doesNotMatch(le, /[\r\n\u0000-\u001f]/);
    noLeak(le);
    assert.equal(errNotices(mgr, "a").length, 0, "会話に notice を足さない（turn_end の reason が見える。2 重にしない）");
    assert.equal(eventsOf(mgr, "a").filter((e) => e.kind === "turn_end" && e.result === "error").length, 1);
    assert.equal(w.launches().length, 1);
    delete process.env.FAKE_REJECT_MODEL; delete process.env.FAKE_REJECT_EXTRA;
    await mgr.setModel("a", "opus", { restart: true, interrupt: true });
    await settle(w, mgr, "a", 2);
    assert.equal(await mgr.conversationSend?.("a", "again"), true);
    await waitUntil("成功", () => (eventsOf(mgr, "a").some((e) => e.kind === "turn_end" && e.result === "success") ? true : null), { state: () => dump(mgr, "a") });
    assert.doesNotMatch(lastErrorOf(mgr, "a"), /claude がモデル/);
  } finally { delete process.env.FAKE_REJECT_MODEL; delete process.env.FAKE_REJECT_EXTRA; }
});

test("claude 起動してすぐ終わる: notice 1 件・lastError ともに決まった文が 1 回ずつ（提供元の文は出ない）・選び直すと動く", async () => {
  const w = world();
  process.env.FAKE_REJECT_MODEL = "sonnet"; process.env.FAKE_REJECT_MODE = "exit"; process.env.FAKE_REJECT_EXTRA = SECRETS;
  try {
    const mgr = w.build();
    await mgr.create({ name: "a" });
    await waitUntil("state が error", () => (stateOf(mgr, "a") === "error" ? true : null), { state: () => dump(mgr, "a") });
    const ns = errNotices(mgr, "a");
    assert.equal(ns.length, 1, dump(mgr, "a"));
    for (const t of [String(ns[0]!.text), lastErrorOf(mgr, "a"), await gqlLastError(mgr, "a")]) {
      assert.match(t, /code=1/);
      noLeak(t);
      assert.doesNotMatch(t, /[\r\n]/);
    }
    for (const t of [String(ns[0]!.text), lastErrorOf(mgr, "a")]) {
      assert.equal(countOf(t, FIXED), 1, t);
      assert.doesNotMatch(t, /issue with|selected model|may not exist|access/);
    }
    delete process.env.FAKE_REJECT_MODEL; delete process.env.FAKE_REJECT_MODE; delete process.env.FAKE_REJECT_EXTRA;
    await mgr.setModel("a", "opus", { restart: true, interrupt: true });
    await settle(w, mgr, "a", 2);
    assert.equal(await mgr.conversationSend?.("a", "again"), true);
    await waitUntil("返事", () => (eventsOf(mgr, "a").some((e) => e.kind === "turn_end" && e.result === "success") ? true : null), { state: () => dump(mgr, "a") });
  } finally { delete process.env.FAKE_REJECT_MODEL; delete process.env.FAKE_REJECT_MODE; delete process.env.FAKE_REJECT_EXTRA; }
});
