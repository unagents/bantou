import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ApprovalError, createApprovals, digestOf, type ApprovalClient } from "../src/approvals.js";
import { createApprovalNotifier, noticeText } from "../src/approval-notify.js";
import { createClientKeys, createRangeCheck, KEY_PATH } from "../src/client-keys.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createEventHub } from "../src/events.js";
import type { GraphqlServices } from "../src/graphql/context.js";
import { createGraphqlHandler } from "../src/graphql/server.js";
import { startHttpServer } from "../src/http.js";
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
    assert.equal(b.check("pm", { operation: "merge", target: { ...REQ.target, commit: "tampered" } }).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("台帳: check は操作と対象が全部同じ承認済み（approved / acted）だけ。取り消し・拒否・拒んだ件・他の session・対象違いは合わない", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const r = await a.request("pm", REQ);
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target }).length, 0, "asked は合わない");
    await a.resolve(r.id, "merge する", DESKTOP);
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target }).length, 1);
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target, option: "merge する" }).length, 1);
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target, option: "しない" }).length, 0);
    assert.equal(a.check("pm", { operation: "publish", target: REQ.target }).length, 0);
    assert.equal(a.check("pm", { operation: "merge", target: { ...REQ.target, commit: "zzz" } }).length, 0);
    assert.equal(a.check("pm", { operation: "merge", target: { repo: REQ.target.repo } }).length, 0, "項目が足りない");
    assert.equal(a.check("pm", { operation: "merge", target: { ...REQ.target, extra: "1" } }).length, 0, "項目が多い");
    assert.equal(a.check("other", { operation: "merge", target: REQ.target }).length, 0);
    await a.ack("pm", r.id, { ack: "acted" });
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target }).length, 1, "着手後も合う");
    await a.revoke(r.id, DESKTOP);
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target }).length, 0);

    const r2 = await a.request("pm", REQ);
    await a.resolve(r2.id, "merge する", DESKTOP);
    await a.ack("pm", r2.id, { ack: "declined", reason: "mismatch" });
    assert.equal(a.byId(r2.id)!.declineReason, "mismatch");
    assert.equal(a.check("pm", { operation: "merge", target: REQ.target }).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- 鍵の種類・GraphQL・MCP ----

async function boot(dir: string, opts: { keyFile?: boolean } = {}) {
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
    graphql: createGraphqlHandler(services, () => {}),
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
  const gql = async (auth: string | undefined, query: string, variables: Record<string, unknown> = {}) => {
    const r = await fetch(`${base}/graphql`, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, body: JSON.stringify({ query, variables }) });
    return { status: r.status, body: (r.status === 200 ? await r.json() : null) as { data?: any; errors?: { message: string; extensions: { code: string } }[] } | null };
  };
  const sessionClient = async (name: string): Promise<Client> => {
    const c = new Client({ name: "s", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/session`), { requestInit: { headers: { authorization: `Bearer ${tokens.issue(name)}`, "X-Bantou-Session": name } } }));
    return c;
  };
  return { h, base, approvals, clientKeys, tokens, issue, gql, sessionClient };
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

    assert.deepEqual(jsonOf(await pm.callTool({ name: "approval_check", arguments: { operation: "merge", target: REQ.target } })).found, true);
    assert.equal(jsonOf(await pm.callTool({ name: "approval_check", arguments: { operation: "merge", target: { ...REQ.target, commit: "x" } } })).found, false);
    assert.equal(jsonOf(await other.callTool({ name: "approval_check", arguments: { operation: "merge", target: REQ.target } })).found, false);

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

test("知らせ: 承認済み・却下・取り消しだけ cap へ知らせる。文面は承認ではなく approval_get を指す。知らせ済みは再送しない", async () => {
  const dir = await tmp();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const sent: { session: string; text: string }[] = [];
    let ok = true;
    const inputs: string[] = [];
    const n = createApprovalNotifier({ approvals: a, notify: async (session, text) => (sent.push({ session, text }), { ok }), core: { input: (_s, d) => (inputs.push(d.toString()), true) }, log: () => {}, submitDelayMs: 1 });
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
    assert.ok(!/承認済み/.test(sent[0].text));
    assert.equal(sent[0].text, noticeText({ id: r1.id, status: "approved" }));
    assert.equal(a.byId(r1.id)!.notifiedStatus, "approved");
    // ack 前は知らせ直しの対象（ack の無い承認済み）。ack 後は対象外
    assert.ok(n.suffixFor("pm"));
    await a.ack("pm", r1.id, { ack: "acted" });
    assert.equal(n.suffixFor("pm"), undefined);
    // 知らせに失敗した却下は、知らせ済みにならず知らせ直される
    ok = false;
    const r2 = await a.request("pm", REQ);
    await a.reject(r2.id, DESKTOP);
    await tick();
    assert.equal(a.byId(r2.id)!.notifiedStatus, undefined);
    assert.ok(n.suffixFor("pm")?.includes(r2.id));
    ok = true;
    sent.length = 0;
    await n.renotifyAll();
    assert.equal(sent.length, 1);
    assert.equal(a.byId(r2.id)!.notifiedStatus, "rejected");
    // 起動し直した session（他の最初の入力が無い）には単独で知らせる。他が引き受ける時は送らない
    const r3 = await a.request("pm", REQ);
    await a.resolve(r3.id, "しない", DESKTOP);
    await tick();
    n.onHook("pm", { hook_event_name: "SessionStart", source: "startup" }, true);
    await tick();
    assert.equal(inputs.length, 0);
    n.onHook("pm", { hook_event_name: "SessionStart", source: "startup" }, false);
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(inputs[0]?.includes(r3.id));
    n.onHook("pm", { hook_event_name: "SessionStart", source: "compact" }, false);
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
