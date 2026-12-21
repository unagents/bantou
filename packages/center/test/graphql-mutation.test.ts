import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createEventHub } from "../src/events.js";
import type { GraphqlContext, GraphqlServices } from "../src/graphql/context.js";
import { createGraphqlHandler } from "../src/graphql/server.js";
import { startHttpServer } from "../src/http.js";
import { createCenterServer } from "../src/server.js";
import { MAX_ATTACHMENT_BYTES } from "../src/attachments.js";
import { SLEEP_REFUSED_PREFIX } from "../src/resession.js";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";

const TOKEN = "test-token-0123456789";

type Call = [string, ...unknown[]];

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("rest")]);

/** SessionInfo（sessions.ts）の形。activity は内部の値（needs-input）で返し、GraphQL の enum（needs_input）に写る事を見る。 */
const info = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  path: `/w/${name}`,
  state: "connected",
  sleeping: false,
  pid: 1,
  sessionUrl: null,
  startedAt: null,
  source: "session",
  contextUsage: null,
  activity: "needs-input",
  activityAt: null,
  background: { subagents: 0, tasks: 0 },
  remote: { running: 0, waitingReply: 0 },
  instructions: false,
  auth: "ok",
  loginUrl: null,
  loginError: null,
  ...extra,
});

/** 起動直後の入力の停止中の session（test が入れる）。 */
const inputLocked = new Set<string>();

async function boot(over: Partial<Record<string, unknown>> = {}, workspace?: string) {
  const calls: Call[] = [];
  const rec =
    <T>(name: string, ret: T | ((...a: unknown[]) => T)) =>
    (...a: unknown[]): T => {
      calls.push([name, ...a]);
      return typeof ret === "function" ? (ret as (...a: unknown[]) => T)(...a) : ret;
    };
  const core = createCore({ inputLocked: (n) => inputLocked.has(n) });
  const events = createEventHub();
  const config = parseConfig({}, "/tmp/c.json");
  const sessions = {
    create: rec("create", async (i: unknown) => info((i as { name: string }).name)),
    update: rec("update", async (i: unknown) => info((i as { newName?: string; name: string }).newName ?? (i as { name: string }).name)),
    sleep: rec("sleep", async (n: unknown) => info(n as string, { sleeping: true, state: "stopped" })),
    wake: rec("wake", async (n: unknown) => info(n as string)),
    updateSettings: rec("updateSettings", async (n: unknown, p: unknown) => ({ name: n, settings: p })),
    updateCenterSettings: rec("updateCenterSettings", async (p: unknown) => ({ settings: p })),
    list: rec("list", () => [] as unknown[]),
    // restartSession は sessions の入口（stop → restartSession。印を消して wake / start(resume) を選ぶのは sessions 側。agent-swap-running の AP-STOP9 (e)）を通る
    restartSession: rec("restartSession", async (n: unknown) => info(n as string)),
    stop: rec("stop", async () => ({})),
    start: rec("start", async () => ({})),
    ...((over.sessions as object | undefined) ?? {}),
  };
  // session_sleep と同じ入口（resession.requestSleep）。引継ぎを頼んで受理して即返す形を返す
  const resession = {
    requestSleep: rec("requestSleep", async (n: unknown) => ({ name: n, state: "connected", accepted: true, sleeping: false, pending: true })),
  };
  const supervisor = {
    list: () => [],
    shutdown: async () => {},
    stop: rec("stop", async () => ({})),
    start: rec("start", async () => ({})),
  };
  const link = {};
  const remotes = { reply: rec("reply", async (i: unknown) => ({ ...(i as object), sent: true })) };
  const login = {
    start: rec("loginStart", async (n: unknown) => ({ name: n, loginUrl: "https://login.example/x" })),
    code: rec("loginCode", async (n: unknown, c: unknown) => ({ name: n, ok: c === "good", auth: c === "good" ? "ok" : "login_required", reason: c === "good" ? null : "invalid-code", error: c === "good" ? null : "Invalid code" })),
  };
  const services = {
    config,
    supervisor,
    link,
    remotes,
    sessions,
    resession,
    login,
    core,
    events,
    log: () => {},
    ...(workspace ? { workspace } : {}),
    ...over,
    sessions,
  } as unknown as GraphqlServices;
  const h = await startHttpServer({
    createServer: () => createCenterServer({ config, supervisor: services.supervisor, link: services.link, sessions: services.sessions, remotes: services.remotes }),
    graphql: createGraphqlHandler(services, () => {}),
    core,
    events,
    port: 0,
    bind: "127.0.0.1",
    token: TOKEN,
    log: () => {},
  });
  const url = `http://127.0.0.1:${h.port}/graphql`;
  const call = async (query: string, variables: Record<string, unknown> = {}) => {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ query, variables }) });
    return (await r.json()) as { data?: Record<string, any> | null; errors?: { message: string; extensions: { code: string } }[] };
  };
  return { h, core, calls, call, close: () => h.close() };
}

const only = (calls: Call[], name: string) => calls.filter((c) => c[0] === name);

test("createSession: sessions.create に name / path / settings を渡し、Session を返す（null の path は渡さない）", async () => {
  const t = await boot();
  try {
    const r = await t.call(
      `mutation($s: ProjectSettingsInput){ a: createSession(name:"a", path:"/p/a", settings:$s){ name activity path } b: createSession(name:"b", path:null){ name } }`,
      { s: { instructions: "hi", addDirs: ["/x"] } },
    );
    assert.equal(r.errors, undefined);
    // 内部の needs-input が GraphQL の enum needs_input で返る
    assert.deepEqual(r.data!.a, { name: "a", activity: "needs_input", path: "/w/a" });
    assert.deepEqual(only(t.calls, "create")[0][1], { name: "a", path: "/p/a", settings: { instructions: "hi", addDirs: ["/x"] } });
    assert.deepEqual(only(t.calls, "create")[1][1], { name: "b" });
  } finally {
    await t.close();
  }
});

test("createSession: 不正な名前は BAD_USER_INPUT で service を呼ばない", async () => {
  const t = await boot();
  try {
    const r = await t.call(`mutation{ createSession(name:"a/b"){ name } }`);
    assert.equal(r.errors![0].extensions.code, "BAD_USER_INPUT");
    assert.match(r.errors![0].message, /英数字と _ - のみ/);
    assert.equal(only(t.calls, "create").length, 0);
  } finally {
    await t.close();
  }
});

test("createSession: service の error は理由つきで返る（mask されない）", async () => {
  const t = await boot({ sessions: { create: async () => { throw new Error("同じ名前の session がある: a"); } } });
  try {
    const r = await t.call(`mutation{ createSession(name:"a"){ name } }`);
    assert.equal(r.errors![0].message, "同じ名前の session がある: a");
    assert.equal(r.errors![0].extensions.code, "OPERATION_FAILED");
  } finally {
    await t.close();
  }
});

test("updateSession: newName / path / move を渡す", async () => {
  const t = await boot();
  try {
    const r = await t.call(`mutation{ updateSession(name:"a", newName:"b", path:"/n", move:true){ name } }`);
    assert.deepEqual(r.data!.updateSession, { name: "b" });
    assert.deepEqual(only(t.calls, "update")[0][1], { name: "a", newName: "b", path: "/n", move: true });
    const bad = await t.call(`mutation{ updateSession(name:"a", newName:"x y"){ name } }`);
    assert.equal(bad.errors![0].extensions.code, "BAD_USER_INPUT");
    assert.equal(only(t.calls, "update").length, 1);
  } finally {
    await t.close();
  }
});

test("sleepSession: resession.requestSleep を通し（sessions.sleep は直接呼ばない）、受理して即返す形 { accepted, sleeping:false, pending:true } で返る", async () => {
  const t = await boot();
  try {
    const r = await t.call(`mutation{ sleepSession(name:"a"){ name state accepted sleeping pending } }`);
    assert.equal(r.errors, undefined);
    assert.deepEqual(r.data!.sleepSession, { name: "a", state: "connected", accepted: true, sleeping: false, pending: true });
    assert.deepEqual(only(t.calls, "requestSleep"), [["requestSleep", "a"]]);
    assert.equal(only(t.calls, "sleep").length, 0, "sessions.sleep を直接呼ばない");
  } finally {
    await t.close();
  }
});

test("sleepSession: acknowledgeUnknownBackground: true は requestSleep へ承知の印を渡す（省略・false は渡さない）", async () => {
  const t = await boot();
  try {
    const r = await t.call(`mutation{ sleepSession(name:"a", acknowledgeUnknownBackground: true){ name pending } }`);
    assert.equal(r.errors, undefined);
    assert.deepEqual(only(t.calls, "requestSleep"), [["requestSleep", "a", { acknowledgeUnknownBackground: true }]]);
    await t.call(`mutation{ sleepSession(name:"a", acknowledgeUnknownBackground: false){ name } }`);
    assert.deepEqual(only(t.calls, "requestSleep")[1], ["requestSleep", "a"]);
  } finally {
    await t.close();
  }
});

test("sleepSession: すでに眠っている時は { sleeping:true, pending:false } がそのまま返る", async () => {
  const t = await boot({ resession: { requestSleep: async (n: string) => ({ name: n, state: "stopped", accepted: true, sleeping: true, pending: false }) } });
  try {
    const r = await t.call(`mutation{ sleepSession(name:"a"){ name state accepted sleeping pending } }`);
    assert.deepEqual(r.data!.sleepSession, { name: "a", state: "stopped", accepted: true, sleeping: true, pending: false });
  } finally {
    await t.close();
  }
});

test("sleepSession: 断り（SLEEP_REFUSED_PREFIX つきの理由）は、MCP の session_sleep と同じ理由の文のまま OPERATION_FAILED の error で返る", async () => {
  const reason = SLEEP_REFUSED_PREFIX + "作業中は眠らせられない（turn・subagent・background が動いている。終わってから）";
  const t = await boot({ resession: { requestSleep: async () => { throw new Error(reason); } } });
  try {
    const r = await t.call(`mutation{ sleepSession(name:"a"){ name } }`);
    assert.equal(r.errors![0].message, reason);
    assert.equal(r.errors![0].extensions.code, "OPERATION_FAILED");
    assert.equal(r.data, null);
  } finally {
    await t.close();
  }
});

test("sleepSession: 名前の誤りは requestSleep を呼ばず BAD_USER_INPUT", async () => {
  const t = await boot();
  try {
    const r = await t.call(`mutation{ sleepSession(name:"a b"){ name } }`);
    assert.equal(r.errors![0].extensions.code, "BAD_USER_INPUT");
    assert.equal(only(t.calls, "requestSleep").length, 0);
  } finally {
    await t.close();
  }
});

test("wakeSession: sessions.wake を通し（MCP の session_wake と同じ。引継ぎの有無は wake が決める）、Session を返す", async () => {
  const t = await boot();
  try {
    const r = await t.call(`mutation{ wakeSession(name:"a"){ name sleeping } }`);
    assert.equal(r.errors, undefined);
    assert.deepEqual(r.data!.wakeSession, { name: "a", sleeping: false });
    assert.deepEqual(only(t.calls, "wake"), [["wake", "a"]]);
    assert.equal(only(t.calls, "requestSleep").length, 0);
  } finally {
    await t.close();
  }
});

test("stopSession: sessions.stop を通すだけ（引継ぎ・眠りは作らない。MCP の rc_stop と同じ）", async () => {
  const t = await boot();
  try {
    const r = await t.call(`mutation{ stopSession(name:"a") }`);
    assert.equal(r.errors, undefined);
    assert.equal(r.data!.stopSession, true);
    assert.deepEqual(only(t.calls, "stop"), [["stop", "a"]]);
    assert.equal(only(t.calls, "requestSleep").length, 0);
    assert.equal(only(t.calls, "sleep").length, 0);
  } finally {
    await t.close();
  }
});

test("stopSession: 止めた後は restartSession で起こせる（stop の後に start(resume)）", async () => {
  const t = await boot();
  try {
    await t.call(`mutation{ stopSession(name:"a") }`);
    const r = await t.call(`mutation{ restartSession(name:"a") }`);
    assert.equal(r.data!.restartSession, true);
    assert.deepEqual(t.calls.map((c) => c[0]), ["stop", "stop", "restartSession"]);
  } finally {
    await t.close();
  }
});

test("updateSessionSettings: null は項目の削除として渡り、memory / mcpServers も拒否しない（決定 6）", async () => {
  const t = await boot();
  try {
    const r = await t.call(
      `mutation($s: ProjectSettingsInput!){ updateSessionSettings(name:"a", settings:$s){ instructions memory mcpServers } }`,
      { s: { instructions: null, memory: { type: "http", url: "http://m" }, mcpServers: { x: { command: "c" } } } },
    );
    assert.equal(r.errors, undefined);
    assert.deepEqual(only(t.calls, "updateSettings")[0].slice(1), ["a", { instructions: null, memory: { type: "http", url: "http://m" }, mcpServers: { x: { command: "c" } } }]);
    assert.deepEqual(r.data!.updateSessionSettings, { instructions: null, memory: { type: "http", url: "http://m" }, mcpServers: { x: { command: "c" } } });
  } finally {
    await t.close();
  }
});

test("updateSessionSettings: instructions の上限（16000 文字）は MCP の道具と同じ検査で断る", async () => {
  const t = await boot();
  try {
    const r = await t.call(`mutation($s: ProjectSettingsInput!){ updateSessionSettings(name:"a", settings:$s){ instructions } }`, { s: { instructions: "x".repeat(16001) } });
    assert.equal(r.errors![0].extensions.code, "BAD_USER_INPUT");
    assert.equal(only(t.calls, "updateSettings").length, 0);
  } finally {
    await t.close();
  }
});

test("updateCenterSettings: sessions.updateCenterSettings に渡し、settings を返す", async () => {
  const t = await boot();
  try {
    const r = await t.call(`mutation{ updateCenterSettings(settings:{ outputStyle:"s", addDirs:null }){ outputStyle addDirs } }`);
    assert.equal(r.errors, undefined);
    assert.deepEqual(only(t.calls, "updateCenterSettings")[0][1], { outputStyle: "s", addDirs: null });
    assert.deepEqual(r.data!.updateCenterSettings, { outputStyle: "s", addDirs: null });
  } finally {
    await t.close();
  }
});

test("updateCenterSettings（workerArgs）: 書いた文字のまま渡して返す。閉じていない引用符は error で sessions を呼ばない", async () => {
  const t = await boot();
  try {
    const text = `--settings '{"a":1}' --verbose`;
    const r = await t.call(`mutation($s: CenterSettingsInput!){ updateCenterSettings(settings:$s){ workerArgs } }`, { s: { workerArgs: text } });
    assert.equal(r.errors, undefined);
    assert.deepEqual(only(t.calls, "updateCenterSettings")[0][1], { workerArgs: text });
    assert.deepEqual(r.data!.updateCenterSettings, { workerArgs: text });
    const bad = await t.call(`mutation($s: CenterSettingsInput!){ updateCenterSettings(settings:$s){ workerArgs } }`, { s: { workerArgs: "--settings '{" } });
    assert.ok(bad.errors && bad.errors.length > 0);
    assert.equal(only(t.calls, "updateCenterSettings").length, 1);
  } finally {
    await t.close();
  }
});

test("updateCenterSettings: guardrailSchemas を MCP の center_settings_update と同じ検査で通す（名前・templates の path・形）", async () => {
  const t = await boot();
  try {
    const ok = { "openspec-x.1": { schema: "name: x\n", templates: { "a/b.md": "# t" } }, gone: null };
    const r = await t.call(`mutation($s: CenterSettingsInput!){ updateCenterSettings(settings:$s){ guardrailSchemas } }`, { s: { guardrailSchemas: ok } });
    assert.equal(r.errors, undefined);
    assert.deepEqual(only(t.calls, "updateCenterSettings")[0][1], { guardrailSchemas: ok });
    assert.deepEqual(r.data!.updateCenterSettings, { guardrailSchemas: ok });
    // templates 省略・guardrailSchemas 全部削除（null）も通る
    const omit = await t.call(`mutation{ a: updateCenterSettings(settings:{ guardrailSchemas:{ s:{ schema:"y" } } }){ guardrailSchemas } b: updateCenterSettings(settings:{ guardrailSchemas:null }){ guardrailSchemas } }`);
    assert.equal(omit.errors, undefined);
    assert.equal(only(t.calls, "updateCenterSettings").length, 3);
    // 名前の規則・templates の path・schema の型の誤りは service に渡さず BAD_USER_INPUT
    const before = only(t.calls, "updateCenterSettings").length;
    for (const bad of [{ "-x": { schema: "y" } }, { "a b": { schema: "y" } }, { s: { schema: 1 } }, { s: { schema: "y", templates: { "../x": "z" } } }, { s: { schema: "y", templates: { "/abs": "z" } } }, { s: { schema: "y", templates: { a: 1 } } }]) {
      const e = await t.call(`mutation($s: CenterSettingsInput!){ updateCenterSettings(settings:$s){ guardrailSchemas } }`, { s: { guardrailSchemas: bad } });
      assert.equal(e.errors![0].extensions.code, "BAD_USER_INPUT", JSON.stringify(bad));
    }
    assert.equal(only(t.calls, "updateCenterSettings").length, before);
  } finally {
    await t.close();
  }
});

test("startSessionLogin / submitSessionLoginCode: login に渡す。コード不正は error でなく ok:false で返る", async () => {
  const t = await boot();
  try {
    const s = await t.call(`mutation{ startSessionLogin(name:"a"){ name loginUrl } }`);
    assert.deepEqual(s.data!.startSessionLogin, { name: "a", loginUrl: "https://login.example/x" });
    const ok = await t.call(`mutation{ submitSessionLoginCode(name:"a", code:"good"){ ok auth error } }`);
    assert.deepEqual(ok.data!.submitSessionLoginCode, { ok: true, auth: "ok", error: null });
    const ng = await t.call(`mutation{ submitSessionLoginCode(name:"a", code:"bad"){ ok auth error reason } }`);
    assert.equal(ng.errors, undefined);
    assert.deepEqual(ng.data!.submitSessionLoginCode, { ok: false, auth: "login_required", error: "Invalid code", reason: "invalid_code" });
    // コードの形が違えば断る
    const bad = await t.call(`mutation{ submitSessionLoginCode(name:"a", code:"a b"){ ok } }`);
    assert.equal(bad.errors![0].extensions.code, "BAD_USER_INPUT");
    assert.equal(only(t.calls, "loginCode").length, 2);
  } finally {
    await t.close();
  }
});

test("startSessionLogin: login が無い center は理由つきの error", async () => {
  const t = await boot({ login: undefined });
  try {
    const r = await t.call(`mutation{ startSessionLogin(name:"a"){ name } }`);
    assert.match(r.errors![0].message, /再ログインは使えない/);
  } finally {
    await t.close();
  }
});

test("restartSession: stop → restartSession の順（止めた印を消して起こすのは sessions の restartSession）", async () => {
  const t = await boot();
  try {
    const r = await t.call(`mutation{ restartSession(name:"a") }`);
    assert.equal(r.data!.restartSession, true);
    assert.deepEqual(t.calls.map((c) => c[0]), ["stop", "restartSession"]);
    assert.deepEqual(only(t.calls, "stop")[0], ["stop", "a"]);
    assert.deepEqual(only(t.calls, "restartSession")[0], ["restartSession", "a"]);
  } finally {
    await t.close();
  }
});

test("restartSession: スリープ中でも mutation は start・wake を直に呼ばず restartSession に任せる（wake か start かは sessions 側）", async () => {
  const t = await boot({ sessions: { list: () => [{ name: "a", sleeping: true }], wake: async () => info("a") } });
  try {
    const r = await t.call(`mutation{ restartSession(name:"a") }`);
    assert.equal(r.data!.restartSession, true);
    assert.equal(only(t.calls, "start").length, 0);
    assert.equal(only(t.calls, "wake").length, 0);
    assert.equal(only(t.calls, "stop").length, 1);
    assert.equal(only(t.calls, "restartSession").length, 1);
  } finally {
    await t.close();
  }
});

test("replyWorker: remotes.reply に worker_reply と同じ形（server・session_id・order・content）で渡す", async () => {
  const t = await boot();
  try {
    const r = await t.call(`mutation{ replyWorker(server:"srv", sessionId:"w1", order:"answer", content:"ok") }`);
    assert.equal(r.data!.replyWorker, true);
    assert.deepEqual(only(t.calls, "reply")[0][1], { server: "srv", session_id: "w1", order: "answer", content: "ok" });
    // approve は content なし（null は指定なしと同じ）
    await t.call(`mutation{ replyWorker(server:"srv", sessionId:"w1", order:"approve", content:null) }`);
    assert.deepEqual(only(t.calls, "reply")[1][1], { server: "srv", session_id: "w1", order: "approve" });
    const bad = await t.call(`mutation{ replyWorker(server:"srv", sessionId:"w1", order:"maybe") }`);
    assert.equal(bad.errors![0].extensions.code, "BAD_USER_INPUT");
    const nul = await t.call(`mutation($t:String!){ replyWorker(server:"s", sessionId:"w", order:"answer", content:$t) }`, { t: "a\u0000b" });
    assert.equal(nul.errors![0].extensions.code, "BAD_USER_INPUT");
    assert.equal(only(t.calls, "reply").length, 2);
  } finally {
    await t.close();
  }
});

/** 実行中の端末（wrapper）の代わり。入力とサイズを記録する。 */
function attachSink(core: ReturnType<typeof createCore>, name: string) {
  const got: { input: Buffer[]; size: [number, number][] } = { input: [], size: [] };
  core.register(name);
  core.attach(name, { input: (d) => got.input.push(d), resize: (c, r) => got.size.push([c, r]) });
  return got;
}

test("attachToSession: 画像を <workspace>/<session>/attachments/ に保存し、path と bytes を返す", async () => {
  const ws = await mkdtemp(join(tmpdir(), "gqlatt-"));
  const t = await boot({}, ws);
  try {
    t.core.register("a");
    const r = await t.call(`mutation($d:String!){ attachToSession(session:"a", type:"image/png", dataB64:$d){ path bytes } }`, { d: PNG.toString("base64") });
    assert.equal(r.errors, undefined);
    assert.equal(r.data!.attachToSession.bytes, PNG.length);
    const path = r.data!.attachToSession.path as string;
    assert.ok(path.startsWith(join(ws, "a", "attachments") + "/"), path);
    assert.ok(path.endsWith(".png"));
    assert.deepEqual(await readFile(path), PNG);
  } finally {
    await t.close();
    await rm(ws, { recursive: true, force: true });
  }
});

test("attachToSession: 型・中身・大きさ・空・未登録・workspace 無しを断り、何も保存しない", async () => {
  const ws = await mkdtemp(join(tmpdir(), "gqlatt-"));
  const t = await boot({}, ws);
  const q = `mutation($t:String!,$d:String!,$s:String! = "a"){ attachToSession(session:$s, type:$t, dataB64:$d){ path } }`;
  try {
    t.core.register("a");
    const png = PNG.toString("base64");
    const bad = async (vars: Record<string, unknown>, code: string, re: RegExp) => {
      const r = await t.call(q, vars);
      assert.equal(r.errors![0].extensions.code, code, JSON.stringify(r.errors));
      assert.match(r.errors![0].message, re);
    };
    await bad({ t: "image/svg+xml", d: png }, "BAD_USER_INPUT", /未対応の型/);
    await bad({ t: "image/jpeg", d: png }, "BAD_USER_INPUT", /画像でない/);
    await bad({ t: "image/png", d: "" }, "BAD_USER_INPUT", /本文が空/);
    await bad({ t: "image/png", d: "!!" }, "BAD_USER_INPUT", /base64/);
    await bad({ t: "image/png", d: png, s: "zz" }, "NOT_FOUND", /未定義の session/);
    // 保存は無い
    const { readdir } = await import("node:fs/promises");
    assert.deepEqual(await readdir(ws), []);
  } finally {
    await t.close();
    await rm(ws, { recursive: true, force: true });
  }
  const t2 = await boot();
  try {
    t2.core.register("a");
    const r = await t2.call(q, { t: "image/png", d: PNG.toString("base64") });
    assert.match(r.errors![0].message, /workspace が無い/);
  } finally {
    await t2.close();
  }
});

test("attachToSession: 20MB を超える bytes は resolver が断る（yoga の body 上限 25MB は base64 で 18.7MB 相当なので HTTP では先に 413 になる）", async () => {
  const ws = await mkdtemp(join(tmpdir(), "gqlatt-"));
  try {
    const core = createCore();
    core.register("a");
    const ctx = { services: { core, workspace: ws, log: () => {} } } as unknown as GraphqlContext;
    const call = (dataB64: string) => mutationResolvers.attachToSession({}, { session: "a", type: "image/png", dataB64 }, ctx) as Promise<unknown>;
    await assert.rejects(call(Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 1).toString("base64")), /20MB まで/);
    // ちょうど 20MB は大きさでは断られない（中身が画像でないので別の理由）
    await assert.rejects(call(Buffer.alloc(MAX_ATTACHMENT_BYTES, 1).toString("base64")), /画像でない/);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("createSession: agent は任意。渡した時だけ sessions.create に届き、無ければ項目ごと渡さない（= claude）", async () => {
  const t = await boot();
  try {
    const r = await t.call(`mutation{ a: createSession(name:"a", agent:"claude"){ name } b: createSession(name:"b"){ name } c: createSession(name:"c", agent:null){ name } }`);
    assert.equal(r.errors, undefined);
    const c = only(t.calls, "create");
    assert.deepEqual(c[0][1], { name: "a", agent: "claude" });
    assert.deepEqual(c[1][1], { name: "b" });
    assert.deepEqual(c[2][1], { name: "c" });
  } finally {
    await t.close();
  }
});

test("setSessionAgent: sessions.setAgent へ name・agentId・確認の印と resession.switchRefusal を渡し、Session を返す。断る理由は error で返る", async () => {
  const seen: unknown[][] = [];
  const t = await boot({
    resession: { requestSleep: async () => ({}), switchRefusal: (n: string) => (n === "busy" ? "作業中は入れ替えられない" : null) },
    sessions: {
      list: () => [],
      setAgent: async (name: string, agentId: string, o: { acknowledgeNewConversation?: boolean; refusal: (n: string) => string | null }) => {
        seen.push([name, agentId, o.acknowledgeNewConversation, o.refusal(name)]);
        if (o.refusal(name)) throw new Error(o.refusal(name)!);
        return { info: info(name, { agent: "claude", agentId, agentName: "work-claude", model: null, capabilities: null }), restarted: true, changed: true };
      },
    },
  });
  try {
    const r = await t.call(`mutation{ a: setSessionAgent(name:"a", agentId:"a-work"){ name agentId agentName } }`);
    assert.equal(r.errors, undefined);
    assert.deepEqual(r.data!.a, { name: "a", agentId: "a-work", agentName: "work-claude" });
    await t.call(`mutation{ setSessionAgent(name:"a", agentId:"a-cx", acknowledgeNewConversation: true){ name } }`);
    const bad = await t.call(`mutation{ setSessionAgent(name:"busy", agentId:"a-work"){ name } }`);
    assert.match(bad.errors?.[0]?.message ?? "", /作業中は入れ替えられない/);
    assert.deepEqual(seen, [["a", "a-work", undefined, null], ["a", "a-cx", true, null], ["busy", "a-work", undefined, "作業中は入れ替えられない"]]);
  } finally {
    await t.close();
  }
});

// ---- 依頼の削除（deleteSessionRequest）----

test("deleteSessionRequest: passes the session and the id and returns what was deleted", async () => {
  const t = await boot({ sessions: { list: () => [info("Work_1-x")] }, deleteSessionRequest: async (...a: unknown[]) => ({ id: a[1], title: "依頼 1", change: "c1" }) });
  try {
    const r = await t.call(`mutation($s: String!, $i: String!){ deleteSessionRequest(session:$s, id:$i){ id title change } }`, { s: "Work_1-x", i: "r1" });
    assert.equal(r.errors, undefined);
    assert.deepEqual(r.data!.deleteSessionRequest, { id: "r1", title: "依頼 1", change: "c1" });
  } finally {
    await t.close();
  }
});

test("deleteSessionRequest: every refusal and failure carries extensions.code and reason (and missing)", async () => {
  const { RequestError } = await import("../src/request-openspec.js");
  const failures: Record<string, InstanceType<typeof RequestError>> = {
    notDeletable: new RequestError("BAD_USER_INPUT", "todo より先に進んでいるため削除できません", { reason: "not_deletable" }),
    multi: new RequestError("BAD_USER_INPUT", "複数の store", { reason: "multiple_stores" }),
    shared: new RequestError("BAD_USER_INPUT", "同じ change", { reason: "change_shared" }),
    failed: new RequestError("EXTERNAL_UNAVAILABLE", "失敗", { reason: "delete_failed" }),
    unknown: new RequestError("OUTCOME_UNKNOWN", "消えたか分かりません", { reason: "outcome_unknown" }),
    unsupported: new RequestError("EXTERNAL_UNAVAILABLE", "道具が無い", { reason: "unsupported_by_openspec_mcp", missing: ["change"] }),
    gone: new RequestError("NOT_FOUND", "既に消えています"),
    down: new RequestError("EXTERNAL_UNAVAILABLE", "OpenSpec MCP に届かないため、何も消していません"),
  };
  const t = await boot({ sessions: { list: () => [info("s")] }, deleteSessionRequest: async (_s: string, id: string) => { throw failures[id]; } });
  try {
    for (const [id, e] of Object.entries(failures)) {
      const r = await t.call(`mutation($i: String!){ deleteSessionRequest(session:"s", id:$i){ id } }`, { i: id });
      assert.equal(r.data, null, id);
      assert.deepEqual(r.errors![0].extensions, { code: e.code, ...(e.reason ? { reason: e.reason } : {}), ...(e.missing ? { missing: e.missing } : {}) }, id);
      assert.equal(r.errors![0].message, e.message, id);
    }
  } finally {
    await t.close();
  }
});

test("deleteSessionRequest: a bad session name never reaches the service; any kind of key may delete (the web relay allows it)", async () => {
  let calls = 0;
  const t = await boot({
    sessions: { list: () => [info("ab")] },
    deleteSessionRequest: async () => { calls++; return { id: "r1", title: "", change: null }; },
  });
  try {
    const bad = await t.call(`mutation{ deleteSessionRequest(session:"a b", id:"r1"){ id } }`);
    assert.match(bad.errors![0].message, /英数字と _ - のみ/);
    assert.equal(calls, 0);
    const ok = await t.call(`mutation{ deleteSessionRequest(session:"ab", id:"r1"){ id change } }`);
    assert.deepEqual(ok.data!.deleteSessionRequest, { id: "r1", change: null });
    assert.equal(calls, 1);
  } finally {
    await t.close();
  }
});

test("deleteSessionRequest: a session the center does not have is NOT_FOUND and nothing is sent", async () => {
  let calls = 0;
  const t = await boot({
    sessions: { list: () => [info("other")] },
    deleteSessionRequest: async () => { calls++; return { id: "r1", title: "", change: null }; },
  });
  try {
    const r = await t.call(`mutation{ deleteSessionRequest(session:"ghost", id:"r1"){ id } }`);
    assert.equal(r.data, null);
    assert.equal(r.errors![0].extensions.code, "NOT_FOUND");
    assert.equal(calls, 0);
  } finally {
    await t.close();
  }
});

// ---- 名前つきの agent の login（偽の実行 file。本物の claude / codex は使わない）----

const FAKE_LOGIN_CLAUDE = `#!/usr/bin/env node
const fs = require("fs"); const path = require("path");
const mark = path.join(process.env.CLAUDE_CONFIG_DIR, "logged-in");
const a = process.argv.slice(2).join(" ");
if (a === "auth status --json") { const ok = fs.existsSync(mark); process.stdout.write(JSON.stringify({ loggedIn: ok })); process.exit(ok ? 0 : 1); }
if (a === "auth login --claudeai") {
  process.stdout.write("visit:\\nhttps://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz\\nPaste code here if prompted > ");
  let buf = ""; process.stdin.on("data", (d) => { buf += d; if (buf.includes("\\n")) { if (buf.trim() === "secret-ok-code") { fs.writeFileSync(mark, "1"); process.exit(0); } else { process.exit(1); } } });
  setInterval(() => {}, 1000); return;
}
process.exit(2);
`;

async function bootAgentLogin() {
  const { mkdir, writeFile, chmod } = await import("node:fs/promises");
  const { resolve } = await import("node:path");
  const { createNamedAgentStore } = await import("../src/named-agents.js");
  const { createAgentLoginManager } = await import("../src/agent-login.js");
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, "gql-agent-login-"));
  const bin = join(dir, "fake");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "package.json"), '{"type":"commonjs"}');
  const cl = join(bin, "claude");
  await writeFile(cl, FAKE_LOGIN_CLAUDE);
  await chmod(cl, 0o755);
  { const row = (k: string) => ({ id: k, name: k, kind: k, createdAt: "2026-01-01T00:00:00.000Z", home: "terminal", method: null }); await (await import("node:fs/promises")).mkdir(join(dir, "center"), { recursive: true }); await (await import("node:fs/promises")).writeFile(join(dir, "center", "agents.json"), JSON.stringify({ version: 2, agents: [row("claude"), row("codex")] })); }
  let i = 0;
  const store = createNamedAgentStore({ dir: join(dir, "center"), defaultHomes: { claude: join(join(dir, "center"), "fake-home-claude"), codex: join(join(dir, "center"), "fake-home-codex") }, check: async () => ({ ok: true, version: "9.9.9", resolvedPath: "" }) as never, newId: () => `a-${++i}` });
  const a = await store.create({ name: "c1", kind: "claude", path: cl });
  const mgr = createAgentLoginManager({ store, dir: join(dir, "center"), timings: { killStepMs: 300 }, defaultExecutable: () => join(dir, "no-such-exe") });
  const logs: string[] = [];
  const { createAgentAuthState } = await import("../src/agent-auth.js");
  const agentAuth = createAgentAuthState({
    dir: join(dir, "center"),
    listIds: async () => (await store.list()).map((x) => x.id),
    probe: (id) => mgr.probeAgentLogin(id),
    loginActive: (id) => mgr.hasActiveAttempt(id),
    onLoginEnd: (fn) => { mgr.onAttemptEnd((id, st) => fn(id, st === "succeeded")); },
  });
  const t = await boot({ namedAgents: store, namedAgentSessions: () => [], agentLogin: mgr, agentAuth, log: (s: string) => logs.push(s) });
  return {
    ...t, id: a.id, logs, mgr,
    close: async () => { await mgr.shutdown(); await t.close(); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); },
  };
}

const ATTEMPT = "attemptId agentId kind state loginUrl deviceCode reason startedAt expiresAt";

test("agent login: start → attempt を poll → code → SUCCEEDED。一覧の login は UNKNOWN → IN_PROGRESS → OK", async () => {
  const t = await bootAgentLogin();
  try {
    const l0 = await t.call(`{ namedAgents { id login } }`);
    assert.equal(l0.data!.namedAgents.find((x: { id: string }) => x.id === t.id).login, "UNKNOWN");
    assert.equal(l0.data!.namedAgents.find((x: { id: string }) => x.id === "claude").login, "UNKNOWN");
    const s = await t.call(`mutation($id: String!){ startAgentLogin(agentId: $id){ ${ATTEMPT} } }`, { id: t.id });
    assert.equal(s.errors, undefined);
    const at = s.data!.startAgentLogin;
    assert.equal(at.kind, "claude");
    let v: Record<string, unknown> | null = null;
    for (let n = 0; n < 250; n++) {
      v = (await t.call(`query($a: String!){ agentLoginAttempt(attemptId: $a){ ${ATTEMPT} } }`, { a: at.attemptId })).data!.agentLoginAttempt;
      if (v?.state === "WAITING_CODE") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(v?.state, "WAITING_CODE");
    assert.match(String(v?.loginUrl), /^https:\/\/claude\.ai\/oauth\/authorize/);
    const l1 = await t.call(`{ namedAgents { id login } }`);
    assert.equal(l1.data!.namedAgents.find((x: { id: string }) => x.id === t.id).login, "IN_PROGRESS");
    const c = await t.call(`mutation($a: String!, $c: String!){ submitAgentLoginCode(attemptId: $a, code: $c){ state } }`, { a: at.attemptId, c: "secret-ok-code" });
    assert.equal(c.errors, undefined);
    for (let n = 0; n < 250; n++) {
      v = (await t.call(`query($a: String!){ agentLoginAttempt(attemptId: $a){ ${ATTEMPT} } }`, { a: at.attemptId })).data!.agentLoginAttempt;
      if (v?.state === "SUCCEEDED") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(v?.state, "SUCCEEDED");
    assert.equal(v?.loginUrl, null);
    let l2 = await t.call(`{ namedAgents { id login } }`);
    for (let n = 0; n < 250 && l2.data!.namedAgents.find((x: { id: string }) => x.id === t.id).login !== "OK"; n++) { await new Promise((r) => setTimeout(r, 20)); l2 = await t.call(`{ namedAgents { id login } }`); }
    assert.equal(l2.data!.namedAgents.find((x: { id: string }) => x.id === t.id).login, "OK");
    const ck = await t.call(`mutation($id: String!){ checkAgentLogin(agentId: $id){ id login } }`, { id: t.id });
    assert.deepEqual(ck.data!.checkAgentLogin, { id: t.id, login: "OK" });
    assert.equal((await t.call(`{ agentLoginAttempt(attemptId: "nope"){ state } }`)).data!.agentLoginAttempt, null);
    // log に URL・code が出ない
    assert.equal(t.logs.some((s) => s.includes("secret-ok-code") || s.includes("oauth/authorize")), false);
  } finally {
    await t.close();
  }
});

test("agent login: 断る時は OPERATION_FAILED と理由（無い agent・10 秒の間隔・形の違う code）。code は error に出ない", async () => {
  const t = await bootAgentLogin();
  try {
    // terminal の行（claude）の login は C3 で始められる（断らない）。ここでは触らない
    const none = await t.call(`mutation{ startAgentLogin(agentId: "a-none"){ state } }`);
    assert.equal(none.errors?.[0]?.extensions.code, "OPERATION_FAILED");
    assert.match(none.errors![0].message, /エージェントは無い/);
    const s = await t.call(`mutation($id: String!){ startAgentLogin(agentId: $id){ attemptId } }`, { id: t.id });
    const id = s.data!.startAgentLogin.attemptId as string;
    const bad = await t.call(`mutation($a: String!, $c: String!){ submitAgentLoginCode(attemptId: $a, code: $c){ state } }`, { a: id, c: "bad code! secret" });
    assert.equal(bad.errors?.[0]?.extensions.code, "OPERATION_FAILED");
    assert.doesNotMatch(bad.errors![0].message, /secret/);
    const cx = await t.call(`mutation($a: String!){ cancelAgentLogin(attemptId: $a){ state reason loginUrl } }`, { a: id });
    assert.equal(cx.data!.cancelAgentLogin.state, "CANCELLED");
    assert.equal(cx.data!.cancelAgentLogin.loginUrl, null);
    const again = await t.call(`mutation($id: String!){ startAgentLogin(agentId: $id){ state } }`, { id: t.id });
    assert.equal(again.errors?.[0]?.extensions.code, "OPERATION_FAILED");
    assert.match(again.errors![0].message, /少し待って/);
    // terminal の行も確かめる（A.7）。実行 file が無ければ確認できない（UNKNOWN）
    const chkDef = await t.call(`mutation{ checkAgentLogin(agentId: "claude"){ login loginStatus } }`);
    assert.equal(chkDef.errors, undefined);
    assert.equal(chkDef.data!.checkAgentLogin.loginStatus, "UNAVAILABLE");
    assert.equal(t.logs.some((x) => x.includes("secret")), false);
  } finally {
    await t.close();
  }
});

test("named agent contract (A.5): new fields derive from the old login; submitAgentCredential refuses without echoing the value", async () => {
  const t = await bootAgentLogin();
  try {
    const l = await t.call(`{ namedAgents { id isDefault login loginStatus loginReason loginExpiresAt loginHome loginMethod checkedAt } }`);
    assert.equal(l.errors, undefined);
    const claude = l.data!.namedAgents.find((x: { id: string }) => x.id === "claude");
    const own = l.data!.namedAgents.find((x: { id: string }) => x.id === t.id);
    assert.deepEqual([claude.loginHome, claude.loginStatus, claude.loginMethod, claude.checkedAt, claude.loginExpiresAt], ["TERMINAL", "CHECKING", null, null, null]);
    assert.equal(own.loginHome, "OWN");
    const secret = "sk-ant-oat-SECRET-VALUE-0123456789";
    const r = await t.call(`mutation($a: String!, $c: String!){ submitAgentCredential(agentId: $a, credential: $c){ ok reason agent { id } } }`, { a: t.id, c: secret });
    assert.equal(r.errors, undefined);
    assert.deepEqual(r.data!.submitAgentCredential, { ok: false, reason: "貼り付けを扱えない center", agent: null });
    assert.ok(!JSON.stringify(r).includes("SECRET-VALUE"));
    assert.ok(!t.logs.join("\n").includes("SECRET-VALUE"));
  } finally { await t.close(); }
});

test("submitAgentCredential: a mis-typed variable (object/list holding the value) never echoes the value in errors or extensions", async () => {
  const t = await bootAgentLogin();
  try {
    const secret = "sk-ant-oat-SECRET-VALUE-0123456789";
    for (const c of [{ t: secret }, [secret], 12345]) {
      const r = await t.call(`mutation($a: String!, $c: String!){ submitAgentCredential(agentId: $a, credential: $c){ ok reason } }`, { a: t.id, c });
      assert.ok(!JSON.stringify(r).includes("SECRET-VALUE"), JSON.stringify(r));
    }
    assert.ok(!t.logs.join("\n").includes("SECRET-VALUE"));
  } finally { await t.close(); }
});

test("namedAgentChanged: agentAuth.notify streams the agent; a removed agent comes as removed=true", async () => {
  const { createAgentAuthState } = await import("../src/agent-auth.js");
  const { subscriptionResolvers } = await import("../src/graphql/resolvers/subscription.js");
  const auth = createAgentAuthState();
  const present = new Set(["a-1"]);
  const store = { get: async (id: string) => (present.has(id) ? { id, name: "n", kind: "claude", isDefault: false, createdAt: "" } : null) };
  const services = { agentAuth: auth, namedAgents: store, namedAgentSessions: () => [] };
  const it = (await subscriptionResolvers.namedAgentChanged!.subscribe(null, {}, { services } as never))[Symbol.asyncIterator]();
  auth.notify("a-1");
  const a = (await it.next()).value as { id: string; removed: boolean; agent: { id: string; loginStatus: string } | null };
  assert.equal(a.removed, false);
  assert.equal(a.agent?.id, "a-1");
  present.clear();
  auth.notify("a-1");
  const b = (await it.next()).value as { removed: boolean; agent: unknown };
  assert.equal(b.removed, true);
  assert.equal(b.agent, null);
  await it.return?.();
});

test("namedAgentChanged の元: 行を作る・名前を変える・外すは、それぞれ notify 1 回だけ（同じ中身が 2 回流れない）", async () => {
  const { mutationResolvers } = await import("../src/graphql/resolvers/mutation.js");
  const rows = new Map<string, { id: string; name: string; kind: string; isDefault: boolean; createdAt: string }>();
  const store = {
    create: async (i: { name: string; kind: string }) => { const r = { id: "a-1", name: i.name, kind: i.kind, isDefault: false, createdAt: "" }; rows.set(r.id, r); return r; },
    update: async (id: string, i: { name: string | null }) => { const r = rows.get(id)!; if (i.name) r.name = i.name; return r; },
    remove: async (id: string) => rows.delete(id),
    get: async (id: string) => rows.get(id) ?? null,
    versionOf: async () => ({ version: null, versionReason: null }),
  };
  const calls: string[] = [];
  const agentAuth = { notify: (id: string) => { calls.push(`notify:${id}`); }, forget: () => undefined, invalidate: () => undefined, check: async () => undefined, statusOf: () => ({ status: "UNKNOWN", reason: null, expiresAt: null, checkedAt: null }) };
  const services = { namedAgents: store, namedAgentSessions: () => [], agentAuth, agentLogin: { hasActiveAttempt: () => false, forgetAgentLoginCheck: () => undefined } };
  const ctx = { services } as never;
  await mutationResolvers.createNamedAgent!(null, { name: "x", kind: "claude" }, ctx, null as never);
  assert.deepEqual(calls, ["notify:a-1"]);
  calls.length = 0;
  await mutationResolvers.updateNamedAgent!(null, { id: "a-1", name: "y" }, ctx, null as never);
  assert.deepEqual(calls, ["notify:a-1"]);
  calls.length = 0;
  await mutationResolvers.deleteNamedAgent!(null, { id: "a-1" }, ctx, null as never);
  assert.deepEqual(calls, ["notify:a-1"]);
});
