// A short stand-in for the relay in front of bantou-web (Cloudflare): a request body over 256KiB is cut, chunked bodies are refused.
// The browser talks to this, the real .output server (stack) answers, the fake center (stack.center) takes the saved images.
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Stack } from "./stack";

export const RELAY_MAX = 256 * 1024;

export interface Relay {
  base: string;
  /** every request that reached the relay: method, path, status answered (0 = cut), body bytes */
  log: { method: string; path: string; status: number; bytes: number }[];
  close(): Promise<void>;
}

export async function startRelay(stack: Stack): Promise<Relay> {
  const target = new URL(stack.base);
  const log: Relay["log"] = [];
  const server: Server = createServer((req, res) => {
    const len = Number(req.headers["content-length"] ?? 0);
    const path = req.url ?? "";
    if (req.headers["transfer-encoding"]) return void res.writeHead(411).end();
    if (len > RELAY_MAX) {
      log.push({ method: req.method ?? "", path, status: 0, bytes: len });
      req.destroy();
      res.destroy();
      return;
    }
    const up = request({ host: target.hostname, port: target.port, path, method: req.method, headers: { ...req.headers, origin: stack.base, host: target.host } }, (ur) => {
      if (!path.includes("/graphql")) log.push({ method: req.method ?? "", path, status: ur.statusCode ?? 0, bytes: len });
      res.writeHead(ur.statusCode ?? 502, ur.headers);
      ur.pipe(res);
    });
    up.on("error", () => res.writeHead(502).end());
    res.on("close", () => up.destroy());
    req.pipe(up);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    log,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((r) => server.close(() => r()));
    },
  };
}

/** The fake center keeps the images POSTed to `/sessions/<s>/attachments` (answers like the real center) and serves them back. */
export function centerKeepsImages(stack: Stack): Map<string, { type: string; data: Buffer }> {
  const saved = new Map<string, { type: string; data: Buffer }>();
  const prev = stack.center.override;
  const prevGet = stack.center.onGet;
  stack.center.override = (method, req, res) => {
    const m = /^\/sessions\/[^/]+\/attachments$/.exec((req.url ?? "").split("?")[0]!);
    if (req.method === "POST" && m) {
      const data = (req as unknown as { rawBody: Buffer }).rawBody;
      const type = String(req.headers["content-type"] ?? "").split(";")[0]!;
      const id = `up${saved.size + 1}.png`;
      saved.set(id, { type, data });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ path: `/saved/${id}`, bytes: data.length, type }));
      return true;
    }
    return prev ? prev(method, req, res) : false;
  };
  stack.center.onGet = (req, res) => {
    const m = /^\/sessions\/[^/]+\/attachments\/([^/?]+)/.exec(req.url ?? "");
    const hit = m ? saved.get(decodeURIComponent(m[1]!)) : undefined;
    if (hit) return void res.writeHead(200, { "content-type": hit.type }).end(hit.data), true;
    return prevGet ? prevGet(req, res) : false;
  };
  return saved;
}
