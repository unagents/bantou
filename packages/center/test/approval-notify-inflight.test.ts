/**
 * approval-notify: 会話の発言の送信中（in-flight）に同じ session の知らせ直しが 2 回入っても、送信は 1 回（二重に送らない）。
 * 送信が終われば、次の知らせ直しは送れる（印が残らない）。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApprovalNotifier } from "../src/approval-notify.js";
import { createApprovals } from "../src/approvals.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-an-inflight-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const REQ = { question: "merge してよいか", options: ["merge する", "しない"], operation: "merge", target: { repo: "unagents/bantou", branch: "feat/x", commit: "abc123" } };
const READY = [{ type: "ready", origin: "startup" }] as never;

test("送っている間に同じ session の知らせ直しが 2 回入っても、送信は 1 回。終われば次は送れる", async () => {
  const approvals = await createApprovals(join(ROOT, "a.jsonl"), () => {});
  const r = await approvals.request("conv", REQ as never);
  await approvals.resolve(r.id, "merge する", { kind: "desktop", id: "t" } as never);
  const sends: string[] = [];
  const release: ((ok: boolean) => void)[] = [];
  const notifier = createApprovalNotifier({
    approvals,
    notify: async () => ({ ok: true }),
    exists: () => true,
    core: { input: () => true },
    conversationOf: () => ({ state: "ready", send: (t: string) => { sends.push(t); return new Promise<boolean>((res) => release.push(res)); } }),
    log: () => {},
    submitDelayMs: 1,
  } as never);
  notifier.onEvents("conv", READY, false);
  notifier.onEvents("conv", READY, false); // 送信中の 2 回目
  assert.equal(sends.length, 1);
  release[0]!(false);
  await new Promise((r) => setTimeout(r, 20));
  notifier.onEvents("conv", READY, false); // 終わった後は送れる（false だったので知らせ直しに残っている）
  assert.equal(sends.length, 2);
  release[1]!(true);
  await new Promise((r) => setTimeout(r, 20));
  notifier.close();
});
