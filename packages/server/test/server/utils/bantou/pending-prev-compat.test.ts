// AP9-6 項目 5: 待ちの列の file（pending-jobs.json）の、前の公開版（3e58eeed）との行き来。前の版の code は git から取り出し、この test の間だけ使う（commit しない）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PENDING_FILE, PENDING_PLUGIN_FILE, takePending, writePending } from "../../../../server/utils/bantou/pending";
import { workerDir } from "../../../../server/utils/bantou/paths";
import type { Job } from "../../../../server/utils/bantou/queue";

const PREV = "3e58eeed";
const pkgDir = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

test("待ちの列の file: 前の版が読み書きしても Claude の分は壊れない。plugin を指した待ちは、前の版が Claude として起こさず読み飛ばす", async (t) => {
  let oldDir: string;
  try { oldDir = await mkdtemp(join(pkgDir, ".prev-compat-pending-")); } catch { return t.skip("作業 dir を作れない"); }
  const ws = await mkdtemp(join(tmpdir(), "bantou-prev-pending-"));
  try {
    for (const f of ["pending", "paths"]) await writeFile(join(oldDir, `${f}.ts`), execFileSync("git", ["show", `${PREV}:packages/server/server/utils/bantou/${f}.ts`], { cwd: pkgDir, encoding: "utf8" }));
    const prev = (await import(pathToFileURL(join(oldDir, "pending.ts")).href)) as {
      takePending(ws: string): Promise<{ jobs: Array<{ kind: string; input: { workerId: string; pluginId?: string; prompt: string } }>; skipped: number }>;
      writePending(ws: string, jobs: unknown[]): Promise<number>;
    };
    const mk = (i: number, kind: "launch" | "reply", extra: Record<string, unknown> = {}): Job => {
      const workerId = `w-${i.toString(16).padStart(10, "0")}`;
      const input = { workerId, dir: workerDir(ws, "cap-a", workerId), parentId: "cap-a", ws: "ws://c/ws", mode: kind === "launch" ? "new" : "resume", sessionId: `1111111${i}-1111-4111-8111-111111111111`, prompt: `p${i}`, ...extra };
      return { kind, parentId: "cap-a", workerId, input, queuedAt: "2026-12-20T00:00:00.000Z", start: async () => {}, abort: () => {} } as unknown as Job;
    };
    // Claude（指定なし）・Codex・Claude（新しい形）・Claude（指定なし）の順
    const jobs = [mk(1, "launch"), mk(2, "launch", { pluginId: "codex", modelId: "m1", model: "m1-value" }), mk(3, "reply", { pluginId: "claude", modelId: "opus" }), mk(4, "launch")];
    assert.equal(await writePending(ws, jobs), 4);

    // 新しい版は、元の順で全部読み戻せる
    const back = await takePending(ws);
    assert.deepEqual(back.jobs.map((j) => j.input.prompt), ["p1", "p2", "p3", "p4"]);
    assert.equal(back.jobs[1]!.input.pluginId, "codex");
    assert.equal(back.skipped, 0);

    // 前の版が読む: plugin を指した物は見えない（Claude として起こされない）。指定なしの Claude は読める
    const seen = await prev.takePending(ws);
    assert.deepEqual(seen.jobs.map((j) => j.input.prompt), ["p1", "p4"]);
    assert.ok(seen.jobs.every((j) => j.input.pluginId === undefined));

    // 前の版が書き直す: Claude の分は壊れず、新しい版が読める
    await prev.writePending(ws, seen.jobs.map((j) => ({ ...j, parentId: "cap-a", workerId: j.input.workerId, start: async () => {}, abort: () => {} })));
    const after = await takePending(ws);
    // plugin を指した待ちは別の file（前の版が読まず・書き直さない）にあるので残り、元の順で続きになる
    assert.deepEqual(after.jobs.map((j) => j.input.prompt), ["p1", "p2", "p3", "p4"]);
    assert.equal(after.jobs[1]!.input.pluginId, "codex");
    assert.equal(after.skipped, 0);

    // 旧い形（pluginJobs の key が無い file）も読める
    await mkdir(ws, { recursive: true });
    await rm(join(ws, PENDING_PLUGIN_FILE), { force: true });
    await writeFile(join(ws, PENDING_FILE), JSON.stringify({ jobs: [{ kind: "launch", input: jobs[0]!.input, queuedAt: "2026-12-20T00:00:00.000Z" }] }));
    assert.deepEqual((await takePending(ws)).jobs.map((j) => j.input.prompt), ["p1"]);
    assert.match(await readFile(join(ws, PENDING_FILE), "utf8"), /p1/);
  } finally {
    await rm(oldDir, { recursive: true, force: true });
    await rm(ws, { recursive: true, force: true });
  }
});
