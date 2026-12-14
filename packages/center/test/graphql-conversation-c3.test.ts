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

test("terminalInput・terminalResize: 会話の session は false で断り、TUI の session は今のまま通る", async () => {
  const d = Buffer.from("hi").toString("base64");
  const r = await run(`mutation($d: String!) { c: terminalInput(session: "conv", dataB64: $d) cr: terminalResize(session: "conv", cols: 80, rows: 24) t: terminalInput(session: "tui", dataB64: $d) tr: terminalResize(session: "tui", cols: 80, rows: 24) }`, { d });
  assert.equal(r.errors, undefined);
  assert.deepEqual({ ...r.data }, { c: false, cr: false, t: true, tr: true });
  assert.deepEqual(inputs, [["tui", "hi"]]);
  assert.deepEqual(resizes, ["tui"]);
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

test("古い client が会話の session を terminalOutput で購読すると、案内の 1 行が来て終わる。TUI の session は今のまま", async () => {
  const doc = parse(`subscription($s: String!) { terminalOutput(session: $s) { type id data status } }`);
  const it = (await subscribe({ schema, document: doc, contextValue: ctx, variableValues: { s: "conv" } })) as AsyncIterableIterator<ExecutionResult<Record<string, any>>>;
  const got: any[] = [];
  for await (const ev of it) got.push(ev.data!.terminalOutput);
  assert.equal(got.length, 2);
  assert.equal(got[0].type, "output");
  assert.equal(Buffer.from(got[0].data, "base64").toString(), `${CONVERSATION_VIEW_NOTICE}\r\n`);
  assert.doesNotMatch(Buffer.from(got[0].data, "base64").toString(), /\x1b/);
  assert.equal(got[1].status, "end");
  const tui = (await subscribe({ schema, document: doc, contextValue: ctx, variableValues: { s: "tui" } })) as AsyncIterableIterator<ExecutionResult<Record<string, any>>>;
  const first = await tui.next();
  await tui.return?.();
  assert.equal(Buffer.from(first.value.data.terminalOutput.data, "base64").toString(), "tui-out");
});

test("REST: 会話の session の POST /sessions/<n>/input・resize は 409、TUI の session は 204", async () => {
  const TOKEN = "c3-test-token-0123456789";
  const h = await startHttpServer({ createServer: () => { throw new Error("unused"); }, core: core as never, isConversation: (n) => sessions.conversationOf(n) !== undefined, port: 0, bind: "127.0.0.1", token: TOKEN, log: () => {} });
  stops.push(() => h.close());
  const post = (n: string, kind: string, body: unknown) =>
    fetch(`http://127.0.0.1:${h.port}/sessions/${n}/${kind}`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = Buffer.from("x").toString("base64");
  const c = await post("conv", "input", { data });
  assert.equal(c.status, 409);
  assert.match(((await c.json()) as { error: string }).error, /会話の表示/);
  assert.equal((await post("conv", "resize", { cols: 80, rows: 24 })).status, 409);
  assert.equal((await post("tui", "input", { data })).status, 204);
  assert.equal((await post("tui", "resize", { cols: 80, rows: 24 })).status, 204);
  assert.ok(inputs.some(([n, s]) => n === "tui" && s === "x"));
});

test("R35 M2: 古い client（center-client の端末の loop）が会話の session の REST output を開くと、案内は 1 回だけで、つなぎ直しが続かない", async () => {
  const { createTerminals } = await import("../../center-client/src/terminal.ts");
  const TOKEN = "c3-m2-token-0123456789ab";
  const h = await startHttpServer({ createServer: () => { throw new Error("unused"); }, core: core as never, isConversation: (n) => sessions.conversationOf(n) !== undefined, port: 0, bind: "127.0.0.1", token: TOKEN, log: () => {}, keepAliveMs: 20 });
  stops.push(() => h.close());
  let sleeps = 0;
  const outs: string[] = [];
  const states: string[] = [];
  const t = createTerminals({
    getTarget: async () => ({ url: `http://127.0.0.1:${h.port}`, token: TOKEN }) as never,
    // つなぎ直しの待ちは数えてすぐ返す（つなぎ直しが続けば数が増える）
    sleep: async () => void sleeps++,
    readTimeoutMs: 200,
  });
  const sub = t.openOutput("conv", { onOutput: (p) => void outs.push(Buffer.from((p as { data: string }).data, "base64").toString()), onStatus: (s) => void states.push(s.state) });
  // keepalive（20ms）が read の待ち（200ms）より短いので、開いたままなら切れない
  await new Promise((r) => setTimeout(r, 600));
  sub.stop();
  assert.deepEqual(outs, [`${CONVERSATION_VIEW_NOTICE}\r\n`]);
  assert.equal(sleeps, 0, "つなぎ直していない");
  assert.deepEqual(states, ["connected"]);
});
