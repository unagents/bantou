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

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-temp-life-"));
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

let nowMs = 1000;
const timers: { at: number; fn: () => void; live: boolean }[] = [];
const clock = {
  now: () => nowMs,
  setTimer(fn: () => void, ms: number) {
    const x = { at: nowMs + ms, fn, live: true };
    timers.push(x);
    return () => (x.live = false);
  },
};
const advance = async (ms: number) => {
  nowMs += ms;
  for (const x of timers.filter((x) => x.live && x.at <= nowMs)) {
    x.live = false;
    x.fn();
  }
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

const temp: TempChats = createTempChats({
  clock,
  gateUrl: () => "http://127.0.0.1:1/temp-gate",
  hub,
  budget,
  launch: async () => {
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


type It = AsyncIterableIterator<ExecutionResult<Record<string, any>>>;
const sub = async (): Promise<It> => (await subscribe({ schema, document: parse(SUB), contextValue: ctx, variableValues: { s: "proj#temp", a: 0 } })) as It;
const state = async () => (await run(`query { tempChat(session: "proj") { state } }`)).data!.tempChat?.state;
const TEN_MIN = 10 * 60 * 1000;

test("寿命: 画面 2 つ（PC・スマホ）の片方が閉じても parked にならず、両方閉じると parked。戻ると active で会話が残る", async () => {
  mkMain("proj");
  assert.deepEqual(await mainSups.get("proj")!.start(), { ok: true });
  assert.equal((await run(OPEN, { s: "proj" })).errors, undefined);
  const pc = await sub();
  const phone = await sub();
  assert.equal(await state(), "active");
  const reading = (async () => {
    for await (const r of pc) if (r.data!.conversation.kind === "turn_end") break;
  })();
  assert.equal((await run(SEND, { s: "proj#temp", t: "hi-temp" })).errors, undefined);
  await reading;
  await pc.return!();
  await advance(TEN_MIN * 2);
  assert.equal(await state(), "active", "スマホが見ている間は、10 分過ぎても閉じない");
  await phone.return!();
  assert.equal(await state(), "parked");
  await advance(5 * 60 * 1000);
  assert.equal(await state(), "parked");
  const back = await sub();
  assert.equal(await state(), "active");
  assert.ok(JSON.stringify((await run(PAGE, { s: "proj#temp" })).data!.conversationPage.events).includes("temp-reply:hi-temp"), "会話が残っている");
  await advance(TEN_MIN * 2);
  assert.equal(await state(), "active", "戻った後は、購読がある間は閉じない");
  await back.return!();
  assert.equal(await state(), "parked");
});

test("寿命: parked から 10 分で閉じる（process が無い・token が効かない・page が空）。9 分 59 秒では閉じない", async () => {
  const pid = pids().at(-1)!;
  assert.ok(alive(pid));
  const tok = [...issued].at(-1)!;
  await advance(TEN_MIN - 40_000);
  assert.equal(await state(), "parked");
  assert.ok(alive(pid));
  await advance(TEN_MIN);
  await until(() => !alive(pid));
  await waitUntil("一時チャットの state が消える", async () => (await state()) === undefined, { state: () => "state が残っている" });
  assert.equal(await state(), undefined);
  assert.ok(revoked.includes("proj#temp"), `token が無効になる ${tok}`);
  assert.equal((await run(`query { tempChat(session: "proj") { key } }`)).data!.tempChat, null);
  const p = await run(PAGE, { s: "proj#temp" });
  assert.deepEqual(p.data!.conversationPage.events, []);
});

const untilA = async (f: () => Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const subOf = async (key: string): Promise<It> => (await subscribe({ schema, document: parse(SUB), contextValue: ctx, variableValues: { s: key, a: 0 } })) as It;
const stateOf = async (s: string) => (await run(`query($s: String!) { tempChat(session: $s) { state } }`, { s })).data!.tempChat?.state;

test("main を止める（restartSession が通る sessions.stop と同じ closeForMain）と、一時チャットを見ている画面の購読へ閉じた事が届く", async () => {
  mkMain("life-a");
  assert.deepEqual(await mainSups.get("life-a")!.start(), { ok: true });
  assert.equal((await run(OPEN, { s: "life-a" })).errors, undefined);
  const view = await subOf("life-a#temp");
  assert.equal(await stateOf("life-a"), "active");
  const ended = (async () => {
    for (;;) {
      const r = await Promise.race([view.next(), new Promise<"timeout">((res) => setTimeout(() => res("timeout"), 5000))]);
      if (r === "timeout") return "timeout";
      if (r.done) return "done";
      if (r.value.data?.conversation.kind === "resync") return "resync";
    }
  })();
  await temp.closeForMain("life-a", "main-stop");
  assert.equal(await ended, "resync", "購読へ閉じた事（resync）が届く");
  assert.equal(await stateOf("life-a"), undefined);
});

// 起き直しは本物の timer の待ちを含む。遅い host（bun の 5 秒の既定を超える）でも通るよう、時間切れを長くする。
test("main の claude が自分で落ちて自動で起き直しても、一時チャットは残り、続けて送れる", { timeout: 60_000 }, async () => {
  const sup = mkMain("life-b");
  assert.deepEqual(await sup.start(), { ok: true });
  assert.equal((await run(OPEN, { s: "life-b" })).errors, undefined);
  assert.equal((await run(SEND, { s: "life-b#temp", t: "before" })).errors, undefined);
  await untilA(async () => JSON.stringify((await run(PAGE, { s: "life-b#temp" })).data?.conversationPage.events ?? []).includes("temp-reply:before"), 20_000);
  sup.send("crash", "user");
  await until(() => sup.restarts === 1, 20_000);
  await until(() => sup.state === "idle" || sup.state === "busy" || sup.state === "running", 20_000).catch(() => {});
  assert.equal(await stateOf("life-b"), "active", "main が起き直しても一時チャットは閉じない");
  assert.equal((await run(SEND, { s: "life-b#temp", t: "after" })).errors, undefined);
  await untilA(async () => JSON.stringify((await run(PAGE, { s: "life-b#temp" })).data?.conversationPage.events ?? []).includes("temp-reply:after"), 20_000);
});
