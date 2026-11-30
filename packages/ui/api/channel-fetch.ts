// A `fetch` for the GraphQL client whose request is made by the host app, not by the webview (desktop: the Rust side).
// Why: a webview whose page is `tauri://localhost` is a secure context, so WKWebView (macOS) blocks its `fetch` to a plain
// `http://` center that is not loopback (mixed content). The host app has no such rule. Only the body and the `accept` of
// the request are handed over: the URL, the Bearer and the other headers are the host app's own (the center in use), so
// this is not a proxy for any URL. No Tauri / Nuxt import: the host app's calls are injected (`ChannelFetchHost`).

/** What the host app sends back for one request, in order: `head`, any number of `chunk`, then `end` (or `failed` at any point). */
export type FetchEvent =
  | { kind: "head"; status: number; contentType: string }
  | { kind: "chunk"; text: string }
  | { kind: "end" }
  | { kind: "failed"; message: string };

export interface ChannelFetchHost {
  /** Start request `id`; `onEvent` receives its events. Resolves (or rejects) when the host's command returns. */
  start(id: number, body: string, accept: string, onEvent: (e: FetchEvent) => void): Promise<void>;
  /** Stop request `id` (closes its connection). Safe to call for a finished one. */
  cancel(id: number): void;
}

const NO_BODY_STATUS = new Set([101, 204, 205, 304]);

function acceptOf(headers: HeadersInit | undefined): string {
  if (!headers) return "application/json";
  return new Headers(headers).get("accept") ?? "application/json";
}

function abortError(): Error {
  const e = new Error("The operation was aborted.");
  e.name = "AbortError";
  return e;
}

export function createChannelFetch(host: ChannelFetchHost): typeof fetch {
  let nextId = 1;
  const encoder = new TextEncoder();

  return ((_url: unknown, init?: RequestInit): Promise<Response> => {
    const signal = init?.signal ?? undefined;
    if (signal?.aborted) return Promise.reject(abortError());
    const id = nextId++;
    const body = typeof init?.body === "string" ? init.body : "";

    return new Promise<Response>((resolve, reject) => {
      let finished = false;
      let headSeen = false;
      // Created before `start`: chunks may arrive before the head's promise has been consumed.
      let ctl!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start: (c) => (ctl = c),
        cancel: () => stop(),
      });

      function stop() {
        if (finished) return;
        finished = true;
        host.cancel(id);
      }
      function fail(message: string) {
        if (finished && headSeen) return;
        finished = true;
        if (!headSeen) reject(new TypeError(message));
        else ctl.error(new TypeError(message));
      }

      signal?.addEventListener(
        "abort",
        () => {
          stop();
          if (!headSeen) reject(abortError());
          else {
            try {
              ctl.error(abortError());
            } catch {
              // already closed
            }
          }
        },
        { once: true },
      );

      const onEvent = (e: FetchEvent) => {
        switch (e.kind) {
          case "head": {
            if (headSeen) return;
            headSeen = true;
            const noBody = NO_BODY_STATUS.has(e.status);
            if (noBody) ctl.close();
            resolve(new Response(noBody ? null : stream, { status: e.status, headers: e.contentType ? { "content-type": e.contentType } : {} }));
            return;
          }
          case "chunk":
            if (headSeen && !finished) ctl.enqueue(encoder.encode(e.text));
            return;
          case "end":
            if (finished) return;
            finished = true;
            if (headSeen) {
              try {
                ctl.close();
              } catch {
                // already closed (no-body status)
              }
            } else reject(new TypeError("応答が無い"));
            return;
          case "failed":
            fail(e.message);
            return;
        }
      };

      host.start(id, body, acceptOf(init?.headers), onEvent).catch((err) => fail(err instanceof Error ? err.message : String(err)));
    });
  }) as typeof fetch;
}
