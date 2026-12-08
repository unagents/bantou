/**
 * 本物の center / claude / codex の process を起こす test の共通の道具。
 * - 子の env は、要る物だけの一覧（process.env を丸ごと渡さない）。host の messenger・bantou・claude の設定が入らない。
 * - broker は、つながらない（接続を数えて即切る）loopback の偽の物を明示する（config の brokerUrl）。
 */
import { createServer, type Server } from "node:http";

/** 子に引き継いでよい env の名前（値は呼んだ時点の process.env から）。 */
const PASS = ["PATH", "LANG", "LC_ALL", "TZ", "TERM", "SHELL"] as const;

/** brokerEnv が渡す env の名前（これだけは cleanEnv に通す）。 */
const BROKER_ENV_KEYS = ["AGENT_MESSENGER_PORT", "AGENT_MESSENGER_DISCOVERY"];

/**
 * messenger の client が「local fallback」で host の既定の port（7901。host では常設の broker）に切り替わらないよう、
 * 既定の port を偽の broker の port にし、discovery を切る env。偽の broker に届かなくても、fallback の先は偽の broker になる。
 */
export function brokerEnv(broker: FakeBroker): Record<string, string> {
  return { AGENT_MESSENGER_PORT: String(new URL(broker.url).port), AGENT_MESSENGER_DISCOVERY: "off" };
}

/**
 * center の log に、host の broker に切り替わった跡があれば落とす。
 * `:7901` は常に落とす。「local fallback」は、fallback の先が偽の broker の port（allowedPort）の時だけ許す
 * （身代わりの子 process は config の brokerUrl を持たず env の既定の port に fallback する。その先は brokerEnv で偽の broker になる）。
 */
export function assertNoHostBroker(log: string, where = "center", allowedPort?: string): void {
  const bad = log.split("\n").filter((l) => {
    if (/:7901\b/.test(l)) return true;
    if (!/local fallback/.test(l)) return false;
    return allowedPort === undefined || !l.includes(`127.0.0.1:${allowedPort}`);
  });
  if (bad.length > 0) throw new Error(`${where}: host の broker に切り替わった: ${bad.slice(0, 3).join(" | ")}`);
}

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
    if (/^(AGENT_MESSENGER_|CLAUDE_|NUXT_)/.test(k) && k !== "CLAUDE_CONFIG_DIR" && !BROKER_ENV_KEYS.includes(k)) throw new Error(`cleanEnv: ${k} は渡さない`);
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

/** loopback の偽の broker。/health には生きている応答を返し（client は config の broker として採る）、それ以外は 503。受けた接続を数える。 */
export function startFakeBroker(): Promise<FakeBroker> {
  let n = 0;
  const s: Server = createServer((req, res) => {
    n++;
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", peers: 0 }));
    } else {
      res.writeHead(503);
      res.end();
    }
  });
  s.on("connection", (sock) => sock.unref());
  return new Promise((res, rej) => {
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      res({
        url: `http://127.0.0.1:${port}`,
        connections: () => n,
        close: () =>
          new Promise((r) => {
            s.closeAllConnections();
            s.close(() => r());
          }),
      });
    });
  });
}
