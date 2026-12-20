// AP9-6 項目 3・4: 並行・待ちの列・同じ cap の複数 launch・plugin の混在、再起動をまたぐ reply と結果の 1 回。実際の daemon + 制御できる plugin。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ctlDaemon, sleep } from "../../../helpers/ctl-daemon";

const P = (id: string) => ({ pluginId: id, modelId: "m1" });
const withDir = async (f: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-ctl-"));
  try { await f(dir); } finally { await rm(dir, { recursive: true, force: true }); }
};

test("並行の上限（2）まで起こし、残りは待ちの列。空くたびに順に起き、結果は混ざらない（claude・codex・jai の混在）", { timeout: 60_000 }, async () => {
  await withDir(async (dir) => {
    const d = await ctlDaemon({ dir, allowed: ["claude", "codex", "jai"], maxParallel: 2 });
    try {
      d.launch("cap-a", "one", P("codex"));
      d.launch("cap-b", "two", P("jai"));
      d.launch("cap-c", "three");
      d.launch("cap-d", "four", P("codex"));
      await d.until(() => d.starts.length === 2, "上限まで");
      await sleep(200);
      assert.equal(d.starts.length, 2, "上限を越えて起こさない");
      assert.deepEqual(d.starts.map((s) => s.req.input.text), ["one", "two"], "起こす順は届いた順");
      d.starts[1]!.finish();
      await d.until(() => d.starts.length === 3, "1 つ空いて 3 つ目");
      assert.equal(d.starts[2]!.id, "claude", "指定なしは Claude");
      assert.deepEqual(d.caps.map((c) => [c.to, c.body.content]), [["cap-b", "jai|two"]]);
      d.starts[0]!.finish();
      await d.until(() => d.starts.length === 4, "4 つ目");
      d.starts[3]!.finish();
      d.starts[2]!.finish();
      await d.until(() => d.caps.length === 4, "結果 4 つ");
      await sleep(200);
      assert.equal(d.caps.length, 4, "結果は 1 つずつ");
      const by = Object.fromEntries(d.caps.map((c) => [c.to, c.body.content]));
      assert.deepEqual(by, { "cap-a": "codex|one", "cap-b": "jai|two", "cap-c": "claude|three", "cap-d": "codex|four" });
    } finally { await d.stop(); }
  });
});

test("同じ cap の 2 つの launch（別の plugin）: worker・会話の id が別で、reply は各々の plugin に届く。結果は混ざらない", { timeout: 60_000 }, async () => {
  await withDir(async (dir) => {
    const d = await ctlDaemon({ dir, allowed: ["claude", "codex"], maxParallel: 2 });
    try {
      d.launch("cap-x", "p1", P("codex"));
      d.launch("cap-x", "p2");
      await d.until(() => d.starts.length === 2, "2 つ起きる");
      const ask = (c: string) => ({ lastType: "message", status: "ask", content: c });
      d.starts.find((s) => s.id === "codex")!.finish({ structured: ask("q-codex") });
      d.starts.find((s) => s.id === "claude")!.finish({ structured: ask("q-claude") });
      await d.until(() => d.caps.length === 2, "ask 2 つ");
      const sess = Object.fromEntries(d.caps.map((c) => [c.body.content as string, c.body["session-id"] as string]));
      assert.notEqual(sess["q-codex"], sess["q-claude"]);
      assert.notEqual(d.caps[0]!.body["worker-id"], d.caps[1]!.body["worker-id"]);
      d.reply(sess["q-claude"]!, "a-claude");
      d.reply(sess["q-codex"]!, "a-codex");
      await d.until(() => d.starts.length === 4, "reply 2 つが起きる");
      const r = d.starts.slice(2);
      assert.deepEqual(r.map((s) => [s.id, s.req.input.text]).sort(), [["claude", "a-claude"], ["codex", "a-codex"]]);
      r.forEach((s) => s.finish());
      await d.until(() => d.caps.length === 4, "結果");
      assert.deepEqual(d.caps.slice(2).map((c) => c.body.content).sort(), ["claude|a-claude", "codex|a-codex"]);
    } finally { await d.stop(); }
  });
});

test("再起動をまたぐ reply: Claude と Codex の worker が、保存した plugin・model・会話の id で続き、結果は 1 回", { timeout: 60_000 }, async () => {
  await withDir(async (dir) => {
    const d = await ctlDaemon({ dir, allowed: ["claude", "codex"], maxParallel: 2 });
    try {
      d.launch("cap-1", "c", P("codex"));
      d.launch("cap-2", "k", P("claude"));
      await d.until(() => d.starts.length === 2, "起動");
      for (const s of d.starts) s.finish({ structured: { lastType: "message", status: "ask", content: `q-${s.id}` } });
      await d.until(() => d.caps.length === 2, "ask");
      const sess = Object.fromEntries(d.caps.map((c) => [c.body.content as string, c.body["session-id"] as string]));
      await d.restart();
      d.reply(sess["q-codex"]!, "ans-codex");
      d.reply(sess["q-claude"]!, "ans-claude");
      await d.until(() => d.starts.length === 4, "再起動の後の reply");
      const byId = Object.fromEntries(d.starts.slice(2).map((s) => [s.id, s]));
      assert.equal(byId.codex!.req.resumeRef, "codex-th-1", "保存した Codex の会話の id");
      assert.equal(byId.codex!.req.modelValue, "codex-m1");
      assert.equal(byId.claude!.req.modelValue, "claude-m1");
      assert.ok(byId.claude!.req.resumeRef !== undefined);
      Object.values(byId).forEach((s) => s.finish());
      await d.until(() => d.caps.length === 4, "結果");
      await sleep(200);
      assert.equal(d.caps.length, 4);
      assert.deepEqual(d.caps.slice(2).map((c) => c.body.content).sort(), ["claude|ans-claude", "codex|ans-codex"]);
    } finally { await d.stop(); }
  });
});

test("結果の報告は、cap へ届かない間も送信箱に残り、送り直しでも届くのは 1 回（再起動をまたいでも）", { timeout: 60_000 }, async () => {
  await withDir(async (dir) => {
    let fail = true;
    const d = await ctlDaemon({ dir, allowed: ["claude", "codex"], maxParallel: 1, sendFails: () => fail, outboxTickMs: 50 });
    try {
      d.launch("cap-o", "x", P("codex"));
      await d.until(() => d.starts.length === 1, "起動");
      d.starts[0]!.finish();
      await sleep(400);
      assert.equal(d.caps.length, 0, "届かない間は 0");
      await d.restart();
      await sleep(200);
      fail = false;
      await d.until(() => d.caps.length >= 1, "送り直し");
      await sleep(500);
      assert.equal(d.caps.length, 1, "1 回");
      assert.equal(d.caps[0]!.body.content, "codex|x");
      assert.equal(d.starts.length, 1, "再起動で worker を起こし直さない");
    } finally { await d.stop(); }
  });
});

test("途中で落ちた run（server の停止で中断）: 再起動の後に勝手に起こし直さない。結果の報告は 1 回以下", { timeout: 60_000 }, async () => {
  await withDir(async (dir) => {
    const d = await ctlDaemon({ dir, allowed: ["claude", "codex"], maxParallel: 1 });
    try {
      d.launch("cap-z", "z", P("codex"));
      await d.until(() => d.starts.length === 1, "起動");
      await d.restart();
      await sleep(500);
      assert.equal(d.starts.length, 1, "起こし直さない");
      assert.ok(d.caps.length <= 1);
      assert.ok(d.caps.every((c) => c.body.status === "failed" || c.body.status === undefined), JSON.stringify(d.caps));
    } finally { await d.stop(); }
  });
});
