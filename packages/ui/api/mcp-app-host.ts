// The Host side of one opened MCP App (docs/design/mcp-apps-host.md chapter 6): the AppBridge of ext-apps joined to the Center's
// MCP Apps API. No `~` import and every outside effect is in `deps`, so a test drives it over an in-memory transport.
//
// Creating a host, connecting it and loading the View never call a tool. A tool is called only by `runTool` (the user pressed
// run: origin USER) and by a `tools/call` of the View after the user's consent (origin VIEW). #274: in an App opened by the settings
// button of its connection, the steps of its own screens need no consent (still origin VIEW; docs/adr/0001).
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { McpAppAuthView } from "./mcp-app-auth-view";

import { buildMcpAppCsp, mcpAppHtmlWithCsp } from "./mcp-app-sandbox-util";
import { mcpAppThemeContext, type McpAppHostTheme } from "./mcp-app-theme";
import { isMcpAppAuthFormPath, mcpAppSettingsScreens, mcpAppSettingsStep, mcpAppStatusText, mcpAppViewMayCall, type McpAppCallOrigin, type McpAppCallResult, type McpAppReadResult, type McpAppStatus, type McpAppTool } from "./mcp-app-util";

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

/** #290: how long the link may come after the result. */
export const MCP_APP_PRESS_MS = 5000;
/** #290: how long the word of a press waits for its call, which the Sandbox page sends right after it. */
export const MCP_APP_PRESS_WORD_MS = 1000;
/** #290: how long after the press its call may still answer. */
export const MCP_APP_PRESS_RESULT_MS = 30_000;
/** #290: how long the screen counts as on its way to the form. It is still here after that when the user stopped it or came back. */
export const MCP_APP_LEAVE_MS = 60_000;

/** #290: the http(s) addresses in the structured result of a successful call, as `mcpAppLinkHref` writes them. The text is not read. */
export function mcpAppResultHrefs(result: unknown): ReadonlySet<string> {
  const r = result as { isError?: unknown; structuredContent?: unknown };
  const out = new Set<string>();
  let left = 2000;
  const walk = (v: unknown, depth: number): void => {
    if (--left < 0 || depth > 8) return;
    if (typeof v === "string") {
      const href = mcpAppLinkHref(v);
      if (href) out.add(href);
    } else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x, depth + 1);
  };
  if (!r.isError) walk(r.structuredContent, 0);
  return out;
}

/**
 * `_meta.ui.csp` of the UI resource (undefined = the restrictive default). `meta` is what the Center answers as `resource.meta`:
 * the content of `_meta.ui` itself (`{ csp, permissions, domain, prefersBorder }`), not wrapped in `ui` again.
 */
export function mcpAppResourceCsp(meta: unknown): unknown {
  return meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>).csp : undefined;
}

/** Where a URL the View asks for is opened: the default browser (`ui/open-link`), or the app's own auth view (`auth-webview/open`). */
export type McpAppLinkTarget = "browser" | "auth";

/**
 * The Host's own extension for the auth view. The capability `experimental["auth-webview"] = { available }` is always shown by the desktop and never by the Web (#286);
 * `auth-webview/open { id, url }` and `auth-webview/close { id }` answer `{}`. There is no fallback to the default browser.
 */
export const MCP_APP_AUTH_WEBVIEW = "auth-webview";
/** The id is the View's own name of one open: a string that is not empty, at most this long. */
export const MCP_APP_AUTH_ID_MAX = 128;
const AuthOpenRequest = z.object({ method: z.literal("auth-webview/open"), params: z.object({ id: z.string(), url: z.string() }) });
const AuthCloseRequest = z.object({ method: z.literal("auth-webview/close"), params: z.object({ id: z.string() }) });
// One fixed text for every refusal: nothing of the shell (a window label, an owner) reaches the View.
const AUTH_REFUSED = "認可用の窓を開けない";

export interface McpAppHostDeps {
  callTool(appSessionId: string, callId: string, name: string, args: unknown, origin: McpAppCallOrigin): Promise<McpAppCallResult>;
  readResource(appSessionId: string, uri: string): Promise<McpAppReadResult>;
  cancel(appSessionId: string, callId: string): Promise<unknown>;
  close(appSessionId: string): Promise<unknown>;
  /**
   * Asked once per tool for this app session, before the first `tools/call` of the View. `signal` (#268) is aborted when no
   * request of the View waits for this consent any more (timed out or cancelled): the consent is to leave the screen.
   */
  confirmViewTool(name: string, args: unknown, signal?: AbortSignal): Promise<boolean>;
  /** Asked every time, with the URL shown. `target` says where it will be opened. `signal`: aborted when the View's request ended (#268). */
  confirmOpenLink(href: string, target: McpAppLinkTarget, signal?: AbortSignal): Promise<boolean>;
  openExternal(href: string): Promise<unknown>;
  /**
   * #290: the auth form of a registration, where the screen itself goes with no consent (the web). Used only in a settings App:
   * a press of the user inside the View makes it call one tool of its own screens, that call succeeds, and the very next `ui/open-link`
   * is an address that was in its result. `page` must know the address too: the center answers only for a form of this connection that it
   * relayed to this App. Everything else is asked for as before.
   */
  authForm?: {
    /** Milliseconds, never going back. */
    now(): number;
    page(appSessionId: string, href: string): Promise<string | null>;
    /** Goes to the form in this tab. */
    go(path: string): void;
  };
  /** The app's own auth view. Absent = this shell has none: `auth-webview/open` is then an error, before any consent. */
  authView?: Pick<McpAppAuthView, "open" | "close">;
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
  /**
   * #274: the name of the direct entry point, when the user opened this App by the settings button of its connection and the declaration
   * was checked against the answer of the open. Given by the Host's caller only: nothing the View sends sets it.
   */
  settingsEntry?: string;
  platform: "web" | "desktop";
  hostVersion?: string;
  locale?: string;
  /** #269: the theme of the screen at the open, given as the standard `theme` and `styles.variables` of the host context. */
  theme?: McpAppHostTheme;
}

export interface McpAppHost {
  /**
   * #290: the `tools/call` of this request id comes with a press of the user inside the View (said by the Sandbox page, not by the View).
   * `press`: the number of that press, from 1 up. A page that gives none is an older one: its word is not taken.
   */
  userPressed(requestId: unknown, press: unknown): void;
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
  /**
   * #269: the theme of the screen changed. The View is told by the standard `ui/notifications/host-context-changed`, with only the
   * keys that changed (the same theme again sends nothing). Before `connect` it is only kept; after `close` it does nothing.
   */
  setTheme(theme: McpAppHostTheme): void;
  /** ui/resource-teardown → the bridge is closed → `dropView` (the iframe is dropped) → mcpAppClose. Safe to call twice. */
  close(): Promise<void>;
}

const TEARDOWN_TIMEOUT_MS = 1500;

type HostContext = Parameters<AppBridge["setHostContext"]>[0];

/** A v4 UUID. `crypto.randomUUID` is missing outside a secure context (a Web shell over plain HTTP); `getRandomValues` is not. */
function makeCallId(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function createMcpAppHost(opts: McpAppHostOptions, deps: McpAppHostDeps): McpAppHost {
  const { appSessionId } = opts;
  const csp = mcpAppResourceCsp(opts.resource.meta);
  const policy = buildMcpAppCsp(csp);
  const newCallId = deps.newCallId ?? makeCallId;
  let initialized = false;
  let closed = false;
  let resourceSent = false;
  let running: string | null = null;
  // #274: the run the user cancelled. An answer that still comes for it binds no screen.
  let cancelledRun: string | null = null;
  const consented = new Set<string>();
  // #290: what one press of the user may still open: the addresses in the result of the one call it made, for a short time and once.
  // Any other call, any link, a failure, a cancel and the close take it away.
  let grant: { hrefs: ReadonlySet<string>; until: number } | null = null;
  let word: { id: unknown; press: number; at: number } | null = null;
  let usedPress = 0;
  // #290: the screen is on its way to the form (the page may be slow to come). A call of the View in this time, such as its next question for
  // the status, would be a later act to the center, which takes away what it gave for this form. It is refused here and not sent.
  let leavingUntil = -Infinity;
  const notLeaving = () => {
    if (deps.authForm && deps.authForm.now() < leavingUntil) throw new Error("認証の画面へ移っている");
  };
  let acts = 0;
  /** Another act begins: what the press before it opened is over, also for a call that has not answered yet. */
  const nextAct = () => {
    grant = null;
    return ++acts;
  };
  const settingsEntry = opts.settingsEntry === undefined ? undefined : opts.tools?.find((t) => t.name === opts.settingsEntry);
  const settingsScreens = new Set(settingsEntry ? mcpAppSettingsScreens(settingsEntry) : []);
  // The consent in progress of each tool: the requests of the View that wait for it are counted (#268).
  interface Asking { result: Promise<boolean>; waiters: number; stop: AbortController }
  const asking = new Map<string, Asking>();

  // No `message` / `updateModelContext` / `downloadFile` / `sampling`: the settings screen has no conversation. The host context
  // carries nothing of the connection (no settings, key or session). #269: it carries the theme of the screen (colors only).
  const baseContext: HostContext = { displayMode: "inline", availableDisplayModes: ["inline"], platform: opts.platform, ...(opts.locale ? { locale: opts.locale } : {}) };
  // The whole context is kept here: AppBridge.setHostContext replaces its own with what it is given and notifies the difference.
  let hostContext: HostContext = { ...baseContext, ...mcpAppThemeContext(opts.theme) };
  let connected = false;
  // #286: the Web has no auth view and says nothing of it, so a View may use the standard `ui/open-link`. The desktop always says
  // whether it has one: `false` means "no fallback".
  const authCapability = opts.platform === "web" && !deps.authView ? {} : { [MCP_APP_AUTH_WEBVIEW]: { available: !!deps.authView } };
  const bridge = new AppBridge(
    null,
    { name: "bantou", version: opts.hostVersion ?? "0" },
    { openLinks: {}, serverTools: {}, serverResources: {}, logging: {}, experimental: authCapability },
    { hostContext },
  );

  const fail = (status: McpAppStatus): never => {
    deps.onStatus?.(status);
    throw new Error(mcpAppStatusText(status));
  };
  const open = () => {
    if (closed) throw new Error(mcpAppStatusText("CLOSED"));
  };

  // #268: a request of the View that timed out or was cancelled (`notifications/cancelled` aborts its signal) runs nothing more.
  const WITHDRAWN = "要求は取り下げられた";
  const withdrawn = (signal?: AbortSignal) => {
    if (signal?.aborted) throw new Error(WITHDRAWN);
  };
  /**
   * The consent for one tool, shared by the requests that ask for it at the same time. A request whose signal is aborted stops
   * waiting at once; when the last one stops, the consent itself is withdrawn (`stop`), so a press that comes later consents to
   * nothing and calls nothing.
   */
  function consent(name: string, args: unknown, signal?: AbortSignal): Promise<boolean> {
    withdrawn(signal);
    let a = asking.get(name);
    if (!a) {
      const stop = new AbortController();
      const made: Asking = { waiters: 0, stop, result: Promise.resolve(false) };
      made.result = deps.confirmViewTool(name, args, stop.signal).finally(() => {
        if (asking.get(name) === made) asking.delete(name);
      });
      asking.set(name, made);
      a = made;
    }
    const mine = a;
    mine.waiters++;
    if (!signal) return mine.result;
    return new Promise<boolean>((resolve, reject) => {
      const onAbort = () => {
        if (--mine.waiters === 0) {
          if (asking.get(name) === mine) asking.delete(name);
          mine.stop.abort();
        }
        reject(new Error(WITHDRAWN));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      mine.result.then(
        (ok) => {
          signal.removeEventListener("abort", onAbort);
          resolve(ok);
        },
        (e) => {
          signal.removeEventListener("abort", onAbort);
          reject(e);
        },
      );
    });
  }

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
    const mine = nextAct();
    const at = deps.authForm?.now() ?? 0;
    // One press, one call, whatever the call is and however it ends: a second call of the same press may be the View's own.
    const fresh = !!word && extra?.requestId === word.id && at - word.at <= MCP_APP_PRESS_WORD_MS && word.press > usedPress;
    if (word && fresh) usedPress = word.press;
    word = null;
    // The user presses something in the View that is still shown (a cancel, for one): this is the later act.
    if (fresh) leavingUntil = -Infinity;
    notLeaving();
    const known = opts.tools?.find((t) => t.name === name);
    if (known && !mcpAppViewMayCall(known)) throw new Error(mcpAppStatusText("FORBIDDEN"));
    const settingsStep = !!known && !!settingsEntry && mcpAppSettingsStep(settingsEntry, settingsScreens, known, args);
    if (!settingsStep && !consented.has(name)) {
      if (!(await consent(name, args, extra?.signal))) throw new Error("利用者が実行を許可しなかった");
      // The request ended right after the yes: nothing is called for it, so the yes is not kept for the next call either.
      withdrawn(extra?.signal);
      consented.add(name);
    }
    open();
    // The listener below is not told of an abort that already happened: checked here, before anything is called.
    withdrawn(extra?.signal);
    notLeaving(); // the consent may have taken the time in which another link went
    const callId = newCallId();
    const onAbort = () => void deps.cancel(appSessionId, callId).catch(() => {});
    extra?.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const r = await deps.callTool(appSessionId, callId, name, args, "VIEW");
      if (r.status !== "OK") fail(r.status);
      if (!r.result || typeof r.result !== "object") fail("PROTOCOL");
      const now = deps.authForm?.now() ?? 0;
      if (fresh && settingsStep && !closed && mine === acts && !extra?.signal?.aborted && now - at <= MCP_APP_PRESS_RESULT_MS) grant = { hrefs: mcpAppResultHrefs(r.result), until: now + MCP_APP_PRESS_MS };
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

  bridge.onopenlink = async (params, extra) => {
    open();
    const granted = grant;
    const mine = nextAct(); // one press, one link, whatever it is
    const href = mcpAppLinkHref(params?.url);
    if (!href) return { isError: true };
    if (granted && deps.authForm && deps.authForm.now() <= granted.until && granted.hrefs.has(href)) {
      const path = await deps.authForm.page(appSessionId, href).catch(() => null);
      if (closed || extra?.signal?.aborted) return { isError: true };
      // Another act, or the end of the time, while the center was asked: the answer is late and opens nothing by itself.
      if (mine === acts && deps.authForm.now() <= granted.until && isMcpAppAuthFormPath(path)) {
        deps.authForm.go(path);
        leavingUntil = deps.authForm.now() + MCP_APP_LEAVE_MS;
        return {};
      }
    }
    // An ordinary link always goes to the default browser, also where an auth view exists.
    if (!(await deps.confirmOpenLink(href, "browser", extra?.signal))) return { isError: true };
    // #268: the View's request ended while the consent was open: nothing is opened.
    if (closed || extra?.signal?.aborted) return { isError: true };
    try {
      await deps.openExternal(href);
      return {};
    } catch {
      return { isError: true };
    }
  };

  // The auth view. Each open takes a number; a consent that ends after a later open or after a close of its id opens nothing.
  // This path never reaches `openExternal`. The result of a tool is not looked at here: the window is closed by the View's
  // close, by a later open, or by the end of the request (the owner of `authView` ends it).
  let authTurn = 0;
  let authLatest: string | null = null;
  const authId = (v: unknown): string | null => (typeof v === "string" && v.length > 0 && v.length <= MCP_APP_AUTH_ID_MAX ? v : null);
  bridge.setRequestHandler(AuthOpenRequest, async (req, extra) => {
    open();
    const authView = deps.authView;
    if (!authView) throw new McpError(ErrorCode.InvalidRequest, AUTH_REFUSED);
    const id = authId(req.params.id);
    const href = mcpAppLinkHref(req.params.url);
    if (!id || !href) throw new McpError(ErrorCode.InvalidParams, AUTH_REFUSED);
    const mine = ++authTurn;
    authLatest = id;
    if (!(await deps.confirmOpenLink(href, "auth", extra?.signal))) throw new McpError(ErrorCode.InvalidRequest, AUTH_REFUSED);
    if (closed || mine !== authTurn || extra?.signal?.aborted) throw new McpError(ErrorCode.InvalidRequest, AUTH_REFUSED);
    try {
      await authView.open(id, href);
    } catch {
      throw new McpError(ErrorCode.InternalError, AUTH_REFUSED);
    }
    return {};
  });
  bridge.setRequestHandler(AuthCloseRequest, async (req) => {
    const id = authId(req.params.id);
    if (!id) throw new McpError(ErrorCode.InvalidParams, AUTH_REFUSED);
    // Only the id of the latest open closes anything; an old, unknown or repeated id is answered and nothing is done.
    if (id === authLatest) {
      authLatest = null;
      authTurn++;
      deps.authView?.close(id);
    }
    return {};
  });

  return {
    bridge,
    policy,
    userPressed(requestId, press) {
      word = deps.authForm && typeof press === "number" && Number.isSafeInteger(press) ? { id: requestId, press, at: deps.authForm.now() } : null;
    },
    get initialized() {
      return initialized;
    },
    get closed() {
      return closed;
    },
    async connect(transport) {
      await bridge.connect(transport);
      connected = true;
      // A theme that changed while the transport was not connected yet (nothing is sent when it did not change).
      if (!closed) bridge.setHostContext(hostContext);
    },
    setTheme(theme) {
      if (closed) return;
      hostContext = { ...baseContext, ...mcpAppThemeContext(theme) };
      // A notification needs the transport: before `connect` the context is only kept, and `connect` gives it to the bridge.
      if (connected) bridge.setHostContext(hostContext);
    },
    async runTool(name, args) {
      open();
      if (!initialized) throw new Error("UI の準備がまだ終わっていない");
      if (running) throw new Error("実行中の呼び出しがある");
      nextAct();
      leavingUntil = -Infinity;
      const callId = newCallId();
      running = callId;
      try {
        await bridge.sendToolInput({ arguments: args });
        const r = await deps.callTool(appSessionId, callId, name, args, "USER");
        if (closed) return r;
        // #274: before the View gets the answer, the screens it links to are bound to this App.
        if (r.status === "OK" && callId !== cancelledRun && settingsEntry?.name === name) for (const u of mcpAppSettingsScreens(settingsEntry, r.result)) settingsScreens.add(u);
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
      if (!running || closed) return;
      nextAct();
      cancelledRun = running;
      await deps.cancel(appSessionId, running);
    },
    async close() {
      if (closed) return;
      closed = true;
      nextAct();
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
