// AP9-8 項目 2: state の file を、前の版（develop 04ea9074）の code が読み書きしても、Claude 以外の worker の記録が残る。前の版の code は git から取り出し、この test の間だけ使う（commit しない）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createStateStore, type WorkerState } from "../../../../server/utils/bantou/state";

const PREV = "04ea9074";
const pkgDir = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

test("state: 前の版が読み・書き直した後も、Claude 以外の worker の記録が新しい版で残り、reply が引ける（1 つだけ）", async (t) => {
  let oldDir: string;
  try { oldDir = await mkdtemp(join(pkgDir, ".prev-compat-state-")); } catch { return t.skip("作業 dir を作れない"); }
  const ws = await mkdtemp(join(tmpdir(), "bantou-prev-state-"));
  try {
    for (const f of ["state", "paths"]) await writeFile(join(oldDir, `${f}.ts`), execFileSync("git", ["show", `${PREV}:packages/server/server/utils/bantou/${f}.ts`], { cwd: pkgDir, encoding: "utf8" }));
    const prev = (await import(pathToFileURL(join(oldDir, "state.ts")).href)) as { createStateStore(ws: string): { put(s: unknown): Promise<void>; list(c: string): Promise<WorkerState[]>; findBySession(s: string): Promise<unknown> } };
    const mk = (id: string, session: string, extra: Partial<WorkerState> = {}): WorkerState => ({ worker_id: id, session_id: session, parent_id: "cap-a", ws: "ws://c/ws", last_started_at: null, last_finished_at: null, ...extra });
    const codex = mk("w-0000000002", "thread-codex", { plugin_id: "codex", model_id: "m1" });
    const st = createStateStore(ws);
    await st.put(mk("w-0000000001", "s-claude"));
    await st.put(codex);
    await st.flush();

    // 前の版が読んで、Claude の記録を書き直す
    const p = prev.createStateStore(ws);
    assert.deepEqual((await p.list("cap-a")).map((s) => s.worker_id), ["w-0000000001"]);
    await p.put({ ...mk("w-0000000001", "s-claude"), last_finished_at: "2026-12-20T00:00:00.000Z" });
    await p.put(mk("w-0000000003", "s-claude3"));
    // 前の版は、Claude 以外の session-id の worker を引かない（Claude として再開しない）
    assert.equal(await p.findBySession("thread-codex"), undefined);

    // 新しい版（再起動後）で読む: 記録は残り、session-id で 1 つだけ引ける
    const st2 = createStateStore(ws);
    const hit = await st2.findBySession("thread-codex");
    assert.equal((hit as { state: WorkerState } | undefined)?.state.worker_id, "w-0000000002");
    assert.deepEqual((hit as { state: WorkerState }).state, codex);
    assert.deepEqual((await st2.list("cap-a")).map((s) => s.worker_id).sort(), ["w-0000000001", "w-0000000002", "w-0000000003"]);
  } finally {
    await rm(oldDir, { recursive: true, force: true });
    await rm(ws, { recursive: true, force: true });
  }
});
