import { startSessionWatch, noteAuthFailure } from "./session-watch";

// Web side of the transport seam (see packages/desktop/src/tauri/transport.ts for the shape and the contract).
// A command is `POST /api/rpc/<cmd>` (body: the args object itself; 200 + JSON, or an HTTP status + {"error": string}).
// An event is a named SSE event of `GET /api/events`. Command names, event names and payload types are the same as on
// desktop; nothing here is specific to the web beyond how they are carried. The browser holds no token: the center's
// token stays in the web backend, and Cloudflare Access sits in front of both.

/** Stop listening. */
export type UnlistenFn = () => void;

export interface InvokeOptions {
  headers?: Record<string, string>;
  /** Raw request body (sent instead of `args`): the image bytes of `session_attach_bytes`. */
  body?: Uint8Array;
}

/** Where the ui's GraphQL client sends its documents (`packages/ui/api/graphql.ts`). */
export interface GraphqlTarget {
  url: string;
  headers?: Record<string, string>;
}

export interface Transport {
  invoke<T>(cmd: string, args?: Record<string, unknown>, opts?: InvokeOptions): Promise<T>;
  listen<T>(event: string, handler: (payload: T) => void): Promise<UnlistenFn>;
  /** The GraphQL endpoint. Web: the backend's `POST /api/graphql` (it adds the center's token; the browser holds none). */
  graphqlTarget(): Promise<GraphqlTarget>;
  /** The approval screen may resolve (the backend lets `resolveApproval` / `rejectApproval` / `revokeApproval` through). */
  resolvesApprovals?: boolean;
}

/** A failed command. `String(e)` is the backend's message alone, like the string a Tauri `invoke` rejects with. */
export class RpcError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "RpcError";
    this.status = status;
  }
  override toString(): string {
    return this.message;
  }
}

export const RPC_PATH = "/api/rpc/";
export const EVENTS_PATH = "/api/events";

/** Events the browser itself produces (desktop gets them from the OS through Rust). */
const OS_WAKE_EVENT = "bantou://os-wake";
const SESSIONS_CHANGED_EVENT = "bantou://sessions-changed";
const OS_NETWORK_EVENT = "bantou://os-network-changed";

/** Image types the attachment route takes (`packages/center-client` sniffs the same four). */
function sniffImageType(b: Uint8Array): string | undefined {
  const at = (off: number, bytes: number[]) => bytes.every((v, i) => b[off + i] === v);
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (at(0, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (at(0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || at(0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return "image/gif";
  if (b.length >= 12 && at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return "image/webp";
  return undefined;
}

const sessionPath = (session: unknown, tail: string) => `/api/sessions/${encodeURIComponent(String(session ?? ""))}/${tail}`;

/**
 * Commands that are not an RPC: each has its own route (design 5.1). Returns undefined for any other command.
 */
function terminalRequest(cmd: string, args: Record<string, unknown> | undefined, opts: InvokeOptions | undefined): { path: string; headers: Record<string, string>; body: BodyInit } | undefined {
  switch (cmd) {
    case "session_attach_bytes": {
      const { "x-bantou-session": session, ...rest } = opts?.headers ?? {};
      if (!opts?.body) throw new RpcError(0, "画像の body が無い");
      const type = sniffImageType(opts.body);
      if (!type) throw new RpcError(0, "画像の型が違う（png / jpeg / gif / webp のみ）");
      return { path: sessionPath(session, "attachments"), headers: { ...rest, "content-type": type }, body: opts.body as unknown as BodyInit };
    }
    default:
      return undefined;
  }
}

/** 1 回の request の body の上限（中継の 256KiB の手前）。これを越える画像は部分に分けて送る。 */
export const PART_BYTES = 192 * 1024;
const PART_PARALLEL = 3;
const PART_RETRIES = 2;
/** 画像の失敗の文: 理由が無い時は番号つきの定型。 */
export const uploadFailText = (status: number) => `画像を送れなかった（HTTP ${status}）。もう一度付けてください`;

/** body の `error`、無ければ h3 の `data.error`、center の断り `data.errors[0]`。 */
function reasonOf(json: unknown): string | undefined {
  if (!json || typeof json !== "object") return undefined;
  const j = json as { error?: unknown; data?: { error?: unknown; errors?: unknown } };
  if (typeof j.error === "string" && j.error) return j.error;
  if (typeof j.data?.error === "string" && j.data.error) return j.data.error;
  const first = Array.isArray(j.data?.errors) ? j.data.errors[0] : undefined;
  return typeof first === "string" && first ? first : undefined;
}

/** One request and its answer. `image`: a failed answer is explained in words for an upload (reason, or the HTTP number). */
async function send<T>(path: string, headers: Record<string, string>, body: BodyInit, image = false): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: "POST",
      headers,
      body,
      cache: "no-store",
      // An expired Access session answers with a redirect to the login page: keep it visible as an opaque redirect.
      redirect: "manual",
    });
  } catch (e) {
    throw new RpcError(0, `つながらない: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (res.type === "opaqueredirect" || res.status === 401 || res.status === 403) {
    // Not a backend answer: look at the Access session (it reloads the page when it is gone).
    void noteAuthFailure();
  }
  if (res.type === "opaqueredirect") throw new RpcError(0, "ログインが必要");
  const text = await res.text();
  let json: unknown;
  let parsed = true;
  try {
    json = text === "" ? undefined : JSON.parse(text);
  } catch {
    json = undefined;
    parsed = false;
  }
  if (!res.ok) {
    const reason = reasonOf(json);
    // 中継が 256KiB を越える body を断った時（理由の文が無い 413）: 文が長すぎた事を言葉にする（入力欄の文は Composer が残す）
    const tooLong = res.status === 413 && !image ? "文が長すぎて送れなかった（1 回に送れるのは 256KiB まで）。分けて送ってください" : undefined;
    throw new RpcError(res.status, reason ?? tooLong ?? (image ? uploadFailText(res.status) : `HTTP ${res.status}`));
  }
  if (!parsed) {
    // A 2xx that is not JSON is not our backend's answer (the Access login page can come back as a 200): do not hand it on as a value.
    void noteAuthFailure();
    throw new RpcError(res.status, "応答が JSON でない（ログイン画面かもしれない）");
  }
  return json as T;
}

/** A part may be sent again when the answer never came or was a relay / gateway failure (not when the backend refused it). */
const retryable = (e: unknown) => e instanceof RpcError && (e.status === 0 || e.status === 408 || e.status === 413 || e.status === 429 || e.status >= 500);

async function withRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      return await run();
    } catch (e) {
      if (n >= PART_RETRIES || !retryable(e)) throw e;
    }
  }
}

/** An image over PART_BYTES: begin an upload, send the parts (3 at a time, each retried twice), the last one answers like the single route. The session is the one the upload began in. */
async function uploadInParts<T>(session: string, type: string, headers: Record<string, string>, bytes: Uint8Array): Promise<T> {
  const begin = await withRetry(() => send<{ id: string; partSize: number; count: number }>(sessionPath(session, "attachments/uploads"), { ...headers, "content-type": "application/json" }, JSON.stringify({ type, size: bytes.length, partSize: PART_BYTES }), true));
  const base = sessionPath(session, `attachments/uploads/${encodeURIComponent(begin.id)}/parts/`);
  let next = 0;
  let final: unknown;
  let failed: unknown;
  const worker = async () => {
    while (failed === undefined) {
      const i = next++;
      if (i >= begin.count) return;
      const part = bytes.subarray(i * begin.partSize, Math.min(bytes.length, (i + 1) * begin.partSize));
      try {
        const r = await withRetry(() => send<Record<string, unknown>>(base + i, { ...headers, "content-type": "application/octet-stream" }, part as unknown as BodyInit, true));
        if (!("received" in r)) final = r;
      } catch (e) {
        failed ??= e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PART_PARALLEL, begin.count) }, worker));
  if (failed !== undefined) throw failed;
  if (final === undefined) throw new RpcError(0, "画像を送れなかった（最後の応答が無い）。もう一度付けてください");
  return final as T;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>, opts?: InvokeOptions): Promise<T> {
  const term = terminalRequest(cmd, args, opts);
  if (!term && opts?.body) throw new RpcError(0, `${cmd} は body を送れない`);
  if (term) {
    if (opts!.body!.length > PART_BYTES) {
      const { "x-bantou-session": session, ...rest } = opts?.headers ?? {};
      return uploadInParts<T>(String(session ?? ""), term.headers["content-type"]!, rest, opts!.body!);
    }
    return send<T>(term.path, term.headers, term.body, true);
  }
  return send<T>(RPC_PATH + encodeURIComponent(cmd), { "content-type": "application/json", ...opts?.headers }, JSON.stringify(args ?? {}));
}

// One EventSource for every listener (the backend fans the center's events out to all browsers; one stream per tab is enough).
type Handler = (payload: never) => void;
const listeners = new Map<string, Set<Handler>>();
const sourceListeners = new Map<string, (e: MessageEvent) => void>();
let source: EventSource | null = null;
let browserEventsOn = false;

function dispatch(event: string, payload: unknown) {
  for (const h of listeners.get(event) ?? []) h(payload as never);
}

/** Delay before a stream the browser gave up on is opened again (doubles up to the cap; `open` resets it). */
const REOPEN_MIN_MS = 5_000;
const REOPEN_MAX_MS = 60_000;
let reopenDelay = REOPEN_MIN_MS;
let reopenTimer: ReturnType<typeof setTimeout> | null = null;
let reopened = false;

function ensureSource() {
  if (source || reopenTimer) return;
  const es = new EventSource(EVENTS_PATH);
  source = es;
  es.addEventListener("open", () => {
    reopenDelay = REOPEN_MIN_MS;
    // Nothing is replayed to a new stream: a change the backend saw before this stream was open (the first read of the
    // list races with the stream opening) or while it was down has no event. Tell the listeners to read again: the
    // session list the backend caches, and (after a drop) the center itself.
    dispatch(SESSIONS_CHANGED_EVENT, null);
    if (reopened) dispatch(OS_WAKE_EVENT, null);
    reopened = false;
  });
  startSessionWatch(es, () => {
    if (source !== es) return;
    es.close();
    source = null;
    sourceListeners.clear();
    if (listeners.size === 0) return;
    reopened = true;
    reopenTimer = setTimeout(() => {
      reopenTimer = null;
      ensureSource();
    }, reopenDelay);
    reopenDelay = Math.min(reopenDelay * 2, REOPEN_MAX_MS);
  });
  for (const event of listeners.keys()) attach(event);
}

/** Events this file raises itself (the browser's own): not on `GET /api/events`. */
const isLocalEvent = (event: string) => event === OS_WAKE_EVENT || event === OS_NETWORK_EVENT;

function attach(event: string) {
  if (!source || sourceListeners.has(event) || isLocalEvent(event)) return;
  const fn = (e: MessageEvent) => {
    let payload: unknown = null;
    try {
      payload = JSON.parse(e.data as string);
    } catch {
      // a frame that is not JSON carries no payload
    }
    dispatch(event, payload);
  };
  sourceListeners.set(event, fn);
  source.addEventListener(event, fn as EventListener);
}

function onVisible() {
  if (document.visibilityState === "visible") dispatch(OS_WAKE_EVENT, null);
}
const onPageShow = () => dispatch(OS_WAKE_EVENT, null);
const onOnline = () => dispatch(OS_NETWORK_EVENT, null);

function startBrowserEvents() {
  if (browserEventsOn) return;
  browserEventsOn = true;
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("online", onOnline);
}

function stopAll() {
  if (reopenTimer) clearTimeout(reopenTimer);
  reopenTimer = null;
  source?.close();
  source = null;
  sourceListeners.clear();
  if (browserEventsOn) {
    browserEventsOn = false;
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("online", onOnline);
  }
}

async function listen<T>(event: string, handler: (payload: T) => void): Promise<UnlistenFn> {
  let set = listeners.get(event);
  if (!set) listeners.set(event, (set = new Set()));
  set.add(handler as Handler);
  startBrowserEvents();
  if (!isLocalEvent(event)) {
    ensureSource();
    attach(event);
  }
  return () => {
    const s = listeners.get(event);
    s?.delete(handler as Handler);
    if (s && s.size === 0) {
      listeners.delete(event);
      const fn = sourceListeners.get(event);
      if (fn) source?.removeEventListener(event, fn as EventListener);
      sourceListeners.delete(event);
    }
    if (listeners.size === 0) stopAll();
  };
}

export const GRAPHQL_PATH = "/api/graphql";

const httpTransport: Transport = { invoke, listen, graphqlTarget: async () => ({ url: GRAPHQL_PATH }), resolvesApprovals: true };

export const getTransport = (): Transport => httpTransport;
