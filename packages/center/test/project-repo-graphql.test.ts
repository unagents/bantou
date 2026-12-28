import assert from "node:assert/strict";
import { test } from "node:test";
import { graphql } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";
import { RepoError } from "../src/project-repo/contract.js";

// GraphQL の作成の口と session の型に、プロジェクトのリポジトリ（#224）が出る事。HTTP は通さず schema に直接問う
const info = (name: string, extra: Record<string, unknown> = {}) => ({
  name, path: `/w/${name}`, state: "stopped", sleeping: false, pid: null, sessionUrl: null, startedAt: null, source: "session", contextUsage: null,
  activity: "unknown", activityAt: null, background: { subagents: 0, tasks: 0 }, backgroundKnown: true, remote: { running: 0, waitingReply: 0 }, inputLocked: false,
  instructions: false, auth: "ok", loginUrl: null, loginError: null, agent: "claude", agentId: "claude", agentName: "claude", model: null, capabilities: null,
  ...extra,
});

const boot = (create: (input: Record<string, unknown>) => Promise<unknown>) => {
  const calls: Record<string, unknown>[] = [];
  const services = { sessions: { create: async (i: Record<string, unknown>) => (calls.push(i), create(i)) }, log: () => {} };
  const schema = buildSchema();
  const call = async (source: string, variableValues: Record<string, unknown> = {}) => {
    const r = await graphql({ schema, source, variableValues, contextValue: { services } });
    return { data: r.data as Record<string, any> | null | undefined, errors: r.errors?.map((e) => ({ message: e.message, extensions: e.extensions as Record<string, unknown> })) };
  };
  return { calls, call };
};

const FIELDS = "name path repository { layout ref { kind connection owner name } }";

test("createSession: repository を sessions.create に渡し、Session の repository を返す（null の項目は渡さない）", async () => {
  const t = boot(async (i) => info(String(i.name), { repository: { layout: 1, ref: { kind: "gitea", connection: "c1", owner: "org1", name: "app" } } }));
  const r = await t.call(`mutation($r: RepositoryChoiceInput){ createSession(name:"a", repository:$r){ ${FIELDS} } }`, { r: { mode: "new", connection: "c1", owner: "org1", name: "app", private: null } });
  assert.equal(r.errors, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(r.data!.createSession)), { name: "a", path: "/w/a", repository: { layout: 1, ref: { kind: "gitea", connection: "c1", owner: "org1", name: "app" } } });
  assert.deepEqual(t.calls, [{ name: "a", repository: { mode: "new", connection: "c1", owner: "org1", name: "app" } }]);
  const r2 = await t.call(`mutation{ createSession(name:"b", repository:{ mode:"existing", connection:"c1", owner:"me", name:"x" }){ name } }`);
  assert.equal(r2.errors, undefined);
  assert.deepEqual(t.calls[1], { name: "b", repository: { mode: "existing", connection: "c1", owner: "me", name: "x" } });
  const r3 = await t.call(`mutation{ createSession(name:"c", repository:{ mode:"new", connection:"c1", owner:"me", name:"x", private:false }){ name } }`);
  assert.equal(r3.errors, undefined);
  assert.deepEqual(t.calls[2], { name: "c", repository: { mode: "new", connection: "c1", owner: "me", name: "x", private: false } });
});

test("createSession: repository を省く（古い画面）・null は項目ごと渡さない。ローカル git の定義は kind だけが入る", async () => {
  const t = boot(async (i) => info(String(i.name), { repository: { layout: 1, ref: { kind: "local" } } }));
  const r = await t.call(`mutation{ a: createSession(name:"a"){ ${FIELDS} } b: createSession(name:"b", repository:null){ name } c: createSession(name:"c", repository:{ mode:"local" }){ name } }`);
  assert.equal(r.errors, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(r.data!.a)), { name: "a", path: "/w/a", repository: { layout: 1, ref: { kind: "local", connection: null, owner: null, name: null } } });
  assert.deepEqual(t.calls, [{ name: "a" }, { name: "b" }, { name: "c", repository: { mode: "local" } }]);
});

test("Session.repository: 定義の無い session（この仕組みの前の記録・項目を返さない service）は null", async () => {
  const t = boot(async (i) => info(String(i.name), i.name === "a" ? { repository: null } : {}));
  const r = await t.call(`mutation{ a: createSession(name:"a"){ ${FIELDS} } b: createSession(name:"b"){ ${FIELDS} } }`);
  assert.equal(r.errors, undefined);
  assert.equal(r.data!.a.repository, null);
  assert.equal(r.data!.b.repository, null);
});

test("createSession: repository の形が違えば BAD_USER_INPUT で service を呼ばない", async () => {
  const t = boot(async (i) => info(String(i.name)));
  for (const bad of [`{ mode:"other" }`, `{ mode:"existing" }`, `{ mode:"new", connection:"c1", owner:"me" }`, `{ mode:"existing", connection:"", owner:"me", name:"x" }`]) {
    const r = await t.call(`mutation{ createSession(name:"a", repository:${bad}){ name } }`);
    assert.equal(r.errors?.[0]?.extensions.code, "BAD_USER_INPUT", bad);
  }
  assert.deepEqual(t.calls, []);
});

test("createSession: リポジトリの断り（RepoError）は OPERATION_FAILED のまま、extensions.repoCode に code が付く", async () => {
  const t = boot(async () => {
    throw new RepoError("no_connection", "接続が無い: c1");
  });
  const r = await t.call(`mutation{ createSession(name:"a", repository:{ mode:"existing", connection:"c1", owner:"me", name:"x" }){ name } }`);
  assert.equal(r.errors?.[0]?.message, "接続が無い: c1");
  assert.equal(r.errors?.[0]?.extensions.code, "OPERATION_FAILED");
  assert.equal(r.errors?.[0]?.extensions.repoCode, "no_connection");
  // 他の失敗には付かない
  const t2 = boot(async () => {
    throw new Error("同じ名前の session がある: a");
  });
  const r2 = await t2.call(`mutation{ createSession(name:"a"){ name } }`);
  assert.equal(r2.errors?.[0]?.extensions.code, "OPERATION_FAILED");
  assert.equal("repoCode" in (r2.errors?.[0]?.extensions ?? {}), false);
});
