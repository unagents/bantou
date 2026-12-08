/**
 * 本物の center / claude / codex の process を起こす test の共通の道具。
 * - 子の env は、要る物だけの一覧（process.env を丸ごと渡さない）。host の messenger・bantou・claude の設定が入らない。
 * - broker は、つながらない（接続を数えて即切る）loopback の偽の物を明示する（config の brokerUrl）。
 */
import { createServer, type Server } from "node:net";

/** 子に引き継いでよい env の名前（値は呼んだ時点の process.env から）。 */
const PASS = ["PATH", "LANG", "LC_ALL", "TZ", "TERM", "SHELL"] as const;

export function cleanEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of PASS) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  // TMPDIR は test の一時 dir（HOME の下）にする。host の共有の一時領域を使わない
  if (extra.HOME) env.TMPDIR = extra.HOME;
  const out = { ...env, ...extra };
  for (const k of Object.keys(out)) {
    if (/^(AGENT_MESSENGER_|CLAUDE_|NUXT_)/.test(k) && k !== "CLAUDE_CONFIG_DIR") throw new Error(`cleanEnv: ${k} は渡さない`);
    if (/^BANTOU_/.test(k) && k !== "BANTOU_PTY_WRAPPER") throw new Error(`cleanEnv: ${k} は渡さない`);
  }
  return out;
}

export interface FakeBroker {
  url: string;
  /** 受けた接続の数（0 なら、center は broker につなぎに行っていない）。 */
  connections(): number;
  close(): Promise<void>;
}

/** 接続を数えて即切る loopback の偽の broker。 */
export function startFakeBroker(): Promise<FakeBroker> {
  let n = 0;
  const s: Server = createServer((sock) => {
    n++;
    sock.destroy();
  });
  return new Promise((res, rej) => {
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      res({ url: `http://127.0.0.1:${port}`, connections: () => n, close: () => new Promise((r) => s.close(() => r())) });
    });
  });
}
