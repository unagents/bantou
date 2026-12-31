// The Host side of one opened MCP App (docs/design/mcp-apps-host.md chapter 6): the AppBridge of ext-apps joined to the Center's
// MCP Apps API. No `~` import and every outside effect is in `deps`, so a test drives it over an in-memory transport.
//
// Creating a host, connecting it and loading the View never call a tool. A tool is called only by `runTool` (the user pressed
// run: origin USER) and by a `tools/call` of the View after the user's consent (origin VIEW).
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

import { buildMcpAppCsp, mcpAppHtmlWithCsp } from "./mcp-app-sandbox-util";
import { mcpAppStatusText, mcpAppViewMayCall, type McpAppCallOrigin, type McpAppCallResult, type McpAppReadResult, type McpAppStatus, type McpAppTool } from "./mcp-app-util";

export const MCP_APP_MIN_HEIGHT = 80;
export const MCP_APP_MAX_HEIGHT = 800;
/** The height the Host gives the View for a `size-changed` (only the height, within limits). null = not a usable number. */
export const mcpAppHeight = (h: unknown): number | null =>
  typeof h === "number" && Number.isFinite(h) && h >= 0 ? Math.min(MCP_APP_MAX_HEIGHT, Math.max(MCP_APP_MIN_HEIGHT, Math.ceil(h))) : null;

/** The URL a View may ask to open: http / https only, without credentials. null = refused. */
export function mcpAppLinkHref(url: unknown): string | null {
  if (typeof url !== "string" || url.length > 2048) return null;
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * `_meta.ui.csp` of the UI resource (undefined = the restrictive default). `meta` is what the Center answers as `resource.meta`:
 * the content of `_meta.ui` itself (`{ csp, permissions, domain, prefersBorder }`), not wrapped in `ui` again.
 */
export function mcpAppResourceCsp(meta: unknown): unknown {
  return meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>).csp : undefined;
}

/** Where a link the View asks for is opened: the default browser, or the app's own auth view (an App opened for an auth request). */
export type McpAppLinkTarget = "browser" | "auth";

export interface McpAppHostDeps {
  callTool(appSessionId: string, callId: string, name: string, args: unknown, origin: McpAppCallOrigin): Promise<McpAppCallResult>;
  readResource(appSessionId: string, uri: string): Promise<McpAppReadResult>;
  cancel(appSessionId: string, callId: string): Promise<unknown>;
  close(appSessionId: string): Promise<unknown>;
  /** Asked once per tool for this app session, before the first `tools/call` of the View. */
  confirmViewTool(name: string, args: unknown): Promise<boolean>;
  /** Asked every time, with the URL shown. `target` says where it will be opened. */
  confirmOpenLink(href: string, target: McpAppLinkTarget): Promise<boolean>;
  openExternal(href: string): Promise<unknown>;
  /** Opens the URL in the app's own auth view. Absent = this shell has none: an auth request's link is then an error. */
  openAuthView?(href: string): Promise<unknown>;
  /** Called on close after ui/resource-teardown and before `close`: the iframe is dropped here (chapter 6). */
  dropView?(): void | Promise<void>;
  onHeight?(px: number): void;
  onInitialized?(): void;
  /** `notifications/message` of the View: shown in development only, never sent to the Center. */
  onLog?(level: string, data: unknown): void;
  /** A status other than OK that the Center answered (STALE / CLOSED = open again). */
  onStatus?(status: McpAppStatus): void;
  newCallId?(): string;
}

export interface McpAppHostOptions {
  appSessionId: string;
  resource: { html: string; meta?: unknown };
  /** The tools of the connection, when known: a tool the View may not call is refused before the consent. */
  tools?: McpAppTool[];
  platform: "web" | "desktop";
  /** The App was opened for an auth request: its links go to the auth view, never to the default browser. */
  authRequest?: boolean;
  hostVersion?: string;
  locale?: string;
}

export interface McpAppHost {
  readonly bridge: AppBridge;
  /** The Content-Security-Policy of the View (also the `csp` query of the sandbox URL). */
  readonly policy: string;
  readonly initialized: boolean;
  readonly closed: boolean;
  /** Starts listening. The resource goes to the Sandbox when it says it is ready. */
  connect(transport: Transport): Promise<void>;
  /** The user pressed run: tool-input → the Center → tool-result (or tool-cancelled). */
  runTool(name: string, args: Record<string, unknown>): Promise<McpAppCallResult>;
  /** Cancels the run in progress, if any. */
  cancelRun(): Promise<void>;
  /** ui/resource-teardown → the bridge is closed → `dropView` (the iframe is dropped) → mcpAppClose. Safe to call twice. */
  close(): Promise<void>;
}

const TEARDOWN_TIMEOUT_MS = 1500;

export function createMcpAppHost(opts: McpAppHostOptions, deps: McpAppHostDeps): McpAppHost {
  const { appSessionId } = opts;
  const csp = mcpAppResourceCsp(opts.resource.meta);
  const policy = buildMcpAppCsp(csp);
  const newCallId = deps.newCallId ?? (() => crypto.randomUUID());
  let initialized = false;
  let closed = false;
  let resourceSent = false;
  let running: string | null = null;
  const consented = new Set<string>();
  const asking = new Map<string, Promise<boolean>>();

  // No `message` / `updateModelContext` / `downloadFile` / `sampling`: the settings screen has no conversation. The host context
  // carries nothing of the connection (no settings, key or session).
  const bridge = new AppBridge(
    null,
    { name: "bantou", version: opts.hostVersion ?? "0" },
    { openLinks: {}, serverTools: {}, serverResources: {}, logging: {} },
    { hostContext: { displayMode: "inline", availableDisplayModes: ["inline"], platform: opts.platform, ...(opts.locale ? { locale: opts.locale } : {}) } },
  );

  const fail = (status: McpAppStatus): never => {
    deps.onStatus?.(status);
    throw new Error(mcpAppStatusText(status));
  };
  const open = () => {
    if (closed) throw new Error(mcpAppStatusText("CLOSED"));
  };

  bridge.onsandboxready = () => {
    if (resourceSent || closed) return;
    resourceSent = true;
    // `permissions` is never sent: the first version grants none (no `allow` attribute).
    void bridge.sendSandboxResourceReady({ html: mcpAppHtmlWithCsp(opts.resource.html, policy) });
  };
  bridge.oninitialized = () => {
    initialized = true;
    deps.onInitialized?.();
  };
  bridge.onsizechange = (params) => {
    const h = mcpAppHeight(params?.height);
    if (h !== null) deps.onHeight?.(h);
  };
  bridge.onloggingmessage = (params) => deps.onLog?.(String(params?.level), params?.data);
  bridge.onrequestdisplaymode = async () => ({ mode: "inline" });

  bridge.oncalltool = async (params, extra) => {
    open();
    const name = String(params.name);
    const args = params.arguments ?? {};
    const known = opts.tools?.find((t) => t.name === name);
    if (known && !mcpAppViewMayCall(known)) throw new Error(mcpAppStatusText("FORBIDDEN"));
    if (!consented.has(name)) {
      let ask = asking.get(name);
      if (!ask) {
        ask = deps.confirmViewTool(name, args).finally(() => asking.delete(name));
        asking.set(name, ask);
      }
      if (!(await ask)) throw new Error("利用者が実行を許可しなかった");
      consented.add(name);
    }
    open();
    const callId = newCallId();
    const onAbort = () => void deps.cancel(appSessionId, callId).catch(() => {});
    extra?.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const r = await deps.callTool(appSessionId, callId, name, args, "VIEW");
      if (r.status !== "OK") fail(r.status);
      if (!r.result || typeof r.result !== "object") fail("PROTOCOL");
      return r.result as never;
    } finally {
      extra?.signal?.removeEventListener("abort", onAbort);
    }
  };

  bridge.onreadresource = async (params) => {
    open();
    const r = await deps.readResource(appSessionId, String(params.uri));
    if (r.status !== "OK") fail(r.status);
    if (!r.result || typeof r.result !== "object") fail("PROTOCOL");
    return r.result as never;
  };

  bridge.onopenlink = async (params) => {
    open();
    const href = mcpAppLinkHref(params?.url);
    if (!href) return { isError: true };
    const target: McpAppLinkTarget = opts.authRequest ? "auth" : "browser";
    // An auth request never falls back to the default browser: a shell without an auth view answers an error, before any consent.
    const openAuthView = deps.openAuthView;
    if (target === "auth" && !openAuthView) return { isError: true };
    if (!(await deps.confirmOpenLink(href, target))) return { isError: true };
    try {
      if (target === "auth" && openAuthView) await openAuthView(href);
      else await deps.openExternal(href);
      return {};
    } catch {
      return { isError: true };
    }
  };

  return {
    bridge,
    policy,
    get initialized() {
      return initialized;
    },
    get closed() {
      return closed;
    },
    connect: (transport) => bridge.connect(transport),
    async runTool(name, args) {
      open();
      if (!initialized) throw new Error("UI の準備がまだ終わっていない");
      if (running) throw new Error("実行中の呼び出しがある");
      const callId = newCallId();
      running = callId;
      try {
        await bridge.sendToolInput({ arguments: args });
        const r = await deps.callTool(appSessionId, callId, name, args, "USER");
        if (closed) return r;
        if (r.status === "OK" && r.result && typeof r.result === "object") await bridge.sendToolResult(r.result as never);
        else {
          if (r.status !== "OK") deps.onStatus?.(r.status);
          await bridge.sendToolCancelled({ reason: mcpAppStatusText(r.status === "OK" ? "PROTOCOL" : r.status) });
        }
        return r;
      } catch (e) {
        if (!closed) await bridge.sendToolCancelled({ reason: "呼び出しに失敗した" }).catch(() => {});
        throw e;
      } finally {
        running = null;
      }
    },
    async cancelRun() {
      if (running && !closed) await deps.cancel(appSessionId, running);
    },
    async close() {
      if (closed) return;
      closed = true;
      if (initialized) {
        try {
          await bridge.teardownResource({}, { timeout: TEARDOWN_TIMEOUT_MS });
        } catch {
          // a View that does not answer is discarded all the same
        }
      }
      try {
        await bridge.close();
      } catch {
        // already closed
      }
      try {
        await deps.dropView?.();
      } catch {
        // the Center is told to close all the same
      }
      try {
        await deps.close(appSessionId);
      } catch {
        // the Center closes the connection by its own idle limit
      }
    },
  };
}
