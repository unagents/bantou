// GraphQL relay of the web backend (design 4 stage B). The browser POSTs a GraphQL document to the backend
// (`POST /api/graphql`); the backend adds the center's token and forwards it to the center's `/graphql`, then
// hands back the answer as it comes (a subscription is an SSE stream, so the body is not buffered).
// The token never reaches the browser. Framework independent: fetch only; the route layer sends the stream.

import { fixedStatusText, isCenterGraphqlErrors, statusText } from "./center-error.ts";
import { clipBody, scrub } from "./mcp.ts";
import { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { centerUrl } from "./events.ts";
import { graphqlRefusal, isWebSubject, WEB_ORIGIN_HEADER, WEB_SUBJECT_HEADER } from "./graphql-guard.ts";
import { dropUnchangedSecrets, maskGraphqlAnswer, type SettingsRef } from "./graphql-secrets.ts";
import { redactUrl } from "./normalize.ts";
import type { Redactor } from "./redact.ts";
import type { Target } from "./settings.ts";

export const GRAPHQL_SEGMENT = "graphql";

/** The largest document taken: an image of 20 MB as base64 (4/3) plus the rest of the document. */
export const MAX_GRAPHQL_BYTES = Math.ceil((20 * 1024 * 1024) / 3) * 4 + 64 * 1024;

export interface GraphqlReply {
  status: number;
  /** `content-type` (and for a stream `cache-control`) only. */
  headers: Record<string, string>;
  /** The center's body as a stream (a JSON answer or an SSE stream). `close()` ends the center's request. */
  body: Readable;
  close(): void;
}

export interface GraphqlRelayOptions {
  getTarget: () => Promise<Target | undefined>;
  fetch?: typeof fetch;
  log?: { warn(msg: string): void };
  /** Cleans every answer of the secrets known to it (the center's token and the like) before the browser sees it. */
  redactor?: Redactor;
  /** The web's mutation allow-list and center-only settings refusal. On unless `false` (the desktop does not use this relay). */
  guard?: boolean;
}

export interface GraphqlRelay {
  /** Forward one POST. `accept` is the browser's (`text/event-stream` for a subscription). `subject`: the verified user, told to the center (#290). `origin`: the checked `Origin` of the request, told with it (#286). Never throws: a failure is a JSON `{ errors }` reply. */
  forward(body: string, accept: string | undefined, signal?: AbortSignal, subject?: string, origin?: string): Promise<GraphqlReply>;
}

const jsonReply = (status: number, message: string): GraphqlReply => {
  const body = Readable.from([JSON.stringify({ errors: [{ message }] })]);
  return { status, headers: { "content-type": "application/json; charset=utf-8" }, body, close: () => body.destroy() };
};

/** A JSON answer: read whole, cleaned, sent as one piece (a secret cannot hide between chunks). */
function redactWhole(src: Readable, redactor: Redactor): Readable {
  return Readable.from(
    (async function* () {
      const chunks: Buffer[] = [];
      for await (const c of src) chunks.push(Buffer.from(c as Uint8Array));
      yield await redactor.text(Buffer.concat(chunks).toString("utf8"));
    })(),
  );
}

/** An SSE stream: cleaned frame by frame (a frame ends with a blank line), in order; the tail is flushed at the end. */
function redactFrames(src: Readable, redactor: Redactor): Readable {
  return Readable.from(
    (async function* () {
      const dec = new StringDecoder("utf8");
      let buf = "";
      for await (const c of src) {
        buf += dec.write(Buffer.from(c as Uint8Array));
        const parts = buf.split(/\r?\n\r?\n/);
        const ends = [...buf.matchAll(/\r?\n\r?\n/g)].map((m) => m[0]);
        buf = parts.pop() ?? "";
        for (let i = 0; i < parts.length; i++) yield await redactor.text(parts[i]! + ends[i]!);
      }
      buf += dec.end();
      if (buf !== "") yield await redactor.text(buf);
    })(),
  );
}

/** A JSON answer to the web: read whole, the secret values of the settings masked (the items stay). */
function maskWhole(src: Readable, request: string): Readable {
  return Readable.from(
    (async function* () {
      const chunks: Buffer[] = [];
      for await (const c of src) chunks.push(Buffer.from(c as Uint8Array));
      yield maskGraphqlAnswer(request, Buffer.concat(chunks).toString("utf8"));
    })(),
  );
}

const CURRENT_SESSION = "query($n: String!) { sessionSettings(name: $n) { memory mcpServers mcpSecrets } }";
const CURRENT_CENTER = "{ centerSettings { memory mcpServers mcpSecrets } }";

export function createGraphqlRelay(opts: GraphqlRelayOptions): GraphqlRelay {
  const doFetch = opts.fetch ?? fetch;

  /** The current secret items of a settings, read from the center (to see whether a write changes them). Undefined on any failure. */
  async function fetchCurrent(ref: SettingsRef): Promise<Record<string, unknown> | undefined> {
    try {
      const target = await opts.getTarget();
      if (!target) return undefined;
      const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
      if (target.token) headers.authorization = `Bearer ${target.token}`;
      const payload = ref.kind === "session" ? { query: CURRENT_SESSION, variables: { n: ref.name } } : { query: CURRENT_CENTER };
      const res = await doFetch(centerUrl(target.url, [GRAPHQL_SEGMENT]), {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return undefined;
      }
      const data = ((await res.json()) as { data?: Record<string, unknown> }).data;
      const s = ref.kind === "session" ? data?.sessionSettings : data?.centerSettings;
      return typeof s === "object" && s !== null ? (s as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    async forward(body, accept, signal, subject, origin) {
      if (Buffer.byteLength(body) > MAX_GRAPHQL_BYTES) return jsonReply(413, "body が大きすぎる");
      if (opts.guard !== false) {
        // an item sent back as the web was shown it (`***`) is unchanged: drop it before the center-only check
        body = await dropUnchangedSecrets(body, fetchCurrent);
        const refused = graphqlRefusal(body, subject);
        if (refused) return jsonReply(refused.status, refused.message);
      }
      const target = await opts.getTarget();
      if (!target) return jsonReply(503, "center の接続先が無い");
      let url: URL;
      try {
        url = centerUrl(target.url, [GRAPHQL_SEGMENT]);
      } catch {
        return jsonReply(502, "center の URL が不正");
      }
      const ac = new AbortController();
      // the browser went away (or was never read) while the center's headers were pending: end the center's request
      if (signal?.aborted) return jsonReply(499, "client closed");
      signal?.addEventListener("abort", () => ac.abort(), { once: true });
      const headers: Record<string, string> = { "content-type": "application/json", accept: accept ?? "application/json" };
      if (isWebSubject(subject)) {
        headers[WEB_SUBJECT_HEADER] = subject;
        if (origin) headers[WEB_ORIGIN_HEADER] = origin;
      }
      if (target.token) headers.authorization = `Bearer ${target.token}`;
      let res: Response;
      try {
        res = await doFetch(url, { method: "POST", headers, body, signal: ac.signal, redirect: "manual" });
      } catch (e) {
        // the browser went away: our own abort, not a failure of the center (no log per disconnect)
        if (!signal?.aborted) opts.log?.warn(scrub(`graphql: ${redactUrl(url.href)} につながらない: ${e instanceof Error ? e.message : String(e)}`, target.url, target.token));
        return jsonReply(502, "center につながらない");
      }
      const ct = res.headers.get("content-type");
      const ctl = (ct ?? "").toLowerCase();
      const isJson = ctl.includes("json");
      const isSse = ctl.startsWith("text/event-stream");
      const isMultipart = ctl.startsWith("multipart/mixed");
      // 2xx: relayed when JSON, SSE or multipart/mixed (204 has no body and passes); other 2xx is a 502.
      // 401 / 403 / 5xx / 3xx: the fixed sentence of the status, never the body (errors inside a 2xx pass as above).
      // Another 4xx (400..499 but 401 / 403): only the center's own `{ errors: [...] }` JSON passes, else the fixed sentence of the status.
      // The head of a body that does not pass goes to the log only.
      const ok = res.status >= 200 && res.status < 300;
      if (!ok || !(res.status === 204 || isJson || isSse || isMultipart)) {
        const text = await res.text().catch(() => ""); // read to the end: the connection is released
        const fixed = ok ? undefined : fixedStatusText(res.status);
        if (fixed === undefined && !ok && isJson && isCenterGraphqlErrors(text)) {
          const body = Readable.from([opts.redactor ? await opts.redactor.text(text) : text]);
          return { status: res.status, headers: { "content-type": ct ?? "application/json" }, body, close: () => body.destroy() };
        }
        opts.log?.warn(scrub(`graphql: HTTP ${res.status} (${ct ?? "no content-type"}): ${clipBody(text, (t) => scrub(t, target.url, target.token))}`, target.url, target.token));
        return jsonReply(ok ? 502 : res.status, fixed ?? statusText(ok ? 502 : res.status));
      }
      const out: Record<string, string> = {};
      if (ct) out["content-type"] = ct;
      if ((ct ?? "").startsWith("text/event-stream")) out["cache-control"] = "no-cache, no-transform";
      if (!res.body) return { status: res.status, headers: out, body: Readable.from([]), close: () => ac.abort() };
      const upstream = Readable.fromWeb(res.body as never);
      // destroy() cancels the center's stream; an abort after that is not an error worth a crash
      upstream.on("error", () => {});
      // the web's answers: secret values of the settings are masked (a JSON answer only; a stream carries no settings)
      const masked = opts.guard !== false && (ct ?? "").includes("json");
      const raw = masked ? maskWhole(upstream, body) : upstream;
      if (masked) raw.on("error", () => {});
      const redact = opts.redactor;
      if (!redact) return { status: res.status, headers: out, body: raw, close: () => { raw.destroy(); upstream.destroy(); ac.abort(); } };
      const cleaned = (ct ?? "").startsWith("text/event-stream") ? redactFrames(raw, redact) : redactWhole(raw, redact);
      cleaned.on("error", () => {});
      return { status: res.status, headers: out, body: cleaned, close: () => { cleaned.destroy(); raw.destroy(); upstream.destroy(); ac.abort(); } };
    },
  };
}
