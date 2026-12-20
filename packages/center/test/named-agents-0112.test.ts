// 0.1.112: エージェントの色と「新しい session の既定」（docs/design/named-agents.md「0.1.112 の決定」）
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { AGENT_COLORS, createNamedAgentStore, nextFreeColor, pickAgentRow, withColors, type NamedAgentRecord } from "../src/named-agents.js";
import { migrateAgentsV2 } from "../src/agents-migrate.js";

let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "named-0112-"));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const mk = () => {
  let i = 0;
  return createNamedAgentStore({ dir, newId: () => `a-${++i}`, check: async () => ({ ok: true, version: "9.9.9", resolvedPath: "" }) as never });
};
const raw = async () => JSON.parse(await readFile(join(dir, "agents.json"), "utf8")) as { version: number; agents: { id: string; color?: string }[]; defaultAgentId?: string | null };
const rec = (id: string, extra: Partial<NamedAgentRecord> = {}): NamedAgentRecord => ({ id, name: id, kind: "claude", createdAt: "2026-01-01T00:00:00.000Z", ...extra });

test("色: 8 色。色の無い行は claude が紫（indigo）、ほかは使っていない色を順に、全部使えば回る", () => {
  assert.equal(AGENT_COLORS.length, 8);
  const rows = withColors([rec("a-1"), rec("claude"), rec("a-2", { color: "sky" }), rec("a-3")]);
  assert.deepEqual(rows.map((r) => r.color), ["emerald", "indigo", "sky", "lime"]);
  const many = withColors(Array.from({ length: 10 }, (_, i) => rec(`b-${i}`)));
  assert.deepEqual(many.map((r) => r.color), [...AGENT_COLORS, "indigo", "sky"]);
  assert.equal(nextFreeColor(["indigo", "sky"]), "emerald");
  // 不正な色は付け直す
  assert.equal(withColors([rec("a-1", { color: "pink" as never })])[0]!.color, "indigo");
});

test("新しい行は使っていない色を初めから持ち、色は変えられる。不正な色は断る", async () => {
  const s = mk();
  const a = await s.create({ name: "one", kind: "claude" });
  const b = await s.create({ name: "two", kind: "codex" });
  const c = await s.create({ name: "three", kind: "codex", color: "rose" });
  assert.deepEqual([a.color, b.color, c.color], ["indigo", "sky", "rose"]);
  assert.equal((await s.update(b.id, { color: "lime" })).color, "lime");
  assert.equal((await s.get(b.id))!.color, "lime");
  await assert.rejects(s.update(b.id, { color: "pink" }), /色が不明/);
  await assert.rejects(s.create({ name: "four", kind: "claude", color: "#fff" }), /色が不明/);
  assert.deepEqual((await raw()).agents.map((r) => r.color), ["indigo", "lime", "rose"]);
});

test("既定: 全く新しい環境では最初に足した行が既定になり、以後は勝手に変わらない", async () => {
  const s = mk();
  const a = await s.create({ name: "one", kind: "claude" });
  const b = await s.create({ name: "two", kind: "codex" });
  assert.equal(a.isNewSessionDefault, true);
  assert.equal(b.isNewSessionDefault, false);
  assert.equal(await s.defaultId(), a.id);
  await s.setDefault(b.id);
  assert.deepEqual((await s.list()).map((x) => x.isNewSessionDefault), [false, true]);
  assert.equal((await raw()).defaultAgentId, b.id);
  // 行が在る間は無しに出来ない（AP10-1）。行が無ければ断る
  await assert.rejects(s.setDefault(null));
  assert.equal(await s.defaultId(), b.id);
  await assert.rejects(s.setDefault("a-99"));
});

test("既定の行を外したら残りの最も古い行が既定になる。全部外せば無し、足し直せば最初の行が既定", async () => {
  const s = mk();
  const a = await s.create({ name: "one", kind: "claude" });
  await s.create({ name: "two", kind: "codex" });
  await s.remove(a.id);
  assert.equal(await s.defaultId(), "a-2");
  assert.equal((await raw()).defaultAgentId, "a-2");
  const list = await s.list();
  await s.remove(list[0]!.id);
  assert.equal(await s.defaultId(), null);
  const c = await s.create({ name: "three", kind: "claude" });
  assert.equal(c.isNewSessionDefault, true);
});

test("0.1.111 から上げた環境（key 無し・行在り）: id claude の行が在ればそれが既定、無ければ最も古い行。変えた後は戻らない", async () => {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [rec("a-1"), rec("claude", { home: "terminal" }), rec("codex", { kind: "codex" })] }));
  const s = mk();
  assert.equal(await s.defaultId(), "claude"); // key が無ければ今の版の既定（claude の行）を保つ
  assert.deepEqual((await s.list()).map((x) => x.color), ["sky", "indigo", "emerald"]);
  await s.setDefault("codex");
  assert.equal(await s.defaultId(), "codex");
  await assert.rejects(s.setDefault(null));
  // claude の行が無い: 最も古い行
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [rec("a-2"), rec("a-1")] }));
  assert.equal(await mk().defaultId(), "a-1");
  // 行が 0 件（key 無し）の file は決まっていない: 最初に足した行が既定
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [] }));
  assert.equal((await mk().create({ name: "x", kind: "claude" })).isNewSessionDefault, true);
});

test("v1 からの移行の後も、claude の行が既定（key が無いので今の版の既定を保つ）", async () => {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 1, agents: [{ id: "a-7k2q", name: "work", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z" }] }));
  assert.equal(migrateAgentsV2({ dir }), "migrated");
  assert.equal(await mk().defaultId(), "claude");
});

test("0.1.111 の center の読み手・書き手: color は行に残り、defaultAgentId は書き戻しで消える。0.1.112 に戻ると初めの既定が入り直すだけで壊れない", async () => {
  const s = mk();
  await s.create({ name: "one", kind: "claude" });
  const b = await s.create({ name: "two", kind: "codex", color: "rose" });
  await s.setDefault(b.id);
  const file = join(dir, "agents.json");
  // 0.1.111 の読み書き（file の上段は version と agents だけを持ち直す。行は key ごと写す）
  const j = JSON.parse(await readFile(file, "utf8")) as { version: number; agents: unknown[] };
  assert.equal(j.version, 2);
  await writeFile(file, JSON.stringify({ version: j.version === 2 ? 2 : 1, agents: j.agents.map((r) => ({ ...(r as object) })) }));
  const after = await raw();
  assert.equal(after.defaultAgentId, undefined);
  assert.deepEqual(after.agents.map((r) => r.color), ["indigo", "rose"]);
  const s2 = mk();
  assert.deepEqual((await s2.list()).map((x) => x.color), ["indigo", "rose"]);
  assert.equal(await s2.defaultId(), "a-1"); // 書き戻しで消えた後は最も古い行（createdAt が同じなら id 昇順）
});

test("pickAgentRow: 統括の道具は agent 省略で既定、既定が無ければ今の動き。古い画面の createSession（種類も agentId も無し）も既定を先に", () => {
  const rows = [rec("claude"), rec("a-2", { kind: "codex" }), rec("a-3")];
  const co = { coordinator: {} };
  assert.deepEqual(pickAgentRow(rows, co, "a-2"), { ok: true, row: rows[1] });
  const none = pickAgentRow(rows, co, null);
  assert.equal(none.ok, false);
  assert.equal(pickAgentRow([rows[0]!], co, null).ok, true);
  assert.deepEqual(pickAgentRow(rows, { coordinator: { agentName: "a-3" } }, "a-2"), { ok: true, row: rows[2] });
  assert.deepEqual(pickAgentRow(rows, { anyIfSingle: true }, "a-2"), { ok: true, row: rows[1] });
  // 既定の行が無い（外された）id は使わない
  assert.equal(pickAgentRow(rows, co, "zzz").ok, false);
  // agentId の指定が先
  assert.deepEqual(pickAgentRow(rows, { agentId: "a-3", anyIfSingle: true }, "a-2"), { ok: true, row: rows[2] });
  // 記録の引き直し（anyIfSingle 無し）は既定を使わない
  assert.deepEqual(pickAgentRow(rows, undefined, "a-2"), { ok: true, row: rows[0] });
});

test("store.pickFor: 統括の道具（agent 省略）と古い画面の createSession は、file の既定の行を使う", async () => {
  const s = mk();
  const a = await s.create({ name: "one", kind: "claude" });
  const b = await s.create({ name: "two", kind: "codex" });
  assert.equal((s.pickFor({ coordinator: {} } as never) as { row: { id: string } }).row.id, a.id);
  await s.setDefault(b.id);
  assert.equal((s.pickFor({ coordinator: {} } as never) as { row: { id: string } }).row.id, b.id);
  assert.equal((s.pickFor({ anyIfSingle: true }) as { row: { id: string } }).row.id, b.id);
  assert.equal((s.pickFor({ agentId: a.id, anyIfSingle: true }) as { row: { id: string } }).row.id, a.id);
  await s.remove(a.id);
  await s.remove(b.id);
  assert.equal(s.pickFor({ coordinator: {} } as never).ok, false);
  assert.equal(s.pickFor({ anyIfSingle: true }).ok, false);
});

// #10 / #11・#12 が使う「既定の行」の形
test("既定の削除の形: 既定でない行の削除は既定を変えない・既定の削除は最古（createdAt が同じなら id の昇順）・最後の 1 件で null・その後の最初の追加が自動の既定", async () => {
  const ids = ["a-3", "a-1", "a-2", "a-4"];
  const s = createNamedAgentStore({ dir, newId: () => ids.shift()!, now: () => new Date("2026-02-02T00:00:00.000Z"), check: async () => ({ ok: true, version: "9.9.9", resolvedPath: "" }) as never });
  const first = await s.create({ name: "n3", kind: "claude" });
  await s.create({ name: "n1", kind: "claude" });
  await s.create({ name: "n2", kind: "claude" });
  assert.equal(first.id, "a-3");
  assert.equal(await s.defaultId(), "a-3");
  // 既定でない行の削除: 既定は変わらない
  await s.remove("a-1");
  assert.equal(await s.defaultId(), "a-3");
  // 既定の削除: createdAt が全部同じなので id の昇順で最小の行（a-2）
  await s.remove("a-3");
  assert.equal(await s.defaultId(), "a-2");
  assert.equal((await raw()).defaultAgentId, "a-2");
  // 最後の 1 件の削除で null
  await s.remove("a-2");
  assert.equal(await s.defaultId(), null);
  assert.equal((await raw()).defaultAgentId, null);
  // その後の最初の追加が自動の既定
  const again = await s.create({ name: "n4", kind: "claude" });
  assert.equal(again.id, "a-4");
  assert.equal(again.isNewSessionDefault, true);
  assert.equal(await s.defaultId(), "a-4");
});
