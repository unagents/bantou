import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createStateStore, type WorkerState } from "../../../../server/utils/bantou/state";
import { capDir, capStateFile } from "../../../../server/utils/bantou/paths";

// 前の公開版（3e58eeed）の state.ts・paths.ts を git から取り出して使う（commit しない。置き場は test の間だけ）
const PREV = "3e58eeed";
const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(here, "../../../..");

const base = (o: Partial<WorkerState>): WorkerState => ({
  worker_id: "w-1", session_id: "11111111-1111-4111-8111-111111111111", parent_id: "cap-a", ws: "ws://c/ws", model: "m",
  last_started_at: "2026-12-01T00:00:00.000Z", last_finished_at: null, ...o,
});

test("前の版との行き来: Claude の worker は前の版が読み書きしても壊れない。Codex の worker は前の版が読み飛ばす（Claude として再開しない）", async (t) => {
  let oldDir: string;
  try {
    oldDir = await mkdtemp(join(pkgDir, ".prev-compat-"));
  } catch { return t.skip("作業 dir を作れない"); }
  const ws = await mkdtemp(join(tmpdir(), "bantou-prev-ws-"));
  try {
    for (const f of ["state", "paths"]) {
      const src = execFileSync("git", ["show", `${PREV}:packages/server/server/utils/bantou/${f}.ts`], { cwd: pkgDir, encoding: "utf8" });
      await writeFile(join(oldDir, `${f}.ts`), src);
    }
    const prev = (await import(pathToFileURL(join(oldDir, "state.ts")).href)) as { createStateStore(ws: string): { put(s: unknown): Promise<void>; list(c: string): Promise<Array<{ worker_id: string }>>; flush(): Promise<void> } };

    // 新しい版が書く: Claude（plugin_id あり・なし）と Codex
    const nu = createStateStore(ws);
    await nu.put(base({ worker_id: "w-claude", plugin_id: "claude", model_id: "opus" }));
    await nu.put(base({ worker_id: "w-plain" }));
    await nu.put(base({ worker_id: "w-codex", plugin_id: "codex", model_id: "m1", provider_session_id: "th-1", session_id: "22222222-2222-4222-8222-222222222222" }));
    await nu.flush();
    // 新しい版は自分で読み戻せる（Codex の session_id も元のまま）
    const back = await createStateStore(ws).list("cap-a");
    assert.equal(back.find((s) => s.worker_id === "w-codex")?.session_id, "22222222-2222-4222-8222-222222222222");
    assert.equal(back.find((s) => s.worker_id === "w-codex")?.provider_session_id, "th-1");

    // 前の版が読む: Claude の 2 件は読める。Codex は無い（Claude として再開されない）
    const p = prev.createStateStore(ws);
    assert.deepEqual((await p.list("cap-a")).map((s) => s.worker_id).sort(), ["w-claude", "w-plain"]);
    // 前の版が Claude の worker を書き換えても、新しい版が読める
    await p.put({ ...(await p.list("cap-a")).find((s) => s.worker_id === "w-plain")!, last_finished_at: "2026-12-02T00:00:00.000Z" });
    await p.flush();
    const after = (await createStateStore(ws).list("cap-a")).find((s) => s.worker_id === "w-plain");
    assert.equal(after?.last_finished_at, "2026-12-02T00:00:00.000Z");
    assert.equal(after?.session_id, "11111111-1111-4111-8111-111111111111");
    assert.match(await readFile(capStateFile(capDir(ws, "cap-a")), "utf8"), /w-plain/);
  } finally {
    await rm(oldDir, { recursive: true, force: true });
    await rm(ws, { recursive: true, force: true });
  }
});
