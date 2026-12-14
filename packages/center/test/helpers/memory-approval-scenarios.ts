// 外部記憶への書き込み（event id・本文・順番）と承認の知らせの文面・出し方を、0.1.81 と今で同じ台本に流して取る列。
// 使い方: bun test/helpers/memory-approval-scenarios.ts <src の root> <old|new> <出力 file>（old = 0.1.81 を展開した tree）
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const sleepMs = 60;

export const hookPayloads: Record<string, unknown> = {
  prompt: { hook_event_name: "UserPromptSubmit", prompt: "hello", prompt_id: "p1", bantou_ts: 5000 },
  "prompt: ts 無し": { hook_event_name: "UserPromptSubmit", prompt: "hello", prompt_id: "p1" },
  "prompt: prompt_id 無し": { hook_event_name: "UserPromptSubmit", prompt: "hello", bantou_ts: 5000 },
  "prompt: prompt_id 空": { hook_event_name: "UserPromptSubmit", prompt: "hello", prompt_id: "", bantou_ts: 5000 },
  "prompt: 空の本文": { hook_event_name: "UserPromptSubmit", prompt: "", prompt_id: "p1", bantou_ts: 5000 },
  "prompt: 空白だけの本文": { hook_event_name: "UserPromptSubmit", prompt: "  ", prompt_id: "p1", bantou_ts: 5000 },
  "prompt: 本文無し": { hook_event_name: "UserPromptSubmit", prompt_id: "p1", bantou_ts: 5000 },
  "prompt: 本文が文字列でない": { hook_event_name: "UserPromptSubmit", prompt: 5, bantou_ts: 5000 },
  "prompt: ts が文字列": { hook_event_name: "UserPromptSubmit", prompt: "hello", bantou_ts: "x" },
  "prompt: subagent の中": { hook_event_name: "UserPromptSubmit", prompt: "hello", prompt_id: "p1", agent_id: "a1", bantou_ts: 5000 },
  stop: { hook_event_name: "Stop", last_assistant_message: "done", prompt_id: "p1", bantou_ts: 6000 },
  "stop: prompt_id 無し": { hook_event_name: "Stop", last_assistant_message: "done", bantou_ts: 6000 },
  "stop: prompt_id 空": { hook_event_name: "Stop", last_assistant_message: "done", prompt_id: "", bantou_ts: 6000 },
  "stop: ts 無し": { hook_event_name: "Stop", last_assistant_message: "done" },
  "stop: 空の本文": { hook_event_name: "Stop", last_assistant_message: "", bantou_ts: 6000 },
  "stop: 空白だけの本文": { hook_event_name: "Stop", last_assistant_message: "  \n", bantou_ts: 6000 },
  "stop: 本文無し": { hook_event_name: "Stop", bantou_ts: 6000 },
  "stop: 前後に空白": { hook_event_name: "Stop", last_assistant_message: " done\n", bantou_ts: 6000 },
  "stop: subagent の中": { hook_event_name: "Stop", last_assistant_message: "done", agent_id: "a1", bantou_ts: 6000 },
  stopFailure: { hook_event_name: "StopFailure", error: "rate_limit", last_assistant_message: "x", bantou_ts: 6000 },
  "他の hook": { hook_event_name: "PreToolUse", tool_name: "Bash", prompt: "x", bantou_ts: 6000 },
  "配列": [],
  文字列: "x",
};

type Mod = Record<string, any>;
const load = (root: string) => (f: string): Promise<Mod> => import(pathToFileURL(join(root, f)).href);

export async function recordMemory(root: string, kind: "old" | "new"): Promise<Record<string, unknown>> {
  const imp = load(root);
  const { createCenterMemoryEvents } = await imp("memory-events.ts");
  const { createMemoryQueue } = await imp("memory.ts");
  const eh = kind === "new" ? await imp("agents/claude/hook-events.ts") : null;
  const feed = (ev: any, session: string, p: unknown): void => {
    if (kind === "old") ev.onHook(session, p);
    else ev.onEvents(session, eh!.eventsFromHook(p, () => 7000));
  };
  const run = async (payloads: unknown[]): Promise<unknown[]> => {
    const sent: unknown[] = [];
    const sink = { send: async (t: any, e: any) => void sent.push({ target: t, event: e }) };
    const ev = createCenterMemoryEvents({
      memoryOf: () => ({ type: "http", url: "http://127.0.0.1:1/mcp", headers: { Authorization: "Bearer T" } }),
      log: () => {},
      queue: createMemoryQueue({ sink, log: () => {}, baseMs: 5, maxMs: 10 }),
      now: () => 7000,
    });
    for (const p of payloads) feed(ev, "s1", p);
    await wait(sleepMs);
    ev.close();
    return sent;
  };
  const out: Record<string, unknown> = {};
  for (const [name, p] of Object.entries(hookPayloads)) out[`memory: ${name}`] = await run([p]);
  out["memory: 順番（発言・応答・発言・応答）"] = await run([hookPayloads.prompt, hookPayloads.stop, { ...(hookPayloads.prompt as object), prompt: "again", bantou_ts: 8000 }, { ...(hookPayloads.stop as object), last_assistant_message: "more", bantou_ts: 9000 }]);
  out["memory: 同じ hook の再送"] = await run([hookPayloads.prompt, hookPayloads.prompt]);
  return out;
}

export async function recordApproval(root: string, kind: "old" | "new"): Promise<Record<string, unknown>> {
  const imp = load(root);
  const { createApprovalNotifier, noticeText } = await imp("approval-notify.ts");
  const eh = kind === "new" ? await imp("agents/claude/hook-events.ts") : null;
  const rec = (id: string, status: string, extra: object = {}): any => ({ id, session: "s1", status, ...extra });
  const out: Record<string, unknown> = { noticeText: noticeText({ id: "ap1" }) };
  const run = async (hooks: unknown[], owned: boolean, records: any[]): Promise<unknown> => {
    const log: string[] = [];
    const writes: string[] = [];
    const notified: string[] = [];
    const marks: string[] = [];
    let listener: ((c: any) => void) | undefined;
    const approvals = {
      subscribe: (f: any) => ((listener = f), () => {}),
      list: () => records,
      markNotified: async (id: string, st: string) => void marks.push(`${id}:${st}`),
    };
    const n = createApprovalNotifier({
      approvals: approvals as any,
      notify: async (s: string, t: string) => (notified.push(`${s}|${t}`), { ok: true }),
      exists: () => true,
      core: { input: (_n: string, d: Buffer) => (writes.push(d.toString("latin1")), true) },
      log: (l: string) => void log.push(l),
      submitDelayMs: 1,
    });
    for (const h of hooks) {
      if (kind === "old") n.onHook("s1", h, owned);
      else n.onEvents("s1", eh!.eventsFromHook(h, () => 7000), owned);
    }
    await wait(sleepMs);
    for (const r of records) listener?.({ reason: r.status, approval: r });
    await wait(sleepMs);
    n.close();
    return { writes, notified, marks, log };
  };
  const start = (source: string, extra: object = {}): unknown => ({ hook_event_name: "SessionStart", source, ...extra });
  const recs = [rec("a1", "approved"), rec("a2", "rejected"), rec("a3", "revoked", { notifiedStatus: "revoked" }), rec("a4", "asked")];
  // SessionStart の承認の知らせ直し（端末の道の core.input への最初の入力）は、会話の道（conversation-approval-renotice-b18.test.ts）の性質なので 0.1.81 との比較から外した
  for (const src of ["clear", "compact"]) out[`approval: SessionStart ${src}`] = await run([start(src)], false, recs);
  out["approval: SessionStart startup（他の最初の入力が引き受ける）"] = await run([start("startup")], true, recs);
  out["approval: SessionStart startup（件無し）"] = await run([start("startup")], false, []);
  out["approval: 他の hook"] = await run([{ hook_event_name: "UserPromptSubmit", prompt: "x" }, "x", null], false, recs);
  return out;
}

if (import.meta.main) {
  const [root, kind, file] = process.argv.slice(2) as [string, "old" | "new", string];
  const res = { ...(await recordMemory(root, kind)), ...(await recordApproval(root, kind)) };
  writeFileSync(file, `${JSON.stringify(res, null, 1)}\n`);
  process.exit(0);
}
