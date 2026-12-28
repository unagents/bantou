/**
 * daemon-smoke の続き（3/3）: 会話の持ち主の確かめ（B21 の起動前の関門）。
 * 会話の道には端末の確認の画面が無い。持ち主違いの jsonl を --resume する時に ask（center:session_owner）が出て、
 * answerAsk で答えると進む／断ると起きない（入力は 0 byte）。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createSmoke } from "./helpers/smoke-center.js";
import { conversationJsonlPath, GATE_OWNER_TOOL } from "../src/conversation/launch-gate.js";

const S = await createSmoke("owner");
const { guard, gql, until, sleep, freePort, projDir, rowOf, healthy, claudeLaunches, startWithMemory, newMemory, claudeHome } = S;

/** 持ち主違いの会話の記録を置く（今の login は start が .claude.json に書く acc-B。置くのは center を止めている間） */
const plant = (cwd: string, sessionId: string): void => {
  const jsonl = conversationJsonlPath(claudeHome, cwd, sessionId);
  mkdirSync(dirname(jsonl), { recursive: true });
  writeFileSync(jsonl, '{"type":"session-owner","accountUuid":"acc-A","organizationUuid":"o","via":"login"}\n');
};
const asksOf = (c: Parameters<typeof gql>[0], n: string) => gql(c, "query($n:String!){pendingAsks(session:$n){askId data}}", { n }).then((d) => d.pendingAsks as { askId: string; data: { toolName?: string } }[]);

for (const decision of ["allow", "deny"] as const) {
  test(`会話の持ち主の確かめ: 持ち主違いの会話を resume する時に ask が出る（${decision}）`, { timeout: 90_000 }, (): Promise<void> => guard(async () => {
    const name = `smoke-owner-${decision}`;
    const port = await freePort();
    const memory = await newMemory();
    let c = await startWithMemory(port);
    try {
      await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: name, p: projDir(name), a: "claude" });
      await until("起きて接続", 30_000, async () => (await rowOf(c, name))?.state === "connected");
      // 会話の id は connected より後に記録へ入る。入る前に止めると、再起動は --resume でなく新しい会話で起きて ask が出ない
      const savedFile = join(S.stateDir, "sessions.json");
      await until("会話の id が記録に入る", 30_000, async () => existsSync(savedFile) && (JSON.parse(readFileSync(savedFile, "utf8")) as { name: string; conversationId?: string }[]).some((r) => r.name === name && r.conversationId === "s1"));
      c.child.kill("SIGTERM");
      await c.exit;
      plant(join(projDir(name), "repo"), "s1"); // 会話の記録は session の起点（#224: <path>/repo）の物
      c = await startWithMemory(port);
      const ask = await until("持ち主の確かめの ask が出る", 30_000, async () => (await asksOf(c, name).catch(() => [])).find((a) => a.data.toolName === GATE_OWNER_TOOL));
      assert.equal(ask.data.toolName, GATE_OWNER_TOOL);
      const row = await rowOf(c, name);
      assert.notEqual(row?.state, "connected", "答える前は起きない");
      const before = claudeLaunches().length;
      const r = await gql(c, "mutation($n:String!,$a:String!,$d:String!){answerAsk(session:$n,askId:$a,reply:{decision:$d}){result}}", { n: name, a: ask.askId, d: decision });
      assert.equal(r.answerAsk.result, "ok");
      if (decision === "allow") {
        await until("続けると起きる（--resume）", 25_000, async () => claudeLaunches().length > before && claudeLaunches().at(-1)!.argv.includes("--resume") && (await rowOf(c, name))?.state === "connected");
      } else {
        await sleep(1500);
        assert.equal(claudeLaunches().length, before, "断ると起きない（process を起こさない）");
        assert.notEqual((await rowOf(c, name))?.state, "connected");
      }
      healthy(c, `owner ${decision}`);
    } finally {
      c.child.kill("SIGTERM");
      await Promise.race([c.exit, sleep(4000)]);
      await memory.close();
    }
  }));
}
