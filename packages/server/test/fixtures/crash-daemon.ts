// 想定外の終わり（SIGKILL）の試験用: daemon を起こし、launch A（動いたまま）と B（queue で待つ）を入れ、file に持てたら ready を出す。
// 親が SIGKILL で終わらせる。引数: <config の path>
import { access } from "node:fs/promises";
import { hostWithRunner } from "../helpers/fake-claude";
import { join } from "node:path";
import { startDaemon, type DaemonDeps } from "../../server/utils/bantou/daemon";

const configPath = process.argv[2]!;
const ws = join(configPath, "..", "ws");
const handlers: Array<(m: unknown) => void> = [];
const createClient = (() => ({
  peer: { id: "fake-id" },
  onMessage: (h: (m: unknown) => void) => void handlers.push(h),
  connect: async () => {},
  setProtocol: async () => ({ name: "bantou", version: "2.0.0", hash: "h" }),
  unsetProtocol: async () => {},
  send: async () => {},
  close: async () => {},
})) as unknown as NonNullable<DaemonDeps["createClient"]>;
const runner = { run: () => new Promise<never>(() => {}) } as never;
await startDaemon(configPath, { machineId: () => "m", startMcp: async () => ({ port: 1, close: async () => {} }), createClient, agents: hostWithRunner(runner), loadavg1: () => 0 });
const send = (prompt: string): void =>
  handlers[0]!({
    text: JSON.stringify({ protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap-1", prompt, ws: "ws://127.0.0.1:1/ws" }),
    meta: { protocol: "bantou", version: "2.0.0" },
    from_id: "c1",
    from_name: "center",
  });
send("A");
send("B");
const has = (f: string): Promise<boolean> => access(join(ws, f)).then(() => true, () => false);
for (;;) {
  if ((await has("pending-jobs.json")) && (await has("running-workers.json"))) break;
  await new Promise((r) => setTimeout(r, 20));
}
process.stdout.write("ready\n");
setInterval(() => {}, 1000);
