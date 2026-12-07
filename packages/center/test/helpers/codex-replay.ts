import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { reduceActivity, viewOf, type ActivityState } from "../../src/agents/activity.js";
import { createCodexSignals } from "../../src/agents/codex/signals.js";
import type { AgentEvent } from "../../src/agents/types.js";

/** 実物の codex から取り、中身を置き換えた材料（test/fixtures/codex/README.md）。 */
export interface CodexScene {
  codex: string;
  scene: string;
  launchedAt: number;
  marks: [number, string][];
  files: { path: string; lines: Record<string, unknown>[] }[];
  /** 端末の byte（latin1）。届いた区切りのまま。 */
  tty: [number, string][];
}

const DIR = new URL("../fixtures/codex/scenes/", import.meta.url);
export const sceneNames = (): string[] => readdirSync(DIR).map((f) => f.replace(/\.json$/, "")).sort();
export const loadScene = (name: string): CodexScene => JSON.parse(readFileSync(new URL(`${name}.json`, DIR), "utf8")) as CodexScene;

/** event を 1 語にする（時刻を除く）。 */
export function brief(e: AgentEvent): string {
  switch (e.type) {
    case "conversation":
      return `conversation ${e.conversationId}`;
    case "turn-ended":
      return `turn-ended ${e.outcome} ${e.errorKind ?? JSON.stringify(e.lastMessage)}`;
    case "awaiting-user":
      return `awaiting-user ${e.kind}`;
    case "background":
      return `background ${e.subagents}/${e.tasks}`;
    case "usage":
      return `usage ${e.usedTokens}/${e.windowTokens} ${e.percent}%`;
    case "screen-block":
      return `screen-block ${e.kind} ${e.id}`;
    default:
      return e.type;
  }
}

export interface ReplayOptions {
  /** 記録を読む時刻のずれ（ms）。 */
  phase?: number;
  /** 記録の行が file に出るまでの遅れ。 */
  recordDelay?: number;
  /** 端末の byte が届くまでの遅れ。 */
  ttyDelay?: number;
  /** 端末の byte を、この大きさに切り直す。 */
  split?: number;
  prompt?: string;
  conversationId?: string;
  /** 記録の行を書く前に変える（null = 書かない）。 */
  line?: (line: Record<string, unknown>) => string | null;
  /** 端末の byte を変える。 */
  tty?: (s: string) => string;
}

export interface Replayed {
  events: AgentEvent[];
  /** event の列（分からなくなった所は `unknown <理由>`）。 */
  briefs: string[];
  /** 本体の reducer に、1 回に出た分ずつ渡した時の、作業状態の移り変わり。 */
  activity: string[];
  background: ReturnType<typeof viewOf>["background"];
  logs: string[];
}

/** 材料を、取った時の時刻の順に流す。時計は材料の時刻で、実際には待たない。 */
export async function replay(scene: CodexScene, opts: ReplayOptions = {}): Promise<Replayed> {
  const home = mkdtempSync(join(tmpdir(), "codex-replay-"));
  let clock = scene.launchedAt;
  const events: AgentEvent[] = [];
  const briefs: string[] = [];
  const logs: string[] = [];
  let state: ActivityState | null = null;
  const activity: string[] = ["unknown"];
  const note = (): void => {
    const a = viewOf(state).activity;
    if (activity.at(-1) !== a) activity.push(a);
  };
  const onEvents = (es: AgentEvent[]): void => {
    events.push(...es);
    briefs.push(...es.map(brief));
    state = reduceActivity(state, es, clock).state;
    note();
  };
  const signals = createCodexSignals({
    host: { log: (m) => logs.push(m) },
    now: () => clock,
    intervalMs: 2 ** 30,
    onEvents,
    ...(opts.prompt !== undefined ? { prompt: opts.prompt } : {}),
    onUnknown: (_at, reason) => {
      briefs.push(`unknown ${reason}`);
      state = null;
      note();
    },
  });

  type Step = { at: number; run: () => void | Promise<void> };
  const steps: Step[] = [];
  for (const f of scene.files) {
    const path = join(home, "sessions", f.path);
    for (const l of f.lines) {
      const text = opts.line ? opts.line(l) : JSON.stringify(l);
      const at = Date.parse(String(l.timestamp));
      const write = (): void => {
        if (text === null) return;
        mkdirSync(dirname(path), { recursive: true });
        appendFileSync(path, `${text}\n`);
      };
      if (at < scene.launchedAt) write();
      else steps.push({ at: at + (opts.recordDelay ?? 0), run: write });
    }
  }
  for (const [at, s] of scene.tty) {
    const raw = Buffer.from(opts.tty ? opts.tty(s) : s, "latin1");
    const size = opts.split ?? (raw.length || 1);
    for (let i = 0; i < raw.length; i += size) {
      const piece = raw.subarray(i, i + size);
      steps.push({ at: at + (opts.ttyDelay ?? 0), run: () => onEvents(signals.screen.feed({ raw: piece, text: "" }, clock)) });
    }
  }
  const last = Math.max(scene.launchedAt, ...steps.map((s) => s.at)) + 8000;
  for (let t = scene.launchedAt + (opts.phase ?? 0); t <= last; t += 200) steps.push({ at: t, run: () => signals.poll() });
  steps.sort((a, b) => a.at - b.at);

  try {
    signals.source.start({ session: "s", cwd: "/work", home: { id: "default", env: {}, dir: home }, launchedAt: scene.launchedAt, ...(opts.conversationId !== undefined ? { conversationId: opts.conversationId } : {}), onEvent: () => assert.fail("onEvents を渡した時は呼ばない") });
    for (const s of steps) {
      clock = Math.max(clock, s.at);
      await s.run();
    }
  } finally {
    signals.source.stop();
    rmSync(home, { recursive: true, force: true });
  }
  return { events, briefs, activity, background: viewOf(state).background, logs };
}
