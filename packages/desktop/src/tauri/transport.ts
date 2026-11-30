import { Channel, invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";

// The only place that talks to Tauri's command / event IPC. Command names, event names and payload types are the
// contract shared with the Rust side (and with the e2e mock); a transport only carries them.

/** Stop listening. */
export type UnlistenFn = () => void;

export interface InvokeOptions {
  headers?: Record<string, string>;
  /** Raw request body (sent instead of `args`). */
  body?: Uint8Array;
}

/** Where the ui's GraphQL client sends its documents (`packages/ui/api/graphql.ts`). */
export interface GraphqlTarget {
  url: string;
  headers?: Record<string, string>;
}

/** The host-app side of the GraphQL client's `fetch` (`packages/ui/api/channel-fetch.ts`): the Rust commands `center_graphql_fetch` / `center_graphql_cancel`. */
export interface GraphqlHost {
  start(id: number, body: string, accept: string, onEvent: (e: GraphqlFetchEvent) => void): Promise<void>;
  cancel(id: number): void;
}

/** Mirror of `src-tauri/src/center_graphql.rs::FetchEvent`. */
export type GraphqlFetchEvent =
  | { kind: "head"; status: number; contentType: string }
  | { kind: "chunk"; text: string }
  | { kind: "end" }
  | { kind: "failed"; message: string };

export interface Transport {
  invoke<T>(cmd: string, args?: Record<string, unknown>, opts?: InvokeOptions): Promise<T>;
  listen<T>(event: string, handler: (payload: T) => void): Promise<UnlistenFn>;
  /** Where the GraphQL client sends. Desktop: a placeholder URL (the Rust side picks the center in use and adds its Bearer, see `graphqlHost`). */
  graphqlTarget(): Promise<GraphqlTarget>;
  /** Set: the GraphQL requests are made by the host app (Rust), not by the webview's `fetch`. */
  graphqlHost?: GraphqlHost;
}

/** Not a URL the webview ever fetches: the request goes to the Rust command, which sends it to `<center origin>/graphql`. */
const GRAPHQL_HOST_URL = "center://graphql";

const tauriTransport: Transport = {
  invoke: <T>(cmd: string, args?: Record<string, unknown>, opts?: InvokeOptions) =>
    opts?.headers
      ? tauriInvoke<T>(cmd, opts.body ?? args, { headers: opts.headers })
      : tauriInvoke<T>(cmd, opts?.body ?? args),
  listen: (event, handler) => tauriListen(event, (e) => handler(e.payload as never)),
  graphqlTarget: async () => ({ url: GRAPHQL_HOST_URL }),
  graphqlHost: {
    start: (id, body, accept, onEvent) => {
      const onEventChannel = new Channel<GraphqlFetchEvent>();
      onEventChannel.onmessage = onEvent;
      return tauriInvoke<void>("center_graphql_fetch", { id, body, accept, onEvent: onEventChannel });
    },
    cancel: (id) => void tauriInvoke("center_graphql_cancel", { id }).catch(() => undefined),
  },
};

export const getTransport = (): Transport => tauriTransport;
