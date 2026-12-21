/**
 * #11 AP11-17: 乱数の操作列（種を固定）。session の作成・削除・改名・眠り・起こし・設定・モデル・定義の選び直しと、定義の追加・削除（書き込みの途中で落ちる物を含む）、
 * center の起動し直し、codex の使える / 使えないの入れ替えを続け、各段で file・一覧・supervisor の登録を突き合わせる。
 * 落ちた時は、種と操作の列が文に出る。その種だけを流すには、環境変数 HO_SEED に数（, で並べられる）を入れる。
 * 2 つ目の組（HO_SEED2）は、既定の変更と、起動の途中（記録を読み終える前・1 つずつ起こしている間）に届く操作を足した列。
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { collapseSessionRows } from "../src/agent-delete-handover.js";
import { def, HandoverCenter, type Row } from "./helpers/handover-center.js";

const SEEDS = process.env.HO_SEED ? process.env.HO_SEED.split(",").map(Number) : [1, 2, 4, 11, 21, 22, 43, 47];
const SEEDS2 = process.env.HO_SEED2 ? process.env.HO_SEED2.split(",").map(Number) : [1, 2, 3, 4, 5, 6, 7, 8];
const POINTS = ["write:sessions.json", "wrote:sessions.json", "write:agent-sessions.json", "wrote:agent-sessions.json", "write:agents.json", "wrote:agents.json", "write:agent-delete-journal.json", "wrote:agent-delete-journal.json", "rm:home"];
const NAMES = ["p", "q", "r", "s"];

/** 種から決まる乱数（mulberry32）。 */
function rng(seed: number) {
  let a = seed * 0x9e3779b1;
  const next = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, pick: <T,>(l: readonly T[]): T => l[Math.floor(next() * l.length)]!, chance: (p: number): boolean => next() < p };
}

/** 在るはずの session。id = 作った時刻（改名しても同じ）、notes = 利用者が最後に入れた指示、olds = 旧い定義の会話の id。 */
interface Model { id: string; notes?: string; olds: Set<string> }

async function sequence(seed: number, more = false): Promise<void> {
  const r = rng(seed);
  const trail: string[] = [];
  const h = new HandoverCenter("usable");
  const model = new Map<string, Model>();
  let codex: "usable" | "broken" = "usable";
  let fault: string | null = null;
  let agentNo = 0;
  /** 会話の id → その会話を始めた定義（最初から在る物だけ。別の定義で再開していないかを見る）。 */
  const owner = new Map<string, string>();
  let freed = "";
  /** 利用者が最後に選んだ既定（その定義を消したら、決まりで引かれる）。 */
  let chosen: string | null = null;
  const boot = (): Promise<Row> => h.boot({ onLaunch: () => new Promise((ok) => setTimeout(ok, Math.floor(r.next() * 8))), fault: (p) => { if (p === fault) { fault = null; throw new Error(`fault ${p}`); } } });
  const fileRows = (): Row[] => { const c = collapseSessionRows(h.main() as never, h.others() as never, h.journal() as never); return [...c.main, ...c.others] as Row[]; };
  let c!: Row;

  const check = async (): Promise<void> => {
    await c.mgr.flushPersists(5000);
    const rows = fileRows();
    const sorted = (l: string[]): string[] => [...l].sort();
    assert.deepEqual(sorted(rows.map((x) => `${x.name}/${x.createdAt}`)), sorted([...model].map(([n, m]) => `${n}/${m.id}`)), "file の session（1 件ずつ・過不足なし）");
    assert.deepEqual(sorted(c.mgr.list().map((x: Row) => x.name)), sorted([...model.keys()]), "一覧の session");
    for (const x of c.mgr.list().filter((l: Row) => l.state === "connected")) {
      const used = c.launches.filter((l: Row) => l.name === x.name).at(-1)?.agentId;
      const resumed = c.mgr.conversationOf(x.name)?.supervisor?.sessionId;
      assert.ok(existsSync(join(h.dir, "agent-homes", used)), `${x.name}: 使っている間に置き場（${used}）が消えた`);
      if (owner.has(resumed)) assert.equal(used, owner.get(resumed), `${x.name}: 別の定義で旧い会話（${resumed}）を再開した`);
    }
    const ids = new Set(h.agents().map((a) => a.id));
    const journal = h.journal();
    if (chosen && !ids.has(chosen)) chosen = null;
    if (chosen) assert.equal(h.defaultId(), chosen, "利用者が選んだ既定が戻らない");
    const main = new Set(h.main().map((x) => x.name));
    for (const row of rows) {
      const m = model.get(row.name)!;
      assert.equal(row.settings?.instructions, m.notes, `${row.name}: 利用者の設定`);
      const prev = (row.previousSessions ?? []).map((p: Row) => p.providerSessionId);
      for (const o of m.olds) assert.ok(prev.includes(o), `${row.name}: 履歴 ${o}`);
      assert.ok(!prev.includes(row.conversationId) || row.conversationId === "s1" || row.conversationId === "th-1", `${row.name}: 履歴の会話を再開用に残さない`);
      const listed = c.mgr.list().find((x: Row) => x.name === row.name);
      if (journal) continue; // 途中で止まっている間は、続きが済むまで旧い定義のままでよい
      assert.equal(main.has(row.name), row.agent === undefined, `${row.name}: 種類と file`);
      assert.ok(ids.has(row.agentId) || row.unassignedBy, `${row.name}: 無い定義を、印なしで指している（${row.agentId}）`);
      assert.equal(listed.agentId, row.agentId, `${row.name}: 一覧の定義`);
      const reg = c.regs.get(row.name);
      if (reg) assert.deepEqual([reg.agent, reg.agentConfig?.model], [row.agent ?? "claude", row.agentConfig?.model], `${row.name}: 登録の種類・モデル`);
    }
  };
  /** 失敗してよい操作（失敗したら何も変わらない）。 */
  const attempt = async (what: string, f: () => Promise<unknown>): Promise<boolean> => {
    const ok = await f().then(() => true, (e: Error) => { trail.push(`${what} → 断り（${e.message.slice(0, 60)}）`); return false; });
    if (ok) trail.push(what);
    return ok;
  };
  const remember = (name: string): void => {
    // 利用者の操作で id が決まった行の、今の会話の id（この後に定義が消えたら履歴に残る物）
    const row = fileRows().find((x) => x.name === name);
    if (row && !model.get(name)) model.set(name, { id: row.createdAt, olds: new Set() });
  };
  const ops: [number, string, () => Promise<void>][] = [
    [5, "作成", async () => {
      const free = NAMES.filter((n) => !model.has(n));
      const usable = h.agents().filter((a) => a.kind === "claude" || codex === "usable");
      if (!free.length || !usable.length) return;
      // 止まっている削除が在る間は、空いたばかりの名前・消し掛けの定義を選びやすくする（続きと重なる所）
      const stuck = usable.find((x) => h.journal()?.entries[x.id]);
      const n = free.includes(freed) && r.chance(0.7) ? freed : r.pick(free);
      const a = stuck && r.chance(0.7) ? stuck : r.pick(usable);
      if (await attempt(`作成 ${n}（${a.id}）`, () => c.mgr.create({ name: n, path: join(h.dir, "work", `${n}-${trail.length}`), agentId: a.id, start: false }))) { await c.mgr.flushPersists(3000); remember(n); }
    }],
    [2, "削除", async () => { const n = r.pick(NAMES); if (model.has(n) && (await attempt(`削除 ${n}`, () => c.mgr.delete(n)))) { model.delete(n); freed = n; } }],
    [3, "改名", async () => {
      const [a, b] = [r.pick(NAMES), r.pick(NAMES)];
      if (!model.has(a) || model.has(b)) return;
      if (await attempt(`改名 ${a} → ${b}`, () => c.mgr.update({ name: a, newName: b }))) { model.set(b, model.get(a)!); model.delete(a); freed = a; }
    }],
    [2, "眠り", async () => { const n = r.pick(NAMES); if (model.has(n)) await attempt(`眠り ${n}`, () => c.mgr.sleep(n)); }],
    [1, "起こす", async () => { const n = r.pick(NAMES); if (model.has(n)) await attempt(`起こす ${n}`, () => c.mgr.wake(n)); }],
    [3, "設定", async () => { const n = r.pick(NAMES); const v = `i-${trail.length}`; if (model.has(n) && (await attempt(`設定 ${n}`, () => c.mgr.updateSettings(n, { instructions: v })))) model.get(n)!.notes = v; }],
    [2, "モデル", async () => { const n = r.pick(NAMES); if (model.has(n)) await attempt(`モデル ${n}`, () => c.mgr.setModel(n, `m-${trail.length}`)); }],
    [2, "選び直し", async () => {
      const n = r.pick(NAMES);
      if (!model.has(n) || !h.agents().length) return;
      const a = r.pick(h.agents());
      // 同じ種類の別の定義を利用者が選んだ時は、今の会話を続けるのが決まり（持ち主が替わる）
      if (await attempt(`選び直し ${n} → ${a.id}`, () => c.mgr.setAgent(n, a.id, { acknowledgeNewConversation: true, refusal: () => null }))) {
        const conv = fileRows().find((x) => x.name === n)?.conversationId;
        if (owner.has(conv)) owner.set(conv, a.id);
      }
    }],
    [4, "定義の追加", async () => {
      if (h.agents().length >= 4) return;
      const kind = r.chance(0.4) ? "codex" : "claude";
      await attempt(`定義の追加（${kind}）`, async () => c.store.ensureHome((await c.store.create({ name: `n${++agentNo}`, kind })).id)); // 置き場は、本物の起動と同じ口で作る
    }],
    [6, "定義の削除", async () => {
      if (!h.agents().length) return;
      const a = r.pick(h.agents());
      // 半分は書き込みの途中で落とす。種類が替わる移しの「移し元の書き込み」（2 つの file に行が在る形で止まる）を多めにする
      if (r.chance(0.5)) fault = r.chance(0.5) ? (a.kind === "claude" ? "write:sessions.json" : "write:agent-sessions.json") : r.pick(POINTS);
      const at = fault;
      const before = new Map(fileRows().map((x) => [x.name, x]));
      const ok = await attempt(`定義の削除 ${a.id}${at ? `（${at} で落とす）` : ""}`, () => c.port.remove(a.id));
      fault = null;
      // 移った行の、前の会話の id は履歴に残る（続きで移る物は、移ってから数える）
      if (ok) for (const [n, row] of before) if (row.conversationId && fileRows().find((x) => x.name === n)?.agentId !== row.agentId) model.get(n)?.olds.add(row.conversationId);
      if (!ok && r.chance(0.5)) await reboot("落ちて起動し直し");
    }],
    [4, "起動と削除の重なり", async () => {
      const n = r.pick(NAMES);
      const row = fileRows().find((x) => x.name === n);
      if (!row || row.unassignedBy || !h.agents().some((a) => a.id === row.agentId)) return;
      const at = r.next() * 12;
      trail.push(`起動 ${n} の途中で定義の削除 ${row.agentId}`);
      const starting = c.mgr.start(n, { resume: true }).catch(() => undefined);
      await new Promise((ok) => setTimeout(ok, at));
      await c.port.remove(row.agentId).catch(() => undefined);
      await starting;
      if (r.chance(0.7)) await c.mgr.stop(n).catch(() => undefined);
    }],
    [2, "起動し直し", async () => reboot("起動し直し")],
    [1, "codex の入れ替え", async () => { codex = codex === "usable" ? "broken" : "usable"; h.codex(codex); await reboot(`codex を${codex === "usable" ? "使える" : "使えない"}にして起動し直し`); }],
  ];
  if (more) ops.push(
    [4, "既定の変更", async () => {
      if (!h.agents().length) return;
      const a = r.pick(h.agents());
      if (await attempt(`既定 → ${a.id}`, () => c.store.setDefault(a.id))) chosen = a.id;
    }],
    [4, "起動の途中の操作", async () => {
      await h.shutdown();
      const free = NAMES.filter((n) => !model.has(n));
      const used = [...model.keys()];
      const usable = h.agents().filter((a) => a.kind === "claude" || codex === "usable");
      const booting = boot();
      const l = h.last!;
      const wait = r.next() * 25;
      if (r.chance(0.5)) await new Promise((ok) => setTimeout(ok, wait));
      const made = free.length && usable.length ? r.pick(free) : null;
      const gone = used.length ? r.pick(used) : null;
      const set = used.filter((n) => n !== gone).length ? r.pick(used.filter((n) => n !== gone)) : null;
      const v = `b-${trail.length}`;
      trail.push(`起動の途中: 作成 ${made} 削除 ${gone} 設定 ${set}`);
      const no = (): undefined => undefined;
      const [m, g, s] = await Promise.all([
        made ? l.mgr.create({ name: made, path: join(h.dir, "work", `${made}-b${trail.length}`), agentId: r.pick(usable).id, start: false }).catch(no) : no(),
        gone ? l.mgr.delete(gone).catch(no) : no(),
        set ? l.mgr.updateSettings(set, { instructions: v }).catch(no) : no(),
      ]);
      c = await booting;
      await c.mgr.flushPersists(3000);
      if (g) { model.delete(gone!); freed = gone!; }
      if (s) model.get(set!)!.notes = v;
      if (m) remember(made!);
    }],
  );
  const reboot = async (what: string): Promise<void> => { trail.push(what); await h.shutdown(); c = await boot(); };
  const bag = ops.flatMap(([w, , f]) => Array.from({ length: w }, () => f));
  const aroundStuck = ops.filter(([, what]) => ["作成", "削除", "改名", "定義の削除"].includes(what)).map(([, , f]) => f);
  try {
    // 会話の id・使えない種類・旧い行（agentId 無し）を最初から持つ
    h.seed({ agents: [def("a-1", "claude", 1, { defaultModelId: "opus" }), def("a-2", "claude", 2), def("cx", "codex", 3, { defaultModelId: "gpt-5.4" })], defaultAgentId: r.pick(["a-1", "a-2", "cx"]), main: [{ name: "p", agentId: r.pick(["a-1", "a-2"]), conversationId: "c-p", sleeping: true }], others: [{ name: "q", agent: "codex", agentId: "cx", conversationId: "t-q", sleeping: true }] });
    c = await boot();
    for (const n of ["p", "q"]) { remember(n); const row = h.row(n)!; owner.set(row.conversationId, row.agentId); }
    await check();
    const steps = 2 + Math.floor(r.next() * 29);
    for (let i = 0; i < steps; i++) {
      const n = trail.length;
      for (let k = 0; k < 20 && trail.length === n; k++) await r.pick(h.journal() && r.chance(0.8) ? aroundStuck : bag)(); // 今はできない操作は引き直す
      await check();
    }
    await reboot("最後の起動し直し");
    await check();
    await reboot("もう一度の起動し直し");
    await check();
    assert.equal(h.journal(), null, "止まった削除が残らない");
  } catch (e) {
    throw new assert.AssertionError({ message: `種 ${seed}: ${(e as Error).message}\n操作の列:\n  ${trail.join("\n  ")}` });
  } finally { await h.close(); }
}

test(`乱数の操作列 ${SEEDS.length} 列: 各段で file・一覧・登録が合い、session も利用者の設定も消えない`, async () => {
  const bad: string[] = [];
  for (const seed of SEEDS) await sequence(seed).catch((e: Error) => bad.push(e.message));
  if (bad.length) assert.fail(`${bad.length} 列で食い違い（種 ${bad.map((m) => /種 (\d+)/.exec(m)?.[1]).join(",")}）\n${bad.slice(0, 3).join("\n\n")}`);
});

test(`乱数の操作列（既定の変更・起動の途中の操作つき） ${SEEDS2.length} 列: 記録は 1 件も消えず、替えた既定は戻らない`, async () => {
  const bad: string[] = [];
  for (const seed of SEEDS2) await sequence(seed, true).catch((e: Error) => bad.push(e.message));
  if (bad.length) assert.fail(`${bad.length} 列で食い違い（種 ${bad.map((m) => /種 (\d+)/.exec(m)?.[1]).join(",")}）\n${bad.slice(0, 3).join("\n\n")}`);
});
