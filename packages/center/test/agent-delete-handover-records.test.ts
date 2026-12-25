/**
 * #11 AP11-16: 定義の削除の引き継ぎで、session の記録が 1 件も消えず、消した定義へ巻き戻らない事。
 * 使えない種類の行（codex の実行 file が無い Mac）・読めない / 壊れた file・途中で止まった後の利用者の操作・同じ名前の行・起動の途中。
 * store・引き継ぎ・session manager は本物（helpers/handover-center.ts）。
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { collapseSessionRows, heldOf, JOURNAL_FILE, moveRow } from "../src/agent-delete-handover.js";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";
import { def, HandoverCenter, until, type Row } from "./helpers/handover-center.js";

const A1 = def("a-1", "claude", 1, { defaultModelId: "opus" });
const A2 = def("a-2", "claude", 2, { defaultModelId: "sonnet" });
const A3 = def("a-3", "claude", 3);
const CX = def("cx", "codex", 4, { defaultModelId: "gpt-6.3-astra" });
const codexRow = (name: string, extra: object = {}): Row => ({ name, agent: "codex", agentId: "cx", conversationId: `t-${name}`, ...extra });
const prev = (r: Row | undefined): string[] => (r?.previousSessions ?? []).map((p: Row) => `${p.agentId}/${p.kind}/${p.providerSessionId}`);
const names = (h: HandoverCenter): string[] => [...h.main(), ...h.others()].map((r) => r.name).sort();
async function withCenter(codex: "usable" | "broken", fn: (h: HandoverCenter) => Promise<void>): Promise<void> {
  const h = new HandoverCenter(codex);
  try { await fn(h); } finally { await h.close(); }
}
const restart = async (h: HandoverCenter) => { await h.shutdown(); return h.boot(); };

// ---- 使えない種類の行 ----
test("codex が使えない Mac で codex の定義を削除 → 無関係の session を変更 → 起動し直し: 1 件も消えず、残りの定義の普通の session になる", () => withCenter("broken", async (h) => {
  h.seed({ agents: [A1, CX], defaultAgentId: "a-1", main: [{ name: "un", agentId: "a-1", sleeping: true }], others: [codexRow("cx1"), codexRow("cx2", { sleeping: true, sleepHandoff: { id: "h2", stored: "file" } }), codexRow("cx3", { waking: true, sleepHandoff: { id: "h3", stored: "file" } })] });
  const c = await h.boot();
  assert.match(c.mgr.list().find((s: Row) => s.name === "cx1").lastError, /codex/, "前提: 使えない行として持っている");
  c.events.length = 0;
  await c.port.remove("cx");
  const check = (where: string): void => {
    assert.deepEqual(names(h), ["cx1", "cx2", "cx3", "un"], where);
    assert.deepEqual(h.others(), [], `${where}: codex の file には残らない`);
    for (const n of ["cx1", "cx2", "cx3"]) {
      const r = h.row(n)!;
      assert.deepEqual([r.agentId, r.agent, r.modelId, r.agentConfig?.model], ["a-1", undefined, "opus", "opus"], `${where}: ${n}`);
      assert.ok(prev(r).includes(`cx/codex/t-${n}`), `${where}: ${n} の履歴`);
    }
    assert.deepEqual([h.row("cx2")!.sleeping, h.row("cx2")!.sleepHandoff?.id], [true, "h2"], `${where}: 眠りと引継ぎ`);
    assert.equal(h.row("cx3")!.sleepHandoff?.id, "h3", `${where}: 渡していない引継ぎ`);
  };
  check("引き継ぎの直後");
  // 一覧でも普通の session になり、変更できる（使えない行は「変更できない」と断られる）
  for (const n of ["cx1", "cx2", "cx3"]) {
    const i = c.mgr.list().filter((s: Row) => s.name === n);
    assert.deepEqual(i.map((s: Row) => [s.agent, s.agentId, s.lastError ?? null]), [["claude", "a-1", null]], n);
    assert.equal(c.events.filter((e) => e.reason === "updated" && e.name === n).length, 1, `${n} の知らせ`);
  }
  assert.ok(c.sleeps.includes("cx2:true"), "眠っている行は、起動の時と同じく身代わりの対象になる");
  assert.equal(c.mgr.list().find((s: Row) => s.name === "cx3").sleeping, true, "引継ぎを渡す前だった行は、眠りの形で持つ（次に起こす時に渡る）");
  await c.mgr.setModel("un", "haiku");
  check("無関係の変更の後");
  await c.mgr.updateSettings("cx1", { instructions: "hi" });
  const again = await restart(h);
  check("起動し直した後");
  assert.equal(h.row("cx1")!.settings.instructions, "hi");
  assert.equal(h.row("un")!.agentConfig.model, "haiku");
  assert.equal(again.mgr.list().find((s: Row) => s.name === "cx1").agent, "claude");
}));

test("codex が使えない Mac で最後の定義（codex）を削除: 未割当の印・眠り・履歴が残り、後の追加で移る", () => withCenter("broken", async (h) => {
  h.seed({ agents: [CX], defaultAgentId: "cx", others: [codexRow("cx1"), codexRow("cx2", { sleeping: true }), codexRow("gone")] });
  const c = await h.boot();
  await c.port.remove("cx");
  await c.mgr.delete("gone"); // 無関係の行の変更（保存が起きる）
  const check = (where: string): void => {
    assert.deepEqual(names(h), ["cx1", "cx2"], where);
    for (const [n, was] of [["cx1", false], ["cx2", true]] as const) {
      const r = h.row(n)!;
      assert.deepEqual([r.unassignedBy?.agentId, r.unassignedBy?.wasSleeping, r.sleeping, r.conversationId], ["cx", was, true, undefined], `${where}: ${n}`);
      assert.deepEqual(prev(r), [`cx/codex/t-${n}`], `${where}: ${n} の履歴`);
    }
  };
  check("変更の後");
  const again = await restart(h);
  check("起動し直した後");
  h.writeAgents([A1], "a-1");
  await again.port.assignUnassigned("a-1");
  await again.mgr.setModel("cx1", "haiku");
  await restart(h);
  assert.deepEqual(names(h), ["cx1", "cx2"]);
  assert.deepEqual([h.row("cx1")!.agentId, h.row("cx1")!.unassignedBy, h.row("cx2")!.sleeping, h.row("cx1")!.agentConfig.model], ["a-1", undefined, true, "haiku"]);
}));

test("codex が使えない Mac で、ほかの codex の定義へ移る・claude から codex へ移る行も消えない（使えないまま持つ）", () => withCenter("broken", async (h) => {
  h.seed({ agents: [A2, CX, def("cx-b", "codex", 5)], defaultAgentId: "cx", main: [{ name: "cl", agentId: "a-2", conversationId: "c-cl", sleeping: true }], others: [codexRow("b1", { agentId: "cx-b" })] });
  const c = await h.boot();
  await c.port.remove("cx-b"); // codex → codex
  await c.port.remove("a-2"); // claude → codex
  await c.mgr.setModel("cl", "gpt-6.3-astra");
  for (const where of ["変更の後", "起動し直した後"]) {
    assert.deepEqual(h.main(), [], where);
    assert.deepEqual(names(h), ["b1", "cl"], where);
    assert.deepEqual([h.row("b1")!.agentId, prev(h.row("b1"))], ["cx", ["cx-b/codex/t-b1"]], where);
    assert.deepEqual([h.row("cl")!.agentId, h.row("cl")!.agent, h.row("cl")!.agentConfig.model, prev(h.row("cl"))], ["cx", "codex", "gpt-6.3-astra", ["a-2/claude/c-cl"]], where);
    if (where === "変更の後") await restart(h);
  }
}));

test("同じ名前の行が 2 つの file に在る（別の session）: 使えない行が移っても、もう 1 つを上書きしない", () => withCenter("broken", async (h) => {
  h.seed({ agents: [A1, CX], defaultAgentId: "a-1", main: [{ name: "dup", agentId: "a-1", conversationId: "c-dup", sleeping: true, createdAt: "t1" }, { name: "un", agentId: "a-1", sleeping: true }], others: [codexRow("dup", { createdAt: "t2" })] });
  const c = await h.boot();
  const both = (): string[] => [...h.main(), ...h.others()].filter((r) => r.name === "dup").map((r) => `${r.createdAt}:${r.agentId}:${r.conversationId ?? prev(r)[0]}`).sort();
  await c.port.remove("cx");
  const want = ["t1:a-1:c-dup", "t2:a-1:cx/codex/t-dup"];
  assert.deepEqual(both(), want, "引き継ぎの直後");
  await c.mgr.setModel("un", "haiku");
  assert.deepEqual(both(), want, "保存の後");
  assert.deepEqual(h.others(), [], "claude へ移った行は sessions.json へ（前の版の center が codex の file で見失わない）");
}));

// ---- 移った行の登録 ----
test("移った session は、次の起動から新しい種類・モデル・定義ごとの指示で起こす（登録が旧いまま残らない）", () => withCenter("usable", async (h) => {
  h.seed({ agents: [A2, CX], defaultAgentId: "cx", main: [{ name: "s", agentId: "a-2", agentConfig: { model: "sonnet" }, sleeping: true, settings: { agentInstructions: { "a-2": "旧い定義の指示", cx: "新しい定義の指示" } } }] });
  const c = await h.boot();
  assert.deepEqual([c.regs.get("s")!.agent, c.regs.get("s")!.instructions], ["claude", "旧い定義の指示"]);
  await c.port.remove("a-2");
  assert.equal(c.regs.get("s")!.agent, "codex");
  assert.equal(c.regs.get("s")!.agentConfig.model, "gpt-6.3-astra");
  assert.equal(c.regs.get("s")!.instructions, "新しい定義の指示");
  await c.mgr.wake("s");
  await until(() => h.row("s")?.conversationId === "th-1", "codex で起きた会話の id");
  assert.equal(h.main().length, 0);
}));

test("止まっていた session が未割当で眠る・割り当て直しで起きた形に戻る時、身代わりも眠りに合わせる", () => withCenter("usable", async (h) => {
  // 起こせない作業フォルダ（外した disk など）の session = 登録は在り、止まっている
  h.seed({ agents: [A2], defaultAgentId: "a-2", main: [{ name: "s", agentId: "a-2", path: "/nonexistent-volume/s" }] });
  const c = await h.boot();
  assert.deepEqual(c.sleeps, []);
  await c.port.remove("a-2");
  assert.deepEqual([c.sleeps, c.mgr.list()[0].sleeping], [["s:true"], true]);
  h.writeAgents([A1], "a-1");
  await c.port.assignUnassigned("a-1");
  assert.deepEqual([c.sleeps, c.mgr.list()[0].sleeping], [["s:true", "s:false"], false]);
}));

// ---- 読めない・壊れた file ----
const breakIt = { "読めない（chmod 000）": (p: string) => chmodSync(p, 0o000), "壊れている": (p: string) => writeFileSync(p, '[{"name": "s1", ') };
for (const [how, spoil] of Object.entries(breakIt)) {
  test(`引き継ぎの直後に記録の file が${how}: 消した定義へ巻き戻らず、その後の変更も残る（sessions.json・agent-sessions.json とも）`, () => withCenter("usable", async (h) => {
    h.seed({ agents: [A1, A2, CX], defaultAgentId: "a-1", main: [{ name: "s1", agentId: "a-2", conversationId: "c1", sleeping: true }, { name: "un", agentId: "a-1", conversationId: "c-un", sleeping: true }], others: [codexRow("k1", { sleeping: true })] });
    let armed = false;
    const c = await h.boot({ fault: (p) => { if (armed && p === `wrote:${JOURNAL_FILE}` && !existsSync(join(h.dir, JOURNAL_FILE))) { armed = false; for (const f of ["sessions.json", "agent-sessions.json"]) spoil(join(h.dir, f)); } } });
    armed = true;
    await c.port.remove("a-2");
    assert.equal(armed, false, "前提: 壊した");
    await c.mgr.updateSettings("s1", { instructions: "after" });
    await c.mgr.setAgentOption?.("un", "effort", null).catch(() => undefined);
    await c.mgr.setModel("un", "haiku");
    await c.mgr.setModel("k1", "gpt-6.3-astra");
    const check = (where: string): void => {
      assert.deepEqual(names(h), ["k1", "s1", "un"], where);
      assert.deepEqual([h.row("s1")!.agentId, h.row("s1")!.conversationId, h.row("s1")!.settings.instructions, prev(h.row("s1"))], ["a-1", undefined, "after", ["a-2/claude/c1"]], where);
      assert.deepEqual([h.row("un")!.agentConfig.model, h.row("un")!.conversationId, h.row("k1")!.agentConfig.model], ["haiku", "c-un", "gpt-6.3-astra"], where);
    };
    check("変更の後");
    await restart(h);
    check("起動し直した後");
  }));

  for (const file of ["sessions.json", "agent-sessions.json"] as const) {
    test(`起動の時に ${file} が${how}: 空と見なして上書きせず、直して起動し直せば全部戻る`, () => withCenter("usable", async (h) => {
      h.seed({ agents: [A1, A2, CX], defaultAgentId: "a-1", main: [{ name: "s1", agentId: "a-2", conversationId: "c1", sleeping: true }], others: [codexRow("k1", { sleeping: true })] });
      const path = join(h.dir, file);
      const good = readFileSync(path, "utf8");
      spoil(path);
      const spoiled = how.startsWith("壊") ? readFileSync(path, "utf8") : good;
      const c = await h.boot();
      const make = (name: string, agentId: string) => c.mgr.create({ name, path: join(h.dir, "work", name), agentId, start: false });
      // 新しい名前は、読めない記録の session と重なるか分からないので断る
      await assert.rejects(make("n-bad", "a-1"), /記録を読めていないので/);
      // 読めた側の session は普段どおり使える（sessions.json は保存のたびに書くので、読めない間は変更を全部断る）
      if (file === "agent-sessions.json") await c.mgr.setModel("s1", "haiku");
      else await assert.rejects(c.mgr.setModel("k1", "gpt-6.3-astra"), /読めなかったので、上書きしない/);
      // 定義の削除も、何も書かずに断る
      await assert.rejects(c.port.remove("a-2"), /読めない|壊れている/);
      assert.ok(h.agents().some((a) => a.id === "a-2"));
      chmodSync(path, 0o600);
      assert.equal(readFileSync(path, "utf8"), spoiled, "書き換えていない");
      writeFileSync(path, good);
      const again = await restart(h);
      assert.deepEqual(again.mgr.list().map((s: Row) => s.name).sort(), ["k1", "s1"]);
      await again.port.remove("a-2");
      assert.equal(h.row("s1")!.agentId, "a-1");
    }));
  }
}

// ---- 途中で止まった後の操作 ----
/** 引き継ぎを point で止め、op を行い、次の操作（もう 1 つの定義の削除）で続きを終える。 */
const stuck = (point: string, op: (c: Row, h: HandoverCenter) => Promise<unknown>, check: (h: HandoverCenter, where: string) => void, fx: { agents?: Row[]; main?: Row[]; others?: Row[]; defaultAgentId?: string } = {}) => withCenter("usable", async (h) => {
  h.seed({ agents: fx.agents ?? [A1, A2, A3], defaultAgentId: fx.defaultAgentId ?? "a-1", main: fx.main ?? [{ name: "s", agentId: "a-2", conversationId: "c-old", sleeping: true }, { name: "z", agentId: "a-3", sleeping: true }], others: fx.others ?? [] });
  let failAt: string | null = point;
  const c = await h.boot({ fault: (p) => { if (p === failAt) throw new Error(`fault ${p}`); } });
  await assert.rejects(c.port.remove("a-2"), /fault/);
  failAt = null;
  assert.ok(h.journal()?.entries["a-2"], "前提: 途中で止まっている");
  await op(c, h);
  await c.port.remove("a-3");
  assert.equal(h.journal(), null, "続きが終わった");
  check(h, "続きの後");
  await restart(h);
  check(h, "起動し直した後");
});
for (const point of ["write:sessions.json", "wrote:sessions.json", "write:agents.json"]) {
  test(`引き継ぎが ${point} で止まった後の設定の変更・改名・新しい session: 続きで消えず、改名した行も移る`, () => stuck(point, async (c, h) => {
    await c.mgr.updateSettings("s", { instructions: "between" });
    if (point === "write:sessions.json") { await c.mgr.create({ name: "late", path: join(h.dir, "work", "late"), agentId: "a-2", start: false }); await c.mgr.sleep("late"); }
    await c.mgr.update({ name: "s", newName: "s2" });
    await c.mgr.sleep("s2");
  }, (h, where) => {
    assert.equal(h.row("s"), undefined, `${where}: 旧い名前が戻らない`);
    assert.deepEqual([h.row("s2")?.agentId, h.row("s2")?.settings?.instructions, h.row("s2")?.sleeping], ["a-1", "between", true], where);
    assert.ok(prev(h.row("s2")).includes("a-2/claude/c-old"), `${where}: 履歴`);
    if (point === "write:sessions.json") assert.equal(h.row("late")?.agentId, "a-1", `${where}: 止まっている間に作った行`);
  }));
  test(`引き継ぎが ${point} で止まった後に、利用者が別の定義を選ぶ・行を消す: 続きで上書きしない・戻さない`, () => stuck(point, async (c) => {
    await c.mgr.setAgent("s", "a-4", { refusal: () => null });
    await c.mgr.delete("del");
  }, (h, where) => {
    assert.equal(h.row("s")?.agentId, "a-4", where);
    assert.equal(h.row("del"), undefined, `${where}: 消した行が戻らない`);
  }, { agents: [A1, A2, A3, def("a-4", "claude", 5)], main: [{ name: "s", agentId: "a-2", sleeping: true }, { name: "del", agentId: "a-2", sleeping: true }] }));
}
test("種類が替わる引き継ぎが、移し先に書いた後で止まっても、その後の変更・別の定義の選択が残り、行は 1 つ", () => stuck("write:sessions.json", async (c) => {
  await c.mgr.updateSettings("s", { instructions: "between" });
  await c.mgr.setAgent("t", "a-3", { acknowledgeNewConversation: true, refusal: () => null });
}, (h, where) => {
  assert.deepEqual([h.row("s")?.agentId, h.row("s")?.agent, h.row("s")?.settings?.instructions], ["cx", "codex", "between"], where);
  assert.deepEqual([h.row("t")?.agentId, h.row("t")?.agent], ["cx", "codex"], `${where}: 選んだ a-3 も後で消えたので既定へ`);
  assert.deepEqual(names(h), ["s", "t"], where);
}, { agents: [A2, A3, CX], defaultAgentId: "cx", main: [{ name: "s", agentId: "a-2", sleeping: true }, { name: "t", agentId: "a-2", sleeping: true }] }));

for (const point of ["wrote:sessions.json", "write:agent-sessions.json"]) test(`codex が使えない Mac で、移し先に書いた後・移し元から消す前（${point}）に止まっても、その後の改名・別の定義の選択が続きで戻らず、行も増えない`, () => withCenter("broken", async (h) => {
  h.seed({ agents: [A1, A3, CX], defaultAgentId: "a-1", main: [], others: [codexRow("s", { sleeping: true }), codexRow("t", { sleeping: true })] });
  let failAt: string | null = point;
  const c = await h.boot({ fault: (p) => { if (p === failAt) throw new Error(`fault ${p}`); } });
  await assert.rejects(c.port.remove("cx"), /fault/);
  failAt = null;
  assert.deepEqual([h.main().length, h.others().length], [2, 2], "前提: 両方の file に在る");
  await c.mgr.setAgent("t", "a-3", { refusal: () => null });
  await c.mgr.update({ name: "s", newName: "s2" });
  await h.shutdown(); // 続きは、手元の行が無い起動の時に行う
  await h.boot();
  assert.equal(h.journal(), null);
  assert.deepEqual(names(h), ["s2", "t"]);
  assert.deepEqual([h.row("s2")!.agentId, h.row("t")!.agentId, prev(h.row("s2"))], ["a-1", "a-3", ["cx/codex/t-s"]]);
}));

for (const how of ["改名", "削除"] as const) test(`種類が替わる削除が移し元の書き込みで止まった後、${how}して同じ名前で作った session が、もう一度の削除で消えない`, () => withCenter("usable", async (h) => {
  h.seed({ agents: [A1, A2, CX], defaultAgentId: "cx", main: [{ name: "s", agentId: "a-2", sleeping: true }, { name: "z", agentId: "a-1", sleeping: true }] });
  let failAt: string | null = "write:sessions.json";
  const c = await h.boot({ fault: (p) => { if (p === failAt) throw new Error(`fault ${p}`); } });
  await assert.rejects(c.port.remove("a-2"), /fault/);
  failAt = null;
  if (how === "改名") await c.mgr.update({ name: "s", newName: "s2" });
  else await c.mgr.delete("s");
  await c.mgr.create({ name: "s", path: join(h.dir, "work", "s-new"), agentId: "a-2", start: false });
  await c.port.remove("a-1"); // 止まっていた続きも、ここで終わる
  for (const where of ["もう一度の削除の後", "起動し直した後"]) {
    assert.deepEqual(names(h), how === "改名" ? ["s", "s2", "z"] : ["s", "z"], where);
    assert.deepEqual([h.row("s")!.agentId, h.row("s")!.agent, h.row("s")!.path], ["cx", "codex", join(h.dir, "work", "s-new")], where);
    if (where === "もう一度の削除の後") await restart(h);
  }
  assert.equal(h.journal(), null);
}));

// ---- 止まった削除をもう一度押す ----
/** 画面の削除（見積りを見せてから実行）。 */
async function press(c: Row, id: string): Promise<Row> {
  const services = { namedAgents: c.store, agentHandover: c.handover } as never;
  const est = await (mutationResolvers.deleteNamedAgentWithHandover as (...a: unknown[]) => Promise<Row>)({}, { id, expected: c.expected }, { services });
  return est;
}
const view = (e: Row): Row => ({ targetAgentId: e.newDefaultId, targetModelId: e.newDefaultModelId, willBeUnassigned: e.willBeUnassigned, movingCount: e.movingCount, deferredCount: e.deferredCount });
for (const point of ["write:sessions.json", "wrote:sessions.json", "write:agents.json", "wrote:agents.json", "rm:home"]) {
  for (const running of [false, true]) test(`削除が ${point} で止まった後にもう一度押す${running ? "（動いている session が在る）" : ""}: 続きを終えて、成功として返す`, () => withCenter("usable", async (h) => {
    h.seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", conversationId: "c-old", sleeping: true }, ...(running ? [{ name: "run", agentId: "a-2", conversationId: "c-run" }] : [])] });
    let failAt: string | null = point;
    const c: Row = await h.boot({ fault: (p) => { if (p === failAt) throw new Error(`fault ${p}`); } });
    if (running) await until(() => c.mgr.list().find((s: Row) => s.name === "run").state === "connected", "run が起きる");
    c.expected = view(await c.handover.estimate("a-2"));
    if (running && point === "rm:home") return; // 保留が在る間は置き場を消さないので、この点は通らない
    await assert.rejects(press(c, "a-2"), /fault/);
    failAt = null;
    // 画面は、一覧がまだ古いままなら同じ見積りで、開き直せば新しい見積りで押す
    if (h.agents().some((a) => a.id === "a-2")) c.expected = view(await c.handover.estimate("a-2"));
    for (const again of ["2 回目", "済んだ後の 3 回目"]) {
      const r = await press(c, "a-2").catch((e: Error): Row => ({ error: e.message }));
      assert.deepEqual([r.error, r.executed, r.removed, r.deferredCount, r.differences], [undefined, true, true, running ? 1 : 0, []], again);
    }
    assert.deepEqual(h.agents().map((a) => a.id), ["a-1"]);
    assert.deepEqual([h.row("s")!.agentId, prev(h.row("s"))], ["a-1", ["a-2/claude/c-old"]]);
    await assert.rejects(press(c, "a-none"), /無い/, "元から無い定義は、今までどおり断る");
  }));
}

// ---- 公開版で選び直した行 ----
test("公開版で別の定義を選んで未割当の印だけが残った session は、同じ定義を選び直すと印が外れて使える", () => withCenter("usable", async (h) => {
  const mark = (wasSleeping: boolean): Row => ({ agentId: "a-1", unassignedBy: { agentId: "a-2", at: "t", wasSleeping } });
  h.seed({ agents: [A1], defaultAgentId: "a-1", main: [{ name: "s", sleeping: true, ...mark(false) }, { name: "t", sleeping: true, ...mark(true) }, { name: "plain", agentId: "a-1", sleeping: true }] });
  const c = await h.boot();
  assert.equal((await c.mgr.beforeSend("s")).ok, false, "前提: 断られている");
  const r = await c.mgr.setAgent("s", "a-1", { refusal: () => null });
  assert.deepEqual([r.changed, r.info.agentId], [true, "a-1"]);
  await c.mgr.setAgent("t", "a-1", { refusal: () => null });
  assert.equal((await c.mgr.setAgent("plain", "a-1", { refusal: () => null })).changed, false, "印の無い session は、今までどおり何もしない");
  for (const where of ["選び直した後", "起動し直した後"]) {
    assert.deepEqual(["s", "t"].map((n) => [h.row(n)!.agentId, h.row(n)!.unassignedBy, h.row(n)!.sleeping]), [["a-1", undefined, undefined], ["a-1", undefined, true]], where);
    assert.equal((await (where === "選び直した後" ? c : h.last!).mgr.beforeSend("s")).ok, true, where);
    if (where === "選び直した後") await restart(h);
  }
}));

// ---- 動いていて保留になった行 ----
test("保留の session を別の定義に替えた後の送信: 選んだ定義のまま（既定へ上書きしない）。保留が片付いて置き場も消える", () => withCenter("usable", async (h) => {
  h.seed({ agents: [A1, A2, A3], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2" }] });
  const c = await h.boot();
  await until(() => h.row("s")?.conversationId === "s1", "起きた");
  assert.deepEqual((await c.port.remove("a-2") as Row).deferred, ["s"]);
  await c.mgr.setAgent("s", "a-3", { refusal: () => null });
  assert.deepEqual(await c.mgr.beforeSend("s"), { ok: true, switched: false });
  assert.deepEqual([h.row("s")!.agentId, h.journal(), existsSync(join(h.dir, "agent-homes", "a-2"))], ["a-3", null, false]);
}));
test("保留の session のモデルを削除の後に選んだら、同じ種類へ移る時は残し、種類が替わる時は移し先の既定にする", async () => {
  for (const [target, want] of [[A1, "haiku"], [CX, "gpt-6.3-astra"]] as const) await withCenter("usable", async (h) => {
    h.seed({ agents: [target, A2], defaultAgentId: target.id, main: [{ name: "s", agentId: "a-2", agentConfig: { model: "sonnet" }, modelId: "sonnet" }, { name: "t", agentId: "a-2", agentConfig: { model: "sonnet" } }] });
    const c = await h.boot();
    await until(() => ["s", "t"].every((n) => h.row(n)?.conversationId === "s1"), "起きた");
    await c.port.remove("a-2");
    await c.mgr.setModel("s", "haiku");
    await restart(h);
    assert.deepEqual([h.row("s")!.agentId, h.row("s")!.agentConfig.model], [target.id, want]);
    assert.equal(h.row("t")!.agentConfig.model, target.defaultModelId, "選んでいない行は既定");
  });
});

test("保留の session の改名が、移し先の定義で起こせずに巻き戻っても、消した定義へは戻らない", () => withCenter("usable", async (h) => {
  h.seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2" }] });
  const c = await h.boot({ brokenAgents: new Set(["a-1"]) });
  await until(() => h.row("s")?.conversationId === "s1", "起きた");
  await c.port.remove("a-2");
  await assert.rejects(c.mgr.update({ name: "s", newName: "s2" }), /実行 file が無い/);
  assert.deepEqual(names(h), ["s"]);
  assert.deepEqual([h.row("s")!.agentId, h.row("s")!.conversationId, prev(h.row("s")), h.journal()], ["a-1", undefined, ["a-2/claude/s1"], null]);
}));
test("保留の session のリセッションで、移し先の 1 回目の起動に失敗しても、旧い定義の会話を新しい定義で再開しない", () => withCenter("usable", async (h) => {
  h.seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", conversationId: "c-old" }] });
  let fails = 1;
  const c = await h.boot({ brokenAgents: { has: (id) => { if (id === "a-1" && fails-- > 0) throw new Error("1 回だけの失敗"); return false; } } });
  await until(() => c.mgr.conversationOf("s")?.supervisor?.sessionId === "c-old", "旧い会話の続きで起きた");
  await c.port.remove("a-2");
  await assert.rejects(c.mgr.restartFresh("s"), /1 回だけの失敗/);
  await until(() => h.row("s")?.conversationId !== undefined, "起こし直した会話の id");
  assert.deepEqual([h.row("s")!.agentId, h.row("s")!.conversationId, prev(h.row("s"))], ["a-1", "s1", ["a-2/claude/c-old"]]);
}));
test("未割当になった後に、動いたままだった旧い起動の会話の id が届いても、再開用には書かず履歴に残す", () => withCenter("usable", async (h) => {
  h.seed({ agents: [A2], defaultAgentId: "a-2", main: [{ name: "s", agentId: "a-2" }] });
  const c = await h.boot({ isRunning: () => false }); // 引き継ぎの時に「止まっている」と見えた場合
  await until(() => h.row("s")?.conversationId === "s1", "起きた");
  await c.port.remove("a-2");
  await c.mgr.conversationSend("s", "/clear");
  await until(() => prev(h.row("s")).includes("a-2/claude/s-clear"), "遅れた id が履歴に入る");
  assert.deepEqual([h.row("s")!.conversationId, h.row("s")!.unassignedBy?.agentId, prev(h.row("s"))], [undefined, "a-2", ["a-2/claude/s1", "a-2/claude/s-clear"]]);
}));

// ---- 保存と引き継ぎの重なり ----
const held = (): { p: Promise<void>; open: () => void } => { let open!: () => void; const p = new Promise<void>((r) => (open = r)); return { p, open }; };
test("書く途中の遅い保存が在る時の削除: 保存が済むのを待つ（旧い行の保存が、後から引き継ぎを上書きしない）", () => withCenter("usable", async (h) => {
  h.seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", sleeping: true }] });
  const slow = held();
  let arm = false;
  let reached = false;
  let persist!: () => Promise<void>;
  const c = await h.boot({ persistProbe: (p) => { persist = p; }, onSave: async () => { if (arm) { arm = false; reached = true; await slow.p; } } });
  arm = true;
  const saving = persist(); // 旧い行の中身を決めた所で止まる
  await until(() => reached, "保存が書く前で止まる");
  const removing = c.port.remove("a-2");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(h.row("s")!.agentId, "a-2", "保存が済むまで、引き継ぎは書かない");
  slow.open();
  await Promise.all([saving, removing]);
  assert.equal(h.row("s")!.agentId, "a-1");
}));
test("引き継ぎの途中で始まった遅い保存: 引き継ぎが済んでから、移った行で書く", () => withCenter("usable", async (h) => {
  h.seed({ agents: [CX, A2], defaultAgentId: "cx", main: [{ name: "s", agentId: "a-2", sleeping: true }] });
  const plan = held();
  let planning = false;
  let saves = 0;
  let persist!: () => Promise<void>;
  const c = await h.boot({ persistProbe: (p) => { persist = p; }, onSave: async () => { saves++; await new Promise((r) => setTimeout(r, 60)); }, makeHandoff: async () => { planning = true; await plan.p; return { id: "h1", stored: "file" }; } });
  saves = 0;
  const removing = c.port.remove("a-2");
  await until(() => planning, "引き継ぎの計画の途中");
  const saving = persist();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(saves, 0, "引き継ぎの間は、保存の中身を決めない");
  plan.open();
  await Promise.all([removing, saving]);
  assert.deepEqual([h.main().length, h.row("s")!.agentId, h.row("s")!.agent], [0, "cx", "codex"]);
}));

// ---- 「計画の時の定義のままの時だけ」の守り ----
test("moveRow: 定義・種類・未割当の印のどれかが計画の時と違う行、もう移した行には当てない", () => {
  const row = { name: "s", agentId: "a-2", conversationId: "c", createdAt: "t" };
  const move = { name: "s", held: heldOf(row), from: { agentId: "a-2", kind: "claude" }, to: { agentId: "a-1", kind: "claude" }, at: "T" };
  const next = moveRow(row, move)!;
  assert.equal(next.agentId, "a-1");
  assert.equal(moveRow(next, move), null, "2 度目は当てない");
  for (const [what, changed] of Object.entries({ 別の定義: { agentId: "a-3" }, 定義の無い行: { agentId: undefined }, 種類: { agent: "codex" }, 未割当の印: { unassignedBy: { agentId: "a-2", at: "t" } } }))
    assert.equal(moveRow({ ...row, ...changed }, move), null, what);
  assert.ok(moveRow({ ...row, conversationId: "c2", settings: { x: 1 }, name: "改名" }, move), "ほかの項目が替わっただけなら当てる");
});
test("割り当て直しが途中で止まった後に、利用者が別の定義を選んだ session は、続きで上書きしない", () => withCenter("usable", async (h) => {
  const un = (name: string): Row => ({ name, agentId: "a-2", sleeping: true, unassignedBy: { agentId: "a-2", at: "t", wasSleeping: true } });
  h.seed({ agents: [A1], defaultAgentId: "a-1", main: [un("s"), un("t")] });
  let failAt: string | null = "write:sessions.json";
  const c = await h.boot({ fault: (p) => { if (p === failAt) throw new Error(`fault ${p}`); } });
  await assert.rejects(c.port.assignUnassigned!("a-1"), /fault/);
  failAt = null;
  h.writeAgents([A1, A3], "a-1");
  await c.mgr.setAgent("s", "a-3", { refusal: () => null });
  for (const where of ["続きの後", "起動し直した後"]) {
    if (where === "続きの後") await c.port.remove("a-none").catch(() => undefined);
    else await restart(h);
    assert.deepEqual([h.row("s")!.agentId, h.row("t")!.agentId, h.row("t")!.unassignedBy], ["a-3", "a-1", undefined], where);
  }
  assert.equal(h.journal(), null);
}));

// ---- 起動の途中 ----
test("起動の記録を読んでいる間の削除は、並べ終えてから行う（読んだ旧い行で巻き戻らない）", () => withCenter("broken", async (h) => {
  h.seed({ agents: [A1, A2, CX], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", sleeping: true }], others: [codexRow("k", { sleeping: true })] });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let reading!: () => void;
  const started = new Promise<void>((r) => (reading = r));
  const booting = h.boot({ onLoad: async () => { reading(); await gate; } });
  await started;
  const removing = h.last!.port.remove("a-2");
  await new Promise((r) => setTimeout(r, 50));
  release();
  const c = await booting;
  await removing;
  assert.equal(c.mgr.list().find((s: Row) => s.name === "s").agentId, "a-1");
  await c.mgr.setModel("s", "haiku");
  assert.deepEqual([h.row("s")!.agentId, names(h)], ["a-1", ["k", "s"]]);
}));

test("2 つの file の畳み: 移し元の旧い行だけを落とす。名前が同じだけの別の session・もう移した行・journal に無い重なりは残す", () => {
  const move = { name: "s", held: { agentId: "a-2", kind: "claude", unassignedBy: null }, from: { agentId: "a-2", kind: "claude" }, to: { agentId: "cx", kind: "codex" }, at: "T" };
  const journal = { version: 1, entries: { "a-2": { op: "remove", agentId: "a-2", state: "planned", startedAt: "T", plan: { defaultBefore: null, defaultAfter: "cx", target: move.to, moves: [move], deferred: [], deferredMoves: {}, dividerFor: [] } } } } as never;
  const old = { name: "s", agentId: "a-2", createdAt: "t1" };
  const moved = { name: "s", agent: "codex", agentId: "cx", createdAt: "t1" };
  const shape = (c: { main: Row[]; others: Row[] }): number[] => [c.main.length, c.others.length];
  assert.deepEqual(shape(collapseSessionRows([old], [moved], journal)), [0, 1], "移し先に在るので、移し元を落とす");
  assert.deepEqual(shape(collapseSessionRows([old], [], journal)), [1, 0], "まだ移していない");
  assert.deepEqual(shape(collapseSessionRows([old], [{ ...moved, createdAt: "t2" }], journal)), [1, 1], "別の session");
  assert.deepEqual(shape(collapseSessionRows([{ ...old, agentId: "a-9" }], [moved], journal)), [1, 1], "利用者が替えた行");
  assert.deepEqual(shape(collapseSessionRows([old], [moved], null)), [1, 1], "journal が無い");
});

test("変更の event: 原因（agent-deleted）は引き継ぎで動いた session に 1 回だけ付き、通常の変更には付かない", () => withCenter("usable", async (h) => {
  h.seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", sleeping: true }] });
  const c = await h.boot();
  await c.mgr.setModel("s", "haiku");
  assert.ok(c.events.some((e) => e.reason === "updated" && e.name === "s"));
  assert.ok(c.events.every((e) => e.cause === undefined), "通常の変更に原因は付かない");
  c.events.length = 0;
  await c.port.remove("a-2");
  assert.deepEqual(c.events.filter((e) => e.name === "s").map((e) => [e.reason, e.cause]), [["updated", "agent-deleted"]]);
}));
