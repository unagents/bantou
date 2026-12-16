/**
 * 一時チャット（sub）を graphql の口から通しで確かめる。偽の claude（fixtures/fake-claude-temp.mjs）を本当に起こす。
 * 本物の claude・sessions は使わず、createTempChats を conversationOf の形で graphql の ctx に渡す。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execute, parse, subscribe, type ExecutionResult } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";
import type { GraphqlContext } from "../src/graphql/context.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createConversationSupervisor, type ConversationSupervisor } from "../src/conversation/conversation-supervisor.js";
import { buildClaudeStreamArgs } from "../src/agents/claude/launch.js";
import { createTempChats, type TempChats } from "../src/temp/temp-chats.js";
import { isTempKey } from "../src/temp/types.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-temp-gql-"));
const FAKE_MAIN = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const FAKE_TEMP = fileURLToPath(new URL("./fixtures/fake-claude-temp.mjs", import.meta.url));
const ARGV_LOG = join(ROOT, "argv.log");
const TOOL_OUT = join(ROOT, "tool.out");
const MAIN_USER = join(ROOT, "main-user.out");
const stops: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const s of stops.reverse()) await s();
  rmSync(ROOT, { recursive: true, force: true });
});

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pids = () => (existsSync(ARGV_LOG) ? readFileSync(ARGV_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { pid: number }).pid) : []);

const schema = buildSchema();
const budget = createBufferBudget({ epoch: "ep1" });
const hub = createConversationHub({ budget });
const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, s)) });
const mainSups = new Map<string, ConversationSupervisor>();
const issued = new Set<string>();
const revoked: string[] = [];
let tokenSeq = 0;

// D3 の関門の結線が入るまで temp-chats は gate を渡さない。起動の検査（checkTempArgs）を通すため、main の --settings に関門 hook を持たせる
const GATE_SETTINGS = JSON.stringify({ disableAllHooks: false, hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "node /x/gate-hook.mjs" }] }] } });
const mkMain = (name: string) => {
  const sup = createConversationSupervisor({ session: name, guard, hub, budget, claudePath: process.execPath, prefixArgs: [FAKE_MAIN], cwd: process.cwd(), env: { ...process.env, FAKE_USER_OUT: MAIN_USER } });
  stops.push(() => sup.stop());
  mainSups.set(name, sup);
  return sup;
};

const temp: TempChats = createTempChats({
  hub,
  budget,
  launch: async () => {
    const tok = `tok-${++tokenSeq}`;
    issued.add(tok);
    return { ok: true, command: "claude", args: buildClaudeStreamArgs({ permissionMode: "default", settings: GATE_SETTINGS }), env: { BANTOU_SESSION_TOKEN: tok } as NodeJS.ProcessEnv, cwd: process.cwd() };
  },
  revoke: (key) => void revoked.push(key),
  canOpen: (name) => {
    const s = mainSups.get(name);
    if (!s) return `session が無い: ${name}`;
    if (name.startsWith("cx")) return "codex の session では一時チャットは使えない（claude の session だけ）";
    if (s.state === "stopped" || s.state === "failed") return `会話の表示で動いている claude の session でない: ${name}`;
    return undefined;
  },
  mainSend: (name, text, from) => {
    const s = mainSups.get(name);
    if (!s || s.state === "stopped" || s.state === "failed" || s.state === "starting") return { ok: false, reason: "main が動いていない" };
    const queued = s.state === "busy";
    return s.send(text, from) ? { ok: true, queued } : { ok: false, reason: "main へ入れられなかった" };
  },
  claudePath: process.execPath,
  prefixArgs: [FAKE_TEMP],
  env: { FAKE_ARGV_LOG: ARGV_LOG, FAKE_TEMP_OUT: TOOL_OUT },
});
stops.push(() => temp.closeAll());

const conversationOf = (name: string) => (isTempKey(name) ? temp.conversationOf(name) : mainSups.has(name) ? { supervisor: mainSups.get(name)!, hub, budget } : undefined);
const ctx = { services: { sessions: { conversationOf, temp }, workspace: ROOT }, launcher: false, client: { kind: "desktop", id: "d1" } } as unknown as GraphqlContext;
const run = async (src: string, variableValues: Record<string, unknown> = {}) => (await execute({ schema, document: parse(src), contextValue: ctx, variableValues })) as ExecutionResult<Record<string, any>>;

const OPEN = `mutation($s: String!) { openTempChat(session: $s) { key state claudeSessionId } }`;
const CLOSE = `mutation($s: String!) { closeTempChat(session: $s) }`;
const SEND = `mutation($s: String!, $t: String!) { sendMessage(session: $s, text: $t) { result } }`;
const PAGE = `query($s: String!) { conversationPage(session: $s) { events { kind seq data } headSeq } }`;
const SUB = `subscription($s: String!, $a: Int!) { conversation(session: $s, after: $a) { kind seq data } }`;

test("1: openTempChat → sendMessage(#temp) の答えが #temp の購読に届き、main には何も入らない", async () => {
  mkMain("proj");
  assert.deepEqual(await mainSups.get("proj")!.start(), { ok: true });
  const mainHead = (await run(PAGE, { s: "proj" })).data!.conversationPage.headSeq as number;
  const o = await run(OPEN, { s: "proj" });
  assert.equal(o.errors, undefined);
  assert.equal(o.data!.openTempChat.key, "proj#temp");
  assert.equal(o.data!.openTempChat.state, "active");
  const it = (await subscribe({ schema, document: parse(SUB), contextValue: ctx, variableValues: { s: "proj#temp", a: 0 } })) as AsyncIterableIterator<ExecutionResult<Record<string, any>>>;
  const got: { kind: string; data: any }[] = [];
  const reading = (async () => {
    for await (const r of it) {
      assert.equal(r.errors, undefined);
      got.push(r.data!.conversation);
      if (r.data!.conversation.kind === "turn_end") break;
    }
  })();
  const sent = await run(SEND, { s: "proj#temp", t: "hi-temp" });
  assert.equal(sent.errors, undefined);
  assert.equal(sent.data!.sendMessage.result, "ok");
  await reading;
  assert.ok(got.some((e) => e.kind === "user_message" && e.data.text === "hi-temp"), got.map((e) => e.kind).join(","));
  assert.ok(JSON.stringify(got).includes("temp-reply:hi-temp"));
  await it.return!();
  const tp = await run(PAGE, { s: "proj#temp" });
  assert.ok(JSON.stringify(tp.data!.conversationPage.events).includes("temp-reply:hi-temp"));
  const mp = await run(PAGE, { s: "proj" });
  assert.equal(mp.data!.conversationPage.headSeq, mainHead);
  assert.ok(!JSON.stringify(mp.data!.conversationPage.events).includes("hi-temp"));
  assert.ok(!existsSync(MAIN_USER) || !readFileSync(MAIN_USER, "utf8").includes("hi-temp"));
});

test("2: closeTempChat で process が無くなり、token が無効になり、page が空。開き直すと新しい会話", async () => {
  const before = (await run(`query { tempChat(session: "proj") { key state claudeSessionId } }`)).data!.tempChat;
  assert.equal(before.state, "parked"); // 1 の購読が終わった
  const pid = pids().at(-1)!;
  assert.ok(alive(pid));
  const c = await run(CLOSE, { s: "proj" });
  assert.equal(c.errors, undefined);
  assert.equal(c.data!.closeTempChat, true);
  await until(() => !alive(pid));
  assert.ok(revoked.includes("proj#temp"));
  assert.equal((await run(`query { tempChat(session: "proj") { key } }`)).data!.tempChat, null);
  const p = await run(PAGE, { s: "proj#temp" });
  assert.equal(p.errors, undefined);
  assert.deepEqual(p.data!.conversationPage.events, []);
  assert.equal(p.data!.conversationPage.headSeq, 0);
  const again = await run(OPEN, { s: "proj" });
  assert.equal(again.errors, undefined);
  assert.notEqual(again.data!.openTempChat.claudeSessionId, before.claudeSessionId);
  const p2 = await run(PAGE, { s: "proj#temp" });
  assert.ok(!JSON.stringify(p2.data!.conversationPage.events).includes("hi-temp"));
  await run(CLOSE, { s: "proj" });
});
