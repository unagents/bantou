import { onHook } from "./helpers/hook.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ApprovalError, createApprovals, digestOf, type ApprovalClient } from "../src/approvals.js";
import { createApprovalNotifier, noticeText } from "../src/approval-notify.js";
import { createRestartChecker, RESTART_CHECK_TEXT } from "../src/restart-check.js";
import { WebSocket } from "ws";
import { createWorkerTracker, workerTokenOf, WORKER_WS_PATH } from "../src/worker-ws.js";
import { createClientKeys, createRangeCheck, KEY_PATH } from "../src/client-keys.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createEventHub } from "../src/events.js";
import type { GraphqlServices } from "../src/graphql/context.js";
import { createGraphqlHandler } from "../src/graphql/server.js";
import { startHttpServer } from "../src/http.js";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";
import { createSessionTokens } from "../src/session-auth.js";
import { createCenterServer, createSessionMcpServer } from "../src/server.js";

const TOKEN = "test-token-0123456789";
const DESKTOP: ApprovalClient = { kind: "desktop", id: "token" };
const tmp = () => mkdtemp(join(tmpdir(), "approvals-"));
const REQ = { question: "main へ merge してよいか", options: ["merge する", "しない"], operation: "merge", target: { repo: "unagents/bantou", branch: "feat/x", commit: "abc123" } };
const text = (r: unknown): string => ((r as { content: { text: string }[] }).content[0].text);
const jsonOf = (r: unknown): any => JSON.parse(text(r));

// ---- 台帳 ----

test("台帳: 登録 → 確定 → ack。要約値は問い・選択肢・対象から作り、get は照合して返す", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const r = await a.request("pm", REQ);
    assert.equal(r.status, "asked");
    assert.equal(r.digest, digestOf(REQ as never));
    // 対象の項目の順が違っても同じ要約値
    assert.equal(digestOf({ ...REQ, target: { commit: "abc123", branch: "feat/x", repo: "unagents/bantou" } }), r.digest);
    assert.notEqual(digestOf({ ...REQ, target: { ...REQ.target, commit: "def" } }), r.digest);
    assert.equal(a.get("pm", r.id).status, "asked");
    const ok = await a.resolve(r.id, "merge する", DESKTOP);
    assert.equal(ok.status, "approved");
    assert.equal(ok.option, "merge する");
    assert.deepEqual(ok.resolvedBy, DESKTOP);
    assert.ok(ok.resolvedAt);
    const acked = await a.ack("pm", r.id, { ack: "acted" });
    assert.equal(acked.status, "acted");
    assert.ok(acked.ackedAt);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("台帳: session ごとに待ちの問いは 1 件。2 件目は断る。決まった後・取り下げ後は出せる。承認済みで ack の無い件は数えない", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const r1 = await a.request("pm", REQ);
    await assert.rejects(a.request("pm", REQ), (e: unknown) => e instanceof ApprovalError && e.code === "BUSY");
    // 別 session は出せる
    await a.request("other", REQ);
    await a.withdraw("pm", r1.id);
    const r2 = await a.request("pm", REQ);
    await a.resolve(r2.id, "しない", DESKTOP);
    const r3 = await a.request("pm", REQ);
    assert.equal(r3.status, "asked");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("台帳: 複数の desktop が同時に確定しても最初の 1 つだけ通り、後は「既に決まっている」", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const r = await a.request("pm", REQ);
    const d1: ApprovalClient = { kind: "desktop", id: "key-aaaaaaaa" };
    const d2: ApprovalClient = { kind: "desktop", id: "key-bbbbbbbb" };
    const res = await Promise.allSettled([a.resolve(r.id, "merge する", d1), a.reject(r.id, d2), a.resolve(r.id, "しない", d2)]);
    assert.equal(res.filter((x) => x.status === "fulfilled").length, 1);
    for (const x of res) if (x.status === "rejected") assert.equal((x.reason as ApprovalError).code, "ALREADY_RESOLVED");
    assert.equal(a.byId(r.id)!.status, "approved");
    assert.deepEqual(a.byId(r.id)!.resolvedBy, d1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("台帳: 状態の遷移の外は断る（確定は asked だけ、ack は approved だけ、取り消しは approved / acted だけ）。選択肢に無い値は断る", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const r = await a.request("pm", REQ);
    await assert.rejects(a.resolve(r.id, "無い選択肢", DESKTOP), (e: unknown) => (e as ApprovalError).code === "BAD_INPUT");
    await assert.rejects(a.ack("pm", r.id, { ack: "acted" }), (e: unknown) => (e as ApprovalError).code === "BAD_STATE");
    await assert.rejects(a.revoke(r.id, DESKTOP), (e: unknown) => (e as ApprovalError).code === "BAD_STATE");
    await a.reject(r.id, DESKTOP);
    await assert.rejects(a.resolve(r.id, "merge する", DESKTOP), (e: unknown) => (e as ApprovalError).code === "ALREADY_RESOLVED");
    await assert.rejects(a.withdraw("pm", r.id), (e: unknown) => (e as ApprovalError).code === "BAD_STATE");
    // 他の session の件は存在も見せない
    await assert.rejects(async () => a.get("other", r.id), (e: unknown) => (e as ApprovalError).code === "NOT_FOUND");
    await assert.rejects(a.ack("other", r.id, { ack: "acted" }), (e: unknown) => (e as ApprovalError).code === "NOT_FOUND");
    // 入力の検査
    await assert.rejects(a.request("x", { ...REQ, options: [] }), (e: unknown) => (e as ApprovalError).code === "BAD_INPUT");
    await assert.rejects(a.request("x", { ...REQ, options: ["a", "a"] }), (e: unknown) => (e as ApprovalError).code === "BAD_INPUT");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("台帳: center の再起動をまたいで残り、追記の履歴は消えない。再起動後も同時 1 件・先着が効く", async () => {
  const dir = await tmp();
  const file = join(dir, "approvals.jsonl");
  try {
    const a = await createApprovals(file, () => {});
    const r1 = await a.request("pm", REQ);
    await a.resolve(r1.id, "merge する", DESKTOP);
    await a.revoke(r1.id, DESKTOP);
    const r2 = await a.request("pm", { ...REQ, operation: "publish" });
    await a.markNotified(r1.id, "revoked");
    const before = await readFile(file, "utf8");

    const b = await createApprovals(file, () => {});
    assert.equal(b.byId(r1.id)!.status, "revoked");
    assert.equal(b.byId(r1.id)!.notifiedStatus, "revoked");
    assert.deepEqual(b.byId(r1.id)!.revokedBy, DESKTOP);
    assert.equal(b.byId(r2.id)!.status, "asked");
    await assert.rejects(b.request("pm", REQ), (e: unknown) => (e as ApprovalError).code === "BUSY");
    await b.reject(r2.id, DESKTOP);
    await assert.rejects(b.resolve(r2.id, "merge する", DESKTOP), (e: unknown) => (e as ApprovalError).code === "ALREADY_RESOLVED");
    // 追記だけ: 前の内容が先頭にそのまま残る
    const after = await readFile(file, "utf8");
    assert.ok(after.startsWith(before));
    assert.ok(after.length > before.length);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("台帳: 壊れた行は飛ばして読む。要約値が合わない件は get で断り、check に合わない", async () => {
  const dir = await tmp();
  const file = join(dir, "approvals.jsonl");
  try {
    const a = await createApprovals(file, () => {});
    const r = await a.request("pm", REQ);
    await a.resolve(r.id, "merge する", DESKTOP);
    const lines = (await readFile(file, "utf8")).split("\n").filter(Boolean);
    const asked = JSON.parse(lines[0]);
    asked.target.commit = "tampered"; // 要約値を変えずに中身だけ書き換えた
    await writeFile(file, `not json\n${JSON.stringify(asked)}\n${lines.slice(1).join("\n")}\n`);
    const logs: string[] = [];
    const b = await createApprovals(file, (m) => logs.push(m));
    assert.ok(logs.some((l) => l.includes("読めない")));
    assert.throws(() => b.get("pm", r.id), (e: unknown) => (e as ApprovalError).code === "CORRUPT");
    assert.equal(b.check("pm", { operation: "merge", target: { ...REQ.target, commit: "tampered" }, option: "merge する" }).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("台帳: check は操作と対象が全部同じ承認済み（approved / acted）だけ。取り消し・拒否・拒んだ件・他の session・対象違いは合わない", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const r = await a.request("pm", REQ);
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target, option: "merge する" }).length, 0, "asked は合わない");
    await a.resolve(r.id, "merge する", DESKTOP);
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target, option: "merge する" }).length, 1);
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target, option: "しない" }).length, 0);
    assert.equal(a.check("pm", { operation: "publish", target: REQ.target, option: "merge する" }).length, 0);
    assert.equal(a.check("pm", { operation: "merge", target: { ...REQ.target, commit: "zzz" }, option: "merge する" }).length, 0);
    assert.equal(a.check("pm", { operation: "merge", target: { repo: REQ.target.repo }, option: "merge する" }).length, 0, "項目が足りない");
    assert.equal(a.check("pm", { operation: "merge", target: { ...REQ.target, extra: "1" }, option: "merge する" }).length, 0, "項目が多い");
    assert.equal(a.check("other", { operation: "merge", target: REQ.target, option: "merge する" }).length, 0);
    await a.ack("pm", r.id, { ack: "acted" });
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target, option: "merge する" }).length, 1, "着手後も合う");
    await a.revoke(r.id, DESKTOP);
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target, option: "merge する" }).length, 0);

    const r2 = await a.request("pm", REQ);
    await a.resolve(r2.id, "merge する", DESKTOP);
    await a.ack("pm", r2.id, { ack: "declined", reason: "mismatch" });
    assert.equal(a.byId(r2.id)!.declineReason, "mismatch");
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target, option: "merge する" }).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- 鍵の種類・GraphQL・MCP ----

async function boot(dir: string, opts: { launcherKey?: string } = {}) {
  const approvals = await createApprovals(join(dir, "approvals.jsonl"), () => {});
  const clientKeys = await createClientKeys(join(dir, "client-keys.json"), () => {});
  const tokens = createSessionTokens();
  const events = createEventHub();
  const core = createCore();
  const config = parseConfig({}, "/tmp/c.json");
  const services = { config, supervisor: { list: () => [] }, link: {}, sessions: { list: () => [] }, resession: {}, remotes: {}, login: {}, core, events, approvals, log: () => {} } as unknown as GraphqlServices;
  const h = await startHttpServer({
    createServer: () => createCenterServer({ config, supervisor: services.supervisor, link: services.link as never, sessions: services.sessions, remotes: services.remotes, approvals }),
    createSessionServer: (owner) => createSessionMcpServer({ remotes: services.remotes, owner, approvals }),
    sessionAuth: tokens,
    graphql: createGraphqlHandler(services, () => {}, opts.launcherKey ? { launcherKey: opts.launcherKey } : {}),
    ...(opts.launcherKey ? { launcherKey: opts.launcherKey } : {}),
    clientKeys,
    keyRange: createRangeCheck(["127.0.0.0/8"]),
    core,
    events,
    port: 0,
    bind: "127.0.0.1",
    token: TOKEN,
    log: () => {},
  });
  const base = `http://127.0.0.1:${h.port}`;
  const issue = async (kind?: string): Promise<string> => {
    const r = await fetch(`${base}${KEY_PATH}`, { method: "POST", ...(kind ? { body: JSON.stringify({ kind }) } : {}) });
    assert.equal(r.status, 200);
    return ((await r.json()) as { key: string }).key;
  };
  const gql = async (auth: string | undefined, query: string, variables: Record<string, unknown> = {}, extra: Record<string, string> = {}) => {
    const r = await fetch(`${base}/graphql`, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...extra }, body: JSON.stringify({ query, variables }) });
    return { status: r.status, body: (r.status === 200 ? await r.json() : null) as { data?: any; errors?: { message: string; extensions: { code: string } }[] } | null };
  };
  const sessionClient = async (name: string): Promise<Client> => {
    const c = new Client({ name: "s", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/session`), { requestInit: { headers: { authorization: `Bearer ${tokens.issue(name)}`, "X-Bantou-Session": name } } }));
    return c;
  };
  return { h, base, approvals, clientKeys, tokens, issue, gql, sessionClient, core };
}

const RESOLVE = `mutation($id:String!,$o:String!){ resolveApproval(id:$id, option:$o){ id status option resolvedBy{ kind id } } }`;
const REJECT = `mutation($id:String!){ rejectApproval(id:$id){ id status } }`;
const REVOKE = `mutation($id:String!){ revokeApproval(id:$id){ id status } }`;

test("確定・取り消し: desktop の種類（今の token・既定の鍵）は通り、mcp の種類の鍵・session の token・鍵なしは断る", async () => {
  const dir = await tmp();
  const t = await boot(dir);
  try {
    const desktopKey = await t.issue(); // body なし = 今の呼び方 = desktop
    const desktopKey2 = await t.issue("desktop");
    const mcpKey = await t.issue("mcp");
    const sessionToken = t.tokens.issue("pm");
    const q = await t.approvals.request("pm", REQ);

    // 断る: mcp の鍵（認証は通る = query は読める。mutation は FORBIDDEN）
    for (const m of [RESOLVE, REJECT, REVOKE]) {
      const r = await t.gql(mcpKey, m, { id: q.id, o: "merge する" });
      assert.equal(r.status, 200);
      assert.equal(r.body!.errors![0].extensions.code, "FORBIDDEN", m);
    }
    assert.equal(t.approvals.byId(q.id)!.status, "asked", "断った確定は何も変えない");
    // 読める
    const read = await t.gql(mcpKey, `{ pendingApprovals{ id question options target digest status } }`);
    assert.equal(read.body!.data.pendingApprovals[0].id, q.id);
    assert.equal(read.body!.data.pendingApprovals[0].target.commit, "abc123");
    // session の token・鍵なし・不正な鍵は /graphql に入れない
    assert.equal((await t.gql(sessionToken, RESOLVE, { id: q.id, o: "merge する" })).status, 401);
    assert.equal((await t.gql(undefined, RESOLVE, { id: q.id, o: "merge する" })).status, 401);
    assert.equal((await t.gql("nope", RESOLVE, { id: q.id, o: "merge する" })).status, 401);
    assert.equal(t.approvals.byId(q.id)!.status, "asked");

    // 通る: 既定の鍵（desktop）。最初の 1 つで決まり、後の desktop は「既に決まっている」
    const ok = await t.gql(desktopKey, RESOLVE, { id: q.id, o: "merge する" });
    assert.equal(ok.body!.errors, undefined);
    assert.equal(ok.body!.data.resolveApproval.status, "approved");
    assert.equal(ok.body!.data.resolveApproval.resolvedBy.kind, "desktop");
    assert.match(ok.body!.data.resolveApproval.resolvedBy.id, /^key-[0-9a-f]{8}$/);
    const late = await t.gql(desktopKey2, REJECT, { id: q.id });
    assert.equal(late.body!.errors![0].extensions.code, "ALREADY_RESOLVED");
    assert.equal(t.approvals.byId(q.id)!.status, "approved");
    // 取り消しも desktop だけ。今の token は desktop の種類
    assert.equal((await t.gql(mcpKey, REVOKE, { id: q.id })).body!.errors![0].extensions.code, "FORBIDDEN");
    const rv = await t.gql(TOKEN, REVOKE, { id: q.id });
    assert.equal(rv.body!.data.revokeApproval.status, "revoked");
    assert.equal(t.approvals.byId(q.id)!.revokedBy!.id, "token");
    // 台帳の query
    const all = await t.gql(mcpKey, `{ approvals(status:[revoked]){ id status session } }`);
    assert.deepEqual(all.body!.data.approvals, [{ id: q.id, status: "revoked", session: "pm" }]);
  } finally {
    await t.h.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("確定: 不正な kind の鍵の要求は 400。鍵の記録に kind が無い既存の鍵は desktop として通る（移行）", async () => {
  const dir = await tmp();
  try {
    // この変更の前に発行された鍵（kind 無しの記録）
    const { createHash } = await import("node:crypto");
    const oldKey = "old-key-0123456789abcdef0123456789abcdef";
    await writeFile(join(dir, "client-keys.json"), JSON.stringify([{ hash: createHash("sha256").update(oldKey).digest("hex"), issuedAt: "2026-01-01T00:00:00Z" }]));
    const t = await boot(dir);
    try {
      const bad = await fetch(`${t.base}${KEY_PATH}`, { method: "POST", body: JSON.stringify({ kind: "root" }) });
      assert.equal(bad.status, 400);
      const q = await t.approvals.request("pm", REQ);
      const r = await t.gql(oldKey, RESOLVE, { id: q.id, o: "しない" });
      assert.equal(r.body!.errors, undefined);
      assert.equal(r.body!.data.resolveApproval.resolvedBy.kind, "desktop");
      // 保存された記録は kind を持つ。再起動しても mcp は mcp のまま
      const mcp = await t.issue("mcp");
      const re = await createClientKeys(join(dir, "client-keys.json"), () => {});
      assert.equal(re.identify(`Bearer ${mcp}`)?.kind, "mcp");
      assert.equal(re.identify(`Bearer ${oldKey}`)?.kind, "desktop");
    } finally {
      await t.h.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("session 向けの MCP: request → (desktop が確定) → get / ack / check。自分の件だけ。同時 1 件。error は isError", async () => {
  const dir = await tmp();
  const t = await boot(dir);
  const pm = await t.sessionClient("pm");
  const other = await t.sessionClient("other");
  try {
    const names = (await pm.listTools()).tools.map((x) => x.name);
    for (const n of ["approval_request", "approval_get", "approval_ack", "approval_check", "approval_withdraw"]) assert.ok(names.includes(n), n);
    // 確定・取り消しの道具は無い
    assert.ok(names.every((n) => !/resolve|reject|revoke|approve/.test(n)));

    const req = jsonOf(await pm.callTool({ name: "approval_request", arguments: REQ }));
    assert.equal(req.status, "asked");
    assert.equal(req.notifiedStatus, undefined);
    const second = await pm.callTool({ name: "approval_request", arguments: REQ });
    assert.equal(second.isError, true);
    assert.equal(jsonOf(second).code, "BUSY");
    // 待ち続けない: asked のまま即返る
    assert.equal(jsonOf(await pm.callTool({ name: "approval_get", arguments: {} })).status, "asked");
    // 他の session からは見えない・触れない
    assert.equal((await other.callTool({ name: "approval_get", arguments: { id: req.id } })).isError, true);
    assert.equal((await other.callTool({ name: "approval_withdraw", arguments: { id: req.id } })).isError, true);

    const key = await t.issue();
    await t.gql(key, RESOLVE, { id: req.id, o: "merge する" });
    const got = jsonOf(await pm.callTool({ name: "approval_get", arguments: { id: req.id } }));
    assert.equal(got.status, "approved");
    assert.equal(got.option, "merge する");
    assert.equal(got.resolvedBy.kind, "desktop");
    assert.equal(got.digest, digestOf(REQ as never));

    assert.deepEqual(jsonOf(await pm.callTool({ name: "approval_check", arguments: { operation: "merge", target: REQ.target, option: "merge する" } })).found, true);
    assert.equal(jsonOf(await pm.callTool({ name: "approval_check", arguments: { operation: "merge", target: REQ.target, option: "しない" } })).found, false);
    assert.equal((await pm.callTool({ name: "approval_check", arguments: { operation: "merge", target: REQ.target } })).isError, true, "option は必須");
    assert.equal(jsonOf(await pm.callTool({ name: "approval_check", arguments: { operation: "merge", target: { ...REQ.target, commit: "x" }, option: "merge する" } })).found, false);
    assert.equal(jsonOf(await other.callTool({ name: "approval_check", arguments: { operation: "merge", target: REQ.target, option: "merge する" } })).found, false);

    // 拒む理由は種類だけ。経路は選べない
    assert.equal((await pm.callTool({ name: "approval_ack", arguments: { id: req.id, action: "decline", reason: "経路が違う" } })).isError, true);
    const noReason = await pm.callTool({ name: "approval_ack", arguments: { id: req.id, action: "decline" } });
    assert.equal(noReason.isError, true);
    assert.equal(jsonOf(await pm.callTool({ name: "approval_ack", arguments: { id: req.id, action: "act" } })).status, "acted");
    assert.equal((await pm.callTool({ name: "approval_ack", arguments: { id: req.id, action: "act" } })).isError, true, "ack は 1 回");

    // 取り下げ
    const r2 = jsonOf(await pm.callTool({ name: "approval_request", arguments: REQ }));
    assert.equal(jsonOf(await pm.callTool({ name: "approval_withdraw", arguments: { id: r2.id } })).status, "withdrawn");
    assert.equal((await t.gql(key, RESOLVE, { id: r2.id, o: "しない" })).body!.errors![0].extensions.code, "ALREADY_RESOLVED");
  } finally {
    await pm.close().catch(() => {});
    await other.close().catch(() => {});
    await t.h.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("外向けの /mcp: approval_list（読み取りだけ）は mcp の鍵でも使え、確定・取り消し・取り下げ・ack の道具は無い", async () => {
  const dir = await tmp();
  const t = await boot(dir);
  const c = new Client({ name: "x", version: "0" });
  try {
    const mcpKey = await t.issue("mcp");
    await c.connect(new StreamableHTTPClientTransport(new URL(`${t.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${mcpKey}` } } }));
    const names = (await c.listTools()).tools.map((x) => x.name);
    assert.ok(names.includes("approval_list"));
    assert.ok(names.every((n) => !/^approval_(resolve|reject|revoke|approve|ack|get|check|request|withdraw)/.test(n)));
    const q = await t.approvals.request("pm", REQ);
    const l = jsonOf(await c.callTool({ name: "approval_list", arguments: {} }));
    assert.deepEqual(l.map((x: { id: string }) => x.id), [q.id]);
    await t.approvals.resolve(q.id, "しない", DESKTOP);
    assert.deepEqual(jsonOf(await c.callTool({ name: "approval_list", arguments: {} })), []);
    assert.equal(jsonOf(await c.callTool({ name: "approval_list", arguments: { status: ["approved"], session: "pm" } }))[0].status, "approved");
  } finally {
    await c.close().catch(() => {});
    await t.h.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("subscription: 問いの増減・状態の変化が approvalsChanged で届く", async () => {
  const dir = await tmp();
  const t = await boot(dir);
  try {
    const events: string[] = [];
    const ac = new AbortController();
    const r = await fetch(`${t.base}/graphql`, {
      method: "POST",
      signal: ac.signal,
      headers: { "content-type": "application/json", accept: "text/event-stream", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ query: "subscription{ approvalsChanged{ reason approval{ id status } } }" }),
    });
    const reader = r.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const next = async (): Promise<string> => {
      for (;;) {
        const i = buf.indexOf("\n\n");
        if (i >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (chunk.includes("data:")) return chunk;
          continue;
        }
        const { value, done } = await reader.read();
        if (done) throw new Error("closed");
        buf += dec.decode(value);
      }
    };
    await new Promise((res) => setTimeout(res, 100));
    const q = await t.approvals.request("pm", REQ);
    events.push(await next());
    await t.approvals.resolve(q.id, "merge する", DESKTOP);
    events.push(await next());
    ac.abort();
    assert.match(events[0], /"reason":"asked"/);
    assert.match(events[1], /"reason":"approved"/);
  } finally {
    await t.h.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- 知らせ ----

test("知らせ: 改名で件が付け替わっても、cap への知らせは増えない（付け替えは状態の変化ではない）", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const sent: string[] = [];
    const n = createApprovalNotifier({ approvals: a, notify: async (session) => (sent.push(session), { ok: true }), exists: () => true, core: { input: () => true }, log: () => {}, submitDelayMs: 1 });
    const tick = () => new Promise((r) => setTimeout(r, 20));
    const r1 = await a.request("old", REQ);
    await a.resolve(r1.id, "merge する", DESKTOP);
    const r2 = await a.request("old", { ...REQ, operation: "publish" });
    await a.reject(r2.id, DESKTOP);
    await tick();
    assert.deepEqual(sent, ["old", "old"]);
    const reasons: string[] = [];
    a.subscribe((c) => reasons.push(c.reason));
    await a.sessionRenamed("old", "new");
    await tick();
    assert.deepEqual(reasons, ["renamed", "renamed"], "画面の購読には届く");
    assert.deepEqual(sent, ["old", "old"], "新しい名前の session へ、動きがあるとは知らせない");
    n.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("add-startup-waiting-status 1.3: 起動の途中で止まっている間は、承認の知らせ直しを端末へ書かない", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const r1 = await a.request("s1", REQ);
    await a.resolve(r1.id, "merge する", DESKTOP);
    for (const blocked of [true, false]) {
      const written: string[] = [];
      const n = createApprovalNotifier({ approvals: a, notify: async () => ({ ok: true }), exists: () => true, core: { input: (_s: string, d: Buffer) => (written.push(d.toString()), true) }, blocked: () => blocked, log: () => {}, submitDelayMs: 1 });
      n.onEvents("s1", [{ type: "ready", at: 0, origin: "startup" }], false);
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(written.length > 0, !blocked);
      n.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("知らせ: 確定・却下・取り消しだけ cap へ知らせる。文面は承認ではなく、状態の名前を書かず approval_get を指す。着手後の取り消しも知らせる", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const sent: { session: string; text: string }[] = [];
    const n = createApprovalNotifier({ approvals: a, notify: async (session, text) => (sent.push({ session, text }), { ok: true }), exists: () => true, core: { input: () => true }, log: () => {}, submitDelayMs: 1 });
    const tick = () => new Promise((r) => setTimeout(r, 20));
    const r1 = await a.request("pm", REQ);
    await tick();
    assert.equal(sent.length, 0, "問いの登録は知らせない");
    await a.resolve(r1.id, "merge する", DESKTOP);
    await tick();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].session, "pm");
    assert.match(sent[0].text, /approval_get/);
    assert.match(sent[0].text, /この文は承認ではない/);
    assert.equal(sent[0].text, noticeText({ id: r1.id }));
    assert.equal(a.byId(r1.id)!.notifiedStatus, "approved");
    await a.ack("pm", r1.id, { ack: "acted" });
    await a.revoke(r1.id, DESKTOP); // 着手後の取り消しも cap へ
    await tick();
    assert.equal(sent.length, 2);
    assert.equal(a.byId(r1.id)!.notifiedStatus, "revoked");
    const r2 = await a.request("pm", REQ);
    await a.reject(r2.id, DESKTOP);
    await tick();
    assert.equal(sent.length, 3);
    // どの知らせの文面にも状態の名前・「承認済み」が無い
    for (const m of sent) assert.doesNotMatch(m.text, /approved|rejected|revoked|acted|declined|asked|承認済み/);
    n.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("知らせ直し: 知らせに失敗した件は suffix の対象。送れた最初の入力で確定・取り消しは知らせ済みになり再送されない。承認済みは ack まで対象。消された session は対象外", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const inputs: string[] = [];
    let exists = true;
    const n = createApprovalNotifier({ approvals: a, notify: async () => ({ ok: false }), exists: () => exists, core: { input: (_s, d) => (inputs.push(d.toString()), true) }, log: () => {}, submitDelayMs: 1 });
    const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
    const r1 = await a.request("pm", REQ);
    await a.resolve(r1.id, "merge する", DESKTOP);
    await tick();
    assert.equal(a.byId(r1.id)!.notifiedStatus, undefined, "知らせに失敗");
    const s1 = n.suffixFor("pm")!;
    assert.ok(s1.text.includes(r1.id));
    s1.sent();
    await tick();
    assert.ok(n.suffixFor("pm"), "承認済みは ack が付くまで知らせ直しの対象");
    await a.ack("pm", r1.id, { ack: "acted" });
    assert.equal(n.suffixFor("pm"), undefined);
    const r2 = await a.request("pm", REQ);
    await a.reject(r2.id, DESKTOP);
    await tick();
    const s2 = n.suffixFor("pm")!;
    assert.ok(s2.text.includes(r2.id));
    s2.sent();
    await tick();
    assert.equal(a.byId(r2.id)!.notifiedStatus, "rejected");
    assert.equal(n.suffixFor("pm"), undefined, "送れた後の再送は無い");
    // 消された session の件は知らせ直さない
    const r3 = await a.request("gone", REQ);
    await a.resolve(r3.id, "しない", DESKTOP);
    exists = false;
    assert.equal(n.suffixFor("gone"), undefined);
    exists = true;
    // 起動し直した session（他の最初の入力が無い）には単独で送り、送れたら知らせ済み。他が引き受ける時・startup / resume 以外は送らない
    const r4 = await a.request("pm", REQ);
    await a.reject(r4.id, DESKTOP);
    await tick();
    onHook(n, "pm", { hook_event_name: "SessionStart", source: "startup" }, true);
    onHook(n, "pm", { hook_event_name: "SessionStart", source: "compact" }, false);
    await tick();
    assert.equal(inputs.length, 0);
    onHook(n, "pm", { hook_event_name: "SessionStart", source: "resume" }, false);
    await tick(60);
    assert.ok(inputs[0]?.includes(r4.id));
    assert.equal(a.byId(r4.id)!.notifiedStatus, "rejected");
    onHook(n, "pm", { hook_event_name: "SessionStart", source: "startup" }, false);
    await tick();
    assert.equal(inputs.length, 2, "2 回目は送らない（bracketed paste + Enter の 2 つで 1 回分）");
    n.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("app 再起動の確認と承認の知らせ直し: 確認が引き受ける時は同じ起動の指示に足され、released の後に知らせ済みにする。承認の知らせだけの別の入力は送らない", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const inputs: string[] = [];
    const core = { input: (_s: string, d: Buffer) => (inputs.push(d.toString()), true) };
    const n = createApprovalNotifier({ approvals: a, notify: async () => ({ ok: false }), exists: () => true, core, log: () => {}, submitDelayMs: 1 });
    const rc = createRestartChecker({ resessionPending: () => false, log: () => {}, suffix: (s) => n.suffixFor(s) });
    const r = await a.request("pm", REQ);
    await a.reject(r.id, DESKTOP);
    await new Promise((x) => setTimeout(x, 20));
    const run = rc.prepare("pm")!;
    assert.ok(run.prompt.includes(RESTART_CHECK_TEXT) && run.prompt.includes(r.id));
    // 引き受けている起動（owned）では、SessionStart の hook は単独で知らせない
    onHook(n, "pm", { hook_event_name: "SessionStart", source: "startup" }, true);
    await new Promise((x) => setTimeout(x, 40));
    assert.deepEqual(inputs, []);
    assert.equal(a.byId(r.id)!.notifiedStatus, undefined, "released の前は知らせ済みにしない");
    await run.settle("released");
    await new Promise((x) => setTimeout(x, 20));
    assert.equal(a.byId(r.id)!.notifiedStatus, "rejected");
    n.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("範囲が空の center（sidecar の形）: 鍵の要求は 403 のまま。desktop の種類で認証済みの呼び出しだけ mcp の鍵を得られ、desktop の鍵は渡さない", async () => {
  const dir = await tmp();
  const clientKeys = await createClientKeys(join(dir, "client-keys.json"), () => {});
  const approvals = await createApprovals(join(dir, "approvals.jsonl"), () => {});
  const core = createCore();
  const events = createEventHub();
  const config = parseConfig({}, "/tmp/c.json");
  const services = { config, core, events, approvals, log: () => {} } as unknown as GraphqlServices;
  const h = await startHttpServer({ createServer: () => { throw new Error("unused"); }, graphql: createGraphqlHandler(services, () => {}), clientKeys, keyRange: createRangeCheck([]), port: 0, bind: "127.0.0.1", token: TOKEN, log: () => {} });
  const url = `http://127.0.0.1:${h.port}${KEY_PATH}`;
  const post = (body?: unknown, auth?: string) => fetch(url, { method: "POST", ...(auth ? { headers: { authorization: `Bearer ${auth}` } } : {}), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  try {
    assert.equal((await post({ kind: "mcp" })).status, 403, "認証なし");
    assert.equal((await post({ kind: "mcp" }, "nope")).status, 403);
    assert.equal((await post({ kind: "desktop" }, TOKEN)).status, 403, "desktop の鍵は範囲の外へ渡さない");
    assert.equal((await post(undefined, TOKEN)).status, 403);
    const r = await post({ kind: "mcp" }, TOKEN);
    assert.equal(r.status, 200);
    const { key } = (await r.json()) as { key: string };
    assert.equal(clientKeys.identify(`Bearer ${key}`)?.kind, "mcp");
    // mcp の鍵では、さらに鍵を取れない（mcp は desktop の種類ではない）
    assert.equal((await post({ kind: "mcp" }, key)).status, 403);
  } finally {
    await h.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- review の指摘（M1・T1〜T6・T10） ----

test("起動元の header: mcp の鍵 + 正しい header は desktop として確定でき resolvedBy は launcher。header が違えば FORBIDDEN。header だけで Bearer 無しは 401", async () => {
  const dir = await tmp();
  const LK = "launcher-key-0123456789abcdef";
  const t = await boot(dir, { launcherKey: LK });
  try {
    const mcpKey = await t.issue("mcp");
    const q = await t.approvals.request("pm", REQ);
    const bad = await t.gql(mcpKey, RESOLVE, { id: q.id, o: "しない" }, { "x-bantou-launcher": "wrong-launcher-key-0123456789" });
    assert.equal(bad.body!.errors![0].extensions.code, "FORBIDDEN");
    assert.equal((await t.gql(undefined, RESOLVE, { id: q.id, o: "しない" }, { "x-bantou-launcher": LK })).status, 401);
    assert.equal(t.approvals.byId(q.id)!.status, "asked");
    const ok = await t.gql(mcpKey, RESOLVE, { id: q.id, o: "しない" }, { "x-bantou-launcher": LK });
    assert.equal(ok.body!.errors, undefined);
    assert.equal(ok.body!.data.resolveApproval.resolvedBy.kind, "desktop");
    assert.equal(ok.body!.data.resolveApproval.resolvedBy.id, "launcher");
  } finally {
    await t.h.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("素性の無い呼び出しは FORBIDDEN（resolver を直接呼ぶ・context に client が無い）。OPTIONS（preflight）は何も実行しない", async () => {
  const dir = await tmp();
  const t = await boot(dir);
  try {
    const q = await t.approvals.request("pm", REQ);
    const ctx = { services: { approvals: t.approvals }, launcher: false } as never;
    for (const [name, args] of [["resolveApproval", { id: q.id, option: "しない" }], ["rejectApproval", { id: q.id }], ["revokeApproval", { id: q.id }]] as const) {
      await assert.rejects(Promise.resolve(mutationResolvers[name]({}, args, ctx)), (e: unknown) => (e as { extensions?: { code?: string } }).extensions?.code === "FORBIDDEN", name);
    }
    const pre = await fetch(`${t.base}/graphql`, { method: "OPTIONS", headers: { origin: "http://localhost", "access-control-request-method": "POST" } });
    assert.ok(pre.status < 300);
    assert.equal(t.approvals.byId(q.id)!.status, "asked");
  } finally {
    await t.h.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("鍵の要求（範囲の外）: desktop の鍵（token でなく）が {kind:mcp} で 200。壊れた JSON は 400、大きい body は 413、Authorization 無しは body を読まず 403", async () => {
  const dir = await tmp();
  const clientKeys = await createClientKeys(join(dir, "client-keys.json"), () => {});
  const desktopKey = await clientKeys.issue("desktop");
  const mcpKey = await clientKeys.issue("mcp");
  const h = await startHttpServer({ createServer: () => { throw new Error("unused"); }, graphql: async (_q, r) => void r.end("{}"), clientKeys, keyRange: createRangeCheck([]), port: 0, bind: "127.0.0.1", token: TOKEN, log: () => {} });
  const post = (auth: string | undefined, body?: string) => fetch(`http://127.0.0.1:${h.port}${KEY_PATH}`, { method: "POST", ...(auth ? { headers: { authorization: `Bearer ${auth}` } } : {}), ...(body !== undefined ? { body } : {}) });
  try {
    const ok = await post(desktopKey, JSON.stringify({ kind: "mcp" }));
    assert.equal(ok.status, 200);
    assert.equal(clientKeys.identify(`Bearer ${((await ok.json()) as { key: string }).key}`)?.kind, "mcp");
    assert.equal((await post(desktopKey, "{broken")).status, 400);
    assert.equal((await post(desktopKey, JSON.stringify({ kind: "root" }))).status, 400);
    assert.equal((await post(desktopKey, JSON.stringify({ kind: "mcp", pad: "x".repeat(2000) }))).status, 413);
    assert.equal((await post(undefined, JSON.stringify({ kind: "mcp" }))).status, 403);
    assert.equal((await post(mcpKey, JSON.stringify({ kind: "mcp" }))).status, 403, "mcp の鍵では取れない");
  } finally {
    await h.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("mcp の鍵・kind の無い既存の鍵: terminalInput（既存の動き。#8 は未決）と subscription は今までどおり通る（FORBIDDEN にならない）", async () => {
  const dir = await tmp();
  const { createHash } = await import("node:crypto");
  const oldKey = "old-key-0123456789abcdef0123456789abcdef";
  await writeFile(join(dir, "client-keys.json"), JSON.stringify([{ hash: createHash("sha256").update(oldKey).digest("hex"), issuedAt: "2026-01-01T00:00:00Z" }]));
  const t = await boot(dir);
  try {
    t.core.register("pm");
    const mcpKey = await t.issue("mcp");
    for (const key of [mcpKey, oldKey]) {
      const r = await t.gql(key, `mutation{ terminalInput(session:"nothing", dataB64:"YQ==") }`);
      assert.equal(r.status, 200);
      assert.notEqual(r.body!.errors?.[0]?.extensions.code, "FORBIDDEN");
      const sub = await fetch(`${t.base}/graphql`, { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream", authorization: `Bearer ${key}` }, body: JSON.stringify({ query: "subscription{ sessionsChanged{ name } }" }), signal: AbortSignal.timeout(300) }).catch(() => null);
      assert.equal(sub?.status, 200);
    }
  } finally {
    await t.h.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("台帳の読み込み: 末尾に改行の無い行は最初の追記の前に改行を足す。形の違う行・知らない type は飛ばして query が全体で落ちない。acked・withdrawn は再起動後に再生される。確定・取り消しの行に要約値が残る", async () => {
  const dir = await tmp();
  const file = join(dir, "approvals.jsonl");
  try {
    const a = await createApprovals(file, () => {});
    const r1 = await a.request("pm", REQ);
    await a.resolve(r1.id, "merge する", DESKTOP);
    await a.ack("pm", r1.id, { ack: "declined", reason: "safety" });
    const r2 = await a.request("pm", REQ);
    await a.withdraw("pm", r2.id);
    const r3 = await a.request("pm", REQ);
    await a.resolve(r3.id, "merge する", DESKTOP);
    await a.revoke(r3.id, DESKTOP);
    const lines = (await readFile(file, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    for (const l of lines.filter((x) => x.type === "resolved" || x.type === "revoked")) assert.equal(typeof l.digest, "string");
    assert.equal(lines.find((x) => x.type === "resolved").digest, a.byId(r1.id)!.digest);

    // 形の違う行・知らない type・途中で切れた末尾（改行無し）を足す
    const bad = [JSON.stringify({ type: "asked", at: "2026-01-01T00:00:00Z", id: "x" }), JSON.stringify({ type: "mystery", at: "t", id: "y" }), "[1,2]", '{"type":"withdrawn","at":"2026-01-01T00:00:00Z","id":"zz"}'];
    await writeFile(file, `${(await readFile(file, "utf8"))}${bad.join("\n")}`);
    const logs: string[] = [];
    const b = await createApprovals(file, (m) => logs.push(m));
    assert.ok(logs.filter((l) => l.includes("読めない")).length >= 3);
    assert.equal(b.byId(r1.id)!.status, "declined");
    assert.equal(b.byId(r1.id)!.declineReason, "safety");
    assert.equal(b.byId(r2.id)!.status, "withdrawn");
    assert.equal(b.byId(r3.id)!.status, "revoked");
    assert.equal(b.list().length, 3, "形の違う行は件を作らない");
    // 末尾に改行が無かったので、追記は新しい行から始まる
    const r4 = await b.request("pm", REQ);
    const c = await createApprovals(file, () => {});
    assert.equal(c.byId(r4.id)!.status, "asked");
    // 確定の行の要約値が件と合わなければ get・check は断る
    const txt = (await readFile(file, "utf8")).replace(new RegExp(`("type":"resolved","at":"[^"]*","id":"${r1.id}","digest":")[0-9a-f]{64}`), "$1" + "0".repeat(64));
    await writeFile(file, txt);
    const d = await createApprovals(file, () => {});
    assert.throws(() => d.get("pm", r1.id), (e: unknown) => (e as ApprovalError).code === "CORRUPT");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("M1: worker の ws の派生 token は /ws/worker だけで通り、/graphql の確定・/mcp・/auth/key・/events では通らない。旧い形（center の token）の ws は当面通る", async () => {
  const dir = await tmp();
  const t = await boot(dir);
  const tracker = createWorkerTracker();
  const clientKeys = await createClientKeys(join(dir, "ck2.json"), () => {});
  const h = await startHttpServer({
    createServer: () => { throw new Error("unused"); },
    graphql: createGraphqlHandler({ approvals: t.approvals, core: createCore(), events: createEventHub(), log: () => {} } as unknown as GraphqlServices, () => {}),
    workerTracker: tracker,
    events: createEventHub(),
    core: createCore(),
    sessionAuth: createSessionTokens(),
    createSessionServer: () => { throw new Error("unused"); },
    schemas: () => ({}),
    clientKeys,
    keyRange: createRangeCheck(["127.0.0.0/8"]),
    port: 0,
    bind: "127.0.0.1",
    token: TOKEN,
    log: () => {},
  });
  const base = `http://127.0.0.1:${h.port}`;
  const derived = workerTokenOf(TOKEN);
  const open = (token: string) =>
    new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${h.port}${WORKER_WS_PATH}?token=${encodeURIComponent(token)}`);
      ws.once("open", () => resolve(ws));
      ws.once("error", reject);
      ws.once("unexpected-response", (_q, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    });
  try {
    assert.notEqual(derived, TOKEN);
    const q = await t.approvals.request("pm", REQ);
    // 派生 token で ws は通る。launch の URL に載るのは派生 token（center の token ではない）
    const w1 = await open(derived);
    w1.send(JSON.stringify({ "parent-id": "pm-cap", at: new Date().toISOString() }));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(tracker.stateOf("pm-cap"), "running");
    w1.close();
    // 旧い形（center の token そのまま）も ws だけは通る
    (await open(TOKEN)).close();
    await assert.rejects(open("wrong-token-123456"), /HTTP 401/);
    // 派生 token は他の口では通らない
    const auth = { authorization: `Bearer ${derived}` };
    const g = await fetch(`${base}/graphql`, { method: "POST", headers: { "content-type": "application/json", ...auth }, body: JSON.stringify({ query: RESOLVE, variables: { id: q.id, o: "しない" } }) });
    assert.equal(g.status, 401);
    assert.equal((await fetch(`${base}/mcp`, { method: "POST", headers: auth, body: "{}" })).status, 401);
    assert.equal((await fetch(`${base}${KEY_PATH}`, { method: "POST", headers: auth, body: JSON.stringify({ kind: "mcp" }) })).status, 200, "範囲の中の接続元には誰にでも渡る（今のまま）");
    assert.equal((await fetch(`${base}/events`, { headers: auth })).status, 401);
    // 派生 token は /mcp/session・/sessions/<n>/input でも通らない（/mcp/schemas は protocol 2.2.0 から Bearer を検査しないので 401 にならない）
    assert.equal((await fetch(`${base}/mcp/session`, { method: "POST", headers: { ...auth, "x-bantou-session": "pm" }, body: "{}" })).status, 401);
    assert.equal((await fetch(`${base}/sessions/pm/input`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ data: "eA==" }) })).status, 401);
    assert.notEqual((await fetch(`${base}/mcp/schemas`, { method: "POST", headers: auth, body: "{}" })).status, 401);
    assert.equal(t.approvals.byId(q.id)!.status, "asked");
    // 範囲の外では、派生 token では鍵が取れない
    const out = await startHttpServer({ createServer: () => { throw new Error("unused"); }, graphql: async (_a, r) => void r.end("{}"), clientKeys, keyRange: createRangeCheck([]), port: 0, bind: "127.0.0.1", token: TOKEN, log: () => {} });
    assert.equal((await fetch(`http://127.0.0.1:${out.port}${KEY_PATH}`, { method: "POST", headers: auth, body: JSON.stringify({ kind: "mcp" }) })).status, 403);
    await out.close();
  } finally {
    await h.close();
    await t.h.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("台帳: 利用者が「しない」を選んだ件は、進める側の option で check しても合わない（status は approved）", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const r = await a.request("pm", REQ);
    await a.resolve(r.id, "しない", DESKTOP);
    assert.equal(a.get("pm", r.id).status, "approved");
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target, option: "merge する" }).length, 0, "進める側の option では found: false");
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target, option: "しない" }).length, 1, "選ばれた option そのものには合う（呼ぶ側が進める側を渡す）");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("台帳: session を消すと、待ちの問いは withdrawn、承認済み・着手後の件も get・ack・check に届かない。行は消えない。同じ名前の新しい session には届かない", async () => {
  const dir = await tmp();
  const file = join(dir, "approvals.jsonl");
  try {
    const a = await createApprovals(file, () => {});
    const approved = await a.request("pm", REQ);
    await a.resolve(approved.id, "merge する", DESKTOP);
    const q = await a.request("pm", { ...REQ, operation: "publish" });
    const acted = await a.request("pm2", REQ);
    await a.resolve(acted.id, "merge する", DESKTOP);
    await a.ack("pm2", acted.id, { ack: "acted" });
    const asked2 = await a.request("other", REQ);
    const before = (await readFile(file, "utf8")).split("\n").filter(Boolean).length;
    const seen: string[] = [];
    a.subscribe((c) => seen.push(c.reason));
    await a.sessionRemoved("pm");
    await a.sessionRemoved("pm2");
    assert.equal(a.byId(q.id)!.status, "withdrawn");
    assert.equal(a.byId(approved.id)!.status, "approved", "状態は書き換えない（印を足す）");
    assert.ok(a.byId(approved.id)!.sessionGoneAt);
    assert.ok(a.byId(acted.id)!.sessionGoneAt);
    assert.deepEqual(seen, ["approved", "withdrawn", "acted"], "印を付けた件ごとに知らせる（待ちだった件は withdrawn）");
    // 同じ名前で作り直した session: 前の件は届かず、check にも合わず、最新の件も無く、待ちの問いも出せる
    for (const name of ["pm", "pm2"]) {
      assert.equal(a.check(name, { operation: "merge", target: REQ.target, option: "merge する" }).length, 0);
      assert.throws(() => a.get(name), (e: unknown) => (e as ApprovalError).code === "NOT_FOUND");
    }
    assert.throws(() => a.get("pm", approved.id), (e: unknown) => (e as ApprovalError).code === "NOT_FOUND");
    await assert.rejects(a.ack("pm", approved.id, { ack: "acted" }), (e: unknown) => (e as ApprovalError).code === "NOT_FOUND");
    await assert.rejects(a.withdraw("pm", q.id), (e: unknown) => (e as ApprovalError).code === "NOT_FOUND");
    assert.equal((await a.request("pm", REQ)).status, "asked");
    // ほかの session の件は変わらない。外向けの一覧には残る
    assert.equal(a.byId(asked2.id)!.status, "asked");
    assert.equal(a.get("other", asked2.id).sessionGoneAt, undefined);
    assert.ok(a.list({ session: "pm" }).some((r) => r.id === approved.id));
    // 行は消えず、追記だけ増える。再起動しても同じ
    assert.ok((await readFile(file, "utf8")).split("\n").filter(Boolean).length > before);
    const b = await createApprovals(file, () => {});
    assert.ok(b.byId(approved.id)!.sessionGoneAt);
    assert.equal(b.check("pm", { operation: "merge", target: REQ.target, option: "merge する" }).length, 0);
    // もう一度呼んでも何も増えない
    const n = (await readFile(file, "utf8")).split("\n").filter(Boolean).length;
    await a.sessionRemoved("pm2");
    assert.equal((await readFile(file, "utf8")).split("\n").filter(Boolean).length, n);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("台帳: session の改名は、消された印の無い件だけを新しい名前へ付け替える。元の名前の新しい session には届かない。行は消えず、再起動しても同じ", async () => {
  const dir = await tmp();
  const file = join(dir, "approvals.jsonl");
  try {
    const a = await createApprovals(file, () => {});
    const approved = await a.request("old", REQ);
    await a.resolve(approved.id, "merge する", DESKTOP);
    const waiting = await a.request("old", { ...REQ, operation: "publish" });
    const gone = await a.request("older", REQ);
    await a.sessionRemoved("older");
    const seen: string[] = [];
    a.subscribe((c) => seen.push(`${c.approval.id}:${c.reason}`));
    await a.sessionRenamed("old", "new");
    assert.equal(a.byId(approved.id)!.session, "new");
    assert.equal(a.byId(waiting.id)!.session, "new");
    assert.equal(a.byId(gone.id)!.session, "older", "消された session の件は付け替えない");
    assert.deepEqual(seen, [`${approved.id}:renamed`, `${waiting.id}:renamed`], "付け替えは状態の変化ではない（reason = renamed）");
    assert.equal(a.check("new", { operation: "merge", target: REQ.target, option: "merge する" }).length, 1);
    assert.equal(a.check("old", { operation: "merge", target: REQ.target, option: "merge する" }).length, 0);
    assert.throws(() => a.get("old"), (e: unknown) => (e as ApprovalError).code === "NOT_FOUND");
    assert.equal((await a.request("old", REQ)).status, "asked", "元の名前の新しい session は、待ちの問いを出せる");
    const n = (await readFile(file, "utf8")).split("\n").filter(Boolean).length;
    await a.sessionRenamed("old", "new2"); // いま "old" の件は新しい session の物: 付け替わる（呼ぶ側が成功した改名だけで呼ぶ）
    await a.sessionRenamed("same", "same");
    const b = await createApprovals(file, () => {});
    assert.equal(b.byId(approved.id)!.session, "new");
    assert.ok((await readFile(file, "utf8")).split("\n").filter(Boolean).length > n);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("GraphQL: Approval.sessionGoneAt（消された session の件）と、消された時の approvalsChanged。centerInfo.clientKind は鍵の種類を返す", async () => {
  const dir = await tmp();
  const t = await boot(dir);
  try {
    const desktopKey = await t.issue("desktop");
    const mcpKey = await t.issue("mcp");
    const r = await t.approvals.request("pm", REQ);
    await t.approvals.resolve(r.id, "merge する", DESKTOP);
    const before = await t.gql(mcpKey, `{ approvals{ id sessionGoneAt } }`);
    assert.equal(before.body!.data.approvals[0].sessionGoneAt, null);
    await t.approvals.sessionRemoved("pm");
    const after = await t.gql(mcpKey, `{ approvals{ id status sessionGoneAt } }`);
    assert.equal(after.body!.data.approvals[0].status, "approved");
    assert.match(after.body!.data.approvals[0].sessionGoneAt, /^\d{4}-/);
    assert.equal((await t.gql(desktopKey, `{ centerInfo{ clientKind } }`)).body!.data.centerInfo.clientKind, "desktop");
    assert.equal((await t.gql(mcpKey, `{ centerInfo{ clientKind } }`)).body!.data.centerInfo.clientKind, "mcp");
    // 起動元の token（鍵ではない）は desktop の種類
    assert.equal((await t.gql(TOKEN, `{ centerInfo{ clientKind } }`)).body!.data.centerInfo.clientKind, "desktop");
  } finally {
    await t.h.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("鍵の発行: 応答は { key, kind }（kind は発行した種類。body なしは desktop）", async () => {
  const dir = await tmp();
  const t = await boot(dir);
  try {
    const ask = async (body?: unknown) => (await (await fetch(`${t.base}${KEY_PATH}`, { method: "POST", ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })).json()) as { key: string; kind: string };
    assert.equal((await ask({ kind: "mcp" })).kind, "mcp");
    assert.equal((await ask({ kind: "desktop" })).kind, "desktop");
    const none = await ask();
    assert.equal(none.kind, "desktop");
    assert.equal(t.clientKeys.identify(`Bearer ${none.key}`)?.kind, "desktop");
  } finally {
    await t.h.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("知らせ: 消された session の件は、知らせも知らせ直しもしない（同じ名前の新しい session に届けない）", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const sent: string[] = [];
    const n = createApprovalNotifier({ approvals: a, notify: async (s) => (sent.push(s), { ok: true }), exists: () => true, core: { input: () => true }, log: () => {} });
    const r = await a.request("pm", REQ);
    await a.resolve(r.id, "merge する", DESKTOP);
    await new Promise((x) => setTimeout(x, 20));
    assert.equal(sent.length, 1);
    assert.ok(n.suffixFor("pm"));
    await a.sessionRemoved("pm");
    assert.equal(n.suffixFor("pm"), undefined, "知らせ直しの対象から外れる");
    await a.revoke(r.id, DESKTOP);
    await new Promise((x) => setTimeout(x, 20));
    assert.equal(sent.length, 1, "取り消しも新しい session へは知らせない");
    n.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
