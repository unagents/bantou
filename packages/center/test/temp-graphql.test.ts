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
import type { ConversationSupervisor } from "../src/conversation/conversation-supervisor.js";
import { createClaudeTestConversation } from "./helpers/claude-conversation.js";
import { buildClaudeStreamArgs } from "../src/agents/claude/launch.js";
import { createTempChats, type TempChats } from "../src/temp/temp-chats.js";
import { isTempKey } from "../src/temp/types.js";
import { waitUntil } from "./helpers/wait-until.js";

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

const mkMain = (name: string) => {
  const sup = createClaudeTestConversation({ session: name, guard, hub, budget, claudePath: process.execPath, prefixArgs: [FAKE_MAIN], cwd: process.cwd(), env: { ...process.env, FAKE_USER_OUT: MAIN_USER } });
  stops.push(() => sup.stop());
  mainSups.set(name, sup);
  return sup;
};

const temp: TempChats = createTempChats({
  gateUrl: () => "http://127.0.0.1:1/temp-gate",
  hub,
  budget,
  launch: async (name) => {
    if (name === "broken") return { ok: false, error: "claude を起動できません" };
    const tok = `tok-${++tokenSeq}`;
    issued.add(tok);
    return { ok: true, command: "claude", args: buildClaudeStreamArgs({ permissionMode: "default" }), env: { BANTOU_SESSION_TOKEN: tok } as NodeJS.ProcessEnv, cwd: process.cwd(), options: { kind: "claude", permissionMode: "default", mcpConfig: null, settings: null } };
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
  sandbox: { platform: "linux" }, // 偽の claude が test の dir に記録を書くので、OS の壁は掛けない（壁は temp-sandbox.test.ts と temp-daemon.test.ts）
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

const refusal = (r: ExecutionResult<Record<string, any>>) => r.errors?.[0];

test("3: 2 回目の open は同じ物。上限 4 の時の 5 つ目は、古い parked を閉じるか、無ければ理由つきで断る", async () => {
  for (const n of ["a", "b", "c", "d", "e"]) {
    mkMain(n);
    await mainSups.get(n)!.start();
  }
  const o1 = (await run(OPEN, { s: "a" })).data!.openTempChat;
  const o2 = (await run(OPEN, { s: "a" })).data!.openTempChat;
  assert.equal(o2.claudeSessionId, o1.claudeSessionId);
  for (const n of ["b", "c", "d"]) assert.equal((await run(OPEN, { s: n })).errors, undefined);
  // 4 件とも active（購読あり扱いではないが parked でもない）→ 5 つ目は断る
  const full = await run(OPEN, { s: "e" });
  const err = refusal(full);
  assert.ok(err);
  assert.equal(err!.extensions?.reason, "temp_chat_refused");
  assert.match(err!.message, /4/);
  // b を購読して外す → parked。5 つ目はその古い parked を閉じて開く
  const it = (await subscribe({ schema, document: parse(SUB), contextValue: ctx, variableValues: { s: "b#temp", a: 0 } })) as AsyncIterableIterator<ExecutionResult<Record<string, any>>>;
  void it.next();
  await until(() => temp.get("b")?.subscribers === 1);
  await it.return!();
  await until(() => temp.get("b")?.state === "parked");
  const ok = await run(OPEN, { s: "e" });
  assert.equal(ok.errors, undefined);
  assert.equal(temp.get("b"), undefined);
  assert.ok(temp.get("a") && temp.get("c") && temp.get("d") && temp.get("e"));
  for (const n of ["a", "c", "d", "e"]) await run(CLOSE, { s: n });
});

test("5: codex の session・止まっている session・無い session は理由つきで断る。setPermissionMode は temp の鍵で断る", async () => {
  mkMain("cx1");
  await mainSups.get("cx1")!.start();
  mkMain("dead");
  await mainSups.get("dead")!.start();
  await mainSups.get("dead")!.stop();
  for (const [s, re] of [["cx1", /codex/], ["dead", /動いている/], ["nosuch", /無い/]] as const) {
    const e = refusal(await run(OPEN, { s }));
    assert.ok(e, s);
    assert.equal(e!.extensions?.reason, "temp_chat_refused");
    assert.match(e!.message, re);
  }
  assert.equal(temp.get("cx1"), undefined);
  await run(OPEN, { s: "proj" });
  const pm = refusal(await run(`mutation { setPermissionMode(session: "proj#temp", mode: "acceptEdits") }`));
  assert.equal(pm?.extensions?.reason, "temp_chat_fixed_mode");
});

test("6: 起動の失敗は、断った物（temp_chat_refused）と別の reason で返す（画面が「もう一度開く」を出す）", async () => {
  mkMain("broken");
  await mainSups.get("broken")!.start();
  const e = refusal(await run(OPEN, { s: "broken" }));
  assert.equal(e?.extensions?.code, "OPERATION_FAILED");
  assert.equal(e?.extensions?.reason, "temp_chat_start_failed");
  assert.match(e!.message, /起動できません/);
});

const ASKS = `query($s: String!) { pendingAsks(session: $s) { askId data } }`;
const ANSWER = `mutation($s: String!, $i: String!, $d: String!) { answerAsk(session: $s, askId: $i, reply: { decision: $d }) { result decision } }`;
const toolOut = () => (existsSync(TOOL_OUT) ? readFileSync(TOOL_OUT, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { request_id: string; response: { behavior: string } }) : []);
const callTool = async (name: string, input: unknown) => {
  const n = toolOut().length;
  const r = await run(SEND, { s: "proj#temp", t: `tool ${name} ${JSON.stringify(input)}` });
  assert.equal(r.data!.sendMessage.result, "ok");
  return n;
};

test("6: can_use_tool: Edit は断る、ls は通る、rm x は断る、表に無い command は pendingAsks に出て answerAsk で通る・断る", async () => {
  const cases: [string, unknown, string][] = [
    ["Edit", { file_path: "/x", old_string: "a", new_string: "b" }, "deny"],
    ["Bash", { command: "ls" }, "allow"],
    ["Bash", { command: "rm x" }, "deny"],
  ];
  for (const [name, input, want] of cases) {
    const n = await callTool(name, input);
    await until(() => toolOut().length > n);
    assert.equal(toolOut()[n].response.behavior, want, `${name} ${JSON.stringify(input)}`);
    assert.deepEqual((await run(ASKS, { s: "proj#temp" })).data!.pendingAsks, []);
  }
  for (const [decision, want] of [["allow", "allow"], ["deny", "deny"]] as const) {
    const n = await callTool("Bash", { command: "zzz-unknown-cmd --x" });
    let asks: { askId: string; data: { reason?: unknown } }[] = [];
    await waitUntil("pendingAsks に聞きが出る", async () => {
      asks = (await run(ASKS, { s: "proj#temp" })).data!.pendingAsks;
      return asks.length > 0;
    }, { state: () => asks });
    assert.equal(asks.length, 1, "表に無い command は pendingAsks に出る");
    assert.equal(typeof asks[0].data.reason, "string", "関門が聞く理由が付く");
    assert.ok((asks[0].data.reason as string).length > 0);
    const evAsk = (hub.page("proj#temp", { latest: true }, 200).events as { kind: string; data?: { reason?: unknown } }[]).filter((e) => e.kind === "ask").at(-1);
    assert.equal(typeof (evAsk?.data ?? (evAsk as { reason?: unknown })).reason, "string", "ask の event にも reason");
    assert.equal(toolOut().length, n);
    const a = await run(ANSWER, { s: "proj#temp", i: asks[0].askId, d: decision });
    assert.equal(a.errors, undefined);
    assert.equal(a.data!.answerAsk.result, "ok");
    await until(() => toolOut().length > n);
    assert.equal(toolOut()[n].response.behavior, want);
  }
});

test("7: send_to_main: pendingAsks に出て、allow で main に 1 回だけ（from = temp-chat）、deny で入らない、2 回押しても 1 回、main が仕事中なら順番待ち", async () => {
  const mainEvents = () => (hub.page("proj", { latest: true }, 200).events as { kind: string; data?: { text?: string; from?: { kind: string } }; text?: string; from?: { kind: string } }[]);
  const userMsgs = (needle: string) => mainEvents().filter((e) => e.kind === "user_message" && JSON.stringify(e).includes(needle));
  const findAsk = async () => {
    for (let i = 0; i < 200; i++) {
      const asks = (await run(ASKS, { s: "proj#temp" })).data!.pendingAsks as { askId: string }[];
      if (asks.length) return asks[0].askId;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("no ask");
  };
  // deny
  const pDeny = temp.sendToMain.request({ session: "proj", key: "proj#temp", text: "deny-me" });
  const id1 = await findAsk();
  const pend = (await run(ASKS, { s: "proj#temp" })).data!.pendingAsks as { data: { reason?: unknown } }[];
  assert.equal(pend[0].data.reason, null, "send_to_main の問いは reason が null");
  assert.match(id1, /^stm-/);
  assert.equal((await run(ANSWER, { s: "proj#temp", i: id1, d: "deny" })).data!.answerAsk.decision, "deny");
  assert.equal((await pDeny).status, "declined");
  assert.equal(userMsgs("deny-me").length, 0);
  // allow（2 回押す）
  const pOk = temp.sendToMain.request({ session: "proj", key: "proj#temp", text: "send-me" });
  const id2 = await findAsk();
  const [r1, r2] = await Promise.all([run(ANSWER, { s: "proj#temp", i: id2, d: "allow" }), run(ANSWER, { s: "proj#temp", i: id2, d: "allow" })]);
  assert.deepEqual([r1.data!.answerAsk.result, r2.data!.answerAsk.result].sort(), ["already_resolved", "ok"]);
  const out = await pOk;
  assert.equal(out.status, "sent");
  await until(() => userMsgs("send-me").length >= 1);
  await new Promise((r) => setTimeout(r, 100));
  const got = userMsgs("send-me");
  assert.equal(got.length, 1);
  assert.equal(JSON.stringify(got[0]).includes("temp-chat"), true);
  assert.equal((await run(ASKS, { s: "proj#temp" })).data!.pendingAsks.length, 0);
  // main が仕事中（turn の途中）なら順番待ち
  assert.equal((await run(SEND, { s: "proj", t: "midturn" })).data!.sendMessage.result, "ok");
  await until(() => mainSups.get("proj")!.state === "busy");
  const pQ = temp.sendToMain.request({ session: "proj", key: "proj#temp", text: "queue-me" });
  const id3 = await findAsk();
  await run(ANSWER, { s: "proj#temp", i: id3, d: "allow" });
  const q = await pQ;
  assert.equal(q.status, "sent");
  assert.equal(q.status === "sent" && q.queued, true);
});
