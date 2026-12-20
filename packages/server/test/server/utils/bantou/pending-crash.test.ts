// AP9-9 項目 3: 待ちの 2 つの file（pending-jobs.json と pending-plugin-jobs.json）と、state の 2 つの file（state.json と plugin-state.json）の、
// 「片方だけ書けて落ちた」時。落ちる所は、後に書く file の書き込みが失敗する形で作る（その file の path に dir を置く。plugin の file は先、Claude の file は後）。
// 落ちた後の file をそのまま起動し直した（takePending）時に、どの job も 0 回にも 2 回にもならないかを見る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PENDING_FILE, PENDING_PLUGIN_FILE, clearPending, takePending, writePending } from "../../../../server/utils/bantou/pending";
import { workerDir } from "../../../../server/utils/bantou/paths";
import { createStateStore, dropStateStore, type WorkerState } from "../../../../server/utils/bantou/state";
import { capPluginStateFile, capStateFile, capDir } from "../../../../server/utils/bantou/paths";
import type { Job } from "../../../../server/utils/bantou/queue";
const sel = (pluginId: string, modelId: string) => ({ version: 1 as const, pluginId, modelId, agentOptions: {} });

const mk = (ws: string, name: string, plugin: boolean): Job => {
  const workerId = `w-${name.padStart(10, "0")}`;
  const input = { workerId, dir: workerDir(ws, "cap-a", workerId), parentId: "cap-a", ws: "ws://c/ws", mode: "new", sessionId: "11111111-1111-4111-8111-111111111111", prompt: name, ...(plugin ? { agentSelection: sel("codex", "m1") } : {}) };
  return { kind: "launch", parentId: "cap-a", workerId, input, start: async () => {}, abort: () => {} } as unknown as Job;
};
const names = (r: { jobs: Array<{ input: { prompt: string } }> }): string[] => r.jobs.map((j) => j.input.prompt);

/** old を書いた後、new を書く途中で落ちる（plugin の file は新しく、Claude の file は old のまま）。起動し直しで読めた物を返す。 */
async function crashAfterPluginFile(old: Job[], next: Job[], ws: string): Promise<string[]> {
  await writePending(ws, old);
  const main = join(ws, PENDING_FILE);
  const saved = join(ws, "saved-main");
  await rename(main, saved);
  await mkdir(main); // Claude の file の書き込み（rename）が失敗する
  await assert.rejects(() => writePending(ws, next));
  await rm(main, { recursive: true });
  await rename(saved, main);
  return names(await takePending(ws));
}

const withWs = async (f: (ws: string) => Promise<void>): Promise<void> => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-pcrash-"));
  try { await f(ws); } finally { await rm(ws, { recursive: true, force: true }); }
};

// 表: [題, 落ちる前の待ち, 今の待ち, 落ちた後に読める物（順込み）]。
// 「今の待ち」に在る物は、必ず 1 回だけ読める（0 回にも 2 回にもならない）。「落ちる前」にだけ在った物（その間に起こされた物）が 1 回残るのは、
// 2 つの file を 1 つの操作で書き換える手段が無いための条件: 重なるのは「起こした直後の 1 つ前の待ち」だけで、同じ物が 2 回並ぶ事は無い。
const CASES: Array<[string, Array<[string, boolean]>, Array<[string, boolean]>, string[]]> = [
  ["plugin の job を足す", [["x", false]], [["x", false], ["p", true]], ["x", "p"]],
  ["plugin の job を取り出す（起こす）", [["p", true], ["x", false]], [["x", false]], ["x"]],
  ["Claude の job を取り出す（起こす）: 起こした x が 1 つ前の file に残る", [["p", true], ["x", false]], [["p", true]], ["p", "x"]],
  ["plugin の job を足し、間に Claude の job も足す: 順は届いた順を守る", [["x", false], ["p", true]], [["x", false], ["y", false], ["p", true]], ["x", "p"]],
  ["Claude の job だけが残り、plugin の job を取り出す", [["x", false], ["p", true], ["z", false]], [["x", false], ["z", false]], ["x", "z"]],
];
for (const [title, old, next, expected] of CASES) {
  test(`待ちの file が片方だけ書けて落ちた: ${title}`, async () => {
    await withWs(async (ws) => {
      const mkAll = (l: Array<[string, boolean]>) => l.map(([n, p]) => mk(ws, n, p));
      const got = await crashAfterPluginFile(mkAll(old), mkAll(next), ws);
      assert.deepEqual(got, expected);
      assert.equal(new Set(got).size, got.length, "同じ job が 2 回並ばない");
      for (const [n] of next.filter(([n]) => old.some(([o]) => o === n))) assert.equal(got.filter((g) => g === n).length, 1, `${n} は 1 回`);
    });
  });
}

test("待ちの file: 全部消す途中（plugin の file だけ消えた）で落ちても、残る Claude の job は 1 回だけ読める", async () => {
  await withWs(async (ws) => {
    await writePending(ws, [mk(ws, "p", true), mk(ws, "x", false)]);
    await rm(join(ws, PENDING_PLUGIN_FILE)); // clearPending の 1 つ目だけ済んだ形
    assert.deepEqual(names(await takePending(ws)), ["x"]);
    await clearPending(ws);
    assert.deepEqual(names(await takePending(ws)), []);
  });
});

test("待ちの file: 全部消す途中（Claude の file だけ消えた）で落ちても、plugin の job は 1 回だけ読める", async () => {
  await withWs(async (ws) => {
    await writePending(ws, [mk(ws, "p", true), mk(ws, "x", false)]);
    await rm(join(ws, PENDING_FILE));
    assert.deepEqual(names(await takePending(ws)), ["p"]);
  });
});

test("待ちの file: 書く途中の一時 file が残っても（rename 前に落ちた）、読む物に混ざらない", async () => {
  await withWs(async (ws) => {
    await writePending(ws, [mk(ws, "p", true), mk(ws, "x", false)]);
    await writeFile(join(ws, `${PENDING_PLUGIN_FILE}.1.deadbeef.tmp`), "{broken");
    await writeFile(join(ws, `${PENDING_FILE}.1.deadbeef.tmp`), JSON.stringify({ jobs: [] }));
    assert.deepEqual(names(await takePending(ws)), ["p", "x"]);
  });
});

test("state: plugin の記録の書き込みが落ちても Claude の file は変わらず、起動し直した後に worker は 1 回ずつ", async () => {
  await withWs(async (ws) => {
    const rec = (id: string, plugin: boolean): WorkerState => ({ worker_id: id, session_id: "11111111-1111-4111-8111-111111111111", parent_id: "cap-a", ws: "ws://c/ws", model: "m", last_started_at: "2026-11-23T00:00:00.000Z", last_finished_at: null, ...(plugin ? { agent_selection: { version: 1, pluginId: "codex", modelId: "m1", agentOptions: {} } } : {}) } as WorkerState);
    const s1 = createStateStore(ws);
    await s1.put(rec("w-0000000001", false));
    await s1.put(rec("w-0000000002", true));
    const claude = await readFile(capStateFile(capDir(ws, "cap-a")), "utf8");
    // plugin の file の書き込みを落とす
    const pf = capPluginStateFile(capDir(ws, "cap-a"));
    const keep = await readFile(pf, "utf8");
    await rm(pf);
    await mkdir(pf);
    await assert.rejects(() => s1.put(rec("w-0000000003", true)));
    assert.equal(await readFile(capStateFile(capDir(ws, "cap-a")), "utf8"), claude, "Claude の file は書き直さない");
    await rm(pf, { recursive: true });
    await writeFile(pf, keep);
    const s2 = createStateStore(ws);
    const ids = (await s2.list("cap-a")).map((r) => r.worker_id).sort();
    assert.deepEqual(ids, ["w-0000000001", "w-0000000002"]);
    dropStateStore(ws);
  });
});
