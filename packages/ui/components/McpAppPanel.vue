<script setup lang="ts">
// The MCP Apps of the saved connections (docs/design/mcp-apps-host.md chapters 6 and 7): list the tools of a connection, open the UI
// of a tool in the sandbox iframe, run the tool. Nothing is asked of the Center until the user presses a button, and listing and
// opening never call a tool: a tool is called by the run button (origin USER) or by the View after the user's consent (origin VIEW).
import { getPlatform } from "~/tauri";

import { openExternalUrl } from "../api";
import { createMcpAppAskQueue, type McpAppAsk } from "../api/mcp-app-ask";
import { createMcpAppAuthView } from "../api/mcp-app-auth-view";
import { createMcpAppLists, mcpAppDirectStillDeclared, mcpAppOnce } from "../api/mcp-app-direct";
import { createMcpAppHost, MCP_APP_MIN_HEIGHT, type McpAppHost } from "../api/mcp-app-host";
import { readMcpAppTheme } from "../api/mcp-app-theme";
import { MCP_APP_NO_SANDBOX_TEXT, mcpAppSandboxSrc } from "../api/mcp-app-sandbox-util";
import { mcpAppFrameTransport } from "../api/mcp-app-transport";
import type { McpAppSettled } from "../api/mcp-app-settled";
import { withMcpAppSettled, createMcpAppAuthOnce } from "../api/mcp-app-settled-deps";
import { mcpAppArgsForConfirm, mcpAppDirectEntry } from "../api/mcp-app-util";
import {
  callMcpAppTool,
  cancelMcpAppCall,
  closeMcpApp,
  fetchMcpAppTools,
  mcpAppAuthPage,
  MCP_APP_TOOL_KIND_TEXT,
  mcpAppListKind,
  mcpAppStatusText,
  mcpAppToolKind,
  openMcpApp,
  readMcpAppResource,
  type McpAppTool,
  type McpAppToolsResult,
} from "../api/mcp-apps";
import { parseServersText } from "../composables/sessionInstructions";

const props = defineProps<{
  idPrefix: string;
  /** The session whose effective connections are used. Absent = the Center-wide settings. */
  session?: string | null;
  /** The form's text of the extra MCP servers: only the names are taken from it (the Center uses what is saved). */
  serversText: string;
  /** The id of the caller's request an App is opened for (an auth request). Absent = a normal panel: nothing is observed. */
  authRequestId?: string | null;
  /**
   * #261: read the tools of every saved connection when the panel is shown and when the saved connections change (initialize +
   * tools/list only, no tool is called), so the caller can tell which connection declares a direct entry point. Absent = nothing is read
   * until the user presses the list button.
   */
  directEntries?: boolean;
  /**
   * #265: the caller draws the connections itself (the MCPツール tab): the list of connections and tools is not drawn here (the tools are
   * still read, see directEntries), and the opened View is a screen of the caller's dialog (the caller hides its own list while appOpen),
   * without the arguments and the run button. No layer and no second dialog: the View is in the flow, as tall as it reports.
   */
  screen?: boolean;
}>();
// The end of the request named by authRequestId, once: requestId and outcome only.
const emit = defineEmits<{ settled: [notice: McpAppSettled] }>();
// One end per auth request: the same id is not observed twice in this panel (a bounded memory of the newest ids).
const beginAuth = createMcpAppAuthOnce();

const names = computed(() => {
  const r = parseServersText(props.serversText);
  return "value" in r && r.value ? Object.keys(r.value) : [];
});
const target = (name: string) => (props.session ? { session: props.session, name } : { name });

// ---- the list (chapter 7)
interface ListState { loading: boolean; result?: McpAppToolsResult | null; error?: string }
// A Map: a connection may have any saved name (`__proto__`, `constructor`), which an object would mix with its inherited keys.
const lists = reactive(new Map<string, ListState>());

// The newest read of each connection wins, and an answer for a connection that is no longer listed is dropped (api/mcp-app-direct.ts).
const listReads = createMcpAppLists(lists, (name) => fetchMcpAppTools(target(name)));
const loadTools = (name: string) => listReads.load(name);

// ---- the direct entry points (#261): each answer is kept under its own connection name (with its configHash), and reading calls no tool.
function loadDirect() {
  if (!props.directEntries) return;
  void listReads.loadAll(names.value);
}
watch([() => props.serversText, () => props.directEntries], loadDirect, { immediate: true });
/** The declared direct entry point of a connection, once its tools are read: null = none, not allowed, not read, or more than one. */
const directTool = (name: string): McpAppTool | null => {
  const r = lists.get(name)?.result;
  return r?.status === "OK" ? mcpAppDirectEntry(r.tools) : null;
};
/** The settings button of a connection: opens the declared tool's UI, then runs the tool once after the initialization. */
async function openDirect(name: string) {
  // The list as it is at the press: the open is checked against this one, not against a list read while the open waits.
  const at = lists.get(name)?.result;
  const t = at?.status === "OK" ? mcpAppDirectEntry(at.tools) : null;
  if (at && t && !opening.value) await openApp(name, t, at);
}
defineExpose({ directTool, openDirect, directBusy: () => !!opening.value, appOpen: () => !!opened.value });
const listKind = (s: ListState) => (s.error ? "error" : s.result === null ? "absent" : s.result ? mcpAppListKind(s.result.status) : "");
const listText = (s: ListState) =>
  s.error ? `取得に失敗した: ${s.error}` : s.result === null ? "つないでいる center は UI の表示に対応していない" : s.result ? mcpAppStatusText(s.result.status) : "";

// ---- one opened app
interface Opened { server: string; tool: McpAppTool; appSessionId: string; height: number; ready: boolean }
const opened = ref<Opened | null>(null);
const frame = ref<HTMLIFrameElement | null>(null);
// #269: where the View is shown (the root element of this panel). The background drawn behind it is read from here upward.
const instance = getCurrentInstance();
const placement = (): Element | null => {
  const el = instance?.proxy?.$el as Node | null | undefined;
  return el instanceof Element ? el : (el?.parentElement ?? null);
};
const opening = ref<string | null>(null);
const openError = ref("");
const noSandbox = ref(false);
const argsText = ref("{}");
const running = ref(false);
const runNote = ref("");
let host: McpAppHost | null = null;
let generation = 0;
// The close in progress: a later close waits for it, so the old view is dropped in order and a new one is not cleared by it.
let closing: Promise<void> = Promise.resolve();

// The consent the Host asks for (a tool the View wants to call, a link it wants to open): shown in the panel, one at a time.
// The request on screen is never replaced (a later one waits its turn), and a press answers only the request it was drawn for:
// the id is read from the DOM the user pressed, so a request that arrives just before the press cannot take the consent.
const ask = ref<McpAppAsk | null>(null);
const asks = createMcpAppAskQueue((a) => {
  ask.value = a;
});
// #268: `signal` is the View's request the consent is for; when that request ends (timed out, cancelled) the consent leaves the screen.
const confirm = (kind: McpAppAsk["kind"], text: string, detail: string, signal?: AbortSignal) => asks.request(kind, text, detail, signal);
// #268: the consent is drawn above the View; the modal may be scrolled past it, so each new one is scrolled into sight.
const askEl = ref<HTMLElement | null>(null);
watch(
  () => ask.value?.id,
  async (id) => {
    if (id === undefined) return;
    await nextTick();
    askEl.value?.scrollIntoView?.({ block: "center" });
  },
);
function answer(e: Event, ok: boolean) {
  const el = e.target instanceof Element ? e.target.closest("[data-ask-id]") : null;
  const id = Number(el?.getAttribute("data-ask-id"));
  if (Number.isInteger(id)) asks.answer(id, ok);
}

const openKey = (server: string, tool: string) => `${server}\n${tool}`;

/**
 * `direct` (#261): the tool is a declared direct entry point opened by the settings button of its connection. After the View is
 * initialized the tool is run once with no arguments (origin USER), with no further press; a failure to open or to initialize runs nothing.
 */
async function openApp(server: string, tool: McpAppTool, directList?: NonNullable<ListState["result"]>) {
  // #261: given only by the settings button, with the list the button was pressed on.
  const direct = !!directList;
  // One run per open: a View that initializes again does not run the tool again.
  const directOnce = mcpAppOnce();
  const auth = beginAuth(props.authRequestId, (s) => emit("settled", s));
  // The same auth request id again: nothing is closed and nothing is opened, the first App stays as it is.
  if (auth.repeat) return;
  await closeApp();
  const mine = ++generation;
  opening.value = openKey(server, tool.name);
  openError.value = "";
  noSandbox.value = false;
  runNote.value = "";
  argsText.value = "{}";
  // Read once: a change of the prop during the open cannot move this App to another request.
  // An id that already opened an App here is not observed again: one end per request.
  // One end per request: the first notice wins (an early end, the tracker, or a failure below).
  const authId = auth.requestId;
  // The auth view of this open (an auth request only): one window at a time, closed when the request ends (completed,
  // cancelled, failed or closed). After the end nothing more is opened. A window the user closed is only forgotten:
  // the App stays as it is and the request ends by the App's own answer or by closing the App.
  const authWebview = getPlatform().authWebview;
  const authView = createMcpAppAuthView(authWebview);
  const settle = (s: McpAppSettled) => {
    authView.end();
    auth.settle(s);
  };
  const endEarly = (outcome: McpAppSettled["outcome"]) => {
    if (authId) settle({ requestId: authId, outcome });
  };
  // What a failure before `host = h` has to close: the Host if it was made, else the app session.
  let made: { close: () => Promise<unknown> } | undefined;
  let sessionId: string | undefined;
  let registered = false;
  try {
    const r = await openMcpApp(target(server), tool.name, getPlatform().centerSidecar === false);
    if (mine !== generation) {
      if (r.appSessionId) void closeMcpApp(r.appSessionId).catch(() => {});
      endEarly("closed");
      return;
    }
    if (r.status !== "OK" || !r.appSessionId || !r.resource) {
      openError.value = mcpAppStatusText(r.status === "OK" ? "PROTOCOL" : r.status);
      if (r.appSessionId) void closeMcpApp(r.appSessionId).catch(() => {});
      endEarly("failed");
      return;
    }
    // #261: the declaration the settings button was drawn from is checked against this answer before anything runs by itself.
    // A connection whose settings or declaration changed since its list was read is told as STALE: its session is closed, no Host
    // is made and no tool is called. An open by hand is not checked here (nothing runs without a press).
    if (direct && !mcpAppDirectStillDeclared(directList, tool, r)) {
      openError.value = mcpAppStatusText("STALE");
      void closeMcpApp(r.appSessionId).catch(() => {});
      endEarly("failed");
      return;
    }
    const id = r.appSessionId;
    sessionId = id;
    const platform = getPlatform();
    // One tracker per opened App: a late answer or close of an earlier App cannot end a later request.
    const settled = withMcpAppSettled({ callTool: callMcpAppTool, close: closeMcpApp }, authId, settle);
    const h = createMcpAppHost(
      {
        appSessionId: id,
        resource: { html: r.resource.html, meta: r.resource.meta },
        // #274: a settings App is judged by the list its button was pressed on (its configHash was checked above), not by a later read.
        tools: directList ? directList.tools : lists.get(server)?.result?.tools,
        settingsEntry: direct ? tool.name : undefined,
        platform: platform.centerSidecar === false ? "web" : "desktop",
        locale: navigator.language,
        // #269: the theme of the screen as it is now (the standard host context; colors only).
        theme: readMcpAppTheme(document, placement()),
      },
      {
        callTool: settled.callTool,
        readResource: readMcpAppResource,
        cancel: cancelMcpAppCall,
        close: settled.close,
        confirmViewTool: (name, args, signal) => {
          const schema = lists.get(server)?.result?.tools?.find((t) => t.name === name)?.inputSchema;
          return confirm("tool", `UI が道具「${name}」の実行を求めている`, mcpAppArgsForConfirm(args, schema), signal);
        },
        confirmOpenLink: (href, to, signal) =>
          confirm("link", to === "auth" ? "UI が次の URL を bantou の認可用の窓で開く事を求めている" : "UI が次の URL を既定の browser で開く事を求めている", href, signal),
        openExternal: (href) => openExternalUrl(href),
        authView: authWebview ? authView : undefined,
        authForm:
          platform.centerSidecar === false
            ? {
                now: () => performance.now(),
                page: mcpAppAuthPage,
                // In this tab: a new tab would need another press (a browser stops one that is opened after an answer of the server).
                go: (path) => {
                  if (opened.value?.appSessionId === id) window.location.assign(path);
                },
              }
            : undefined,
        onHeight: (px) => {
          if (opened.value?.appSessionId === id) opened.value.height = px;
        },
        onInitialized: () => {
          const o = opened.value;
          if (o?.appSessionId !== id) return;
          o.ready = true;
          if (!direct) return;
          // The declared tool of this open, on the Host of this open only (a closed or replaced View gets nothing).
          directOnce(() => {
            if (host === h) void runWith(h, tool.name, {});
          });
        },
        onLog: (level, data) => {
          if (import.meta.dev) console.debug(`[mcp-app ${level}]`, data);
        },
        onStatus: (status) => {
          if (opened.value?.appSessionId === id) runNote.value = mcpAppStatusText(status);
        },
        dropView: async () => {
          if (opened.value?.appSessionId !== id) return;
          opened.value = null;
          await nextTick();
        },
      },
    );
    made = h;
    // #290: the web asks its server for the address. A close or another open may have come meanwhile: this App is then closed here.
    const sandboxUrl = await platform.mcpAppSandboxUrl?.();
    if (mine !== generation) {
      void h.close().catch(() => {});
      endEarly("closed");
      return;
    }
    const src = mcpAppSandboxSrc(sandboxUrl, window.location.href, h.policy);
    if (!src) {
      noSandbox.value = true;
      void h.close().catch(() => {});
      return;
    }
    host = h;
    registered = true;
    opened.value = { server, tool: r.tool ?? tool, appSessionId: id, height: MCP_APP_MIN_HEIGHT, ready: false };
    await nextTick();
    const el = frame.value;
    const win = el?.contentWindow;
    if (mine !== generation || !el || !win) return;
    // Listen first, then load the proxy: its `sandbox-proxy-ready` must not be missed.
    const sandbox = platform.centerSidecar === false ? new URL(src) : null;
    // #290: the word of a press is taken only where the View runs in an opaque origin (the same host name as the web). On another host name
    // the View shares the origin of the Sandbox page and could speak in its name.
    await h.connect(mcpAppFrameTransport(win, sandbox?.origin ?? null, sandbox?.hostname === window.location.hostname ? h.userPressed : undefined));
    if (mine !== generation) return;
    el.src = src;
  } catch (e) {
    endEarly("failed");
    // An App that never became the panel's host is closed here, or its session would stay open at the Center.
    if (made && !registered) void made.close().catch(() => {});
    else if (!made && sessionId) void closeMcpApp(sessionId).catch(() => {});
    if (mine === generation) openError.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (mine === generation) opening.value = null;
  }
}

async function run() {
  const o = opened.value;
  const h = host;
  if (!o || !h || running.value) return;
  let args: unknown;
  try {
    args = argsText.value.trim() ? JSON.parse(argsText.value) : {};
  } catch {
    args = null;
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    runNote.value = "引数は JSON の object で書く";
    return;
  }
  await runWith(h, o.tool.name, args as Record<string, unknown>);
}

/** One run of the user (the run button, or the direct entry point after the initialization): the note and the flag of the View shown now. */
async function runWith(h: McpAppHost, name: string, args: Record<string, unknown>) {
  running.value = true;
  runNote.value = "";
  try {
    const r = await h.runTool(name, args);
    // The View was closed (or closed and opened again) while this run waited: the note and the running flag belong to the View shown now.
    if (host !== h) return;
    if (r.status !== "OK") runNote.value = mcpAppStatusText(r.status);
    else runNote.value = (r.result as { isError?: boolean } | null)?.isError ? "道具が error を返した" : "実行した";
  } catch (e) {
    if (host === h) runNote.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (host === h) running.value = false;
  }
}
const cancelRun = () => void host?.cancelRun().catch(() => {});

/** ui/resource-teardown → the iframe is dropped → mcpAppClose (the host does the first and the last). */
async function closeApp() {
  const mine = ++generation;
  asks.refuseAll();
  const h = host;
  host = null;
  if (h) {
    // Called at once (the host is closed before any await), then chained after the close already in progress.
    const done = h.close().catch(() => {});
    closing = closing.then(() => done);
  }
  await closing;
  // A later close or open took over while this one waited: the state is theirs.
  if (mine !== generation) return;
  opened.value = null;
  opening.value = null;
  running.value = false;
}

watch(
  () => props.session,
  () => {
    void closeApp();
    lists.clear();
    loadDirect();
    openError.value = "";
    noSandbox.value = false;
  },
);
onBeforeUnmount(() => void closeApp());

// #269: the theme of the screen is what the root element says (its class / data-theme). A change is given to the View shown now;
// the Host sends nothing when the theme it reads is the same.
let themeWatch: MutationObserver | null = null;
onMounted(() => {
  themeWatch = new MutationObserver(() => host?.setTheme(readMcpAppTheme(document, placement())));
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
});
onBeforeUnmount(() => {
  themeWatch?.disconnect();
  themeWatch = null;
});
</script>

<template>
  <div v-if="names.length" class="flex flex-col gap-2" :data-testid="`${idPrefix}-mcp-apps`">
    <template v-if="!screen">
    <p class="text-cork-muted text-xs">
      接続の道具と UI（MCP Apps）。保存済みの設定の接続を対象にする（未保存の変更は反映されない）。一覧の取得と「開く」は道具を実行しない。
    </p>
    <div v-for="name in names" :key="name" class="flex flex-col gap-1" :data-testid="`${idPrefix}-mcp-app-server`" :data-name="name">
      <div class="flex items-center gap-2">
        <span class="font-mono text-xs">{{ name }}</span>
        <UButton
          size="xs"
          color="neutral"
          variant="subtle"
          label="道具の一覧を取得"
          :loading="lists.get(name)?.loading"
          :data-testid="`${idPrefix}-mcp-app-list`"
          :data-name="name"
          @click="loadTools(name)"
        />
        <span
          v-if="lists.get(name) && !lists.get(name)!.loading"
          class="text-xs"
          :class="listKind(lists.get(name)!) === 'ok' ? 'text-cork-muted' : 'text-cork-danger-text'"
          :data-testid="`${idPrefix}-mcp-app-status`"
          :data-name="name"
          :data-kind="listKind(lists.get(name)!)"
        >{{ listText(lists.get(name)!) }}</span>
      </div>
      <ul v-if="lists.get(name)?.result?.status === 'OK'" class="flex flex-col gap-0.5 pl-3">
        <li v-if="!lists.get(name)!.result!.tools.length" class="text-cork-muted text-xs">道具は無い</li>
        <li
          v-for="t in lists.get(name)!.result!.tools"
          :key="t.name"
          class="flex items-center gap-2 text-xs"
          :data-testid="`${idPrefix}-mcp-app-tool`"
          :data-name="name"
          :data-tool="t.name"
          :data-kind="mcpAppToolKind(t)"
        >
          <span class="font-mono">{{ t.name }}</span>
          <span v-if="t.title" class="text-cork-muted">{{ t.title }}</span>
          <span class="text-cork-muted">（{{ MCP_APP_TOOL_KIND_TEXT[mcpAppToolKind(t)] }}）</span>
          <UButton
            v-if="mcpAppToolKind(t) === 'ui'"
            size="xs"
            color="neutral"
            variant="subtle"
            label="開く"
            :loading="opening === openKey(name, t.name)"
            :disabled="!!opening"
            :data-testid="`${idPrefix}-mcp-app-open`"
            :data-name="name"
            :data-tool="t.name"
            @click="openApp(name, t)"
          />
        </li>
      </ul>
    </div>
    </template>
    <p v-if="openError" class="text-cork-danger-text text-xs" :data-testid="`${idPrefix}-mcp-app-open-error`">{{ openError }}</p>
    <p v-if="noSandbox" class="text-cork-danger-text text-xs" :data-testid="`${idPrefix}-mcp-app-no-sandbox`">{{ MCP_APP_NO_SANDBOX_TEXT }}</p>
    <!-- #265 (screen): the same View, in the flow of the caller's dialog (the caller hides its list while the View is shown). The iframe
         is as tall as the View reports; the dialog's body scrolls when that is taller than the dialog may be, and the bar with back stays. -->
    <section
      v-if="opened"
      :class="screen ? 'flex flex-col gap-2' : 'border-default flex flex-col gap-2 rounded border p-2'"
      :data-screen="!!screen"
      :data-testid="`${idPrefix}-mcp-app-view`"
      :data-tool="opened.tool.name"
      :data-ready="opened.ready"
    >
      <div class="flex items-center gap-2" :class="screen ? 'bg-default sticky top-0 z-10 py-1' : ''">
        <UButton v-if="screen" size="xs" color="neutral" variant="subtle" icon="i-lucide-arrow-left" label="MCPツールへ戻る" :data-testid="`${idPrefix}-mcp-app-close`" @click="closeApp" />
        <!-- #265 (screen): the connection and tool names are internal; the screen shows back only. -->
        <span v-if="!screen" class="text-xs font-semibold" :data-testid="`${idPrefix}-mcp-app-title`">{{ opened.server }} / {{ opened.tool.title || opened.tool.name }}</span>
        <UButton v-if="!screen" class="ml-auto" size="xs" color="neutral" variant="subtle" label="閉じる" :data-testid="`${idPrefix}-mcp-app-close`" @click="closeApp" />
      </div>
      <!-- #268: the consent is above the View (a View taller than the screen pushed it out of sight) and stays in sight while the modal scrolls. -->
      <div v-if="ask" ref="askEl" class="border-default bg-default ring-primary sticky top-0 z-10 flex flex-col gap-1 rounded border p-2 ring-2" role="alert" :key="ask.id" :data-testid="`${idPrefix}-mcp-app-ask`" :data-kind="ask.kind" :data-ask-id="ask.id">
        <p class="text-xs font-semibold">{{ ask.text }}</p>
        <pre class="max-h-32 overflow-auto font-mono text-xs break-all whitespace-pre-wrap" :data-testid="`${idPrefix}-mcp-app-ask-detail`">{{ ask.detail }}</pre>
        <div class="flex justify-end gap-2">
          <UButton size="xs" color="neutral" variant="subtle" label="許可しない" :data-testid="`${idPrefix}-mcp-app-ask-no`" @click="answer($event, false)" />
          <UButton size="xs" :label="ask.kind === 'link' ? '開く' : '実行を許可'" :data-testid="`${idPrefix}-mcp-app-ask-yes`" @click="answer($event, true)" />
        </div>
      </div>
      <iframe
        ref="frame"
        class="w-full rounded border-0 bg-white"
        :style="{ height: `${opened.height}px` }"
        sandbox="allow-scripts allow-same-origin"
        referrerpolicy="no-referrer"
        :title="`MCP App: ${opened.tool.name}`"
        :data-testid="`${idPrefix}-mcp-app-frame`"
      />
      <div v-if="!screen" class="flex flex-col gap-1">
        <label class="text-cork-muted text-xs">引数（JSON の object）</label>
        <UTextarea v-model="argsText" :rows="2" autoresize :maxrows="10" class="w-full font-mono text-xs" spellcheck="false" :data-testid="`${idPrefix}-mcp-app-args`" />
        <div class="flex items-center gap-2">
          <p class="text-cork-muted mr-auto text-xs" :data-testid="`${idPrefix}-mcp-app-run-note`">{{ runNote }}</p>
          <UButton v-if="running" size="xs" color="neutral" variant="subtle" label="中止" :data-testid="`${idPrefix}-mcp-app-cancel`" @click="cancelRun" />
          <UButton size="xs" label="実行" :loading="running" :disabled="running" :data-testid="`${idPrefix}-mcp-app-run`" @click="run" />
        </div>
      </div>
      <!-- screen: no arguments and no run button (the tool was run once by the open); what the run or the Host says is still shown -->
      <!-- the success of that one run is not told ("実行した" is a word of the run by hand): only a failure, what the Host says, and the cancel of a run still going -->
      <div v-else-if="running || (runNote && runNote !== '実行した')" class="flex items-center gap-2">
        <p class="text-cork-muted mr-auto text-xs" :data-testid="`${idPrefix}-mcp-app-run-note`">{{ runNote === '実行した' ? '' : runNote }}</p>
        <UButton v-if="running" size="xs" color="neutral" variant="subtle" label="中止" :data-testid="`${idPrefix}-mcp-app-cancel`" @click="cancelRun" />
      </div>
    </section>
  </div>
</template>
