// AP9-12: 承認・拒否・答えの流れ（Claude・Codex・JAI の合成 plugin）。worker の問い → 親へ 1 回 → approve/reject/answer → 続き → 結果 1 回。問いの途中の Server の再起動も。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ctlDaemon, sleep } from "../../../helpers/ctl-daemon";
import { APPROVE_PROMPT, REJECT_PROMPT } from "../../../../server/utils/bantou/prompts";

const sel = (pluginId: string) => ({ agentSelection: { version: 1 as const, pluginId, modelId: "m1" } });
const withDir = async (f: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-approval-"));
  try { await f(dir); } finally { await rm(dir, { recursive: true, force: true }); }
};
const CASES: Array<{ name: string; id: string; selection: boolean }> = [
  { name: "Claude（選択なし）", id: "claude", selection: false },
  { name: "Claude（選択あり）", id: "claude", selection: true },
  { name: "Codex", id: "codex", selection: true },
  { name: "JAI（合成）", id: "jai", selection: true },
];
const ORDERS: Array<{ order: "approve" | "reject" | "answer"; ask: "ask" | "request_approve"; text: string }> = [
  { order: "approve", ask: "request_approve", text: APPROVE_PROMPT },
  { order: "reject", ask: "request_approve", text: REJECT_PROMPT },
  { order: "answer", ask: "ask", text: "はい、A" },
];

for (const c of CASES) for (const o of ORDERS) {
  test(`${c.name}: 問い（${o.ask}）→ 親へ 1 回 → ${o.order} → 同じ会話で続き → 結果 1 回`, { timeout: 60_000 }, async () => {
    await withDir(async (dir) => {
      const d = await ctlDaemon({ dir, allowed: ["claude", "codex", "jai"] });
      try {
        d.launch("cap-a", "q", c.selection ? sel(c.id) : undefined);
        await d.until(() => d.starts.length === 1, "起動");
        assert.equal(d.starts[0]!.id, c.id);
        d.starts[0]!.finish({ structured: { lastType: "message", status: o.ask, content: "どうする" } });
        await d.until(() => d.caps.length === 1, "問い");
        await sleep(150);
        assert.equal(d.caps.length, 1, "問いは親へ 1 回");
        assert.equal(d.caps[0]!.to, "cap-a");
        assert.equal(d.caps[0]!.body.status, o.ask);
        const sid = d.caps[0]!.body["session-id"] as string;
        d.inbound(o.order === "answer"
          ? { callType: "reply", order: "answer", "session-id": sid, content: "はい、A" }
          : { callType: "reply", order: o.order, "session-id": sid });
        await d.until(() => d.starts.length === 2, "続き");
        assert.equal(d.starts[1]!.id, c.id, "同じ plugin で続く");
        assert.equal(d.starts[1]!.req.resumeRef, `${c.id}-th-1`, "同じ会話");
        assert.equal(d.starts[1]!.req.input.text, o.text);
        d.starts[1]!.finish();
        await d.until(() => d.caps.length === 2, "結果");
        await sleep(200);
        assert.equal(d.caps.length, 2, "問い 1 + 結果 1");
        assert.equal(d.caps[1]!.body.status, "success");
        assert.equal(d.starts.length, 2, "他の plugin は動かない");
      } finally { await d.stop(); }
    });
  });
}

test("問いの途中で Server を再起動しても、返事で同じ会話が続き、問いも結果も二重に出ない", { timeout: 60_000 }, async () => {
  await withDir(async (dir) => {
    const d = await ctlDaemon({ dir, allowed: ["claude", "codex", "jai"] });
    try {
      d.launch("cap-r", "q", sel("jai"));
      await d.until(() => d.starts.length === 1, "起動");
      d.starts[0]!.finish({ structured: { lastType: "message", status: "request_approve", content: "消してよいか" } });
      await d.until(() => d.caps.length === 1, "問い");
      const sid = d.caps[0]!.body["session-id"] as string;
      await d.restart();
      await sleep(300);
      assert.equal(d.caps.length, 1, "再起動で問いを再送しない");
      d.inbound({ callType: "reply", order: "approve", "session-id": sid });
      await d.until(() => d.starts.length === 2, "続き");
      assert.equal(d.starts[1]!.id, "jai");
      assert.equal(d.starts[1]!.req.resumeRef, "jai-th-1");
      d.starts[1]!.finish();
      await d.until(() => d.caps.length === 2, "結果");
      await sleep(200);
      assert.equal(d.caps.length, 2);
    } finally { await d.stop(); }
  });
});
