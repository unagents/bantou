<script setup lang="ts">
import { createSession, createSessionWithAgentId, fetchAgents, sessionPathHints, type CenterAgent } from "../api";
import { fetchKindModels, namedAgentList, sessionSetModel, type KindModels, type NamedAgent } from "../api/center";
import { createErrorText, createRefusalText } from "../api/session-model-text";
import { repoConnectionRepos } from "../api/repo";
import { filterRepoRows, mergeRepoRows, repoChoiceOf, repoErrorText, repoKindLabel, repoRefusalText, repoRowKey, repoTargets, type RepoMode, type RepoRow } from "../api/repo-util";
import { useRepoConnections } from "../composables/repoConnections";
import { kindModelsOf, modelForCreate } from "../api/agent-model-logic";
import { isSchemaRejection } from "../api/session-changes-util";
import { setAgentColors, setNamedAgentCount } from "../composables/agentView";
import { namedAgentChoices } from "../composables/namedAgents";
import { DEFAULT_AGENT, showAgentPicker } from "../composables/agentView";
import { draftError, emptyDraft, toCreate } from "../composables/sessionInstructions";

const open = defineModel<boolean>("open", { required: true });
const props = defineProps<{ existing: string[] }>();
const emit = defineEmits<{ done: [name: string] }>();

const NAME_PATTERN = /^[A-Za-z0-9_-]+$/;

const name = ref("");
const folder = ref("");
const workspace = ref<string | null>(null);
const canPick = ref(false);
const draft = ref(emptyDraft());
const problem = computed(() => draftError(draft.value));
const agents = ref<CenterAgent[]>([]);
const agent = ref(DEFAULT_AGENT);
const picker = computed(() => showAgentPicker(agents.value));
const agentItems = computed(() =>
  agents.value.map((a) => ({ label: a.label, value: a.id, disabled: !a.available, description: a.available ? undefined : (a.reason ?? "この center では使えません") })),
);
// Named agents (a center with `namedAgents`): the choices are only them (added in the settings). `list`: null = still reading;
// "old" = a center without `namedAgents` (the kinds above); "error" = the read failed (not the same as 0 rows); an array = the rows (may be empty).
const list = ref<NamedAgent[] | null | "old" | "error">(null);
const named = computed(() => (Array.isArray(list.value) ? list.value : null));
const listReason = ref("");
/** Why create is off for the agent (null: fine). With 2 or more rows nothing is chosen until the user picks one. */
const agentBlock = computed<string | null>(() => {
  if (list.value === "old") return null;
  if (list.value === null) return null; // asked for while it is read: waits for it (see `waiting`)
  if (list.value === "error") return `エージェントの一覧を読めない（読み直している）: ${listReason.value}`;
  if (list.value.length === 0) return "先にエージェントを追加する（center の設定 → エージェント）";
  if (!namedPicked.value) return "エージェントを選ぶと作成できる";
  return null;
});
const namedPick = ref("");
const namedItems = computed(() =>
  namedAgentChoices(named.value ?? [], (kind) => {
    const a = agents.value.find((x) => x.id === kind);
    return a ? { ok: a.available, reason: a.reason } : { ok: true };
  }, agents.value),
);
const namedPicked = computed(() => named.value?.find((a) => a.id === namedPick.value) ?? null);
// The model of the picked agent: starts at its default model; another agent -> that agent's default again.
const kinds = ref<KindModels[] | null | undefined>(undefined);
const modelPick = ref<string | null>(null);
const kindOfPicked = computed(() => kindModelsOf(kinds.value, namedPicked.value?.kind));
const modelChoices = computed(() => (kinds.value === null ? null : (kindOfPicked.value?.models ?? [])));
const modelReason = computed(() => (kindOfPicked.value && !kindOfPicked.value.catalogAvailable ? (kindOfPicked.value.catalogReason ?? "モデルの一覧を用意できません") : null));
watch(namedPicked, (a) => {
  if (a) agent.value = a.kind;
  modelPick.value = a?.defaultModelId ?? null;
});
const agentsReady = ref(false);
/** The new-session default is chosen from the start unless it cannot be chosen here (its kind is not usable on this center): then the user chooses. */
function preselect() {
  const l = named.value;
  if (!l || namedPick.value || !agentsReady.value) return;
  const d = l.find((a) => a.isNewSessionDefault);
  if (!d) return;
  const k = agents.value.find((x) => x.id === d.kind);
  if (k && !k.available) return;
  namedPick.value = d.id;
}
watch(agentsReady, preselect);
const picked = computed(() => agents.value.find((a) => a.id === agent.value));
// The repository of the new project (project-repository.md 3.3): 既存 / 新規 / まだ用意しない. Only with a center that has the
// repository connections; an older one keeps the folder field (the center of that version takes the folder from here).
const conns = useRepoConnections();
/** The old dialog (the folder field): the center has no repository connections. */
const oldCenter = computed(() => conns.state.value.kind === "old");
const repoUi = computed(() => conns.state.value.kind === "ready" || conns.state.value.kind === "error");
const connections = computed(() => (conns.state.value.kind === "ready" ? conns.state.value.rows : []));
const repoMode = ref<RepoMode>("local");
const REPO_MODES: { label: string; value: RepoMode; description?: string }[] = [
  { label: "既存のリポジトリから選ぶ", value: "existing" },
  { label: "新規に作る", value: "new" },
  { label: "まだ用意しない", value: "local", description: "ローカル git を自動で作る" },
];
const connectionsOpen = ref(false);
// 既存: the repositories of every connection in one list, narrowed by what is typed
const repoRows = ref<RepoRow[]>([]);
const repoErrors = ref<string[]>([]);
const reposLoading = ref(false);
const repoQuery = ref("");
const repoPick = ref("");
const shownRepos = computed(() => filterRepoRows(repoRows.value, repoQuery.value));
const pickedRepo = computed(() => repoRows.value.find((r) => repoRowKey(r) === repoPick.value) ?? null);
let repoReads = 0;
async function readRepos() {
  const read = ++repoReads;
  const list = connections.value;
  reposLoading.value = true;
  const got = await Promise.allSettled(list.map((c) => repoConnectionRepos(c.id)));
  if (gone || read !== repoReads) return;
  repoRows.value = mergeRepoRows(got.flatMap((r, i) => (r.status === "fulfilled" ? [{ connection: list[i]!, repos: r.value }] : [])));
  // one connection that cannot be read does not take the others' repositories away
  repoErrors.value = got.flatMap((r, i) => (r.status === "rejected" ? [`${repoKindLabel(list[i]!.kind)} ${list[i]!.label}: ${repoErrorText(r.reason)}`] : []));
  if (!pickedRepo.value) repoPick.value = "";
  reposLoading.value = false;
}
watch([repoMode, connections], ([m]) => m === "existing" && void readRepos());
// 新規: where (a connection's owner) and the name (the session's name until it is typed over); private unless unticked
const targets = computed(() => repoTargets(connections.value));
const targetPick = ref("");
watch(targets, (t) => {
  if (t.some((x) => x.value === targetPick.value && !x.disabled)) return;
  const free = t.filter((x) => !x.disabled);
  targetPick.value = free.length === 1 ? free[0]!.value : "";
});
const newRepoName = ref("");
const newRepoNameTyped = ref(false);
const newRepoPrivate = ref(true);
const repoChoice = computed(() =>
  repoChoiceOf(repoUi.value ? repoMode.value : "local", {
    connections: connections.value.length,
    picked: pickedRepo.value,
    target: targets.value.find((t) => t.value === targetPick.value && !t.disabled) ?? null,
    newName: newRepoNameTyped.value ? newRepoName.value : name.value,
    private: newRepoPrivate.value,
  }),
);
const toast = useToast();
const busy = ref(false);
const actionError = ref<string | null>(null);
/** The reason is under the create button, the dialog's end: without this a refused create looks like nothing happened. */
const errorEl = ref<HTMLElement | null>(null);
watch(actionError, (v) => v && void nextTick(() => errorEl.value?.scrollIntoView({ block: "nearest" })));

const trimmed = computed(() => name.value.trim());
const nameError = computed(() => {
  if (!trimmed.value) return null;
  if (!NAME_PATTERN.test(trimmed.value)) return "英数字と _ - のみ";
  // While our own create runs, the center already lists the name (it lists, then starts): that is not a clash.
  if (!busy.value && props.existing.includes(trimmed.value)) return "既に使われている名前";
  return null;
});

/** The center's default folder shown while the field is empty (follows the name). */
const folderPlaceholder = computed(() => {
  if (!workspace.value) return "空ならセンターが決める（<workspace>/<名前>）";
  const sep = workspace.value.includes("\\") ? "\\" : "/";
  return `${workspace.value.replace(/[\\/]+$/, "")}${sep}${NAME_PATTERN.test(trimmed.value) ? trimmed.value : "<名前>"}`;
});

let retry: ReturnType<typeof setTimeout> | undefined;
let gone = false;
onBeforeUnmount(() => {
  gone = true;
  clearTimeout(retry);
});
/** 「作成」 (or Enter) came before the agents were read: created once they are, if there is nothing left to choose. */
const waiting = ref(false);
watch(list, (l) => {
  if (l === null || !waiting.value) return;
  waiting.value = false;
  void nextTick(create); // after the one agent is picked
});
/** Without the agents nothing can be created: a failed read is tried again while the dialog is open. */
async function readAgents() {
  try {
    const l = await namedAgentList();
    if (gone) return;
    list.value = l;
    setNamedAgentCount(l.length);
    setAgentColors(l);
    // one agent: chosen for the user; two or more: the center's "new-session default" if it can be used (it can be changed), else the user chooses
    namedPick.value = l.length === 1 ? l[0]!.id : "";
    preselect();
  } catch (e) {
    if (gone) return;
    if (isSchemaRejection(e)) return void (list.value = "old");
    listReason.value = e instanceof Error ? e.message : String(e);
    list.value = "error";
    retry = setTimeout(() => void readAgents(), 3000);
  }
}
onMounted(async () => {
  fetchKindModels().then((k) => (kinds.value = k)).catch(() => (kinds.value = []));
  fetchAgents().then((l) => (agents.value = l)).catch(() => (agents.value = [])).finally(() => (agentsReady.value = true));
  void readAgents();
  void conns.reload();
  try {
    const h = await sessionPathHints();
    workspace.value = h.workspace;
    canPick.value = h.canPick;
  } catch {
    // the hints only help; the field works without them
  }
});

async function create() {
  if (busy.value || !trimmed.value || nameError.value || problem.value || agentBlock.value || repoChoice.value.block) return;
  if (list.value === null) return void (waiting.value = true);
  busy.value = true;
  actionError.value = null;
  try {
    const n = named.value ? namedPicked.value : null;
    // the folder is the center's to decide; only a center before the repository connections is told one
    const dir = oldCenter.value ? folder.value : undefined;
    const repo = repoChoice.value.choice;
    // A named agent creates by its id (the center decides by it alone).
    // The chosen model goes with the create (`model`); a center without that argument creates first, then the model is set below.
    const wanted = n ? modelForCreate(modelPick.value, n) : null;
    let modelPassed = false;
    if (n) modelPassed = (await createSessionWithAgentId(trimmed.value, n.id, toCreate(draft.value), dir, wanted, repo)).modelPassed;
    else await createSession(trimmed.value, toCreate(draft.value), dir, picker.value || n ? agent.value : undefined, repo);
    // A model other than the agent's default (the center's create has no model field: it is set right after, as the session setting)
    if (wanted && !modelPassed) {
      try {
        await sessionSetModel(trimmed.value, wanted, false);
      } catch (e) {
        // the session is there and this dialog closes: said outside of it
        toast.add({ title: `${trimmed.value} は作りましたが、モデルは設定できませんでした`, description: `セッションの設定で選び直してください（${createRefusalText(e)}）`, color: "warning", duration: 15_000 });
      }
    }
    emit("done", trimmed.value);
    open.value = false;
  } catch (e) {
    actionError.value = repoRefusalText(e) ?? createErrorText(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UModal v-model:open="open" title="セッション追加" description="名前を付けて center に新しく作る" :ui="{ content: 'max-w-lg' }">
    <template #body>
      <div class="flex flex-col gap-4" data-testid="add-dialog">
        <UFormField label="新しく作る" :error="nameError ?? undefined" help="英数字と _ - のみ。center の一覧にある名前とは重複できない">
          <UInput v-model="name" class="w-full" placeholder="セッション名" data-testid="add-name" @keydown.enter="create" />
        </UFormField>
        <UFormField v-if="repoUi" label="リポジトリ" help="プロジェクトの置き場所は center が決める">
          <URadioGroup
            v-model="repoMode"
            :items="REPO_MODES"
            value-key="value"
            :ui="{ container: 'pointer-coarse:h-11', label: 'pointer-coarse:flex pointer-coarse:min-h-11 pointer-coarse:items-center', description: 'pointer-coarse:-mt-2 pointer-coarse:pb-2' }"
            data-testid="add-repo-mode"
          />
        </UFormField>
        <p v-if="repoUi && conns.state.value.kind === 'error'" class="text-cork-danger-text text-xs break-words" data-testid="add-repo-connections-error">接続の一覧を読めない: {{ conns.state.value.message }}</p>
        <div v-if="repoUi && repoMode !== 'local' && !connections.length" class="border-cork-border flex flex-col items-start gap-2 rounded border p-3 text-sm" data-testid="add-repo-none">
          <p>GitHub・Gitea の接続が無い。接続を足すと、リポジトリを選んだり新規に作ったり出来る</p>
          <p class="text-cork-muted text-xs">接続しなくても「まだ用意しない」で作成できる</p>
          <UButton size="sm" icon="i-lucide-plug" label="接続の設定を開く" class="pointer-coarse:min-h-11" data-testid="add-repo-open-connections" @click="connectionsOpen = true" />
        </div>
        <div v-else-if="repoUi && repoMode === 'existing'" class="flex min-w-0 flex-col gap-2" data-testid="add-repo-existing">
          <div class="flex min-w-0 gap-2">
            <UInput v-model="repoQuery" class="min-w-0 flex-1" icon="i-lucide-search" placeholder="絞り込む（owner / 名前）" data-testid="add-repo-filter" />
            <UButton size="sm" variant="soft" color="neutral" icon="i-lucide-refresh-cw" aria-label="読み直す" :loading="reposLoading" data-testid="add-repo-reload" @click="readRepos" />
          </div>
          <p v-for="(t, i) in repoErrors" :key="i" class="text-cork-warning-text text-xs break-words" data-testid="add-repo-error">{{ t }}</p>
          <p v-if="reposLoading && !repoRows.length" class="text-cork-muted text-xs">リポジトリを読んでいる…</p>
          <p v-else-if="!shownRepos.length" class="text-cork-muted text-xs" data-testid="add-repo-empty">{{ repoRows.length ? "当てはまるリポジトリが無い" : "リポジトリが無い" }}</p>
          <ul v-else class="border-cork-border flex max-h-56 flex-col overflow-y-auto rounded border" role="listbox" aria-label="リポジトリ" data-testid="add-repo-list">
            <li v-for="r in shownRepos" :key="repoRowKey(r)" role="option" :aria-selected="repoPick === repoRowKey(r)">
              <button
                type="button"
                class="flex min-h-9 w-full min-w-0 flex-wrap items-center gap-x-2 px-2 py-1 text-left text-sm pointer-coarse:min-h-11"
                :class="repoPick === repoRowKey(r) ? 'bg-cork-surface font-medium' : ''"
                :data-testid="`add-repo-row-${r.owner}/${r.name}`"
                :data-picked="repoPick === repoRowKey(r)"
                @click="repoPick = repoRowKey(r)"
              >
                <UIcon :name="repoPick === repoRowKey(r) ? 'i-lucide-circle-check' : 'i-lucide-circle'" class="shrink-0" :class="repoPick === repoRowKey(r) ? 'text-primary' : 'text-cork-muted'" />
                <span class="min-w-0 font-mono break-all">{{ r.owner }}/{{ r.name }}</span>
                <span v-if="r.private" class="text-cork-muted text-xs">private</span>
                <span class="text-cork-muted ml-auto text-xs break-all">{{ repoKindLabel(r.kind) }} {{ r.connectionLabel }}</span>
              </button>
            </li>
          </ul>
        </div>
        <div v-else-if="repoUi && repoMode === 'new'" class="flex min-w-0 flex-col gap-3" data-testid="add-repo-new">
          <UFormField label="作る先">
            <USelect v-model="targetPick" :items="targets" value-key="value" class="w-full" placeholder="接続と owner を選ぶ" data-testid="add-repo-target" />
          </UFormField>
          <UFormField label="リポジトリの名前">
            <UInput :model-value="newRepoNameTyped ? newRepoName : name" class="w-full font-mono" placeholder="セッション名と同じ" data-testid="add-repo-name" @update:model-value="(v: string | number) => ((newRepoName = String(v)), (newRepoNameTyped = true))" />
          </UFormField>
          <UCheckbox v-model="newRepoPrivate" label="private にする" data-testid="add-repo-private" />
        </div>
        <UFormField
          v-if="oldCenter"
          label="フォルダ"
          :help="
            canPick
              ? 'クリックでフォルダ選択ダイアログを開く。選ばなければ既定の場所に作る。無ければ作られる'
              : 'center のホスト上の絶対パス（この PC のパスではない）。空なら center の既定の場所に作る。無ければ作られる'
          "
        >
          <PathField v-model="folder" :can-pick="canPick" :placeholder="folderPlaceholder" testid="add-folder" @enter="create" @error="actionError = $event" />
        </UFormField>
        <UFormField v-if="named && named.length" label="エージェント" help="center の設定 → エージェント で追加したものから選ぶ">
          <URadioGroup
            v-model="namedPick"
            :items="namedItems"
            value-key="value"
            :ui="{ container: 'pointer-coarse:h-11', label: 'pointer-coarse:flex pointer-coarse:min-h-11 pointer-coarse:items-center', description: 'pointer-coarse:-mt-2 pointer-coarse:pb-2' }"
            data-testid="add-named-agent"
          />
        </UFormField>
        <UFormField v-else-if="picker && list === 'old'" label="エージェント">
          <URadioGroup v-model="agent" :items="agentItems" value-key="value" data-testid="add-agent" />
        </UFormField>
        <AgentModelSelect
          v-if="namedPicked && named && named.length"
          v-model="modelPick"
          :models="modelChoices"
          :unavailable-reason="modelReason"
          :loading="kinds === undefined"
          label="モデル"
          testid="add-model"
        />
        <ProjectSettingsFields v-model="draft" id-prefix="add" :agent="(picker || named) && picked ? { id: picked.id, label: picked.label, instructions: picked.capabilities?.instructions, outputStyle: picked.capabilities?.outputStyle } : null" :rows="4" :can-pick="canPick" @error="actionError = $event" />
        <p v-if="problem" class="text-cork-danger-text text-xs" data-testid="add-problem">{{ problem }}</p>
        <UButton
          class="self-end"
          label="作成"
          :loading="busy || waiting"
          :disabled="!trimmed || !!nameError || !!problem || !!agentBlock || !!repoChoice.block"
          data-testid="add-create"
          @click="create"
        />
        <p v-if="agentBlock" class="self-end text-xs break-words" :class="list === 'error' ? 'text-cork-danger-text' : 'text-cork-muted'" data-testid="add-agent-block">{{ agentBlock }}</p>
        <p v-if="!agentBlock && repoChoice.block" class="text-cork-muted self-end text-xs break-words" data-testid="add-repo-block">{{ repoChoice.block }}</p>
        <p v-if="actionError" ref="errorEl" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="add-action-error">
          {{ actionError }}
        </p>
      </div>
    </template>
  </UModal>
  <RepoConnectionsDialog v-if="connectionsOpen" v-model:open="connectionsOpen" />
</template>
