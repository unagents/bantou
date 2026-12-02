// 0.1.74 の center は launch に headers の無い schema（{ type: "http", url }）を付ける（protocol 2.2.0 で headers は任意）。
// その schema が、server の受け口（parseServerMessage）・state.json・自己更新の待ち（pending-jobs.json）の検査を通る事。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MESSENGER_PROTOCOL, isSchemaDiscovery, parseServerMessage } from "@agent-hand/bantou-protocol";
import { takePending, writePending } from "../../../../server/utils/bantou/pending";
import { workerDir } from "../../../../server/utils/bantou/paths";
import type { Job } from "../../../../server/utils/bantou/queue";
import { readState, writeState } from "../../../../server/utils/bantou/state";
import type { WorkerRunInput } from "../../../../server/utils/bantou/worker";

const BARE = { type: "http" as const, url: "http://10.0.0.5:7910/mcp/schemas" };

test("schema（headers 無し）: protocol 2.2.0 の guard と parseServerMessage が launch として受ける", () => {
  assert.equal(MESSENGER_PROTOCOL.version, "2.2.0");
  assert.equal(isSchemaDiscovery(BARE), true);
  const launch = { protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap", prompt: "p", ws: "ws://h", schema: BARE };
  const m = parseServerMessage(JSON.stringify(launch));
  assert.equal(m?.order, "launch");
  assert.deepEqual((m as { schema?: unknown }).schema, BARE);
});

test("schema（headers 無し）: state.json に書いて読める", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-bare-schema-"));
  try {
    const st = { worker_id: "w-1", session_id: "s-1", parent_id: "cap", ws: "ws://h", schema: BARE, last_started_at: null, last_finished_at: null };
    await writeState(dir, st);
    assert.deepEqual((await readState(dir))?.schema, BARE);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("schema（headers 無し）: 自己更新の待ち（pending-jobs.json）を書いて読み戻せる", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-bare-schema-"));
  try {
    const input: WorkerRunInput = { workerId: "w-1", dir: workerDir(ws, "w-1"), parentId: "cap", ws: "ws://h", schema: BARE, mode: "new", sessionId: "s-1", prompt: "p" };
    const job = { kind: "launch", parentId: "cap", workerId: "w-1", input, start: async () => {}, stop: () => {} } as unknown as Job;
    assert.equal(await writePending(ws, [job]), 1);
    const got = await takePending(ws);
    assert.equal(got.skipped, 0);
    assert.deepEqual(got.jobs[0]?.input.schema, BARE);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});
