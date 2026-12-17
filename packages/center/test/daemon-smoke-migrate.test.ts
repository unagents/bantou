/**
 * 0.1.111 C5: 移行で「今の session」が変わらない事を、本物の center の process を起こして確かめる（A.2・A.3・A.11）。
 * agents.json を置かずに起こし、v1 の agents.json・session の記録を test が置く。偽の claude・codex を使う（本物は使わない）。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createSmoke } from "./helpers/smoke-center.js";

const S = await createSmoke("mig", { agentsFile: false, claudeConfigDirEnv: false });
const { guard, gql, until, sleep, freePort, projDir, rowOf, healthy, start, stateDir, claudeRec, claudeLaunches, codexLaunches } = S;

const OWN = "a-1a2b3c";
const ownRow = { id: OWN, name: "仕事用", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z" }; // v1: home の項目無し = own
const rec = (name: string, extra: Record<string, unknown> = {}) => ({ name, conversation: true, path: projDir(name), permissionMode: "default", createdAt: "2026-02-01T00:00:00.000Z", ...extra });
const put = (f: string, v: unknown): void => writeFileSync(join(stateDir, f), JSON.stringify(v, null, 2) + "\n");
const read = (f: string): any => JSON.parse(readFileSync(join(stateDir, f), "utf8"));
const agentsRows = (): { id: string; name: string; kind: string; home?: string }[] => read("agents.json").agents;

/** 前の test の状態を片付けて、記録を置く（置くのは作業 dir の中だけ）。 */
function reset(): void {
  for (const f of ["agents.json", "agents.json.v1.bak", "sessions.json", "agent-sessions.json"]) rmSync(join(stateDir, f), { force: true });
  rmSync(join(stateDir, "agent-homes"), { recursive: true, force: true });
  // 信頼の確認の画面で止まらないよう、center の側の信頼の記録に作業 dir（祖先）を入れる（行ごとの鍵: 種類・own の行の id）
  put("conversation-trust.json", { version: 1, agents: { claude: [S.work], codex: [S.work], [OWN]: [S.work] } });
  writeFileSync(claudeRec, "");
  rmSync(S.codexRec, { force: true });
}
const launchOf = (name: string) => claudeLaunches().filter((l) => l.cwd.endsWith(`/${name}`));
const resumeId = (argv: string[]): string | undefined => (argv.includes("--resume") ? argv[argv.indexOf("--resume") + 1] : undefined);
async function stop(c: Awaited<ReturnType<typeof start>>): Promise<void> {
  c.child.kill("SIGTERM");
  await Promise.race([c.exit, sleep(6000)]);
  if (c.child.exitCode === null) c.child.kill("SIGKILL");
}
const connected = (c: Awaited<ReturnType<typeof start>>, name: string) => until(`${name} が接続`, 40_000, async () => (await rowOf(c, name))?.state === "connected");
/** 起動の引数（--resume の値以外の形）を比べる為の、session ごとの起動の控え。 */
const shape = (names: string[]) => names.map((n) => launchOf(n).map((l) => ({ argv: l.argv, configDir: l.configDir ?? null })));

test("(a)(b) v1 の agents.json（own の claude）と agentId の無い記録で起動 → 移行が掛かり 3 つ起きる。止めてもう 1 回起こしても同じ", { timeout: 150_000 }, (): Promise<void> => guard(async () => {
  reset();
  put("agents.json", { version: 1, agents: [ownRow] });
  const recs = [rec("m-old1"), rec("m-old2", { conversationId: "conv-prev-1" }), rec("m-own", { agentId: OWN })];
  put("sessions.json", recs);
  const port = await freePort();
  let c = await start(port);
  try {
    for (const r of recs) await connected(c, r.name);
    // 移行: version 2、claude の行（端末と同じログイン）が足され、own の行はそのまま、v1 のバックアップが出来る
    const rows = agentsRows();
    assert.equal(read("agents.json").version, 2);
    assert.deepEqual(rows.map((r) => r.id), ["claude", "codex", OWN], "codex の実行 file が在る（PATH）ので codex の行も足される");
    assert.equal(rows[0]!.home, "terminal");
    assert.ok(existsSync(join(stateDir, "agents.json.v1.bak")));
    assert.equal(read("agents.json.v1.bak").version, 1);
    // 前の 2 つは CLAUDE_CONFIG_DIR を渡されず、会話の id つきは前の会話の続き。3 つ目は own の置き場
    const [l1, l2, l3] = ["m-old1", "m-old2", "m-own"].map((n) => launchOf(n).at(-1)!);
    assert.equal(l1!.configDir ?? null, null, "m-old1 は置き場を渡されない");
    assert.equal(l2!.configDir ?? null, null, "m-old2 は置き場を渡されない");
    assert.equal(resumeId(l2!.argv), "conv-prev-1", "会話の id つきは前の会話の続き");
    assert.ok(l3!.configDir?.endsWith(`/agent-homes/${OWN}`), `m-own は own の置き場: ${l3!.configDir}`);
    // sessions.json の中身（記録の項目）は移行で変わらない（agentId を勝手に足さない）
    const after = read("sessions.json") as Record<string, unknown>[];
    for (const r of recs) {
      const a = after.find((x) => x.name === r.name)!;
      assert.equal(a.agentId, (r as { agentId?: string }).agentId, `${r.name}: agentId は足されない`);
      assert.equal(a.agent, undefined);
      assert.equal(a.path, r.path);
      if ((r as { conversationId?: string }).conversationId) assert.equal(a.conversationId, (r as { conversationId?: string }).conversationId);
    }
    healthy(c, "(a)");
    const first = shape(["m-old1", "m-old2", "m-own"]);
    const rowsBefore = JSON.stringify(rows);
    // (b) 止めてもう 1 回
    await stop(c);
    writeFileSync(claudeRec, "");
    c = await start(await freePort());
    for (const r of recs) await connected(c, r.name);
    assert.equal(JSON.stringify(agentsRows()), rowsBefore, "行が増えない・変わらない");
    const second = shape(["m-old1", "m-old2", "m-own"]);
    assert.equal(second.every((x) => x.length >= 1), true);
    // 置き場は 1 回目と同じ。引数の形（フラグの並び。--resume の値・長い本文の中身は除く）も同じ。1 回目に会話の id が無かった session は、記録した id（s1）で続きを起こす
    const flags = (x: ReturnType<typeof shape>) => x.map((l) => l.at(-1)!.argv.filter((a) => a.startsWith("-")));
    assert.deepEqual(second.map((l) => l.at(-1)!.configDir), first.map((l) => l.at(-1)!.configDir), "2 回目の置き場が同じ");
    const f1 = flags(first).map((f) => f.filter((a) => a !== "--resume"));
    const f2 = flags(second).map((f) => f.filter((a) => a !== "--resume"));
    assert.deepEqual(f2, f1, "2 回目の起動の引数のフラグが同じ（--resume の有無を除く）");
    assert.equal(resumeId(launchOf("m-old2").at(-1)!.argv), "conv-prev-1", "会話の id つきは 2 回目も同じ会話");
    assert.ok(resumeId(launchOf("m-old1").at(-1)!.argv), "1 回目に起きた会話を続ける");
    assert.equal(read("agents.json.v1.bak").version, 1, "バックアップは上書きされない");
    healthy(c, "(b)");
  } finally { await stop(c); }
}));

test("(c) agents.json が無く session の記録だけ → claude の行が足され、session が起きる", { timeout: 90_000 }, (): Promise<void> => guard(async () => {
  reset();
  put("sessions.json", [rec("m-solo")]);
  const c = await start(await freePort());
  try {
    await connected(c, "m-solo");
    assert.deepEqual(agentsRows().map((r) => r.id), ["claude", "codex"], "codex の実行 file が PATH に在るので codex の行も足される");
    assert.equal(read("agents.json").version, 2);
    assert.ok(!existsSync(join(stateDir, "agents.json.v1.bak")), "元の agents.json が無いのでバックアップも無い");
    assert.equal(launchOf("m-solo").at(-1)!.configDir ?? null, null);
    healthy(c, "(c)");
  } finally { await stop(c); }
}));

test("(d) 記録が在るのにその行が無い → center は起動し、その session だけ理由つきで止まり、ほかは起きる。記録は消えない", { timeout: 90_000 }, (): Promise<void> => guard(async () => {
  reset();
  put("sessions.json", [rec("m-ok"), rec("m-lost", { agentId: "a-ffffff" })]);
  const c = await start(await freePort());
  try {
    await connected(c, "m-ok");
    const lost = await until("m-lost が止まる", 30_000, async () => {
      const r = (await gql(c, "{sessions{sessions{name state lastError}}}")).sessions.sessions.find((x: { name: string }) => x.name === "m-lost");
      return r && r.state !== "connected" && r.lastError ? r : undefined;
    });
    assert.notEqual(lost.state, "connected");
    assert.match(lost.lastError, /エージェント/);
    assert.equal(launchOf("m-lost").length, 0, "起こされない");
    assert.ok((read("sessions.json") as { name: string; agentId?: string }[]).some((r) => r.name === "m-lost" && r.agentId === "a-ffffff"), "記録は消えない");
    healthy(c, "(d)");
  } finally { await stop(c); }
}));

test("(e) codex の session の記録（agent: codex・agentId 無し）→ codex の行が足され、起きる", { timeout: 90_000 }, (): Promise<void> => guard(async () => {
  reset();
  put("agent-sessions.json", [rec("m-cx", { agent: "codex" })]);
  const c = await start(await freePort());
  try {
    await connected(c, "m-cx");
    assert.ok(agentsRows().some((r) => r.id === "codex" && r.kind === "codex" && r.home === "terminal"));
    await until("codex が起こされた", 20_000, () => codexLaunches().length > 0);
    assert.equal(read("agent-sessions.json")[0].agentId, undefined);
    healthy(c, "(e)");
  } finally { await stop(c); }
}));

const OPEN = "mutation($s:String!){openTempChat(session:$s){key}}";
const openTemp = async (c: Awaited<ReturnType<typeof start>>, name: string): Promise<{ ok: true } | { ok: false; error: string }> => {
  try { await gql(c, OPEN, { s: name }); return { ok: true }; } catch (e) { return { ok: false, error: String((e as Error).message) }; }
};

test("(3) 一時チャットの経路（temp の daemon の側）: 0 件・決まらない時は理由つきで断り、own の行の session の一時チャットはその行の置き場を使う", { timeout: 120_000 }, (): Promise<void> => guard(async () => {
  reset();
  put("agents.json", { version: 1, agents: [ownRow] });
  put("sessions.json", [rec("t-own", { agentId: OWN }), rec("t-old")]);
  const c = await start(await freePort());
  try {
    await connected(c, "t-own");
    await connected(c, "t-old");
    // own の行の session: 一時チャットが own の置き場で起きる（端末の置き場ではない）
    const before = launchOf("t-own").length;
    const o = await openTemp(c, "t-own");
    assert.ok(o.ok, o.ok ? "" : o.error);
    await until("一時チャットの claude が起きる", 30_000, () => launchOf("t-own").length > before);
    const temp = launchOf("t-own").at(-1)!;
    assert.ok(temp.configDir?.endsWith(`/agent-homes/${OWN}`), `一時チャットは own の置き場: ${temp.configDir}`);
    // 引き継いだ claude の行の session: 置き場を渡さない
    const b2 = launchOf("t-old").length;
    assert.ok((await openTemp(c, "t-old")).ok);
    await until("t-old の一時チャットが起きる", 30_000, () => launchOf("t-old").length > b2);
    assert.equal(launchOf("t-old").at(-1)!.configDir ?? null, null);
    for (const n of ["t-own", "t-old"]) await gql(c, "mutation($s:String!){closeTempChat(session:$s)}", { s: n }).catch(() => undefined);
    // 0 件（行を全部外した）: 理由つきで断り、起こさない
    put("agents.json", { version: 2, agents: [] });
    const n0 = claudeLaunches().length;
    const none = await openTemp(c, "t-old");
    assert.ok(!none.ok && /エージェントが無い/.test(none.error), JSON.stringify(none));
    // 決まらない（claude の行が 2 つ、id claude の行が無い）: 理由つきで断る
    const r = (id: string) => ({ id, name: id, kind: "claude", createdAt: "2026-01-01T00:00:00.000Z", home: "terminal" });
    put("agents.json", { version: 2, agents: [r("a-111111"), r("a-222222")] });
    const und = await openTemp(c, "t-old");
    assert.ok(!und.ok && /エージェントが無い|選び直す/.test(und.error), JSON.stringify(und));
    assert.equal(claudeLaunches().length, n0, "断った時は起こさない");
    healthy(c, "(3)");
  } finally { await stop(c); }
}));
