/**
 * 身代わりの子を持つ「親（center）」の最小の代役。test が SIGKILL するために別 process にする。
 * 受けた message を STORE（1 行 1 件）に残す（= center の預かり）。MODE=hang は残す前に止まる。MODE=hang-after は残した後に止まる（控えを消す前）。
 * SIGTERM で身代わりを普通に外して終わる。
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createProcessStandInClient } from "../../src/stand-in.js";

const store = process.env.STORE!;
const mode = process.env.MODE ?? "";
const c = createProcessStandInClient("alpha-cap", (l) => process.stderr.write(`${l}\n`), {
  command: [process.execPath, "--import", "tsx", join(import.meta.dirname, "../../src/cli.ts"), "stand-in", "--name", "alpha-cap"],
  env: { PATH: process.env.PATH, HOME: process.env.HOME, AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: process.env.AGENT_MESSENGER_PORT, AGENT_MESSENGER_DISCOVERY: "off" },
  readyTimeoutMs: 20_000,
  spoolDir: process.env.SPOOL!,
});
c.onMessage(async (m) => {
  if (mode === "hang") return new Promise<void>(() => {});
  appendFileSync(store, `${m.text}\n`);
  if (mode === "hang-after") return new Promise<void>(() => {});
});
await c.connect();
process.stdout.write("up\n");
process.once("SIGTERM", () => void c.close().then(() => process.exit(0)));
