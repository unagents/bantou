/**
 * 再現テスト（会話の道）: center を SIGKILL → 会話の道の claude（偽の stream-json の process）が ppid=1 で残る →
 * 次の center の起動で、E1d の孤児の回収（reapOrphans）と process-guard の lock（reapStale）で残りが止まり、新しい claude が 1 本だけ起動する。
 * 実 claude は使わない。後始末は記録した pid だけを kill する（pkill は使わない）。
 * 端末の道の stub（remote-control の孤児と孫）は、会話の道では起こさないので消した。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { listProcesses } from "../src/agents/claude/reap.js";
import { createSmoke } from "./helpers/smoke-center.js";

const S = await createSmoke("orphan");
const { guard, gql, until, freePort, projDir, rowOf, healthy, claudeLaunches, alive, pids } = S;

test("center を SIGKILL すると会話の道の claude が孤児で残り、次の center の起動で回収されて新しいのが 1 本だけ起動する", { timeout: 60_000 }, (): Promise<void> => guard(async () => {
  const port = await freePort();
  const name = "orph-conv";
  const env = { FAKE_STAY_ON_CLOSE: "1" };
  const a = await S.start(port, env);
  await gql(a, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: name, p: projDir(name), a: "claude" });
  const first = await until("claude A が起動して接続", 30_000, async () => ((await rowOf(a, name))?.state === "connected" ? claudeLaunches().at(-1) : undefined));
  const pidA = first.pid;
  pids.add(pidA);
  a.child.kill("SIGKILL");
  await a.exit;

  // 孤児が残る（claude A 生存・ppid=1）
  const orphan = await until("claude A が ppid=1 で残る", 10_000, async () => (await listProcesses())?.find((p) => p.pid === pidA && p.ppid === 1));
  assert.ok(alive(pidA), "claude A が死んでいる（孤児が再現できない）");
  assert.match(orphan.command, /stream-json/, "会話の道の claude（stream-json）");

  // center B: 孤児を止め、新しい claude を 1 本だけ起こす
  const b = await S.start(port); // B の claude は stdin が閉じたら終わる（正常停止で残らない事を見る）
  await until("旧 claude A が消える", 15_000, () => !alive(pidA));
  const second = await until("claude B が起動して接続", 30_000, async () => {
    const l = claudeLaunches();
    return (await rowOf(b, name))?.state === "connected" && l.at(-1)!.pid !== pidA ? l.at(-1) : undefined;
  });
  pids.add(second.pid);
  assert.ok(alive(second.pid), "新 claude B が生きていない");
  const streams = ((await listProcesses()) ?? []).filter((p) => /stream-json/.test(p.command) && alive(p.pid) && claudeLaunches().some((l) => l.pid === p.pid));
  assert.deepEqual(streams.map((p) => p.pid), [second.pid], "同じ session の claude は B の 1 本だけ");
  assert.match(b.logs.join(""), /process-guard: 残った claude を止める|孤児回収/);
  healthy(b, "center B");
  // 正常停止（SIGTERM）では claude が残らない
  b.child.kill("SIGTERM");
  await b.exit;
  await until("claude B が消える", 10_000, () => !alive(second.pid));
}));
