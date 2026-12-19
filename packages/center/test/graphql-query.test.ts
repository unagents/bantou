import { CONVERSATION_VIEW_NOTICE } from "../src/conversation-compat.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createEventHub } from "../src/events.js";
import type { GraphqlServices } from "../src/graphql/context.js";
import { createGraphqlHandler } from "../src/graphql/server.js";
import { startHttpServer } from "../src/http.js";
import { createCenterServer, packageVersion } from "../src/server.js";
import { appVersion } from "../src/version.js";

const TOKEN = "test-token-0123456789";
const AUTH = { authorization: `Bearer ${TOKEN}` };

type Json = Record<string, unknown>;
type Overrides = Partial<{ [K in keyof GraphqlServices]: unknown }>;

/** 設計書 3 節の query 側の service を、中身の分かる fake で置いた center。 */
async function boot(over: Overrides = {}, configRaw: Json = {}, launcherKey?: string) {
  const config = parseConfig(configRaw, "/x/c.json");
  const core = createCore();
  const events = createEventHub();
  const services = {
    config,
    supervisor: { list: () => [], shutdown: async () => {} },
    link: {},
    sessions: {},
    remotes: {},
    login: undefined,
    core,
    events,
    log: () => {},
    ...over,
  } as unknown as GraphqlServices;
  const h = await startHttpServer({
    createServer: () => createCenterServer({ config, supervisor: services.supervisor, link: services.link, sessions: services.sessions, remotes: services.remotes }),
    graphql: createGraphqlHandler(services, () => {}, launcherKey ? { launcherKey } : {}),
    ...(launcherKey ? { launcherKey } : {}),
    core,
    events,
    port: 0,
    bind: "127.0.0.1",
    token: TOKEN,
    log: () => {},
  });
  const url = `http://127.0.0.1:${h.port}/graphql`;
  const q = async (query: string, headers: Record<string, string> = {}, variables?: Json): Promise<{ data?: Json; errors?: { message: string; extensions?: { code?: string } }[] }> =>
    (await (await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...AUTH, ...headers }, body: JSON.stringify({ query, variables }) })).json()) as never;
  return { h, q, core, url };
}

const session = (name: string, extra: Json = {}) => ({
  name, path: `/w/${name}`, state: "connected", sleeping: false, pid: 1, sessionUrl: "https://s/" + name, startedAt: "2026-11-23T00:00:00Z", source: "session",
  contextUsage: { usedTokens: 100, windowTokens: 1000, percent: 10, updatedAt: "2026-11-23T00:00:01Z" },
  activity: "needs-input", activityAt: "2026-11-23T00:00:02Z", background: { subagents: 1, tasks: 2 },
  remote: { running: 1, waitingReply: 2 }, instructions: true, auth: "ok", loginUrl: null, loginError: null, ...extra,
});

test("query sessions: inputLocked（起動直後の入力の停止中か）が session ごとに返る", async () => {
  const { h, q } = await boot({ sessions: { list: () => [session("a", { inputLocked: true }), session("b", { inputLocked: false })] } });
  try {
    const r = await q("{sessions{sessions{name inputLocked}}}");
    assert.deepEqual(r.data, { sessions: { sessions: [{ name: "a", inputLocked: true }, { name: "b", inputLocked: false }] } });
  } finally {
    await h.close();
  }
});

test("query sessions / session: session_list と同じ一覧（activity は needs_input に写る）。無い name は null", async () => {
  const { h, q } = await boot({ sessions: { list: () => [session("a"), session("b", { state: "stopped", sleeping: true, activity: "idle", contextUsage: null, background: { subagents: 0, tasks: 0 } })] } });
  try {
    const r = await q("{sessions{reachable reason sessions{name state sessionUrl source path instructions activity activityAt sleeping auth contextUsage{usedTokens windowTokens percent} background{subagents tasks} remote{running waitingReply}}}}");
    assert.equal(r.errors, undefined);
    const s = (r.data as { sessions: { reachable: boolean; reason: null; sessions: Json[] } }).sessions;
    assert.equal(s.reachable, true);
    assert.equal(s.reason, null);
    assert.equal(s.sessions.length, 2);
    assert.deepEqual(s.sessions[0], {
      name: "a", state: "connected", sessionUrl: "https://s/a", source: "session", path: "/w/a", instructions: true, activity: "needs_input", activityAt: "2026-11-23T00:00:02Z",
      sleeping: false, auth: "ok", contextUsage: { usedTokens: 100, windowTokens: 1000, percent: 10 }, background: { subagents: 1, tasks: 2 }, remote: { running: 1, waitingReply: 2 },
    });
    assert.equal(s.sessions[1].sleeping, true);
    assert.equal(s.sessions[1].state, "stopped");
    assert.equal(s.sessions[1].activity, "idle");
    assert.equal(s.sessions[1].contextUsage, null);
    const one = await q('{session(name:"b"){name sleeping}}');
    assert.deepEqual(one.data, { session: { name: "b", sleeping: true } });
    const none = await q('{session(name:"zzz"){name}}');
    assert.deepEqual(none.data, { session: null });
  } finally {
    await h.close();
  }
});

test("query sessionSettings: 7 項目も絞らずに返す（決定 6）。未定義の session・不正な名前は message つきの error", async () => {
  const all = { instructions: "i", addDirs: ["/a"], outputStyle: "o", servers: ["h1"], memory: { type: "http", url: "u" }, mcpServers: { x: { command: "c" } }, projectMemory: { p: 1 }, mcp: { m: 1 }, mcpConnections: { c: 1 }, mcpSecrets: { s: 1 }, coordinator: { k: 1 } };
  const asked: string[] = [];
  const { h, q } = await boot({
    sessions: {
      getSettings: (name: string) => {
        asked.push(name);
        if (name === "none") throw new Error(`未定義の session: ${name}`);
        return { name, settings: all };
      },
    },
  });
  try {
    const r = await q('{sessionSettings(name:"a"){instructions addDirs outputStyle servers memory mcpServers projectMemory mcp mcpConnections mcpSecrets coordinator}}');
    assert.equal(r.errors, undefined);
    assert.deepEqual(r.data, { sessionSettings: all });
    assert.deepEqual(asked, ["a"]);
    const e = await q('{sessionSettings(name:"none"){instructions}}');
    assert.equal(e.errors?.[0].message, "未定義の session: none");
    const bad = await q('{sessionSettings(name:"a b"){instructions}}');
    assert.match(bad.errors?.[0].message ?? "", /英数字と _ - のみ/);
    assert.deepEqual(asked, ["a", "none"], "不正な名前は service に渡さない");
  } finally {
    await h.close();
  }
});

test("query sessionChanges returns one row per request with its requirementId and own status (null when there is none)", async () => {
  const { h, q } = await boot({
    listSessionChanges: async () => [{ requirementId: "r-a", name: "a", title: "T", status: "doing" as const }, { requirementId: "r-b", name: "a" }],
  });
  try {
    const r = await q("query SessionChanges($session: String!) { sessionChanges(session: $session) { requirementId name title status } }", {}, { session: "s" });
    assert.deepEqual(r, {
      data: { sessionChanges: [{ requirementId: "r-a", name: "a", title: "T", status: "doing" }, { requirementId: "r-b", name: "a", title: null, status: null }] },
    });
  } finally {
    await h.close();
  }
});

test("query sessionChanges passes the session name and returns changes, an empty array or a GraphQL error", async () => {
  const calls: string[] = [];
  const { h, q, url } = await boot({
    listSessionChanges: async (name: string) => {
      calls.push(name);
      if (name === "empty") return [];
      if (name === "unavailable") throw new Error("OpenSpec MCP の requirement 一覧を取得できません");
      return [{ requirementId: "r2", name: "second" }, { requirementId: "r1", name: "first" }];
    },
  });
  try {
    const query = "query SessionChanges($session: String!) { sessionChanges(session: $session) { requirementId name } }";
    const ask = (session: string) => q(query, {}, { session });
    assert.deepEqual(await ask("Work_1-x"), { data: { sessionChanges: [{ requirementId: "r2", name: "second" }, { requirementId: "r1", name: "first" }] } });
    assert.deepEqual(await ask("empty"), { data: { sessionChanges: [] } });
    const failure = await ask("unavailable");
    assert.equal(failure.data, null);
    assert.equal(failure.errors?.[0].message, "OpenSpec MCP の requirement 一覧を取得できません");
    const unauthorized = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, variables: { session: "Work_1-x" } }),
    });
    assert.equal(unauthorized.status, 401);
    assert.deepEqual(calls, ["Work_1-x", "empty", "unavailable"]);
  } finally {
    await h.close();
  }
});

test("query centerSettings: 共通の設定を絞らずに返し、launcher は返さない（決定 6）", async () => {
  const settings = { instructions: "i", outputStyle: "o", memory: { type: "http" }, mcpServers: { x: 1 }, coordinator: { k: 1 } };
  const { h, q } = await boot({ sessions: { getCenterSettings: () => ({ settings }) } });
  try {
    const r = await q("{centerSettings{instructions outputStyle memory mcpServers coordinator addDirs}}");
    assert.equal(r.errors, undefined);
    assert.deepEqual(r.data, { centerSettings: { ...settings, addDirs: null } });
    const l = await q("{centerSettings{launcher}}");
    assert.ok(l.errors, "launcher は schema に無い");
  } finally {
    await h.close();
  }
});

test("query centerSettings: workerArgs（書いた文字のまま）も返す", async () => {
  const { h, q } = await boot({ sessions: { getCenterSettings: () => ({ settings: { workerArgs: "--settings '{\"a\":1}'" } }) } });
  try {
    assert.deepEqual((await q("{centerSettings{workerArgs}}")).data, { centerSettings: { workerArgs: "--settings '{\"a\":1}'" } });
  } finally {
    await h.close();
  }
});

test("query centerSettings: openspecUrl も返す", async () => {
  const { h, q } = await boot({ sessions: { getCenterSettings: () => ({ settings: { openspecUrl: "http://o/mcp" } }) } });
  try {
    assert.deepEqual((await q("{centerSettings{openspecUrl}}")).data, { centerSettings: { openspecUrl: "http://o/mcp" } });
  } finally {
    await h.close();
  }
});

test("query centerInfo.launcher: 起動元の鍵が合う時だけ true（無い・違う・center に鍵が無い時は false）。preflight は X-Bantou-Launcher を許す", async () => {
  const KEY = "launcher-key-0123456789abcdef";
  const withKey = await boot({}, {}, KEY);
  try {
    const ask = (headers?: Record<string, string>) => withKey.q("{centerInfo{launcher}}", headers);
    assert.deepEqual((await ask({ "x-bantou-launcher": KEY })).data, { centerInfo: { launcher: true } });
    assert.deepEqual((await ask()).data, { centerInfo: { launcher: false } });
    assert.deepEqual((await ask({ "x-bantou-launcher": "wrong-wrong-wrong-wrong" })).data, { centerInfo: { launcher: false } });
    const pre = await fetch(withKey.url, {
      method: "OPTIONS",
      headers: { origin: "tauri://localhost", "access-control-request-method": "POST", "access-control-request-headers": "authorization,content-type,x-bantou-launcher" },
    });
    assert.match(pre.headers.get("access-control-allow-headers") ?? "", /x-bantou-launcher/i);
  } finally {
    await withKey.h.close();
  }
  const noKey = await boot();
  try {
    assert.deepEqual((await noKey.q("{centerInfo{launcher}}", { "x-bantou-launcher": KEY })).data, { centerInfo: { launcher: false } });
  } finally {
    await noKey.h.close();
  }
});

test("query centerSettings: guardrailSchemas（center_settings_get と同じ形）をそのまま返す", async () => {
  const guardrailSchemas = { "openspec-x": { schema: "name: x\n", templates: { "a/b.md": "# t" } }, empty: { schema: "y", templates: {} } };
  const { h, q } = await boot({ sessions: { getCenterSettings: () => ({ settings: { guardrailSchemas } }) } });
  try {
    const r = await q("{centerSettings{guardrailSchemas}}");
    assert.equal(r.errors, undefined);
    assert.deepEqual(r.data, { centerSettings: { guardrailSchemas } });
  } finally {
    await h.close();
  }
});

test("query centerInfo / centerVersion: workspace・システム埋め込み指示の一覧・app の版（埋め込みが無ければ null。package.json の版で代えない）", async () => {
  delete process.env.BANTOU_PAIR_APP_VERSION;
  const withWs = await boot({}, { workspace: "/ws" });
  try {
    const r = await withWs.q("{centerInfo{workspace systemInstructions{id version title}} centerVersion{version}}");
    assert.equal(r.errors, undefined);
    const d = r.data as { centerInfo: { workspace: string; systemInstructions: { id: string; version: number; title: string }[] }; centerVersion: { version: string } };
    assert.equal(d.centerInfo.workspace, "/ws");
    assert.ok(d.centerInfo.systemInstructions.length > 0);
    for (const p of d.centerInfo.systemInstructions) {
      assert.equal(typeof p.id, "string");
      assert.equal(typeof p.version, "number");
    }
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    assert.equal(packageVersion(), pkg.version);
    assert.equal(d.centerVersion.version, null);
    process.env.BANTOU_PAIR_APP_VERSION = "0.1.81";
    assert.equal(appVersion(), "0.1.81");
    assert.deepEqual((await withWs.q("{centerVersion{version}}")).data, { centerVersion: { version: "0.1.81" } });
  } finally {
    delete process.env.BANTOU_PAIR_APP_VERSION;
    await withWs.h.close();
  }
  const noWs = await boot();
  try {
    assert.deepEqual((await noWs.q("{centerInfo{workspace}}")).data, { centerInfo: { workspace: null } });
  } finally {
    await noWs.h.close();
  }
});

test("query remotes: remote_list（owner 無し）の全件。filter は空で呼ぶ", async () => {
  const calls: unknown[] = [];
  const running = { remote_id: "s-cap@srv", session: "s", owners: ["s"], server: "srv", serverName: "srv", server_label: "srv", state: "running", model: "sonnet", createdAt: "2026-11-23T00:00:00Z" };
  const done = { remote_id: "t-cap@srv2", session: "t", owners: ["t"], server: "srv2", serverName: "srv2", server_label: "srv2", state: "stopped", finishedAt: "2026-11-23T00:01:00.000Z", createdAt: "2026-11-23T00:00:30Z" };
  const { h, q } = await boot({ remotes: { list: (f: unknown) => (calls.push(f), [running, done]) } });
  try {
    const r = await q("{remotes{remote_id session owners server serverName server_label state model createdAt finishedAt}}");
    assert.equal(r.errors, undefined);
    assert.deepEqual(r.data, {
      remotes: [
        { ...running, finishedAt: null },
        { ...done, model: null },
      ],
    });
    assert.deepEqual(calls, [{}]);
  } finally {
    await h.close();
  }
});

test("query servers / rcStatus: servers は broker の protocol「bantou」の peer（listServers）と server-info の版。link が投げたら message つきの error。rc_list の写し", async () => {
  let fail = false;
  const peers = [
    { name: "srv", host: "h1", protocol: "2.0.0", last_seen: "2026-11-23T00:00:00Z" },
    { name: "srv2", host: null, protocol: null, last_seen: null },
  ];
  const { h, q } = await boot({
    link: {
      listServers: async () => {
        if (fail) throw new Error("broker に繋がらない");
        return peers;
      },
      serverVersionOf: (s: string) => (s === "srv" ? "0.2.0" : undefined),
    },
    supervisor: { list: () => [{ project: "a", path: "/w/a", state: "error", pid: null, sessionUrl: null, restarts: 3, lastError: "boom" }] },
  });
  try {
    assert.deepEqual((await q("{servers{name host protocol lastSeen version}}")).data, {
      servers: [
        { name: "srv", host: "h1", protocol: "2.0.0", lastSeen: "2026-11-23T00:00:00Z", version: "0.2.0" },
        { name: "srv2", host: null, protocol: null, lastSeen: null, version: null },
      ],
    });
    assert.deepEqual((await q("{rcStatus{project path state pid sessionUrl restarts lastError}}")).data, {
      rcStatus: [{ project: "a", path: "/w/a", state: "error", pid: null, sessionUrl: null, restarts: 3, lastError: "boom" }],
    });
    fail = true;
    assert.equal((await q("{servers{name}}")).errors?.[0].message, "broker に繋がらない");
  } finally {
    await h.close();
  }
});

test("query terminalOutputSince: どの session にも案内の 1 行だけ（after 無し）。続きは無い（after 有り）", async () => {
  const { h, q } = await boot();
  try {
    const notice = Buffer.from(`${CONVERSATION_VIEW_NOTICE}\r\n`).toString("base64");
    const all = await q('{terminalOutputSince(session:"t"){reset chunks{id data}}}');
    assert.deepEqual(all.data, { terminalOutputSince: { reset: false, chunks: [{ id: 0, data: notice }] } });
    const rest = await q('{terminalOutputSince(session:"t",after:0){reset chunks{id data}}}');
    assert.deepEqual(rest.data, { terminalOutputSince: { reset: false, chunks: [] } });
    const badName = await q('{terminalOutputSince(session:"a b"){reset}}');
    assert.equal(badName.errors?.[0].message, "session の名前は英数字と _ - のみ");
  } finally {
    await h.close();
  }
});

test("query agents: center が使えるエージェントの一覧（claude と codex。codex は実行 file の有無で選べるかが変わり、無ければ理由が出る）。sessions とは別の要求", async () => {
  const { h, q } = await boot();
  try {
    const r = await q("{agents{id label available reason capabilities{label remoteUrl backgroundCount outputStyle instructions}}}");
    const agents = (r.data as { agents: { id: string; label: string; available: boolean; reason: string | null; capabilities: unknown }[] }).agents;
    assert.deepEqual(agents[0], { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } });
    assert.equal(agents.length, 3);
    assert.equal(agents[2].id, "jai");
    assert.equal(agents[2].label, "JAI");
    assert.equal(agents[2].available, agents[2].reason === null, "選べない時は理由が出る");
    assert.deepEqual(agents[2].capabilities, { label: "JAI", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" });
    assert.equal(agents[1].id, "codex");
    assert.equal(agents[1].label, "Codex");
    assert.equal(agents[1].available, agents[1].reason === null, "選べない時は理由が出る");
    assert.deepEqual(agents[1].capabilities, { label: "Codex", remoteUrl: false, backgroundCount: true, outputStyle: false, instructions: "frozen-at-conversation-start" });
    // 画面が種類の直書きの代わりに読む項目（一時チャット、model の名前の例）
    const r2 = await q("{agents{id capabilities{tempChat modelExample}}}");
    assert.equal(r2.errors, undefined);
    assert.deepEqual((r2.data as { agents: { id: string; capabilities: unknown }[] }).agents, [
      { id: "claude", capabilities: { tempChat: true, modelExample: "opus、sonnet、claude-sonnet-4-5" } },
      { id: "codex", capabilities: { tempChat: false, modelExample: "gpt-5-codex、gpt-5" } },
      { id: "jai", capabilities: { tempChat: false, modelExample: null } },
    ]);
    // login を bantou から扱う種類か（画面が login の段を出すかを決める）
    const r4 = await q("{agents{id login}}");
    assert.equal(r4.errors, undefined);
    assert.deepEqual((r4.data as { agents: unknown[] }).agents, [{ id: "claude", login: true }, { id: "codex", login: true }, { id: "jai", login: false }]);
    // 設定画面の項目（記述表 options）
    const r3 = await q("{agents{id options{key label kind choices{value label} help applies}}}");
    assert.equal(r3.errors, undefined);
    const optionRows = (r3.data as { agents: { id: string; options: { key: string }[] }[] }).agents;
    assert.deepEqual(optionRows.map((a) => [a.id, a.options.map((o) => o.key)]), [["claude", ["model"]], ["codex", ["model"]], ["jai", ["model", "agent", "project"]]]);
    assert.deepEqual(optionRows[2].options[1], { key: "agent", label: "agent", kind: "text", choices: null, help: "JAI の agent の id（必須）", applies: "next-launch" });
    assert.deepEqual(optionRows[2].options[2], { key: "project", label: "project", kind: "text", choices: null, help: "Studio の project の名前。空 = 利用者の key で話す", applies: "next-launch" });
  } finally {
    await h.close();
  }
});

test("query sessions: agent と capabilities が返る。使えないエージェントの session は capabilities が null で理由が lastError に出る。古い desktop の項目だけの問い合わせも通る", async () => {
  const { h, q } = await boot({
    sessions: {
      list: () => [
        session("a", { inputLocked: false, agent: "claude", capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch", conversationId: "caller-assigned", messenger: "in-session" } }),
        session("x", { inputLocked: false, agent: "codex", capabilities: null, state: "stopped", lastError: "この版の center では使えないエージェント: codex" }),
      ],
    },
  });
  try {
    const r = await q("{sessions{sessions{name agent lastError capabilities{label remoteUrl backgroundCount outputStyle instructions}}}}");
    assert.equal(r.errors, undefined);
    assert.deepEqual(r.data, {
      sessions: {
        sessions: [
          { name: "a", agent: "claude", lastError: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } },
          { name: "x", agent: "codex", lastError: "この版の center では使えないエージェント: codex", capabilities: null },
        ],
      },
    });
    // 古い desktop（agent・capabilities を知らない問い合わせ）は今までどおり
    const old = await q("{sessions{reachable sessions{name state inputLocked sleeping}}}");
    assert.equal(old.errors, undefined);
  } finally {
    await h.close();
  }
});

// ---- 依頼の詳細・成果物（sessionRequest・sessionRequestArtifact）----

const DETAIL = {
  id: "r1",
  title: "依頼 1",
  lane: "todo",
  project: "",
  kind: "",
  protocol: "",
  tags: [] as string[],
  change: "c1",
  updatedAt: Date.UTC(2026, 11, 1, 3, 4, 5),
  body: "# 本文\n",
  steps: [],
  history: [],
  artifacts: [
    { name: "proposal", capability: null, status: "done", present: true, approval: { approved: true, approvedAt: "2026-12-01" } },
    { name: "specs", capability: "alpha", status: "done", present: true, approval: { approved: false } },
  ],
  missingSources: [{ service: "bantou", kind: "not_found", item: "history", reason: "no_source", artifact: null, detail: "履歴を取り出せる元がありません" }],
  deletable: true,
};

const DETAIL_QUERY = `query D($session: String!, $id: String!) { sessionRequest(session: $session, id: $id) {
  id title lane project kind protocol tags change updatedAt body steps { id } history { source at summary }
  artifacts { name capability status present approval { approved approvedAt } }
  missingSources { item artifact service kind reason detail } deletable } }`;

test("query sessionRequest: passes the session and the id, returns the detail with the time as an ISO string, null for what cannot be read", async () => {
  const asked: unknown[][] = [];
  const { h, q } = await boot({
    readSessionRequest: async (...a: unknown[]) => {
      asked.push(a);
      return { ...DETAIL };
    },
  });
  try {
    const r = await q(DETAIL_QUERY, {}, { session: "Work_1-x", id: "r1" });
    assert.equal(r.errors, undefined);
    assert.deepEqual(asked, [["Work_1-x", "r1"]]);
    const d = r.data?.sessionRequest as Json;
    assert.equal(d.updatedAt, "2026-12-01T03:04:05.000Z");
    assert.deepEqual(d.artifacts, DETAIL.artifacts.map((a) => ({ ...a, approval: { approved: a.approval.approved, approvedAt: (a.approval as { approvedAt?: string }).approvedAt ?? null } })));
    assert.deepEqual(d.steps, []);
    assert.deepEqual(d.history, []);
    assert.equal(d.deletable, true);
    assert.deepEqual(d.missingSources, [{ item: "history", artifact: null, service: "bantou", kind: "not_found", reason: "no_source", detail: "履歴を取り出せる元がありません" }]);
  } finally {
    await h.close();
  }
});

test("query sessionRequest: an unreadable detail comes back as nulls (artifacts null, updatedAt null)", async () => {
  const { h, q } = await boot({
    readSessionRequest: async () => ({ ...DETAIL, title: null, lane: null, project: null, kind: null, protocol: null, tags: null, change: null, updatedAt: null, body: null, artifacts: null, deletable: false }),
  });
  try {
    const r = await q(DETAIL_QUERY, {}, { session: "s", id: "r1" });
    assert.equal(r.errors, undefined);
    const d = r.data?.sessionRequest as Json;
    assert.deepEqual([d.title, d.lane, d.project, d.kind, d.protocol, d.tags, d.change, d.updatedAt, d.body, d.artifacts, d.deletable], [null, null, null, null, null, null, null, null, null, null, false]);
  } finally {
    await h.close();
  }
});

test("query sessionRequest: a failure carries extensions.code, reason and missing; a bad session name never reaches the service", async () => {
  const { RequestError } = await import("../src/request-openspec.js");
  let calls = 0;
  const { h, q } = await boot({
    readSessionRequest: async (_session: string, id: string) => {
      calls++;
      if (id === "gone") throw new RequestError("NOT_FOUND", "依頼 gone が OpenSpec MCP に無い");
      throw new RequestError("EXTERNAL_UNAVAILABLE", "OpenSpec MCP に show が無い", { reason: "unsupported_by_openspec_mcp", missing: ["show"] });
    },
  });
  try {
    const gone = await q(DETAIL_QUERY, {}, { session: "s", id: "gone" });
    assert.equal(gone.data, null);
    assert.deepEqual(gone.errors?.[0]?.extensions, { code: "NOT_FOUND" });
    const unsupported = await q(DETAIL_QUERY, {}, { session: "s", id: "r1" });
    assert.deepEqual(unsupported.errors?.[0]?.extensions, { code: "EXTERNAL_UNAVAILABLE", reason: "unsupported_by_openspec_mcp", missing: ["show"] });
    const bad = await q(DETAIL_QUERY, {}, { session: "a b", id: "r1" });
    assert.match(bad.errors?.[0]?.message ?? "", /英数字と _ - のみ/);
    assert.equal(calls, 2);
  } finally {
    await h.close();
  }
});

test("query sessionRequest: needs a key like sessionChanges (401 without one) and any kind of key may ask", async () => {
  const { h, url } = await boot({ readSessionRequest: async () => ({ ...DETAIL }) });
  try {
    const none = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: DETAIL_QUERY, variables: { session: "s", id: "r1" } }) });
    assert.equal(none.status, 401);
  } finally {
    await h.close();
  }
});

test("query sessionRequestArtifact: passes the name and the capability (null = none) and returns the content", async () => {
  const asked: unknown[][] = [];
  const { h, q } = await boot({
    readSessionRequestArtifact: async (...a: unknown[]) => {
      asked.push(a);
      return { name: a[2], capability: a[3] ?? null, content: "# 中身\n" };
    },
  });
  try {
    const query = "query A($session: String!, $id: String!, $name: String!, $capability: String) { sessionRequestArtifact(session: $session, id: $id, name: $name, capability: $capability) { name capability content } }";
    const specs = await q(query, {}, { session: "s", id: "r1", name: "specs", capability: "alpha" });
    assert.deepEqual(specs, { data: { sessionRequestArtifact: { name: "specs", capability: "alpha", content: "# 中身\n" } } });
    const plain = await q(query, {}, { session: "s", id: "r1", name: "proposal", capability: null });
    assert.deepEqual(plain, { data: { sessionRequestArtifact: { name: "proposal", capability: null, content: "# 中身\n" } } });
    assert.deepEqual(asked, [["s", "r1", "specs", "alpha"], ["s", "r1", "proposal", undefined]]);
  } finally {
    await h.close();
  }
});

test("query sessionRequestArtifact: a bad session name is an error and never reaches the reader", async () => {
  let calls = 0;
  const { h, q } = await boot({
    readSessionRequestArtifact: async () => {
      calls++;
      return { name: "proposal", capability: null, content: "x" };
    },
  });
  try {
    const bad = await q('query { sessionRequestArtifact(session: "a b", id: "r1", name: "proposal") { content } }');
    assert.equal(bad.data, null);
    assert.match(bad.errors?.[0]?.message ?? "", /英数字と _ - のみ/);
    assert.equal(calls, 0);
  } finally {
    await h.close();
  }
});

test("query sessionRequestArtifact: an input error is BAD_USER_INPUT", async () => {
  const { RequestError } = await import("../src/request-openspec.js");
  const { h, q } = await boot({
    readSessionRequestArtifact: async () => {
      throw new RequestError("BAD_USER_INPUT", "成果物 \"x\" はこの change の成果物に無い");
    },
  });
  try {
    const r = await q('query { sessionRequestArtifact(session: "s", id: "r1", name: "x") { content } }');
    assert.equal(r.errors?.[0]?.extensions?.code, "BAD_USER_INPUT");
  } finally {
    await h.close();
  }
});

test("query sessionRequest: the real reader over a mock OpenSpec MCP answers through GraphQL (list → show → status), and a missing request is NOT_FOUND", async () => {
  const { readRequestDetail } = await import("../src/request-detail.js");
  const { json, mockOpenspec } = await import("./helpers/openspec-mock.js");
  const mock = mockOpenspec({
    list: () => json({ requirements: [{ id: "r1", title: "T", status: "plan", change: "c1", store: ["s"], updatedAt: 1000 }] }),
    show: (args) => json({ requirements: [{ id: args.id, title: "T", change: "c1", updatedAt: 2000, body: "---\nproject: p\n---\nB" }] }),
    status: () => json({ changeName: "c1", artifacts: [{ id: "proposal", status: "ready" }], artifactPaths: { proposal: { outputPath: "proposal.md", existingOutputPaths: [] } } }),
  });
  const { h, q } = await boot({ readSessionRequest: (session: string, id: string) => readRequestDetail(session, id, mock.options) });
  try {
    const ok = await q("query { sessionRequest(session: \"s\", id: \"r1\") { lane project body updatedAt deletable artifacts { name status present } } }");
    assert.deepEqual(ok, {
      data: { sessionRequest: { lane: "plan", project: "p", body: "B", updatedAt: "1970-01-01T00:00:02.000Z", deletable: false, artifacts: [{ name: "proposal", status: "ready", present: false }] } },
    });
    const gone = await q("query { sessionRequest(session: \"s\", id: \"nope\") { id } }");
    assert.equal(gone.errors?.[0]?.extensions?.code, "NOT_FOUND");
  } finally {
    await h.close();
  }
});
