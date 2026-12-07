// 0.1.81（origin/develop e585640）の context-usage.ts に同じ台本を流して取った列（test/fixtures/usage-parity.json）と、今の組み立てを比べる台本。
import { mkdtemp, mkdir, writeFile, utimes, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";


const asst = (tokens: number, at: string, model = "claude-opus-5-5") =>
  JSON.stringify({ type: "assistant", timestamp: at, message: { model, usage: { input_tokens: tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } });
const sl = (total: number | null, size: number | null, pct: number | null, model = "m1") =>
  ({ model: { id: model }, context_window: { context_window_size: size, used_percentage: pct, total_input_tokens: total } });

type Op = (h: H) => Promise<void> | void;
interface H { name: string; set(s: Partial<{startedAt: string|null; running: boolean; gone: boolean; path: string}>): void; poll(): Promise<void>; status(p: unknown): void; tx(lines: string[], mtime: number, file?: string): Promise<void>; }

const T0 = Date.parse("2026-11-03T10:00:00.000Z");
export const usageScenarios: Record<string, Op[]> = {
  statusSameTokensNewTime: [
    (h) => h.set({}), (h) => h.status(sl(1000, 1000000, 1)), (h) => h.status(sl(1000, 1000000, 1)), async (h) => { await sleep(5); }, (h) => h.status(sl(1000, 1000000, 1)), (h) => h.status(sl(2000, 1000000, 1)),
  ],
  statusNullThenTranscript: [
    (h) => h.set({}), (h) => h.status(sl(null, 200000, null)), async (h) => h.tx([asst(500, "2026-11-03T10:00:01.000Z")], T0 + 1000), (h) => h.poll(), (h) => h.status(sl(900, 200000, 1)), (h) => h.status(sl(null, 200000, null)),
  ],
  txSameTokensNewTime: [
    (h) => h.set({}), async (h) => h.tx([asst(500, "2026-11-03T10:00:01.000Z")], T0 + 1000), (h) => h.poll(), async (h) => h.tx([asst(500, "2026-11-03T10:00:09.000Z")], T0 + 2000), (h) => h.poll(), (h) => h.poll(),
  ],
  txUnderStatus: [
    (h) => h.set({}), (h) => h.status(sl(1000, 1000000, 1)), async (h) => h.tx([asst(500, "2026-11-03T10:00:01.000Z")], T0 + 1000), (h) => h.poll(), async (h) => h.tx([asst(600, "2026-11-03T10:00:02.000Z")], T0 + 2000), (h) => h.poll(),
  ],
  txModelChange: [
    (h) => h.set({}), async (h) => h.tx([asst(500, "2026-11-03T10:00:01.000Z", "a")], T0 + 1000), (h) => h.poll(), async (h) => h.tx([asst(500, "2026-11-03T10:00:01.000Z", "b")], T0 + 2000), (h) => h.poll(),
  ],
  statusWindowFillsTx: [
    (h) => h.set({}), async (h) => h.tx([asst(500, "2026-11-03T10:00:01.000Z")], T0 + 1000), (h) => h.poll(), (h) => h.status(sl(null, 200000, null)), (h) => h.status(sl(null, 300000, null)), (h) => h.status(sl(null, null, null)),
  ],
  restartDropsStatus: [
    (h) => h.set({}), (h) => h.status(sl(1000, 1000000, 1)), (h) => h.set({ startedAt: "2026-11-03T10:05:00Z" }), (h) => h.poll(), (h) => h.poll(),
  ],
  restartDropsBoth: [
    (h) => h.set({}), (h) => h.status(sl(1000, 1000000, 1)), async (h) => h.tx([asst(500, "2026-11-03T10:00:01.000Z")], T0 + 1000), (h) => h.poll(), (h) => h.set({ startedAt: "2026-11-03T10:05:00Z" }), (h) => h.poll(), (h) => h.poll(),
  ],
  restartTxOnly: [
    (h) => h.set({}), async (h) => h.tx([asst(500, "2026-11-03T10:00:01.000Z")], T0 + 1000), (h) => h.poll(), (h) => h.set({ startedAt: "2026-11-03T10:05:00Z" }), (h) => h.poll(),
    async (h) => h.tx([asst(500, "2026-11-03T10:05:09.000Z")], T0 + 300000 + 1000), (h) => h.poll(),
  ],
  restartStatusUsageNullAfter: [
    (h) => h.set({}), (h) => h.status(sl(1000, 1000000, 1)), (h) => h.set({ startedAt: "2026-11-03T10:05:00Z" }), (h) => h.status(sl(null, 1000000, null)), (h) => h.status(sl(1000, 1000000, 1)),
  ],
  stopped: [
    (h) => h.set({}), async (h) => h.tx([asst(500, "2026-11-03T10:00:01.000Z")], T0 + 1000), (h) => h.poll(), (h) => h.set({ running: false }), async (h) => h.tx([asst(900, "2026-11-03T10:00:09.000Z")], T0 + 2000), (h) => h.poll(), (h) => h.status(sl(3000, 1000000, 1)),
  ],
  removed: [
    (h) => h.set({}), (h) => h.status(sl(1000, 1000000, 1)), async (h) => h.tx([asst(500, "2026-11-03T10:00:01.000Z")], T0 + 1000), (h) => h.poll(), (h) => h.set({ gone: true }), (h) => h.poll(), (h) => h.set({ gone: false }), (h) => h.poll(),
  ],
  statusPctChangeSameTokens: [
    (h) => h.set({}), (h) => h.status(sl(1000, 1000000, 1)), (h) => h.status(sl(1000, 500000, 1)), (h) => h.status(sl(1000, 500000, 1, "m2")), (h) => h.status({ context_window: {} }), (h) => h.status("x"),
  ],
  txStatusEqualValue: [
    (h) => h.set({}), async (h) => h.tx([asst(1000, "2026-11-03T10:00:01.000Z")], T0 + 1000), (h) => h.poll(), (h) => h.status(sl(1000, null, 1)), (h) => h.status(sl(1000, null, 1)),
  ],
  txBroken: [
    (h) => h.set({}), async (h) => h.tx(["{broken"], T0 + 1000), (h) => h.poll(), async (h) => h.tx([asst(10, "2026-11-03T10:00:01.000Z")], T0 + 2000), (h) => h.poll(), async (h) => h.tx(["junk"], T0 + 3000), (h) => h.poll(),
  ],
  txBadTimestamp: [
    (h) => h.set({}), async (h) => h.tx([asst(5, "yesterday")], T0 + 1000), (h) => h.poll(), async (h) => h.tx([asst(5, "today")], T0 + 2000), (h) => h.poll(),
  ],
  txNoTimestamp: [
    (h) => h.set({}), async (h) => h.tx([JSON.stringify({ type: "assistant", message: { model: "x", usage: { input_tokens: 5 } } })], T0 + 1000), (h) => h.poll(),
  ],
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runUsageScenario(mk: (o: any) => any, scn: Op[], model?: string): Promise<unknown[]> {
  const root = await mkdtemp(join(tmpdir(), "usage-parity-"));
  const out: unknown[] = [];
  let t = { name: "s1", path: "/work/p1", startedAt: "2026-11-03T10:00:00.000Z" as string | null, running: true };
  let gone = false;
  const notes: string[] = [];
  const opts = { targets: () => (gone ? [] : [{ ...t }]), onChange: (n: string) => notes.push(n), configDir: root, ...(model ? { model } : {}) };
  const tr: any = mk(opts);
  const dir = join(root, "projects", "-work-p1");
  await mkdir(dir, { recursive: true });
  const snap = (label: string) => {
    const g = tr.get("s1");
    out.push({ label, notes: notes.splice(0), get: g ? { ...g, updatedAt: g.updatedAt.startsWith("2026-11-03") ? g.updatedAt : "<now>" } : null });
  };
  const h: H = {
    name: "s1",
    set: (s) => { if (s.gone !== undefined) gone = s.gone; const { gone: _g, ...r } = s; t = { ...t, ...r }; },
    poll: async () => { await tr.poll(); },
    status: (p) => { const r = tr.applyStatusLine("s1", p, t.startedAt); out.push({ applyReturn: r }); },
    tx: async (lines, mtime, file = "a.jsonl") => { const f = join(dir, file); await writeFile(f, lines.join("\n") + "\n"); await utimes(f, mtime / 1000, mtime / 1000); },
  };
  let i = 0;
  for (const op of scn) { await op(h); snap(`op${i++}`); }
  await rm(root, { recursive: true, force: true });
  return out;
}

