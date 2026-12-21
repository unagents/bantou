/**
 * 4.7 の独立の review の再現（agent-sessions.json と sessions.json・probe・会話の id の流れ）。偽の supervisor で動かす（wrapper 不要）。
 * 実行 file は test の作業 dir の中の偽の codex（--version だけ答える）。
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { disableLoginShellDiscovery, setCodexProbeForTest } from "../src/agents/registry.js";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore } from "../src/store.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-review-"));
test.after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
mkdirSync(join(work, "bin"));
writeFileSync(join(work, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n');
chmodSync(join(work, "bin", "codex"), 0o755);
process.env.PATH = `${join(work, "bin")}:${process.env.PATH}`;
const DOWN = { ok: false as const, reason: "codex の実行 file をまだ確かめていない" };

function fakeSupervisor(startMs: Record<string, number> = {}) {
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  const opts: { name: string; o: unknown }[] = [];
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null });
  const sup = {
    add: (p: ProjectConfig) => (calls.push(`add:${p.name}`), void map.set(p.name, mk(p))),
    remove: async (n: string) => void map.delete(n),
    start: async (n: string, o?: unknown) => {
      calls.push(`start:${n}`);
      opts.push({ name: n, o });
      if (startMs[n]) await new Promise((r) => setTimeout(r, startMs[n]));
      const s = map.get(n)!;
      s.state = "connected";
      s.startSeq = (s.startSeq ?? 0) + 1;
      return { ...s };
    },
    stop: async () => {},
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  return { sup, calls, opts };
}

function setup(sub: string, startMs: Record<string, number> = {}, extra: Record<string, unknown> = {}) {
  const dir = join(work, sub);
  mkdirSync(dir, { recursive: true });
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const fs = fakeSupervisor(startMs);
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fs.sup, store, agentStore, log: () => {}, waitMs: 0, ...extra } as Parameters<typeof createSessionManager>[0]);
  const rec = (name: string, extra: Partial<SavedSession> = {}): SavedSession => ({ name, path: join(dir, name), permissionMode: "auto", createdAt: "2026-01-01T00:00:00.000Z", ...extra });
  return { dir, mgr, rec, ...fs, raw: (f: string) => readFile(join(dir, f), "utf8") };
}

test("B2/再現: center の起動直後（probe 未確認）に、codex の記録が agent-sessions.json だけに在っても起こされる", { skip: "E2-3 で消す（端末の道）（restore・リセッションの記録を端末の supervisor・wrapper で確かめる）" }, async () => {
  setCodexProbeForTest(DOWN); // 起動したばかりの daemon
  const t = setup("r1");
  await writeFile(join(t.dir, "agent-sessions.json"), `${JSON.stringify([t.rec("cx", { agent: "codex" })])}\n`);
  await t.mgr.restore();
  assert.deepEqual(t.calls, ["add:cx", "start:cx"], "codex の session が復帰する");
});

test("B1/再現: 混在の host では claude の restore が codex の起動を待たない（claude が先）", { skip: "E2-3 で消す（端末の道）（restore・リセッションの記録を端末の supervisor・wrapper で確かめる）" }, async () => {
  setCodexProbeForTest({ ok: true, path: "codex", source: "test" });
  const t = setup("r2", { cx: 300 });
  await writeFile(join(t.dir, "sessions.json"), `${JSON.stringify([t.rec("a")])}\n`);
  await writeFile(join(t.dir, "agent-sessions.json"), `${JSON.stringify([t.rec("cx", { agent: "codex" })])}\n`);
  await t.mgr.restore();
  assert.deepEqual(t.calls, ["add:a", "start:a", "add:cx", "start:cx"], "0.1.81 と同じ順（claude が先）");
});

test("B3/再現: リセッション（新しい会話）で捨てた古い会話の id は、記録にも残らない（新しい id が分かる前に center が落ちても古い会話を指さない）", { skip: "E2-3 で消す（端末の道）（restore・リセッションの記録を端末の supervisor・wrapper で確かめる）" }, async () => {
  setCodexProbeForTest({ ok: true, path: "codex", source: "test" });
  const t = setup("r3");
  await writeFile(join(t.dir, "agent-sessions.json"), `${JSON.stringify([t.rec("cx", { agent: "codex", conversationId: "OLD" })])}\n`);
  await t.mgr.restore();
  await t.mgr.restartFresh("cx");
  const saved = JSON.parse(await t.raw("agent-sessions.json")) as SavedSession[];
  assert.equal(saved[0].conversationId, undefined, "新しい会話の起動で、古い id は記録から消える");
});

test("B2: claude だけの host は agent-sessions.json を作らず、sessions.json の中身は agent の項目を持たない", { skip: "E2-3 で消す（端末の道）（restore・リセッションの記録を端末の supervisor・wrapper で確かめる）" }, async () => {
  setCodexProbeForTest(DOWN);
  const t = setup("r4");
  await t.mgr.restore();
  await t.mgr.create({ name: "a" });
  await assert.rejects(t.raw("agent-sessions.json"));
  assert.deepEqual(Object.keys((JSON.parse(await t.raw("sessions.json")) as SavedSession[])[0]).sort(), ["createdAt", "name", "path", "permissionMode"]);
});

test("B4/再現: codex の実行 file が無くなった host で、記録だけの codex の session を消す・改名できる", async () => {
  setCodexProbeForTest(DOWN);
  const t = setup("r5");
  await writeFile(join(t.dir, "agent-sessions.json"), `${JSON.stringify([t.rec("cx", { agent: "codex" })])}\n`);
  // restore は codex の記録を見て確かめ直す。PATH から外しても login shell 経由で host の実物の codex が見つかるので、login shell の探索も止める（この process の間は戻らない。test は file ごとに別 process）
  disableLoginShellDiscovery();
  // PATH から外す
  const saved = process.env.PATH;
  process.env.PATH = "/nonexistent";
  try {
    await t.mgr.restore();
    assert.ok(t.mgr.list().find((s) => s.name === "cx")?.lastError, "一覧には理由つきで出る");
    // 使えない種類でも、設定は変えられる（名前・model・設定の項目）。断るのは起動だけ（理由つき）
    assert.ok(t.mgr.list().find((s) => s.name === "cx")?.capabilities, "能力は出る（画面が全部を塞がない）");
    await t.mgr.update({ name: "cx", newName: "cy" });
    await t.mgr.setModel("cy", null);
    await assert.rejects(t.mgr.start("cy"), /エージェント codex は使えない/);
    await assert.rejects(t.mgr.wake("cy"), /エージェント codex は使えない/);
    await t.mgr.delete("cy");
    assert.equal(t.mgr.list().length, 0);
    assert.deepEqual(JSON.parse(await t.raw("agent-sessions.json")), [], "記録からも消える");
  } finally {
    process.env.PATH = saved;
  }
});

test("使えない種類の session: 設定項目の更新・setAgent で使える種類へ切り替えが通り、再起動（復元）では自動起動されず記録が残る", async () => {
  setCodexProbeForTest(DOWN);
  disableLoginShellDiscovery();
  const t = setup("r5b", {}, { namedAgentInfo: (id: string) => (id === "claude" ? { kind: "claude", name: "claude" } : null) });
  await writeFile(join(t.dir, "agent-sessions.json"), `${JSON.stringify([t.rec("cx", { agent: "codex" }), t.rec("cz", { agent: "codex", sleeping: true })])}\n`);
  const saved = process.env.PATH;
  process.env.PATH = "/nonexistent";
  try {
    await t.mgr.restore();
    assert.deepEqual(t.calls.filter((c) => c.startsWith("start:")), [], "使えない種類は自動起動しない");
    await t.mgr.updateSettings("cx", { memory: false } as never).catch((e: Error) => assert.doesNotMatch(e.message, /使えないエージェントの session のため変更できない/));
    assert.match(String(t.mgr.list().find((s) => s.name === "cx")?.lastError), /./, "止まっている使えない種類の理由が出る");
    await assert.rejects(t.mgr.restartFresh("cx"), /エージェント codex は使えない/);
    // 使える種類へ切り替える（会話は新しく始まる確認つき）。起こさない・記録が切り替わる
    const res = await t.mgr.setAgent("cx", "claude", { acknowledgeNewConversation: true, refusal: () => null } as never);
    assert.equal(res.changed, true);
    const cur = JSON.parse(await t.raw("sessions.json")) as SavedSession[];
    assert.ok(cur.some((r) => r.name === "cx" && r.agent === undefined), "claude の記録に移る");
    assert.ok(!(JSON.parse(await t.raw("agent-sessions.json")) as SavedSession[]).some((r) => r.name === "cx"), "元の記録は残らない");
    assert.ok((JSON.parse(await t.raw("agent-sessions.json")) as SavedSession[]).some((r) => r.name === "cz"), "眠りの使えない種類の記録は残る");
    await t.mgr.start("cx");
    assert.ok(!/使えない/.test(String(t.mgr.list().find((s) => s.name === "cx")?.lastError ?? "")), `切り替えた後は使えない理由が残らない ${t.calls.join(",")}`);
  } finally {
    process.env.PATH = saved;
  }
});

test("リセッションの起動が失敗して元の会話で起こし直す時は、捨てる前の会話の id を指す", { skip: "E2-3 で消す（端末の道）（restore・リセッションの記録を端末の supervisor・wrapper で確かめる）" }, async () => {
  setCodexProbeForTest({ ok: true, path: "codex", source: "test" });
  const t = setup("r6");
  await writeFile(join(t.dir, "agent-sessions.json"), `${JSON.stringify([t.rec("cx", { agent: "codex", conversationId: "OLD" })])}\n`);
  await t.mgr.restore();
  const orig = t.sup.start;
  t.sup.start = async (n: string, o?: { resume?: boolean }) => {
    if (!o?.resume) throw new Error("起動失敗");
    return orig(n, o);
  };
  await assert.rejects(t.mgr.restartFresh("cx"), /起動失敗/);
  const last = t.opts.at(-1)!.o as { resume?: boolean; conversationId?: string };
  assert.equal(last.resume, true);
  assert.equal(last.conversationId, "OLD");
});

// ---- 使えない種類（実行 file・SDK が無い）の session を普通の session として持つ（AP-JAI-SET3） ----
const CLAUDE_ONLY = { namedAgentInfo: (id: string) => (id === "claude" ? { kind: "claude", name: "claude" } : null) };
async function withNoCodex<T>(f: () => Promise<T>): Promise<T> {
  setCodexProbeForTest(DOWN);
  disableLoginShellDiscovery();
  const saved = process.env.PATH;
  process.env.PATH = "/nonexistent";
  try { return await f(); } finally { process.env.PATH = saved; }
}

test("AP-JAI-SET3 (a): fallbackHandoff つきの setAgent（使えない→使える）で引継ぎが用意され、眠りの形になり、起こさない", async () => {
  const t = setup("s3a", {}, { ...CLAUDE_ONLY, fallbackHandoff: async (name: string) => ({ id: `fb-${name}`, stored: "file" as const, session: name, fallback: true as const }) });
  await writeFile(join(t.dir, "agent-sessions.json"), `${JSON.stringify([t.rec("cx", { agent: "codex" })])}\n`);
  await withNoCodex(async () => {
    await t.mgr.restore();
    const res = await t.mgr.setAgent("cx", "claude", { acknowledgeNewConversation: true, refusal: () => null } as never);
    assert.equal(res.changed, true);
    const cur = (JSON.parse(await t.raw("sessions.json")) as SavedSession[]).find((r) => r.name === "cx");
    assert.ok(cur, "claude の記録に移る");
    assert.equal(cur.sleepHandoff?.id, "fb-cx", "引継ぎが用意される");
    assert.equal(cur.sleeping, true, "眠りの形");
    assert.equal(t.calls.filter((c) => c.startsWith("start:")).length, 0, "起こさない");
  });
});

test("AP-JAI-SET3 (b): 使えない種類の session で updateSettings・update・setModel・setAgentOption が通る", async () => {
  const t = setup("s3b", {}, CLAUDE_ONLY);
  await writeFile(join(t.dir, "agent-sessions.json"), `${JSON.stringify([t.rec("cx", { agent: "codex" })])}\n`);
  await withNoCodex(async () => {
    await t.mgr.restore();
    const r = await t.mgr.updateSettings("cx", { instructions: "メモ" } as never);
    assert.equal(r.name, "cx");
    assert.equal(r.settings.instructions, "メモ", "設定が保存された");
    await t.mgr.update({ name: "cx", newName: "cy" });
    assert.ok(t.mgr.list().some((s) => s.name === "cy"), "改名が通る");
    const folder = join(t.dir, "moved");
    mkdirSync(folder, { recursive: true });
    await t.mgr.update({ name: "cy", path: folder } as never);
    assert.equal(t.mgr.list().find((s) => s.name === "cy")?.path, folder, "フォルダが通る");
    await t.mgr.setModel("cy", null);
    // この種類の設定の項目は model だけ（model は setModel で保存する）。使えない種類でも「使えない」で断らず、項目の検査で断る
    await assert.rejects(t.mgr.setAgentOption("cy", "reasoningEffort", null), (e: Error) => /このエージェントに無い設定/.test(e.message) && !/使えない/.test(e.message));
    const rec = (JSON.parse(await t.raw("agent-sessions.json")) as SavedSession[]).find((x) => x.name === "cy");
    assert.ok(rec, "記録が残る");
    assert.equal(rec.agent, "codex");
  });
});

test("AP-JAI-SET3 (c): 実行 file を後から置くと、再起動なしで start が通る（recheck）", async () => {
  const t = setup("s3c");
  await writeFile(join(t.dir, "agent-sessions.json"), `${JSON.stringify([t.rec("cx", { agent: "codex" })])}\n`);
  const saved = process.env.PATH;
  setCodexProbeForTest(DOWN);
  disableLoginShellDiscovery();
  process.env.PATH = "/nonexistent";
  try {
    await t.mgr.restore();
    await assert.rejects(t.mgr.start("cx"), /エージェント codex は使えない/);
    assert.equal(t.calls.filter((c) => c.startsWith("start:")).length, 0);
    process.env.PATH = saved; // 偽の codex（--version だけ答える）を後から置いた
    const after = await t.mgr.start("cx");
    assert.doesNotMatch(String(after.lastError ?? ""), /使えない/, "門を通り起動の道へ進む（偽の codex は会話を始められないので error でもよい）");
    assert.notEqual(after.state, "stopped");
  } finally {
    process.env.PATH = saved;
  }
});

test("AP-JAI-SET3 (d): 使えない種類の start・wake は「使えない: 理由」で断られ、記録（設定・引継ぎ）は壊れない", async () => {
  const t = setup("s3d");
  const handoff = { id: "h1", stored: "file" as const, session: "cx" };
  await writeFile(join(t.dir, "agent-sessions.json"), `${JSON.stringify([t.rec("cx", { agent: "codex", sleeping: true, sleepHandoff: handoff, settings: { instructions: "メモ" } as never })])}\n`);
  await withNoCodex(async () => {
    await t.mgr.restore();
    await assert.rejects(t.mgr.start("cx"), /エージェント codex は使えない: \S/);
    await assert.rejects(t.mgr.wake("cx"), /エージェント codex は使えない: \S/);
    const rec = (JSON.parse(await t.raw("agent-sessions.json")) as SavedSession[]).find((x) => x.name === "cx");
    assert.deepEqual(rec?.sleepHandoff, handoff, "引継ぎが残る");
    assert.equal(rec?.sleeping, true);
    assert.deepEqual((rec?.settings as { instructions?: string } | undefined)?.instructions, "メモ", "設定が残る");
    assert.equal(t.calls.filter((c) => c.startsWith("start:")).length, 0);
  });
});

test("AP-JAI-SET3 (e): 復元の後も使えない種類は一覧に残り設定が変えられる。知らない種類（foreign）は従来どおり消すだけ", async () => {
  const t = setup("s3e", {}, CLAUDE_ONLY);
  await writeFile(join(t.dir, "agent-sessions.json"), `${JSON.stringify([t.rec("cx", { agent: "codex" }), t.rec("fx", { agent: "nosuchkind" as never })])}\n`);
  await withNoCodex(async () => {
    await t.mgr.restore();
    const names = t.mgr.list().map((s) => s.name);
    assert.ok(names.includes("cx"), "使えない種類は一覧に残る");
    await t.mgr.updateSettings("cx", { instructions: "メモ" } as never);
    assert.equal(t.calls.filter((c) => c.startsWith("start:")).length, 0, "自動起動しない");
    // foreign は普通の session として持たず、消すだけ（改名・設定は通らない）
    if (names.includes("fx")) {
      await assert.rejects(t.mgr.updateSettings("fx", { instructions: "メモ" } as never));
      await t.mgr.delete("fx");
    }
    assert.ok(!t.mgr.list().some((s) => s.name === "fx"));
  });
});
