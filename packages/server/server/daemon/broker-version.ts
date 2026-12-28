// つないでいる broker の版を取る。
// 依存の client（@unagents/messenger-client 0.10.0）は、broker の client を外に出さない（client.registry は list / call だけで、registry.broker は無い）。
// 出すのは接続の log（`broker=<url> (local|remote, via ...)`。接続・再接続のたびに出る）だけなので、そこから url を覚え、GET <url>/health の version を読む。
const URL_IN_LOG = /\bbroker=(https?:\/\/[^\s]+)/;
const HEALTH_TIMEOUT_MS = 10_000;

export function createBrokerVersion(o: { fetch?: typeof fetch; timeoutMs?: number } = {}): {
  noteLog(msg: string): void;
  version(): Promise<string | undefined>;
} {
  const doFetch = o.fetch ?? fetch;
  const timeoutMs = o.timeoutMs ?? HEALTH_TIMEOUT_MS;
  let url: string | undefined;
  return {
    noteLog(msg) {
      const m = URL_IN_LOG.exec(msg);
      if (m !== null) url = m[1]!.replace(/\/$/, "");
    },
    // つなぎ先が変わり得るので、呼ぶたびに今の url へ取りに行く
    async version() {
      if (url === undefined) return undefined;
      try {
        const res = await doFetch(`${url}/health`, { signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) return undefined;
        const v = ((await res.json()) as { version?: unknown }).version;
        return typeof v === "string" && v !== "" ? v : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
