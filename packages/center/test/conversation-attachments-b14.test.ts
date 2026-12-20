/**
 * B14: sendMessage の attachmentIds。画像は claude の user の content に base64 の image の block、画像以外は path の文、
 * 他の session の id・大きすぎる画像は断る、user_message の event に base64 は入らない、codex は localImage。
 * 偽の claude（fixtures/fake-claude-supervisor.mjs）・偽の codex を使う。本物は起こさない。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execute, parse, type ExecutionResult } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";
import type { GraphqlContext } from "../src/graphql/context.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createConversationSupervisor } from "../src/conversation/conversation-supervisor.js";
import { createCodexConversation } from "../src/agents/codex/conversation.js";
import { startCodexAppServer, type CodexAppServerDriverOptions } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { resolveAttachments } from "../src/conversation/attachment-input.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL(".", import.meta.url)), ".tmp-b14-"));
const stops: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const s of stops) await s();
  rmSync(ROOT, { recursive: true, force: true });
});
const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

const WS = join(ROOT, "ws");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("fakepngbody")]);
for (const s of ["sess", "other"]) mkdirSync(join(WS, s, "attachments"), { recursive: true });
writeFileSync(join(WS, "sess", "attachments", "20261214-100000-01.png"), PNG);
writeFileSync(join(WS, "sess", "attachments", "doc.pdf"), "%PDF-1.4");
writeFileSync(join(WS, "sess", "attachments", "big.png"), Buffer.alloc(4 * 1024 * 1024));
writeFileSync(join(WS, "other", "attachments", "20261214-100000-02.png"), PNG);

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const USER_OUT = join(ROOT, "user-lines.jsonl");
const budget = createBufferBudget({ epoch: "ep1" });
const hub = createConversationHub({ budget });
const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, "locks", s)) });
const sup = createConversationSupervisor({ session: "sess", guard, hub, budget, claudePath: process.execPath, prefixArgs: [FAKE], cwd: process.cwd(), env: { ...process.env, FAKE_USER_OUT: USER_OUT } });
stops.push(() => sup.stop());
const ctx = {
  services: { sessions: { conversationOf: (n: string) => (n === "sess" ? { supervisor: sup, hub, budget } : undefined) }, workspace: WS },
  launcher: false,
  client: { kind: "desktop", id: "d1" },
} as unknown as GraphqlContext;
const schema = buildSchema();
const send = async (ids: string[]) =>
  (await execute({ schema, document: parse(`mutation($i: [String!]) { sendMessage(session: "sess", text: "見て", attachmentIds: $i) { result } }`), contextValue: ctx, variableValues: { i: ids } })) as ExecutionResult<Record<string, any>>;
const sendText = async (text: string, ids: string[]) =>
  (await execute({ schema, document: parse(`mutation($t: String!, $i: [String!]) { sendMessage(session: "sess", text: $t, attachmentIds: $i) { result } }`), contextValue: ctx, variableValues: { t: text, i: ids } })) as ExecutionResult<Record<string, any>>;
const userLines = () => (existsSync(USER_OUT) ? readFileSync(USER_OUT, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

test("画像の id 付きの発言は image の content で、画像以外は path の文で書かれ、event に base64 が入らない", async () => {
  assert.deepEqual(await sup.start(), { ok: true });
  const r = await send(["20261214-100000-01.png", "doc.pdf"]);
  assert.equal(r.errors, undefined);
  assert.equal(r.data!.sendMessage.result, "ok");
  await until(() => userLines().length >= 1);
  const content = userLines()[0].message.content;
  assert.ok(Array.isArray(content));
  assert.deepEqual(content[0], { type: "image", source: { type: "base64", media_type: "image/png", data: PNG.toString("base64") } });
  assert.deepEqual(content[1], { type: "text", text: `見て ${join(WS, "sess", "attachments", "doc.pdf")} ` });
  const um = hub.page("sess", { latest: true }, 200).events.find((e) => e.kind === "user_message");
  assert.ok(um && um.kind === "user_message");
  assert.deepEqual(um.attachments, [
    { id: "20261214-100000-01.png", name: "20261214-100000-01.png", mimeType: "image/png" },
    { id: "doc.pdf", name: "doc.pdf", mimeType: "application/pdf" },
  ]);
  assert.equal(JSON.stringify(um).includes(PNG.toString("base64")), false);
  await until(() => sup.state === "ready");
});

test("I12: 文が空（空白だけ）でも画像が在れば送れ、content は image の block だけ。添付も文も無ければ断る", async () => {
  const before = userLines().length;
  const none = await sendText("  ", []);
  assert.equal(none.errors?.[0]?.extensions?.code, "BAD_USER_INPUT");
  assert.equal(userLines().length, before);
  const r = await sendText("  ", ["20261214-100000-01.png"]);
  assert.equal(r.errors, undefined);
  assert.equal(r.data!.sendMessage.result, "ok");
  await until(() => userLines().length >= before + 1);
  const content = userLines()[before].message.content;
  assert.deepEqual(content, [{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG.toString("base64") } }]);
  await until(() => sup.state === "ready");
});

test("他の session の id・無い id・大きすぎる画像・path の抜けは BAD_USER_INPUT で断り、送らない", async () => {
  const before = userLines().length;
  for (const ids of [["20261214-100000-02.png"], [join(WS, "other", "attachments", "20261214-100000-02.png")], ["../other/attachments/20261214-100000-02.png"], ["big.png"], ["nope.png"]]) {
    const r = await send(ids);
    assert.equal(r.errors?.[0]?.extensions?.code, "BAD_USER_INPUT", JSON.stringify(ids));
  }
  assert.equal(userLines().length, before);
});

test("workspace の path そのものも、その session の物なら受ける", async () => {
  const a = await resolveAttachments({ workspace: WS, session: "sess", ids: [join(WS, "sess", "attachments", "doc.pdf")] });
  assert.equal(a[0].ref.id, "doc.pdf");
  assert.equal(a[0].image, undefined);
  await assert.rejects(resolveAttachments({ workspace: undefined, session: "sess", ids: ["doc.pdf"] }));
});

test("codex: 画像は UserInput の localImage、画像以外は path の文で turn/start に載り、event に AttachmentRef", async () => {
  const CODEX = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
  const chub = createConversationHub({ budget: createBufferBudget({ epoch: "ep1" }) });
  const starts: any[] = [];
  const driverFactory = (o: CodexAppServerDriverOptions) => {
    const d = startCodexAppServer(o);
    const orig = d.turnStart.bind(d);
    d.turnStart = (p) => {
      starts.push(p);
      return orig(p);
    };
    return d;
  };
  const c = createCodexConversation({
    session: "sess",
    askBroker: createAskBroker({ session: "sess", hub: chub }),
    guard: createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, "clocks", s)) }),
    hub: chub,
    budget: createBufferBudget({ epoch: "ep1" }),
    cwd: process.cwd(),
    env: { ...process.env },
    permissionMode: "acceptEdits",
    addDirs: () => [],
    onStateChange: () => {},
    onRestart: () => {},
    onSessionId: () => {},
    log: () => {},
    overrides: { codexPath: process.execPath, codexPrefixArgs: [CODEX], codexDriverFactory: driverFactory },
  });
  stops.push(() => c.stop());
  assert.deepEqual(await c.start(), { ok: true });
  const att = await resolveAttachments({ workspace: WS, session: "sess", ids: ["20261214-100000-01.png", "doc.pdf"] });
  assert.equal(await c.send("見て", undefined, att), true);
  await until(() => starts.length >= 1);
  assert.deepEqual(starts[0].input, [
    { type: "localImage", path: join(WS, "sess", "attachments", "20261214-100000-01.png") },
    { type: "text", text: `見て ${join(WS, "sess", "attachments", "doc.pdf")} `, text_elements: [] },
  ]);
  const um = chub.page("sess", { latest: true }, 200).events.find((e) => e.kind === "user_message");
  assert.ok(um && um.kind === "user_message");
  assert.equal(um.attachments?.length, 2);
  assert.equal(JSON.stringify(um).includes(PNG.toString("base64")), false);
});

test("R35 L6 添付の symlink（画像・画像以外・dir への物）と dir は断り、たどらない", async () => {
  const att = join(WS, "sess", "attachments");
  writeFileSync(join(ROOT, "secret.txt"), "secret");
  writeFileSync(join(ROOT, "secret.png"), PNG);
  symlinkSync(join(ROOT, "secret.txt"), join(att, "link.txt"));
  symlinkSync(join(ROOT, "secret.png"), join(att, "link.png"));
  symlinkSync(ROOT, join(att, "linkdir"));
  mkdirSync(join(att, "adir"));
  for (const id of ["link.txt", "link.png", "linkdir", "adir", join(att, "link.png")])
    await assert.rejects(resolveAttachments({ workspace: WS, session: "sess", ids: [id] }), /この session の添付に無い/, id);
  const ok = await resolveAttachments({ workspace: WS, session: "sess", ids: ["20261214-100000-01.png"] });
  assert.equal(ok.length, 1, "普通の file は通る");
});

test("I12 codex: 文が空で画像だけなら input は localImage だけ", async () => {
  const CODEX = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
  const starts: any[] = [];
  const driverFactory = (o: CodexAppServerDriverOptions) => {
    const d = startCodexAppServer(o);
    const orig = d.turnStart.bind(d);
    d.turnStart = (p) => {
      starts.push(p);
      return orig(p);
    };
    return d;
  };
  const hub2 = createConversationHub({ budget: createBufferBudget({ epoch: "ep1" }) });
  const c = createCodexConversation({
    session: "sess",
    askBroker: createAskBroker({ session: "sess", hub: hub2 }),
    guard: createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, "clocks2", s)) }),
    hub: hub2,
    budget: createBufferBudget({ epoch: "ep1" }),
    cwd: process.cwd(),
    env: { ...process.env },
    permissionMode: "acceptEdits",
    addDirs: () => [],
    onStateChange: () => {},
    onRestart: () => {},
    onSessionId: () => {},
    log: () => {},
    overrides: { codexPath: process.execPath, codexPrefixArgs: [CODEX], codexDriverFactory: driverFactory },
  });
  stops.push(() => c.stop());
  assert.deepEqual(await c.start(), { ok: true });
  const att = await resolveAttachments({ workspace: WS, session: "sess", ids: ["20261214-100000-01.png"] });
  assert.equal(await c.send("", undefined, att), true);
  await until(() => starts.length >= 1);
  assert.deepEqual(starts[0].input, [{ type: "localImage", path: join(WS, "sess", "attachments", "20261214-100000-01.png") }]);
});
