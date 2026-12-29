<script setup lang="ts">
// U1 (named-agents A.4): the one way to add an agent — used by the settings list's 「追加」 and the first run.
// Steps: kind → name (the kind's name filled in) → login → done. The row is made at 「保存」 of the name step.
// #237: a registered Kuroco agent can be picked at the kind step too. Its flow is its own (kind → name → done): the auth gate of #143
// comes first and the row is made last (`kurocoAgentAdd`), so a refusal leaves no row. The built-in kinds' flow above is not changed.
import { fetchAgents, type CenterAgent } from "../api";
import { fetchNoLoginKinds } from "../api/agent-options";
import { kindModelsOf } from "../api/agent-model-logic";
import { nextAgentColor } from "../composables/agentView";
import { fetchKurocoCandidates, kurocoAgentAdd } from "../api/kuroco-agents";
import { kurocoAuthLine, kurocoFreeName, type KurocoCandidate, type KurocoSavedAgent } from "../api/kuroco-agent-add";
import { fetchKurocoAgentAuth } from "../api/kuroco-auth";
import type { KurocoAuthView } from "../api/kuroco-auth-gate";
import { kurocoAuthTarget } from "../api/kuroco-wizard-auth";
import { mcpAppAuthOutcomeOf, type McpAppAuthOutcome, type McpAppSettled } from "../api/mcp-app-settled";
import { agentErrorText, agentExecutableCheck, fetchKindModels, namedAgentCreate, type KindModels, type NamedAgent, type NamedAgentKind } from "../api/center";

const open = defineModel<boolean>("open", { required: true });
/** `paste`: the center takes a pasted credential (false: an older one). `canLogin`: it can log an agent in at all (a still older one cannot: saved, and closed). */
const props = withDefaults(defineProps<{ existing: string[]; /** false: the center has no default-model choice (an older one): no model field, and the save goes without it. */ models?: boolean; paste?: boolean; canLogin?: boolean; /** The colours the rows use now (null: a center older than 0.1.112, no colour to choose). */ existingColors?: string[] | null }>(), { paste: true, canLogin: true, existingColors: null, models: true });
/** `changed`: an agent was made, or logged in (the list reads again). */
const emit = defineEmits<{ changed: [agent: NamedAgent]; /** #237: a registered Kuroco agent was saved (it is not a named-agent row). */ kurocoChanged: [agent: KurocoSavedAgent] }>();

type Step = "kind" | "name" | "login" | "done";
const step = ref<Step>("kind");
const kind = ref<NamedAgentKind>("claude");
const name = ref("");
const path = ref("");
const kinds = ref<CenterAgent[]>([]);
/** null: the center has no lists (older). undefined: not read yet. */
const kindModels = ref<KindModels[] | null | undefined>(undefined);
const modelId = ref<string | null>(null);
const kindModel = computed(() => kindModelsOf(kindModels.value, kind.value));
/** The model choice is there and needed: a list that is ready. */
const modelNeeded = computed(() => props.models && kindModels.value !== null);
const modelMissing = computed(() => modelNeeded.value && !modelId.value);
const modelBlocked = computed(() => modelNeeded.value && (kindModels.value === undefined || !kindModel.value?.catalogAvailable));
/** The kinds whose login bantou does not handle (JAI): no login step; the wizard ends at the save. */
const noLogin = ref<string[]>([]);
let noLoginRead: Promise<string[]> = Promise.resolve([]);
/** 0.1.112: the colour starts as one no row uses yet (all in use: round again); it can be changed here. */
const color = ref(nextAgentColor(props.existingColors ?? []));
const created = ref<NamedAgent | null>(null);
const saving = ref(false);
const error = ref<string | null>(null);
const checkResult = ref<{ ok: boolean; text: string; warning?: string | null } | null>(null);
const checking = ref(false);
// ---- #237: a registered Kuroco agent ----
/** The registered Kuroco agents to offer. Empty on a center that cannot tell them: the kind step is then as it was. */
const kurocoList = ref<KurocoCandidate[]>([]);
/** The picked Kuroco agent (null: a built-in kind is picked). */
const kurocoPick = ref<KurocoCandidate | null>(null);
/** The model key to save (undefined: the agent's default at launch). */
const kurocoModel = ref<string | undefined>(undefined);
/** The picked agent's auth state. undefined: being read. null: the read failed. */
const kurocoAuth = ref<KurocoAuthView | null | undefined>(undefined);
const kurocoLine = computed(() => (kurocoAuth.value ? kurocoAuthLine(kurocoAuth.value) : null));
const kurocoCreated = ref<KurocoSavedAgent | null>(null);
let kurocoAuthReq = 0;
/** #254: the id of the auth request the Panel is asked to observe (null: none pending). */
const kurocoAuthRequestId = ref<string | null>(null);
let kurocoAuthResolve: ((o: McpAppAuthOutcome) => void) | null = null;
/** Ends the pending auth request once (none pending: nothing happens). */
function endKurocoAuth(outcome: McpAppAuthOutcome) {
  const resolve = kurocoAuthResolve;
  kurocoAuthResolve = null;
  kurocoAuthRequestId.value = null;
  resolve?.(outcome);
}
/** The Panel's end of an App: only the pending request's own id ends it. */
function onKurocoSettled(s: McpAppSettled) {
  if (s.requestId === kurocoAuthRequestId.value) endKurocoAuth(mcpAppAuthOutcomeOf(s.outcome));
}
/** The Panel cannot show an App here at all (a center without the list): the pending request ends as unavailable. */
function onKurocoUnavailable(requestId: string) {
  if (requestId === kurocoAuthRequestId.value) endKurocoAuth("unavailable");
}
onBeforeUnmount(() => endKurocoAuth("cancelled"));
const kurocoModelItems = computed(() => (kurocoPick.value?.models ?? []).map((m) => ({ label: m.id === kurocoPick.value?.defaultModelId ? `${m.label}（既定）` : m.label, value: m.id })));
/** The add is refused before it is tried: the state is being read, or says the agent cannot be added now. */
const kurocoBlocked = computed(() => kurocoAuth.value === undefined || kurocoLine.value?.tone === "blocked");
/** A failed read or an older center gives no candidates (the kind step stays as it was). */
function loadKurocoCandidates() {
  void fetchKurocoCandidates().then((l) => (kurocoList.value = l));
}
function pickKind(k: NamedAgentKind) {
  kurocoPick.value = null;
  if (kind.value === k) name.value = freeName(k);
  kind.value = k;
}
function pickKuroco(c: KurocoCandidate) {
  kurocoPick.value = c;
  kurocoModel.value = c.defaultModelId ?? undefined;
  name.value = kurocoFreeName(c.agentName, props.existing);
  error.value = null;
}
async function readKurocoAuth() {
  const c = kurocoPick.value;
  if (!c) return;
  kurocoAuth.value = undefined;
  try {
    const v = await fetchKurocoAgentAuth(c.agentName);
    if (kurocoPick.value === c) kurocoAuth.value = v;
  } catch {
    if (kurocoPick.value === c) kurocoAuth.value = null;
  }
}
function next() {
  error.value = null;
  step.value = "name";
  if (kurocoPick.value) void readKurocoAuth();
}
async function saveKuroco() {
  const c = kurocoPick.value;
  if (!c || !trimmed.value || nameError.value || saving.value || kurocoBlocked.value) return;
  saving.value = true;
  error.value = null;
  try {
    // #254: the Panel below is the one open and the one end. A view of another name shows nothing.
    const showAuthApp = async (view: KurocoAuthView): Promise<McpAppAuthOutcome> => {
      if (view.agentName !== c.agentName || kurocoPick.value !== c) return "unavailable";
      endKurocoAuth("cancelled");
      return new Promise<McpAppAuthOutcome>((resolve) => {
        kurocoAuthResolve = resolve;
        kurocoAuthRequestId.value = `kuroco-auth-${++kurocoAuthReq}`;
      });
    };
    const r = await kurocoAgentAdd({ name: trimmed.value, agentName: c.agentName, modelKey: kurocoModel.value ?? null }, showAuthApp);
    if (r.ok) {
      kurocoCreated.value = r.agent;
      emit("kurocoChanged", r.agent);
      step.value = "done";
    } else {
      error.value = r.text;
      // the state may have changed on the way (the auth screen, an expiry): show it as it is now
      void readKurocoAuth();
    }
  } finally {
    saving.value = false;
  }
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^.*?OPERATION_FAILED:?\s*/, "");

/** The kinds this screen knows how to install. The center's other kinds (`agents`, e.g. JAI) follow them. */
const KNOWN: { value: NamedAgentKind; label: string; install: string }[] = [
  { value: "claude", label: "Claude", install: "Claude の公式の install 手順で入れる" },
  { value: "codex", label: "Codex", install: "npm i -g @openai/codex で入れる" },
];
const KINDS = computed(() => [
  ...KNOWN,
  ...kinds.value.filter((a) => !KNOWN.some((k) => k.value === a.id)).map((a) => ({ value: a.id, label: a.label, install: "center の host に実行 file を入れる" })),
]);
const kindInfo = (k: string) => kinds.value.find((x) => x.id === k);
/** A kind whose executable is not found (the center says so); unknown availability counts as found. */
const missing = (k: string) => kindInfo(k)?.available === false;
const picked = computed(() => KINDS.value.find((k) => k.value === kind.value) ?? KNOWN[0]!);
const trimmed = computed(() => name.value.trim());
const nameError = computed(() => (trimmed.value && !created.value && props.existing.includes(trimmed.value) ? "既に使われている名前" : null));
const canNext = computed(() => !!kurocoPick.value || !missing(kind.value) || !!checkResult.value?.ok);

/** A name no row has: the kind's own, else `kind-2`, `kind-3`... (so the red 「既に使われている名前」 is not there at the start). */
const freeName = (k: string) => {
  if (!props.existing.includes(k)) return k;
  for (let i = 2; ; i++) if (!props.existing.includes(`${k}-${i}`)) return `${k}-${i}`;
};

onMounted(() => {
  fetchAgents().then((l) => (kinds.value = l)).catch(() => (kinds.value = []));
  fetchKindModels().then((l) => (kindModels.value = l)).catch(() => (kindModels.value = []));
  // a failed read: every kind keeps its login step (as before)
  noLoginRead = fetchNoLoginKinds().catch(() => []);
  void noLoginRead.then((l) => (noLogin.value = l));
  name.value = freeName(kind.value);
  loadKurocoCandidates();
});
// #237: read at each opening too (the wizard stays mounted while closed, and the registered agents change in the plugin screen)
watch(open, (v) => { if (v) loadKurocoCandidates(); });
watch(kind, (k) => {
  modelId.value = null;
  name.value = freeName(k);
  checkResult.value = null;
  path.value = "";
});
watch(path, () => (checkResult.value = null));

async function check() {
  if (!path.value.trim()) return;
  checking.value = true;
  try {
    const r = await agentExecutableCheck(kind.value, path.value.trim());
    checkResult.value = r.ok ? { ok: true, text: `${r.version ?? "版は不明"}${r.resolvedPath ? `（${r.resolvedPath}）` : ""}`, warning: r.warning ?? null } : { ok: false, text: r.reason ?? "使えません" };
  } catch (e) {
    checkResult.value = { ok: false, text: messageOf(e) };
  } finally {
    checking.value = false;
  }
}

async function save() {
  if (!trimmed.value || nameError.value || saving.value || modelMissing.value || modelBlocked.value) return;
  saving.value = true;
  error.value = null;
  try {
    created.value = await namedAgentCreate(trimmed.value, kind.value, path.value.trim() || null, props.existingColors ? color.value : null, modelNeeded.value ? modelId.value : null);
    emit("changed", created.value);
    if ((await noLoginRead).includes(kind.value)) step.value = "done";
    else if (props.canLogin) step.value = "login";
    else close();
  } catch (e) {
    error.value = agentErrorText(e);
  } finally {
    saving.value = false;
  }
}

function onLoginDone(ok: boolean) {
  if (!ok) return;
  step.value = "done";
  if (created.value) emit("changed", created.value);
}
const login = ref<{ cancelPending: () => void } | null>(null);
/** Closed on purpose: a browser login still waiting for a code is cancelled, so the list says 「ログインが必要」 and it can be begun again. */
function cancelPending() {
  login.value?.cancelPending();
}
defineExpose({ cancelPending });
function onOpen(v: boolean) {
  if (!v) cancelPending();
  if (!v) endKurocoAuth("cancelled");
  open.value = v;
}
const close = () => onOpen(false);
// short: on a 320px wide phone a longer title runs under the ×
const steps = computed(() => (kurocoPick.value || noLogin.value.includes(kind.value) ? 2 : 3));
const STEP_TEXT = computed<Record<Step, string | undefined>>(() => ({ kind: `1/${steps.value} 使うエージェントを選ぶ`, name: `2/${steps.value} 名前を決める`, login: "3/3 ログインする", done: undefined }));
</script>

<template>
  <UModal :open="open" :title="step === 'done' ? '追加できた' : 'エージェントを追加'" :description="STEP_TEXT[step]" :ui="{ content: 'max-w-lg' }" @update:open="onOpen">
    <template #body>
      <div class="flex flex-col gap-3" data-testid="add-agent-wizard" :data-step="step">
        <template v-if="step === 'kind'">
          <div class="flex flex-col gap-2" data-testid="wizard-kinds">
            <button
              v-for="k in KINDS"
              :key="k.value"
              type="button"
              class="border-cork-border flex min-h-11 items-center gap-2 rounded border p-2 text-left text-sm"
              :class="!kurocoPick && kind === k.value ? 'border-primary bg-cork-surface' : ''"
              :data-testid="`wizard-kind-${k.value}`"
              @click="pickKind(k.value)"
            >
              <span class="font-medium">{{ k.label }}</span>
              <span v-if="missing(k.value)" class="text-cork-warning-text text-xs">実行 file が見つからない</span>
            </button>
          </div>
          <div v-if="kurocoList.length" class="flex flex-col gap-2" data-testid="wizard-kuroco-agents">
            <p class="text-cork-muted text-xs">プラグインのエージェント（エージェントプラグイン管理で登録した物）</p>
            <button
              v-for="c in kurocoList"
              :key="c.agentName"
              type="button"
              class="border-cork-border flex min-h-11 items-center gap-2 rounded border p-2 text-left text-sm"
              :class="kurocoPick?.agentName === c.agentName ? 'border-primary bg-cork-surface' : ''"
              :data-testid="`wizard-kuroco-${c.agentName}`"
              @click="pickKuroco(c)"
            >
              <span class="font-medium break-all">{{ c.agentName }}</span>
            </button>
          </div>
          <div v-if="!kurocoPick && missing(kind)" class="flex flex-col gap-2" data-testid="wizard-missing">
            <p class="text-cork-muted text-xs">実行 file が見つからない。{{ picked.install }}。入れた場所が分かる時は path を指定する</p>
            <div class="flex gap-2">
              <UInput v-model="path" class="min-w-0 flex-1 font-mono" placeholder="実行 file の path" data-testid="wizard-path" />
              <UButton size="sm" variant="soft" label="確かめる" :loading="checking" :disabled="!path.trim()" data-testid="wizard-path-check" @click="check" />
            </div>
            <p v-if="checkResult" class="text-xs whitespace-pre-wrap" :class="checkResult.ok ? 'text-cork-muted' : 'text-cork-danger-text'" data-testid="wizard-path-result">{{ checkResult.text }}</p>
            <p v-if="checkResult?.warning" class="text-cork-warning-text text-xs whitespace-pre-wrap" data-testid="wizard-path-warning">注意: {{ checkResult.warning }}</p>
          </div>
          <div class="flex justify-end gap-2">
            <UButton variant="ghost" color="neutral" label="やめる" data-testid="wizard-cancel" @click="close" />
            <UButton label="次へ" :disabled="!canNext" data-testid="wizard-next" @click="next" />
          </div>
        </template>

        <template v-else-if="step === 'name' && kurocoPick">
          <p class="text-cork-muted text-xs break-all" data-testid="wizard-kuroco-picked">プラグインのエージェント: {{ kurocoPick.agentName }}</p>
          <UFormField label="名前" :error="nameError ?? undefined">
            <UInput v-model="name" class="w-full" data-testid="wizard-name" @keydown.enter="saveKuroco" />
          </UFormField>
          <UFormField v-if="kurocoModelItems.length" label="モデル" description="選んだモデルで session が始まる">
            <USelect v-model="kurocoModel" :items="kurocoModelItems" class="w-full" data-testid="wizard-kuroco-model" />
          </UFormField>
          <p v-if="kurocoAuth === undefined" class="text-cork-muted text-xs" data-testid="wizard-kuroco-auth" data-tone="reading">認証の状態を確かめています</p>
          <p v-else-if="kurocoLine" class="text-xs whitespace-pre-wrap" :class="kurocoLine.tone === 'ok' ? 'text-cork-muted' : kurocoLine.tone === 'needed' ? 'text-cork-warning-text' : 'text-cork-danger-text'" data-testid="wizard-kuroco-auth" :data-tone="kurocoLine.tone" :data-state="kurocoAuth?.state">{{ kurocoLine.text }}</p>
          <p v-else class="text-cork-danger-text text-xs" data-testid="wizard-kuroco-auth" data-tone="failed">認証の状態を確かめられません。追加の時にもう一度確かめます</p>
          <McpAppPanel v-if="kurocoPick" id-prefix="wizard-kuroco" servers-text="" :internal-target="kurocoAuthTarget(kurocoPick.agentName)" :auth-request-id="kurocoAuthRequestId" @settled="onKurocoSettled" @unavailable="onKurocoUnavailable" />
          <p v-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="wizard-error">{{ error }}</p>
          <div class="flex justify-end gap-2">
            <UButton variant="ghost" color="neutral" label="戻る" :disabled="saving" @click="step = 'kind'" />
            <UButton label="追加" :loading="saving" :disabled="!trimmed || !!nameError || saving || kurocoBlocked" data-testid="wizard-save" @click="saveKuroco" />
          </div>
        </template>

        <template v-else-if="step === 'name'">
          <UFormField label="名前" :error="nameError ?? undefined">
            <UInput v-model="name" class="w-full" data-testid="wizard-name" @keydown.enter="save" />
          </UFormField>
          <UFormField v-if="existingColors" label="色" description="session 一覧と見出しのアイコンの色">
            <AgentColorPicker v-model="color" testid="wizard-color" />
          </UFormField>
          <UFormField label="既定のモデル" :description="kindModels === null || !models ? undefined : '選んだモデルで session が始まる（session ごとに替えられる）'">
            <AgentModelSelect v-model="modelId" :kind="models ? kindModel : null" :loading="models && kindModels === undefined" testid="wizard-model" />
          </UFormField>
          <p v-if="modelMissing && !modelBlocked" class="text-cork-muted text-xs" data-testid="wizard-model-needed">既定のモデルを選ぶと追加できます</p>
          <p v-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="wizard-error">{{ error }}</p>
          <div class="flex justify-end gap-2">
            <UButton variant="ghost" color="neutral" label="戻る" :disabled="saving" @click="step = 'kind'" />
            <UButton label="追加" :loading="saving" :disabled="!trimmed || !!nameError || modelMissing || modelBlocked || saving" data-testid="wizard-save" @click="save" />
          </div>
        </template>

        <template v-else-if="step === 'login' && created">
          <AgentLoginStep ref="login" :agent="created" :paste="paste" :closable="false" @done="onLoginDone" @close="close" />
          <p class="text-cork-muted text-xs">ここで閉じても「{{ created.name }}」は残る。ログインはいつでも出来る（center の設定 → エージェント）</p>
          <div class="flex justify-end">
            <UButton variant="ghost" color="neutral" label="閉じる" data-testid="wizard-close-login" @click="close" />
          </div>
        </template>

        <template v-else-if="kurocoCreated">
          <p class="text-sm" data-testid="wizard-done">「{{ kurocoCreated.name }}」を追加できた</p>
          <div class="flex justify-end">
            <UButton label="閉じる" data-testid="wizard-close" @click="close" />
          </div>
        </template>

        <template v-else>
          <p class="text-sm" data-testid="wizard-done">「{{ created?.name }}」{{ created && noLogin.includes(created.kind) ? "を追加できた" : "にログインできた" }}</p>
          <div class="flex justify-end">
            <UButton label="閉じる" data-testid="wizard-close" @click="close" />
          </div>
        </template>
      </div>
    </template>
  </UModal>
</template>
