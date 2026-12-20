// 同時の 2 つの削除: 先に消した定義の行き先が、次に消える定義だった時、最後に残る定義へ移る（Issue #11）。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentDeleteHandover, JOURNAL_FILE, type SessionRow } from "../src/agent-delete-handover.js";

let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "handover-chain-"));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const AT = new Date("2026-12-20T00:00:00.000Z");
const mk = (id: string, kind: string, createdAt: string, extra: object = {}) => ({ id, name: id, kind, createdAt, home: "own", method: null, color: "indigo", ...extra });
// 既定 = a1（最も古い）。a1 を消すと行き先は a2、a2 を消すと a3
const sess = (name: string, agentId: string, kind: string, extra: object = {}): SessionRow => ({
  name, path: `/work/${name}`, permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z", settings: { instructions: `i-${name}` },
  agentId, ...(kind === "claude" ? {} : { agent: kind }), conversationId: `conv-${name}`, ...extra,
});
const j = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8")) as any;
async function setup(agents: object[], main: SessionRow[], others: SessionRow[] = []): Promise<void> {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents, defaultAgentId: "a1" }, null, 2));
  await writeFile(join(dir, "sessions.json"), JSON.stringify(main));
  await writeFile(join(dir, "agent-sessions.json"), JSON.stringify(others));
  for (const h of ["a1", "a2", "a3"]) {
    await mkdir(join(dir, "agent-homes", h), { recursive: true });
    await writeFile(join(dir, "agent-homes", h, ".bantou-own-login"), "");
  }
}
const D = {
  a1: mk("a1", "claude", "2026-01-01T00:00:00.000Z", { defaultModelId: "opus" }),
  a2c: mk("a2", "claude", "2026-02-01T00:00:00.000Z", { defaultModelId: "sonnet" }),
  a2x: mk("a2", "codex", "2026-02-01T00:00:00.000Z", { defaultModelId: "gpt-5.4" }),
  a3: mk("a3", "claude", "2026-03-01T00:00:00.000Z", { defaultModelId: "haiku" }),
};
const find = (name: string): any => [...j("sessions.json"), ...j("agent-sessions.json")].find((r: any) => r.name === name);

test("3 つの定義: a1 と a2 を同時に消す（a1 の行き先 = a2）→ 最後に残る a3 へ移る", async () => {
  await setup([D.a1, D.a2c, D.a3], [sess("s1", "a1", "claude"), sess("s2", "a2", "claude")]);
  const h = createAgentDeleteHandover({ dir, now: () => AT });
  const [r1, r2] = await Promise.all([h.remove("a1"), h.remove("a2")]);
  assert.equal(r1.estimate.newDefaultId, "a2");
  assert.equal(r2.estimate.newDefaultId, "a3");
  for (const n of ["s1", "s2"]) assert.equal(find(n).agentId, "a3", n);
  assert.equal(find("s1").conversationId, undefined);
  assert.deepEqual(find("s1").previousSessions.map((p: any) => p.agentId), ["a1"]);
  assert.deepEqual(find("s2").previousSessions.map((p: any) => p.agentId), ["a2"]);
  assert.deepEqual(j("agents.json").agents.map((a: any) => a.id), ["a3"]);
  assert.equal(j("agents.json").defaultAgentId, "a3");
  assert.equal(existsSync(join(dir, JOURNAL_FILE)), false);
});

test("別の種類への移り: a1(claude)→a2(codex)→a3(claude)。2 度目の移りでも、会話の id は履歴だけ・再開の項目は無い", async () => {
  await setup([D.a1, D.a2x, D.a3], [sess("s1", "a1", "claude")]);
  const h = createAgentDeleteHandover({ dir, now: () => AT });
  await Promise.all([h.remove("a1"), h.remove("a2")]);
  const s = find("s1");
  assert.equal(s.agentId, "a3"); assert.equal(s.agent, undefined);
  assert.equal(s.conversationId, undefined);
  assert.deepEqual(s.previousSessions, [{ agentId: "a1", kind: "claude", providerSessionId: "conv-s1", at: AT.toISOString() }]);
  assert.equal(s.modelId, "haiku");
  assert.equal(j("sessions.json").some((r: any) => r.name === "s1"), true);
  assert.equal(j("agent-sessions.json").some((r: any) => r.name === "s1"), false, "codex の file に残らない");
});

test("保留中（実行中）の session: a1 の保留 → a2 も消える → 保留は最後に残る a3 へ移る", async () => {
  await setup([D.a1, D.a2c, D.a3], [sess("run", "a1", "claude"), sess("idle", "a1", "claude")]);
  let running = true;
  const h = createAgentDeleteHandover({ dir, now: () => AT, isRunning: (n) => n === "run" && running });
  const [r1] = await Promise.all([h.remove("a1"), h.remove("a2")]);
  assert.deepEqual(r1.deferred, ["run"]);
  assert.equal(find("idle").agentId, "a3");
  assert.equal(find("run").agentId, "a1", "実行中は旧いまま");
  running = false;
  const r = await h.applyDeferred("run");
  assert.equal(r.applied, true);
  assert.equal(find("run").agentId, "a3");
  assert.equal(find("run").previousSessions[0].agentId, "a1");
  assert.equal(existsSync(join(dir, JOURNAL_FILE)), false);
  assert.deepEqual(j("agents.json").agents.map((a: any) => a.id), ["a3"]);
});

test("保留中の session が、a2 を使う側（移った先）だった時: 保留の a2 の session も a3 へ", async () => {
  await setup([D.a1, D.a2c, D.a3], [sess("r2", "a2", "claude"), sess("s1", "a1", "claude")]);
  const h = createAgentDeleteHandover({ dir, now: () => AT, isRunning: (n) => n === "r2" });
  await Promise.all([h.remove("a1"), h.remove("a2")]);
  assert.equal(find("s1").agentId, "a3");
  assert.equal(find("r2").agentId, "a2");
  const r = await createAgentDeleteHandover({ dir, now: () => AT }).applyDeferred("r2");
  assert.equal(r.applied, true);
  assert.equal(find("r2").agentId, "a3");
});
