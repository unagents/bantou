<script setup lang="ts">
import { getPlatform } from "~/tauri";
import {
  centerCommonSettingsGet,
  centerConnection,
  centerCommonSettingsUpdate,
  centerConnectSnippets,
  centerIpStatus,
  centerLocalIps,
  centerGetSettings,
  centerParseConnect,
  centerRegenerateToken,
  centerSetSettings,
  centerStatus,
} from "../api";
import { isRemoteOnly } from "../composables/centerRole";
import { draftError, draftOf, emptyDraft, toCenterUpdate, type SettingsDraft } from "../composables/sessionInstructions";
import { cloneGuardrailDraft, guardrailDraftError, guardrailDraftOf, guardrailUpdate, type GuardrailRow } from "../composables/guardrailSchemas";
import type { CenterConnectSnippets, CenterConnection, CenterIpStatus, CenterParsedConnect, CenterSettings, CenterStatus } from "../types";

const open = defineModel<boolean>("open", { required: true });
const toast = useToast();

// Web mode: the shell cannot run a center of its own (platform.centerSidecar === false). Only the target center is shown
// (url, whether a token is set, connection); the start switch, port, IP, status and snippets are not shown and their
// commands are not called. A shell that says nothing (the desktop) is not in this mode.
const webMode = getPlatform().centerSidecar === false;
const connection = ref<CenterConnection | null>(null);
// `force`: the refresh buttons (not the open of the dialog).
async function refreshConnection(force = false) {
  refreshing.value = true;
  try {
    connection.value = await centerConnection(force);
  } catch (e) {
    error.value = String(e);
  } finally {
    refreshing.value = false;
  }
}

const settings = ref<CenterSettings | null>(null);
// Saved state: off with a remote set (see `sidecarVisible`). Set once per open by load().
const remoteOnly = ref(false);
// The settings as loaded (token follows a regenerate, which is stored at once): save is enabled only when the draft differs.
const baseline = ref<string | null>(null);
function snapshot(s: CenterSettings): string {
  return JSON.stringify({ ...s, port: Number(s.port) });
}
const status = ref<CenterStatus | null>(null);
const error = ref<string | null>(null);
const saving = ref(false);
const refreshing = ref(false);

async function refreshStatus() {
  refreshing.value = true;
  try {
    status.value = await centerStatus();
  } catch (e) {
    error.value = String(e);
  } finally {
    refreshing.value = false;
  }
}

async function load() {
  error.value = null;
  try {
    settings.value = await centerGetSettings();
    baseline.value = snapshot(settings.value);
    remoteOnly.value = isRemoteOnly(settings.value);
    if (webMode) {
      await refreshConnection();
      return;
    }
    await showSavedRemote(settings.value);
  } catch (e) {
    error.value = String(e);
  }
  // Web mode never calls the sidecar commands, a failed read included.
  if (webMode) return;
  ipChoice.value = null;
  await Promise.all([refreshStatus(), loadLocalIps(), loadIpStatus(), loadCommon(), remoteOnly.value && settings.value?.server ? refreshConnection() : Promise.resolve()]);
}

// Center-wide settings (instructions, reference folders): kept by the connected center (own sidecar or the
// pasted remote), not in this PC's settings.json, so other desktops see the same values. Read and saved
// through the center's tools, with the same form as a session's project settings.
const common = ref<SettingsDraft>(emptyDraft());
const commonBaseline = ref<SettingsDraft | null>(null);
const commonError = ref<string | null>(null);
// guardrail's schema definitions (center-wide; every place that can edit the center-wide settings shows them).
const guardrail = ref<GuardrailRow[]>([]);
const guardrailBaseline = ref<GuardrailRow[]>([]);
const guardrailDirty = computed(() => JSON.stringify(guardrail.value) !== JSON.stringify(guardrailBaseline.value));
// The openspec-mcp URL (center-wide; empty = none).
const openspecUrl = ref("");
const openspecUrlBaseline = ref("");
const commonDirty = computed(
  () => commonBaseline.value !== null && (guardrailDirty.value || openspecUrl.value !== openspecUrlBaseline.value || JSON.stringify(common.value) !== JSON.stringify(commonBaseline.value)),
);
// The reference folders are left out of the form (and the update) while remoteOnly: a value in the draft is neither checked nor sent.
const commonProblem = computed(() => draftError(remoteOnly.value ? { ...common.value, addDirs: [] } : common.value) ?? guardrailDraftError(guardrail.value));
// The folder dialog picks on this PC: right for the own sidecar, not for a pasted remote center.
const commonCanPick = computed(() => !!settings.value?.enabled);
// The extra MCP servers and the external memory: only the place that started the center (the center says so) shows and
// saves them. A desktop connected to another host's center and the web do not.
const commonLauncher = ref(false);
async function loadCommon() {
  commonError.value = null;
  commonBaseline.value = null;
  try {
    const r = await centerCommonSettingsGet();
    commonLauncher.value = r.launcher;
    common.value = draftOf(r.settings);
    guardrail.value = guardrailDraftOf(r.settings.guardrailSchemas);
    guardrailBaseline.value = cloneGuardrailDraft(guardrail.value);
    openspecUrl.value = openspecUrlBaseline.value = r.settings.openspecUrl ?? "";
    commonBaseline.value = { ...common.value, addDirs: [...common.value.addDirs], servers: common.value.servers && [...common.value.servers] };
  } catch (e) {
    commonLauncher.value = false;
    commonError.value = String(e);
  }
}
// Throws on failure (save() names which part failed).
async function saveCommon() {
  // mcpServers / memory go only when changed (hidden, they equal the saved text)
  const body = toCenterUpdate(common.value, commonBaseline.value ? { base: commonBaseline.value } : {});
  // Not sent while hidden: an item left out is unchanged on the center (null would remove it).
  if (remoteOnly.value) delete body.addDirs;
  // Only the changed schemas go (merged by name on the center); none changed → the item is left out (unchanged).
  const schemas = guardrailUpdate(guardrail.value, guardrailBaseline.value);
  if (schemas) body.guardrailSchemas = schemas;
  // Only when changed ("" removes it on the center).
  if (openspecUrl.value !== openspecUrlBaseline.value) body.openspecUrl = openspecUrl.value.trim();
  const r = await centerCommonSettingsUpdate(body);
  common.value = draftOf(r.settings);
  guardrail.value = guardrailDraftOf(r.settings.guardrailSchemas);
  guardrailBaseline.value = cloneGuardrailDraft(guardrail.value);
  openspecUrl.value = openspecUrlBaseline.value = r.settings.openspecUrl ?? "";
  commonBaseline.value = { ...common.value, addDirs: [...common.value.addDirs], servers: common.value.servers && [...common.value.servers] };
}

const POLL_MS = 1000;
const POLL_TICKS = 5;
let pollTimer: ReturnType<typeof setInterval> | undefined;

function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = undefined;
}

// A restart takes a moment; follow the status for a few seconds after saving.
function pollStatus() {
  stopPolling();
  let ticks = 0;
  pollTimer = setInterval(() => {
    void refreshStatus();
    if (++ticks >= POLL_TICKS) stopPolling();
  }, POLL_MS);
}

watch(open, (v) => (v ? void load() : stopPolling()), { immediate: true });
onBeforeUnmount(stopPolling);

const portError = computed(() => {
  const p = Number(settings.value?.port);
  return Number.isInteger(p) && p >= 1 && p <= 65535 ? null : "port は 1〜65535 の整数";
});

// ipChoice "new" counts too: the picked IP is saved even when it equals the current bind.
const dirty = computed(
  () => !!settings.value && (snapshot(settings.value) !== baseline.value || ipChoice.value === "new"),
);

const MIN_TOKEN_LEN = 12;
const tokenError = computed(() =>
  (settings.value?.token.length ?? 0) < MIN_TOKEN_LEN ? `token は ${MIN_TOKEN_LEN} 文字以上` : null,
);

// This machine's addresses. The chosen one is only the host the snippets name (the center listens on all).
const localIps = ref<string[]>([]);
async function loadLocalIps() {
  try {
    localIps.value = await centerLocalIps();
  } catch (e) {
    error.value = String(e);
  }
}
// The saved IP against this machine's addresses now. When it is gone (or the center could not
// listen) the banner at the top lets the user keep it or pick a new one; nothing changes until then.
const ipStatus = ref<CenterIpStatus | null>(null);
// keep: stay with the saved IP. new: a new IP is picked (stored by save). done: it was saved.
const ipChoice = ref<"keep" | "new" | "done" | null>(null);
const newIp = ref("");
async function loadIpStatus() {
  try {
    ipStatus.value = await centerIpStatus();
    newIp.value = ipStatus.value.defaultIp;
  } catch (e) {
    error.value = String(e);
  }
}
const ipBannerVisible = computed(
  () =>
    !!settings.value?.enabled &&
    (!!ipStatus.value?.missing || !!status.value?.bindFailed) &&
    ipChoice.value !== "keep" &&
    ipChoice.value !== "done",
);
function keepIp() {
  ipChoice.value = "keep";
}
function useNewIp(ip: string) {
  newIp.value = ip;
  ipChoice.value = "new";
  if (settings.value) settings.value.bind = ip;
}

// Items for the select: this machine's addresses, plus the saved bind when it is not among them
// (an address that went away), so the current value is never hidden.
const bindItems = computed(() => {
  const b = settings.value?.bind ?? "";
  return b && !localIps.value.includes(b) ? [...localIps.value, b] : localIps.value;
});

// Connection snippets follow the draft port / bind / token, so a regenerated token shows up at once.
const snippets = ref<CenterConnectSnippets | null>(null);
const snippetTab = ref<"mcpJson" | "claudeCode">("mcpJson");
const SNIPPET_TABS = [
  { label: "mcp.json", value: "mcpJson", },
  { label: "claude mcp add", value: "claudeCode", },
];
let snippetSeq = 0;
watch(
  () => [settings.value?.enabled, settings.value?.bind, settings.value?.port, settings.value?.token] as const,
  async ([enabled, bind, port, token]) => {
    const seq = ++snippetSeq;
    if (!enabled || !bind || token === undefined || portError.value || tokenError.value) {
      snippets.value = null;
      return;
    }
    try {
      const r = await centerConnectSnippets(bind, Number(port), token);
      if (seq === snippetSeq) snippets.value = r;
    } catch (e) {
      if (seq === snippetSeq) error.value = String(e);
    }
  },
  { immediate: true },
);

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.add({ title: `${what} をコピーした`, color: "success" });
  } catch (e) {
    error.value = `コピーに失敗: ${String(e)}`;
  }
}

const regenerating = ref(false);
async function regenerateToken() {
  if (!settings.value) return;
  regenerating.value = true;
  error.value = null;
  try {
    // Stored and applied (a running center restarts with it) right away; other draft fields stay unsaved.
    const token = await centerRegenerateToken();
    if (baseline.value !== null) baseline.value = JSON.stringify({ ...JSON.parse(baseline.value), token });
    settings.value.token = token;
    await refreshStatus();
    pollStatus();
  } catch (e) {
    error.value = String(e);
  } finally {
    regenerating.value = false;
  }
}

// A center running as a server (bantou-center): named by its IP alone; the port only when it was changed from 7910.
// The key is asked for by the host app on the first connection and never shown here.
const DEFAULT_SERVER_PORT = 7910;
const serverHost = computed(() => settings.value?.server?.host ?? "");
const serverPort = computed(() => (settings.value?.server?.port ? String(settings.value.server.port) : ""));
function setServer(host: string, port: string) {
  if (!settings.value) return;
  const h = host.trim();
  const p = port.trim();
  // No IP: no server (a port alone names nothing).
  settings.value.server = h ? { host: h, ...(p && Number(p) !== DEFAULT_SERVER_PORT ? { port: Number(p) } : {}) } : undefined;
}
const serverPortError = computed(() => {
  const p = settings.value?.server?.port;
  return p === undefined || (Number.isInteger(p) && p >= 1 && p <= 65535) ? null : "port は 1〜65535";
});

// Another host's center, the form of earlier versions: a pasted connection snippet gives the URL and token.
const pasteText = ref("");
const parsed = ref<CenterParsedConnect | null>(null);
const parseError = ref<string | null>(null);
let parseSeq = 0;
async function onPaste(text: string) {
  pasteText.value = text;
  const seq = ++parseSeq;
  if (!text.trim()) {
    parsed.value = null;
    parseError.value = null;
    return;
  }
  try {
    const r = await centerParseConnect(text);
    if (seq !== parseSeq) return;
    parsed.value = r;
    parseError.value = null;
    if (settings.value) settings.value.remote = { url: r.url, ...(r.token ? { token: r.token } : {}) };
  } catch (e) {
    if (seq !== parseSeq) return;
    parsed.value = null;
    parseError.value = String(e);
  }
}

// The field often holds a complete connection already (the saved remote is filled in when the dialog opens). A paste
// with the caret in it would be inserted into that text and break the JSON, so the new connection could not be saved
// without emptying the field first. When the text parses as a whole and nothing is selected, the paste replaces it.
function onPasteEvent(e: ClipboardEvent) {
  const el = e.target as HTMLTextAreaElement;
  const text = e.clipboardData?.getData("text") ?? "";
  if (!text.trim() || !parsed.value || el.selectionStart !== el.selectionEnd) return;
  e.preventDefault();
  void onPaste(text);
}

// With the center off and a saved remote, open with the paste field filled by it (mcp.json form) and parsed.
// The saved remote stays as it is, so the draft equals the baseline and save stays disabled.
async function showSavedRemote(s: CenterSettings) {
  const seq = ++parseSeq;
  parsed.value = null;
  parseError.value = null;
  pasteText.value = "";
  if (s.enabled || !s.remote) return;
  const entry = {
    type: "http",
    url: s.remote.url,
    ...(s.remote.token ? { headers: { Authorization: `Bearer ${s.remote.token}` } } : {}),
  };
  const text = JSON.stringify({ mcpServers: { "bantou-center": entry } }, null, 2);
  pasteText.value = text;
  try {
    const r = await centerParseConnect(text);
    if (seq === parseSeq) parsed.value = r;
  } catch (e) {
    if (seq === parseSeq) parseError.value = String(e);
  }
}

function clearRemote() {
  if (settings.value) settings.value.remote = undefined;
  pasteText.value = "";
  parsed.value = null;
  parseError.value = null;
  parseSeq++;
}

// The desktop talks to another host's center and runs no sidecar of its own: center off with a remote set,
// as SAVED (the settings read when the dialog opened; enabled starts the sidecar and picks the target, see
// center_mcp.rs::select_target). Edits in the dialog do not change it, so switching the center off or on
// here never makes the switch vanish. Known as soon as the settings are loaded. The sidecar-only parts
// (on/off switch, run state, restart count, logs, reference folders) are not shown then; the remote section
// has a button to start this PC's center instead. Off without a remote (nothing connected yet) is not this case.
// (`remoteOnly` itself is declared next to `settings`, which `load()` sets it from.)
// The switch and the run state show unless remoteOnly; after "この PC の center を起動" (draft enabled) they show too,
// so that the click can be undone.
const sidecarVisible = computed(() => !remoteOnly.value || !!settings.value?.enabled);

const anyDirty = computed(() => dirty.value || commonDirty.value);

// One save for both parts; a part with no change calls no API. Common goes first: saving the center
// settings can restart the sidecar or switch the connected center, and the common draft belongs to the
// center it was read from. A failed common save stops there (nothing else is saved, a retry is safe).
// When the center settings then fail, the common part stays saved (no rollback), the dialog stays open
// and the error says which part failed. The dialog closes only when everything changed was saved.
async function save() {
  if (!settings.value || saving.value || !anyDirty.value) return;
  if (portError.value || tokenError.value || serverPortError.value || commonProblem.value) return;
  saving.value = true;
  error.value = null;
  commonError.value = null;
  let commonSaved = false;
  try {
    if (commonDirty.value) {
      try {
        await saveCommon();
        commonSaved = true;
      } catch (e) {
        commonError.value = String(e);
        error.value = `共通の設定の保存に失敗した（center の設定は保存していない）: ${String(e)}`;
        return;
      }
    }
    if (dirty.value) {
      try {
        settings.value = await centerSetSettings({ ...settings.value, port: Number(settings.value.port) });
      } catch (e) {
        if (commonSaved) toast.add({ title: "共通の設定を保存した", color: "success" });
        error.value = `center の設定の保存に失敗した${commonSaved ? "（共通の設定は保存済み）" : ""}: ${String(e)}`;
        return;
      }
    }
    toast.add({ title: "設定を保存した", color: "success" });
    open.value = false;
  } finally {
    saving.value = false;
  }
}

const stateColor = { stopped: "neutral", running: "success", restarting: "warning", error: "error", attached: "success" } as const;
// Connected to a center this app did not start (bantou-center on this PC's port). The fields that only reach a center
// this app starts are switched off then: saving them would not change that center, and a changed port would start a
// second center next to it.
const attached = computed(() => status.value?.state === "attached");
// Why the MCP snippet cannot be made now (null: it can). The key comes from the center in use (own, or the attached bantou-center
// on this port), so it needs that center to answer.
const mcpSnippetUnavailable = computed(() => {
  if (portError.value || tokenError.value) return "port と token を正しく入れると作れる";
  const s = status.value;
  if (s?.state === "running" || (s?.state === "attached" && !s.error)) return null;
  if (s?.state === "attached") return "つないでいる center が応えていない（接続を確かめてから）";
  return "center が動いている時だけ作れる";
});
// Attached but that center does not answer us (gone, refuses the token and hands out no key): not a success.
const stateBadgeColor = computed(() => (status.value ? (attached.value && status.value.error ? "warning" : stateColor[status.value.state]) : "neutral"));
</script>

<template>
  <UModal v-model:open="open" title="設定" :description="webMode ? '接続先 center（表示のみ）' : !sidecarVisible ? '接続先 center の設定' : 'center（sidecar）の起動、token、接続設定'" :ui="{ content: 'max-w-3xl' }">
    <template #body>
      <div v-if="settings && webMode" class="flex flex-col gap-4" data-testid="settings-dialog">
        <section class="flex flex-col gap-3" data-testid="web-center-section">
          <span class="text-sm font-semibold">接続先 center</span>
          <UFormField label="url">
            <div class="flex items-center gap-2">
              <UInput
                :model-value="settings.remote?.url ?? ''"
                placeholder="未設定"
                disabled
                class="flex-1 font-mono"
                data-testid="web-center-url"
              />
              <UBadge v-if="settings.envLocks?.remoteUrl" color="neutral" variant="subtle" label="env で固定" data-testid="web-center-url-env" />
            </div>
          </UFormField>
          <UFormField label="token">
            <div class="flex items-center gap-2">
              <UInput
                :model-value="settings.remote?.tokenSet ? '設定済み' : '未設定'"
                disabled
                class="flex-1"
                data-testid="web-center-token"
              />
              <UBadge v-if="settings.envLocks?.remoteToken" color="neutral" variant="subtle" label="env で固定" data-testid="web-center-token-env" />
            </div>
          </UFormField>
          <div class="flex items-center gap-2 text-sm" data-testid="web-center-connection">
            <span class="font-medium">状態</span>
            <UBadge
              v-if="connection"
              :color="connection.connected ? 'success' : connection.url ? 'warning' : 'neutral'"
              variant="subtle"
              :label="connection.connected ? '接続中' : connection.url ? 'つながらない' : '接続先なし'"
              data-testid="web-center-state"
            />
            <UButton
              class="ml-auto"
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-lucide-refresh-cw"
              :loading="refreshing"
              aria-label="状態を更新"
              @click="refreshConnection(true)"
            />
          </div>
          <p v-if="connection?.lastError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="web-center-last-error">
            {{ connection.lastError }}
          </p>
          <p class="text-cork-muted text-xs" data-testid="web-center-note">
            この画面からは接続先を変えられない。変える時は設置者が設定 file か env を編集する。
          </p>
        </section>
        <p v-if="error" class="text-cork-danger-text text-xs" data-testid="settings-error">{{ error }}</p>
      </div>
      <div v-else-if="settings" class="flex flex-col gap-4" data-testid="settings-dialog">
        <div
          v-if="ipBannerVisible"
          class="border-cork-border bg-cork-elevated flex flex-col gap-2 border p-3 text-xs"
          data-testid="center-ip-banner"
        >
          <p v-if="ipStatus?.missing" data-testid="center-ip-banner-missing">
            保存の IP {{ ipStatus.saved }} は今このマシンに無い。今の候補: {{ ipStatus.ips.join(", ") }}
          </p>
          <p v-if="status?.bindFailed" data-testid="center-ip-banner-bind-failed">
            center が待ち受けに失敗した（port の競合など。ログを参照）。今の候補: {{ ipStatus?.ips.join(", ") }}
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <UButton
              size="xs"
              variant="outline"
              color="neutral"
              :label="`前と同じ IP のまま${ipStatus?.saved ? ` (${ipStatus.saved})` : ''}`"
              data-testid="center-ip-keep"
              @click="keepIp"
            />
            <UButton
              size="xs"
              :variant="ipChoice === 'new' ? 'solid' : 'outline'"
              label="新しい IP にする"
              data-testid="center-ip-new"
              @click="useNewIp(newIp)"
            />
            <USelect
              :model-value="newIp"
              :items="localIps"
              size="xs"
              class="w-48"
              data-testid="center-ip-new-select"
              @update:model-value="useNewIp(String($event))"
            />
          </div>
          <p v-if="ipChoice === 'new'" class="text-cork-muted" data-testid="center-ip-banner-hint">
            {{ newIp }} を選んだ。保存すると接続設定に反映する
          </p>
        </div>
        <template v-if="sidecarVisible">
          <span class="text-sm font-semibold">この PC の center</span>
          <USwitch v-model="settings.enabled" label="center を起動する" data-testid="center-enabled" />
        </template>
        <!-- Everything below is this host's center: hidden (not reset) while it is off. -->
        <div v-if="settings.enabled" class="flex flex-col gap-4" data-testid="center-own-section">
        <p v-if="attached" class="text-cork-muted text-xs" data-testid="center-attached-fields-note">
          今つないでいるのは bantou-center の center なので、この app が起こす center の項目（port・IP・token・workspace・claudePath）は変えられない。bantou-center の設定は、その menu bar の「設定の file を開く」で変える
        </p>
        <fieldset :disabled="attached" class="min-w-0" data-testid="center-own-port-fields">
        <div class="flex gap-3">
          <UFormField label="port" class="w-32" :error="portError ?? undefined">
            <UInput v-model="settings.port" type="number" class="w-full" data-testid="center-port" />
          </UFormField>
          <UFormField label="接続設定の IP（この PC の IP）" class="flex-1" description="接続設定の URL のホストになる IP（既定は外側 IP の先頭）。center 自体は全アドレス（0.0.0.0）で待ち受ける">
            <USelect v-model="settings.bind" :items="bindItems" class="w-full" data-testid="center-bind" />
          </UFormField>
        </div>
        </fieldset>
        <p class="text-cork-danger-text text-xs" data-testid="center-bind-warning">
          center は全アドレスで待ち受ける（接続は token で守られる）
        </p>

        <div v-if="settings.enabled" class="flex flex-col gap-3" data-testid="center-mcp-section">
          <fieldset :disabled="attached" class="min-w-0">
          <UFormField label="Auth Token" :error="tokenError ?? undefined">
            <div class="flex items-center gap-2">
              <UInput v-model="settings.token" class="flex-1 font-mono" autocomplete="off" data-testid="center-token" />
              <UButton
                size="sm"
                variant="ghost"
                color="neutral"
                icon="i-lucide-copy"
                aria-label="token をコピー"
                data-testid="center-token-copy"
                @click="copy(settings.token, 'token')"
              />
              <UButton
                size="sm"
                variant="ghost"
                color="neutral"
                icon="i-lucide-refresh-cw"
                :loading="regenerating"
                aria-label="token を再生成"
                data-testid="center-token-regenerate"
                @click="regenerateToken"
              />
            </div>
          </UFormField>
          </fieldset>
          <UFormField label="接続設定" description="MCP クライアント（別ホストの bantou desktop や Claude Code）に貼る。token 入り">
            <UTabs v-model="snippetTab" :items="SNIPPET_TABS" size="sm" :content="false" class="w-full" data-testid="center-snippet-tabs" />
            <div v-if="snippets" class="relative">
              <pre
                class="bg-cork-elevated max-h-48 overflow-auto p-2 pr-10 text-xs"
                data-testid="center-snippet"
                >{{ snippets[snippetTab] }}</pre
              >
              <UButton
                class="absolute top-1 right-1"
                size="xs"
                variant="ghost"
                color="neutral"
                icon="i-lucide-copy"
                aria-label="接続設定をコピー"
                data-testid="center-snippet-copy"
                @click="copy(snippets[snippetTab], '接続設定')"
              />
            </div>
          </UFormField>
          <McpSnippetField :bind="settings.bind ?? ''" :port="Number(settings.port)" :token="settings.token" :unavailable="mcpSnippetUnavailable" />
        </div>

        <fieldset :disabled="attached" class="flex min-w-0 flex-col gap-4">
        <UFormField label="workspace" description="center が扱う作業ディレクトリ（1 つ）。session を作る時の既定の親。クリックでフォルダ選択ダイアログを開く。無ければ作る">
          <PathField v-model="settings.workspace" can-pick placeholder="~/.bantou" testid="center-workspace" pick-testid="center-workspace-pick" @error="error = $event" />
        </UFormField>

        <UFormField label="claudePath" description="空なら login shell から自動解決">
          <UInput
            :model-value="settings.claudePath ?? ''"
            placeholder="/Users/me/.local/bin/claude"
            class="w-full"
            data-testid="center-claude-path"
            @update:model-value="settings.claudePath = String($event) || undefined"
          />
        </UFormField>
        </fieldset>
        </div>

        <div v-else class="flex flex-col gap-2" data-testid="center-remote-section">
          <span class="text-sm font-semibold">server の center（bantou-center）に接続</span>
          <p class="text-cork-muted text-xs">
            bantou-center が動いている host の IP を入れる（同じ PC なら 127.0.0.1）。port は center 側で変えた時だけ入れる。初めてつないだ時に center が鍵を渡し、この PC が覚える（center 側の設定「鍵を渡す IP の範囲」にこの PC の IP が入っている事）
          </p>
          <div class="flex items-start gap-2">
            <UFormField label="IP" class="flex-1">
              <UInput
                :model-value="serverHost"
                placeholder="192.168.1.200"
                class="w-full font-mono"
                data-testid="center-server-host"
                @update:model-value="setServer(String($event), serverPort)"
              />
            </UFormField>
            <UFormField label="port（変えた時だけ）" :error="serverPortError ?? undefined">
              <UInput
                :model-value="serverPort"
                :placeholder="String(DEFAULT_SERVER_PORT)"
                class="w-28 font-mono"
                inputmode="numeric"
                data-testid="center-server-port"
                @update:model-value="setServer(serverHost, String($event))"
              />
            </UFormField>
          </div>
          <div v-if="remoteOnly && settings.server && connection && !connection.connected && connection.lastError" class="flex items-start gap-2">
            <p class="text-cork-danger-text flex-1 text-xs whitespace-pre-wrap" data-testid="center-server-error">{{ connection.lastError }}</p>
            <UButton
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-lucide-refresh-cw"
              :loading="refreshing"
              aria-label="接続をもう一度試す"
              data-testid="center-server-retry"
              @click="refreshConnection(true)"
            />
          </div>
          <p v-if="settings.server && settings.remote" class="text-cork-muted text-xs" data-testid="center-server-over-remote">
            IP と下の接続設定の両方がある時は、IP の方に接続する
          </p>
          <span class="text-sm font-semibold">以前の形式: 接続設定の貼り付け</span>
          <p class="text-cork-muted text-xs">
            相手の設定画面でコピーした接続設定（mcp.json か claude mcp add）を貼る。保存すると sidecar ではなくこちらに接続する
          </p>
          <div v-if="remoteOnly" class="flex items-center gap-2" data-testid="center-remote-only-hint">
            <UButton
              size="xs"
              variant="outline"
              color="neutral"
              icon="i-lucide-play"
              label="この PC の center を起動"
              data-testid="center-start-sidecar"
              @click="settings.enabled = true"
            />
            <span class="text-cork-muted text-xs">この PC で center を起動する。接続先の設定は保持される（保存で起動）</span>
          </div>
          <UTextarea
            :model-value="pasteText"
            :rows="4"
            class="w-full font-mono"
            placeholder="{ &quot;mcpServers&quot;: ... } または claude mcp add --transport http ..."
            data-testid="center-remote-paste"
            @update:model-value="onPaste(String($event))"
            @paste="onPasteEvent"
          />
          <p v-if="parseError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="center-remote-error">
            {{ parseError }}
          </p>
          <div v-if="parsed" class="text-xs" data-testid="center-remote-parsed">
            <div>URL: <span class="font-mono" data-testid="center-remote-parsed-url">{{ parsed.url }}</span></div>
            <div data-testid="center-remote-parsed-token">token: {{ parsed.token ? "あり" : "なし（401 になる）" }}</div>
          </div>
          <div v-if="settings.remote" class="flex items-center gap-2 text-xs" data-testid="center-remote-current">
            <span class="text-cork-muted">接続先:</span>
            <span class="font-mono">{{ settings.remote.url }}</span>
            <span class="text-cork-muted">token {{ settings.remote.token ? "あり" : "なし" }}</span>
            <UButton
              class="ml-auto"
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-lucide-x"
              label="解除"
              data-testid="center-remote-clear"
              @click="clearRemote"
            />
          </div>
        </div>

        <section class="border-cork-border flex flex-col gap-2 border-t pt-3" data-testid="center-common-section">
          <span class="text-sm font-semibold">全 session 共通の設定</span>
          <p class="text-cork-muted text-xs">
            つないでいる center が起動する全 session に効く。追加指示は各 session の追加指示の前に、参照フォルダは各 session のものと合わせて渡す。center に保存する{{ commonLauncher ? "。追加の MCP の server と外部記憶は center を起動したこの画面でだけ設定できる" : "" }}
          </p>
          <fieldset :disabled="commonBaseline === null" class="min-w-0">
            <ProjectSettingsFields v-model="common" id-prefix="center-common" :rows="4" no-servers :can-pick="commonCanPick" :hide-add-dirs="remoteOnly" :center-internal="commonLauncher" @error="commonError = $event" />
          </fieldset>
          <fieldset :disabled="commonBaseline === null" class="min-w-0">
            <GuardrailSchemasField v-model="guardrail" id-prefix="center-guardrail" />
          </fieldset>
          <fieldset :disabled="commonBaseline === null" class="min-w-0">
            <UFormField label="openspec-mcp の URL">
              <UInput v-model="openspecUrl" class="w-full font-mono" autocomplete="off" data-testid="center-openspec-url" />
            </UFormField>
          </fieldset>
          <p v-if="commonProblem" class="text-cork-danger-text text-xs" data-testid="center-common-problem">{{ commonProblem }}</p>
          <p v-if="commonError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="center-common-error">
            center から読めない・保存できない: {{ commonError }}
          </p>
        </section>

        <div v-if="sidecarVisible" class="border-cork-border flex flex-col gap-2 border-t pt-3" data-testid="center-status-section">
          <div class="flex items-center gap-2">
            <span class="text-sm font-medium">状態</span>
            <UBadge
              v-if="status"
              :color="stateBadgeColor"
              variant="subtle"
              :label="status.state"
              data-testid="center-state"
            />
            <span v-if="status?.pid" class="text-cork-muted text-xs">pid {{ status.pid }}</span>
            <span v-if="status?.restartCount" class="text-cork-muted text-xs" data-testid="center-restart-count"
              >自動再起動 {{ status.restartCount }} 回</span
            >
            <UButton
              class="ml-auto"
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-lucide-refresh-cw"
              :loading="refreshing"
              aria-label="状態を更新"
              @click="refreshStatus"
            />
          </div>
          <p v-if="status?.lastExit" class="text-cork-muted text-xs" data-testid="center-last-exit">
            最終の終了理由: {{ status.lastExit }}
          </p>
          <p v-if="status?.error" class="text-cork-danger-text text-xs whitespace-pre-wrap">{{ status.error }}</p>
          <p v-if="attached && !status?.error" class="text-cork-muted text-xs" data-testid="center-attached-note">
            この PC で既に center（bantou-center）が動いているので、起動せずにその center につないだ。その center が止まっても、この app は自分の center を起動しない（bantou-center を使う PC では「center を起動する」を OFF にし、server の IP に 127.0.0.1 を入れる形が標準）
          </p>
          <pre
            v-if="status?.logs.length"
            class="bg-cork-elevated max-h-40 overflow-auto p-2 text-xs"
            data-testid="center-logs"
            >{{ status.logs.join("\n") }}</pre
          >
        </div>

        <p v-if="error" class="text-cork-danger-text text-xs" data-testid="settings-error">{{ error }}</p>
        <UButton
          class="self-end"
          icon="i-lucide-save"
          label="保存"
          :loading="saving"
          :disabled="!!portError || !!tokenError || !!commonProblem || !anyDirty"
          data-testid="settings-save"
          @click="save"
        />
      </div>
      <p v-else-if="error" class="text-cork-danger-text text-xs">{{ error }}</p>
    </template>
  </UModal>
</template>
