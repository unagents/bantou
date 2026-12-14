/**
 * C3: 古い client・古い center との互換（docs/design/conversation-view.md 3.3）。protocolFeatures・Session.view・
 * 会話の session の端末の入力を断る（GraphQL・REST）・会話の session への添付・古い client の端末の購読へ案内の 1 行。
 * 会話の session は sessions.conversationOf の形だけを渡す（本物の claude は起こさない）。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execute, parse, subscribe, type ExecutionResult } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";
import type { GraphqlContext } from "../src/graphql/context.js";
import { startHttpServer } from "../src/http.js";
import { CONVERSATION_VIEW_NOTICE } from "../src/conversation-compat.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-gql-c3-"));
const stops: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const s of stops) await s();
  rmSync(ROOT, { recursive: true, force: true });
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("c3")]);
const inputs: [string, string][] = [];
const resizes: string[] = [];
// "tui" だけが core に端末を持つ。"conv" は会話の session（core に無い）
const core = {
  has: (n: string) => n === "tui",
  userInput: (n: string, b: Buffer) => (inputs.push([n, b.toString()]), "ok" as const),
  resize: (n: string) => (resizes.push(n), true),
  subscribe: (n: string, _a: number | undefined, cb: (ev: unknown) => void) => {
    if (n !== "tui") return null;
    queueMicrotask(() => cb({ type: "chunk", id: 1, data: Buffer.from("tui-out") }));
    return () => {};
  },
};
const sessions = {
  conversationOf: (n: string) => (n === "conv" ? { hub: {}, budget: {} } : undefined),
  list: () => [{ name: "tui" }, { name: "conv" }],
};
const ctx = { services: { sessions, core, workspace: ROOT, config: {}, log: () => {} }, launcher: false, client: { kind: "desktop", id: "d1" } } as unknown as GraphqlContext;
const schema = buildSchema();
const run = async (src: string, variableValues: Record<string, unknown> = {}) =>
  (await execute({ schema, document: parse(src), contextValue: ctx, variableValues })) as ExecutionResult<Record<string, any>>;

test("protocolFeatures に conversation-v1（centerVersion・centerInfo・centerStatus）", async () => {
  const r = await run(`{ centerVersion { protocolFeatures } centerInfo { protocolFeatures } }`);
  assert.equal(r.errors, undefined);
  assert.ok(r.data!.centerVersion.protocolFeatures.includes("conversation-v1"));
  assert.ok(r.data!.centerInfo.protocolFeatures.includes("conversation-v1"));
  const it = (await subscribe({ schema, document: parse(`subscription { centerStatus { protocolFeatures } }`), contextValue: ctx })) as AsyncIterableIterator<ExecutionResult<Record<string, any>>>;
  const first = await it.next();
  await it.return?.();
  assert.ok(first.value.data.centerStatus.protocolFeatures.includes("conversation-v1"));
});

test("Session.view: 会話の session は conversation、TUI の session は terminal（一覧・session）", async () => {
  const r = await run(`{ sessions { sessions { name view } } conv: session(name: "conv") { view } tui: session(name: "tui") { view } }`);
  assert.equal(r.errors, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(r.data!.sessions.sessions)), [{ name: "tui", view: "terminal" }, { name: "conv", view: "conversation" }]);
  assert.equal(r.data!.conv.view, "conversation");
  assert.equal(r.data!.tui.view, "terminal");
});

test("terminalInput・terminalResize: どの session にも何もせず false（端末へは届かない）", async () => {
  const d = Buffer.from("hi").toString("base64");
  const r = await run(`mutation($d: String!) { c: terminalInput(session: "conv", dataB64: $d) cr: terminalResize(session: "conv", cols: 80, rows: 24) t: terminalInput(session: "tui", dataB64: $d) tr: terminalResize(session: "tui", cols: 80, rows: 24) }`, { d });
  assert.equal(r.errors, undefined);
  assert.deepEqual({ ...r.data }, { c: false, cr: false, t: false, tr: false });
  assert.deepEqual(inputs, []);
  assert.deepEqual(resizes, []);
});

test("attachToSession: 会話の session に添付でき、保存の形は今のまま（id = 保存した file 名）。未定義の session は NOT_FOUND", async () => {
  const r = await run(`mutation($d: String!) { attachToSession(session: "conv", type: "image/png", dataB64: $d) { path bytes } }`, { d: PNG.toString("base64") });
  assert.equal(r.errors, undefined);
  assert.equal(r.data!.attachToSession.bytes, PNG.length);
  assert.ok(r.data!.attachToSession.path.startsWith(join(ROOT, "conv", "attachments")));
  assert.ok(existsSync(r.data!.attachToSession.path));
  const t = await run(`mutation($d: String!) { attachToSession(session: "tui", type: "image/png", dataB64: $d) { bytes } }`, { d: PNG.toString("base64") });
  assert.equal(t.errors, undefined);
  const n = await run(`mutation($d: String!) { attachToSession(session: "nope", type: "image/png", dataB64: $d) { bytes } }`, { d: PNG.toString("base64") });
  assert.equal(n.errors?.[0]?.extensions?.code, "NOT_FOUND");
  // R35 L5 印の無い session は保存されていても core に無ければ前と同じく NOT_FOUND（会話の session だけが core 無しで通る）
  const stoppedCtx = { ...ctx, services: { ...ctx.services, sessions: { ...sessions, list: () => [{ name: "tui" }, { name: "conv" }, { name: "tui-stopped" }] } } } as unknown as GraphqlContext;
  const s = (await execute({ schema, document: parse(`mutation($d: String!) { attachToSession(session: "tui-stopped", type: "image/png", dataB64: $d) { bytes } }`), contextValue: stoppedCtx, variableValues: { d: PNG.toString("base64") } })) as ExecutionResult<Record<string, any>>;
  assert.equal(s.errors?.[0]?.extensions?.code, "NOT_FOUND");
});

test("古い client が terminalOutput を購読すると、どの session でも案内の 1 行が 1 回来て、end せず開いたまま。after 付き（再接続）は案内を出し直さない", async () => {
  const doc = parse(`subscription($s: String!, $a: Int) { terminalOutput(session: $s, after: $a) { type id data status } }`);
  for (const s of ["conv", "tui"]) {
    const it = (await subscribe({ schema, document: doc, contextValue: ctx, variableValues: { s } })) as AsyncIterableIterator<ExecutionResult<Record<string, any>>>;
    const first = await it.next();
    assert.equal(first.done, false, s);
    const ev = first.value.data!.terminalOutput;
    assert.equal(ev.type, "output");
    assert.equal(Buffer.from(ev.data, "base64").toString(), `${CONVERSATION_VIEW_NOTICE}\r\n`);
    assert.doesNotMatch(Buffer.from(ev.data, "base64").toString(), /\x1b/);
    const next = await Promise.race([it.next().then(() => "event"), new Promise((r) => setTimeout(() => r("open"), 150))]);
    assert.equal(next, "open", "end せず開いたまま");
    await it.return?.();
    const re = (await subscribe({ schema, document: doc, contextValue: ctx, variableValues: { s, a: 0 } })) as AsyncIterableIterator<ExecutionResult<Record<string, any>>>;
    const r2 = await Promise.race([re.next().then(() => "event"), new Promise((r) => setTimeout(() => r("none"), 150))]);
    assert.equal(r2, "none", "after 付きは案内を出さない");
    await re.return?.();
  }
});

test("REST: どの session の POST /sessions/<n>/input・resize も 200 {ok:false, notice}（端末へは届かない）", async () => {
  const TOKEN = "c3-test-token-0123456789";
  const h = await startHttpServer({ createServer: () => { throw new Error("unused"); }, core: core as never, isConversation: (n) => sessions.conversationOf(n) !== undefined, port: 0, bind: "127.0.0.1", token: TOKEN, log: () => {} });
  stops.push(() => h.close());
  const post = (n: string, kind: string, body: unknown) =>
    fetch(`http://127.0.0.1:${h.port}/sessions/${n}/${kind}`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = Buffer.from("x").toString("base64");
  for (const n of ["conv", "tui", "unknown"]) {
    for (const [kind, body] of [["input", { data }], ["resize", { cols: 80, rows: 24 }]] as const) {
      const r = await post(n, kind, body);
      assert.equal(r.status, 200, `${n} ${kind}`);
      assert.deepEqual(await r.json(), { ok: false, notice: CONVERSATION_VIEW_NOTICE });
    }
  }
  assert.deepEqual(inputs, []);
  assert.deepEqual(resizes, []);
});


test("REST: どの session の GET /sessions/<n>/output も案内を 1 回だけ流し、開いたままにする（Last-Event-ID: 0 では書き直さない）", async () => {
  const TOKEN = "c3-m2-token-0123456789ab";
  const h = await startHttpServer({ createServer: () => { throw new Error("unused"); }, core: core as never, isConversation: (n) => sessions.conversationOf(n) !== undefined, port: 0, bind: "127.0.0.1", token: TOKEN, log: () => {}, keepAliveMs: 20 });
  stops.push(() => h.close());
  for (const n of ["conv", "tui", "unknown"]) {
    for (const seen of [false, true]) {
      const ac = new AbortController();
      const res = await fetch(`http://127.0.0.1:${h.port}/sessions/${n}/output`, { headers: { authorization: `Bearer ${TOKEN}`, ...(seen ? { "last-event-id": "0" } : {}) }, signal: ac.signal });
      assert.equal(res.status, 200);
      const reader = res.body!.getReader();
      let text = "";
      const until = Date.now() + 150;
      while (Date.now() < until) {
        const r = await Promise.race([reader.read(), new Promise<null>((ok) => setTimeout(() => ok(null), 50))]);
        if (r && !r.done) text += new TextDecoder().decode(r.value);
        else if (r?.done) assert.fail("stream が閉じた");
      }
      ac.abort();
      assert.equal(text.includes(Buffer.from(`${CONVERSATION_VIEW_NOTICE}\r\n`).toString("base64")), !seen, `${n} seen=${seen}`);
    }
  }
});
