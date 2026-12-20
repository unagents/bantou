// AP9-14: 危ない入力を、実際の daemon（偽物は broker の配送と plugin の worker だけ）へ流す。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ctlDaemon, sleep } from "../../../helpers/ctl-daemon";

const sel = (pluginId: string, modelId: string) => ({ version: 1 as const, pluginId, modelId, agentOptions: {} });
const withDir = async (f: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-hostile-"));
  try { await f(dir); } finally { await rm(dir, { recursive: true, force: true }); }
};
const walk = async (dir: string): Promise<string[]> => {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    out.push(e.name);
    if (e.isDirectory()) out.push(...(await walk(join(dir, e.name))));
  }
  return out;
};

const BAD_IDS: Array<[string, string]> = [
  ["path の形", "../x"],
  ["path の形（絶対）", "/etc/passwd"],
  ["長い文字列", "a".repeat(5000)],
  ["制御文字", "jai\u0000\n\u001b[31m"],
  ["全角", "ｊａｉ"],
];

for (const [what, bad] of BAD_IDS) {
  test(`選択の id（${what}）: 待ちに入らず、失敗が 1 回、file の path に使われない（pluginId / modelId の両方）`, { timeout: 60_000 }, async () => {
    await withDir(async (dir) => {
      const d = await ctlDaemon({ dir, allowed: ["claude", "jai"] });
      try {
        d.launch("cap-bad", "x", { agentSelection: sel(bad, "m1") });
        d.launch("cap-bad2", "x", { agentSelection: sel("jai", bad) });
        await d.until(() => d.caps.length >= 2, "断りの failed");
        await sleep(300);
        assert.equal(d.caps.length, 2, "launch 1 通につき失敗が 1 回");
        assert.deepEqual(d.caps.map((c) => c.to).sort(), ["cap-bad", "cap-bad2"]);
        for (const c of d.caps) assert.equal(c.body.status, "failed");
        assert.equal(d.starts.length, 0, "worker は起こさない（待ちにも入らない）");
        const names = await walk(dir);
        for (const n of names) {
          assert.ok(!n.includes("..") && !n.includes("passwd") && !/[\u0000-\u001f＀-￯]/.test(n) && n.length < 255, `file の path に使われていない: ${JSON.stringify(n)}`);
        }
        assert.ok(!names.includes("w-bad") && !names.some((n) => n === "x"), "x という名前の物を作らない");
      } finally { await d.stop(); }
    });
  });
}

test("同じ依頼の 2 度届き: 今の決まり（develop の前の版 c25af0de と同じ。重複を除かない）= launch は 2 通とも別の worker で 1 回ずつ結果、同じ答えの 2 度届きは、同じ worker の物を順に 2 回起こし直す", { timeout: 60_000 }, async () => {
  await withDir(async (dir) => {
    const d = await ctlDaemon({ dir, allowed: ["claude", "jai"], maxParallel: 4 });
    try {
      d.launch("cap-dup", "同じ", { agentSelection: sel("jai", "m1") });
      d.launch("cap-dup", "同じ", { agentSelection: sel("jai", "m1") });
      await d.until(() => d.starts.length === 2, "2 つ起きる");
      d.starts[0]!.finish({ structured: { lastType: "message", status: "ask", content: "どちら" } });
      d.starts[1]!.finish();
      await d.until(() => d.caps.length === 2, "結果 2 つ");
      const ask = d.caps.find((c) => c.body.status === "ask");
      assert.ok(ask, "ask が在る");
      const sid = ask!.body["session-id"] as string;
      d.reply(sid, "A");
      d.reply(sid, "A");
      await d.until(() => d.starts.length === 3, "起こし直し");
      await sleep(300);
      assert.equal(d.starts.length, 3, "同じ worker の 2 つ目は、1 つ目が走っている間は待つ（queue の今の決まり）");
      d.starts[2]!.finish();
      await d.until(() => d.starts.length === 4, "2 つ目の起こし直し（捨てずに起こす）");
      d.starts[3]!.finish();
      await d.until(() => d.caps.length === 4, "結果");
      await sleep(200);
      assert.equal(d.caps.length, 4);
    } finally { await d.stop(); }
  });
});

for (const plugin of ["claude", "codex", "jai"]) {
  test(`起動の最中（子を起こした直後・会話の始まりの前）の stop（${plugin}・合成）: plugin に中止が届き、結果は送らず、後の launch は 1 回だけ結果`, { timeout: 60_000 }, async () => {
    await withDir(async (dir) => {
      const d = await ctlDaemon({ dir, allowed: ["claude", "codex", "jai"] });
      try {
        d.launch("cap-st", "x", { agentSelection: sel(plugin, "m1") });
        await d.until(() => d.starts.length === 1, "起動");
        // plugin はまだ 1 行も出していない（会話の始まりの前）
        d.inbound({ callType: "invoke", order: "stop", "parent-id": "cap-st" });
        await d.until(() => d.starts[0]!.aborted, "中止が届く");
        await sleep(300);
        assert.equal(d.caps.length, 0, "止めた worker の結果は送らない");
        d.starts[0]!.finish(); // 止めた後の遅い終わりも、結果を二重にしない
        await sleep(200);
        assert.equal(d.caps.length, 0);
        d.launch("cap-st", "y", { agentSelection: sel(plugin, "m1") });
        await d.until(() => d.starts.length === 2, "次の launch");
        d.starts[1]!.finish();
        await d.until(() => d.caps.length === 1, "結果 1 回");
        await sleep(200);
        assert.equal(d.caps.length, 1);
      } finally { await d.stop(); }
    });
  });
}

test("並行の上限（maxParallel=2）を越える 9 通を一度に送る（選択の在る物と無い物を混ぜる）: 上限を越えて走らず、全部が 1 回ずつ終わる", { timeout: 60_000 }, async () => {
  await withDir(async (dir) => {
    const d = await ctlDaemon({ dir, allowed: ["claude", "codex", "jai"], maxParallel: 2 });
    try {
      const N = 9;
      for (let i = 0; i < N; i++) {
        const cap = `cap-p${i}`;
        d.launch(cap, `job${i}`, i % 3 === 0 ? undefined : { agentSelection: sel(i % 3 === 1 ? "jai" : "codex", "m1") });
      }
      const finished = new Set<number>();
      let maxRunning = 0;
      const end = Date.now() + 40_000;
      while (finished.size < N) {
        if (Date.now() > end) throw new Error(`終わらない: ${finished.size}/${N}`);
        const running = d.starts.filter((s, i) => !finished.has(i));
        maxRunning = Math.max(maxRunning, running.length);
        assert.ok(running.length <= 2, `同時に ${running.length} 個走っている`);
        const i = d.starts.findIndex((_, k) => !finished.has(k));
        if (i >= 0) { finished.add(i); d.starts[i]!.finish(); }
        await sleep(30);
      }
      await d.until(() => d.caps.length >= N, "結果");
      await sleep(300);
      assert.equal(d.caps.length, N, "全部が 1 回ずつ");
      assert.deepEqual([...new Set(d.caps.map((c) => c.to))].sort(), Array.from({ length: N }, (_, i) => `cap-p${i}`).sort());
      assert.ok(maxRunning >= 1);
    } finally { await d.stop(); }
  });
});
