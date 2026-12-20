// AP9-6: 動きを test から制御できる plugin（claude / codex / jai の id）を持つ実際の daemon と、loopback の messenger。
// 偽物は「broker の配送」と「plugin の worker」だけ。daemon・queue・state・outbox・pending は実物。
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRegistry, type AgentHandle, type AgentPlugin, type RunRequest, type RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";
import type { InboundMessage } from "@unagents/messenger-client";
import { MESSENGER_PROTOCOL } from "@agent-hand/bantou-protocol";
import { startDaemon, type DaemonDeps } from "../../server/utils/bantou/daemon";
import { createAgentHost } from "../../server/utils/bantou/agents";
import { loadConfig } from "../../server/utils/bantou/config";

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const stubMcp: DaemonDeps["startMcp"] = async () => ({ port: 1, close: async () => {} });

export interface PluginStart {
  id: string;
  n: number;
  req: RunRequest;
  aborted: boolean;
  /** 終わらせる。structured 省略 = report success（content は `<id>|<入力>`）。 */
  finish(o?: { structured?: Record<string, unknown>; error?: { code: string; message: string } }): void;
}
export interface CapGot { to: string; body: Record<string, unknown> }

export function ctlPlugin(id: string, starts: PluginStart[]): AgentPlugin {
  return {
    manifest: {
      schemaVersion: 1, id, label: id, transport: "cli",
      capabilities: { interactive: false, worker: true, resume: true, interrupt: true, approval: false, usage: false },
      catalog: { schemaVersion: 1, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: `${id}-m1` }] },
    },
    create: () => ({
      probe: async () => ({ available: true as const }),
      start(req: RunRequest, signal: AbortSignal): AgentHandle {
        const q: RuntimeEvent[] = [];
        let wake: (() => void) | undefined;
        let done = false;
        const push = (e: RuntimeEvent): void => { if (done) return; if (e.kind === "run_end") done = true; q.push(e); wake?.(); wake = undefined; };
        const st: PluginStart = {
          id, n: starts.filter((s) => s.id === id).length + 1, req, aborted: false,
          finish: (o = {}) => {
            if (o.error) return push({ kind: "run_end", result: { outcome: "error", error: o.error } as never });
            push({ kind: "run_end", result: { outcome: "ok", providerSessionId: req.resumeRef ?? `${id}-th-${st.n}`, finalText: "", structuredOutput: o.structured ?? { lastType: "report", status: "success", content: `${id}|${req.input.text}` }, durationMs: 1 } as never });
          },
        };
        starts.push(st);
        signal.addEventListener("abort", () => { st.aborted = true; push({ kind: "run_end", result: { outcome: "cancelled" } as never }); }, { once: true });
        return {
          capabilities: { interrupt: true, setModel: false as const, setPermissionMode: false as const, steer: false, images: false, contextUsage: false, resume: false },
          events: (async function* () {
            for (;;) {
              const e = q.shift();
              if (e) { yield e; if (e.kind === "run_end") return; continue; }
              if (done) return;
              await new Promise<void>((r) => { wake = r; });
            }
          })(),
          send: async () => ({ accepted: false as const, code: "crashed" as const, reason: "worker は発言を受けない" }), interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, close: async () => {},
        };
      },
    }),
  };
}

export async function ctlDaemon(o: { dir: string; allowed: string[]; maxParallel?: number; sendFails?: () => boolean; outboxTickMs?: number }) {
  const ws = join(o.dir, "ws");
  await mkdir(ws, { recursive: true });
  const configPath = join(o.dir, "config.json");
  await writeFile(configPath, JSON.stringify({
    workspace: ws, broker: { port: 0, bind: "127.0.0.1", discovery: "off" }, mcp: { port: 0, bind: "127.0.0.1" },
    session: { claude: "/nonexistent/claude", maxParallel: o.maxParallel ?? 2 }, agents: { allowed: o.allowed },
  }));
  const starts: PluginStart[] = [];
  const caps: CapGot[] = [];
  let handler: ((m: InboundMessage) => void) | undefined;
  let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
  const create = (() => ({
    peer: { id: "fake-id" },
    onMessage: (h: (m: InboundMessage) => void) => void (handler = h),
    connect: async () => {},
    setProtocol: async () => ({ name: "bantou", version: MESSENGER_PROTOCOL.version, hash: "h" }),
    unsetProtocol: async () => {},
    listPeers: async () => [],
    send: async (to: string, text: string) => {
      if (!to.startsWith("cap")) return;
      if (o.sendFails?.()) throw new Error("broker に届かない（test）");
      caps.push({ to, body: JSON.parse(text) as Record<string, unknown> });
    },
    close: async () => {},
  })) as unknown as NonNullable<DaemonDeps["createClient"]>;
  const start = async (): Promise<void> => {
    const config = await loadConfig(configPath);
    const host = createAgentHost({ config, log: () => {}, registry: createRegistry(["claude", "codex", "jai"].map((id) => ctlPlugin(id, starts))) });
    daemon = await startDaemon(configPath, {
      machineId: () => "m", serverVersion: "2.6.0", startMcp: stubMcp, createClient: create, agents: host, cpus: () => 8, loadavg1: () => 0,
      ...(o.outboxTickMs !== undefined ? { outboxTickMs: o.outboxTickMs, outboxVerifyMs: 50 } : {}),
    });
  };
  await start();
  const inbound = (body: Record<string, unknown>): void =>
    handler!({ text: JSON.stringify({ protocol: "bantou", ...body }), meta: { protocol: "bantou", version: MESSENGER_PROTOCOL.version }, from_id: "id-1", from_name: "center-1", mode: "pull" } as unknown as InboundMessage);
  const launch = (cap: string, prompt: string, plugin?: { pluginId: string; modelId: string }): void =>
    inbound({ callType: "invoke", order: "launch", "parent-id": cap, prompt, ws: "ws://127.0.0.1:9/ws/worker?token=t", ...(plugin ? { agentSelection: { version: 1, pluginId: plugin.pluginId, modelId: plugin.modelId } } : {}) });
  const reply = (sessionId: string, content: string): void => inbound({ callType: "reply", order: "answer", "session-id": sessionId, content });
  const until = async (f: () => boolean, what: string, ms = 15_000): Promise<void> => {
    const end = Date.now() + ms;
    while (!f()) { if (Date.now() > end) throw new Error(`待ちが切れた: ${what}`); await sleep(20); }
  };
  return {
    ws, starts, caps, launch, reply, inbound, until,
    stop: async () => { await daemon?.stop(); },
    /** 止めてから起動し直す。between は止めた後・起動する前に呼ぶ（file を差し替えて「落ちた」形を作る）。 */
    restart: async (between?: () => Promise<void>) => { await daemon?.stop(); await between?.(); await start(); },
  };
}
