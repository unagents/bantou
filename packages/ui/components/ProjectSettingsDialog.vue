<script setup lang="ts">
import { getSessionSettings, sessionPathHints, sessionRestart, updateSession, updateSessionSettings } from "../api";
import type { Session } from "../types";
import { repoConnectionList, sessionRepository } from "../api/repo";
import { migrationNote, repositoryLines, type ProjectRepository, type RepoConnection } from "../api/repo-util";
import { useRepoMigrations } from "../composables/repoMigrations";
import { agentName, agentOf, agentUnusable } from "../composables/agentView";
import { draftError, draftOf, emptyDraft, toUpdate, type SettingsDraft } from "../composables/sessionInstructions";

const open = defineModel<boolean>("open", { required: true });
const props = defineProps<{ name: string; path?: string | null; existing?: string[]; row?: Session }>();
const agentScope = computed(() => (props.row ? { id: agentOf(props.row), label: agentName(props.row), instructions: props.row.capabilities?.instructions, outputStyle: props.row.capabilities?.outputStyle } : null));
const unusable = computed(() => agentUnusable(props.row));
const emit = defineEmits<{ renamed: [from: string, to: string]; updated: [] }>();

const NAME_PATTERN = /^[A-Za-z0-9_-]+$/;

const draft = ref<SettingsDraft>(emptyDraft());
const saved = ref<SettingsDraft>(emptyDraft());
const loaded = ref(false);
const busy = ref(false);
/** The restart button is the one running (the save button shows no spinner then). */
const restarting = ref(false);
const actionError = ref<string | null>(null);
/** This PC's folder dialog applies to the folder rows (own sidecar center on macOS / Windows). */
const canPick = ref(false);
const nameInput = ref("");
const pathInput = ref("");
const moveDir = ref(true);
// The project's repository (project-repository.md 3.2・14.2): shown; the one change here is 付け替え (a local git goes to a new remote one). null: a session before it, or a center that
// does not tell (the folder field stays as it was). With one, the path is the project's (the session starts in `<path>/repo`).
const repository = ref<ProjectRepository | null>(null);
const repoConnections = ref<RepoConnection[] | null>(null);
const repoLines = computed(() => (repository.value ? repositoryLines(repository.value, repoConnections.value) : null));
/** What the 付け替え did (said under the repository's lines, which show the new one then). */
const published = ref<string | null>(null);
async function onPublished(r: ProjectRepository | null, text: string) {
  const name = props.name;
  published.value = text;
  emit("updated");
  // the answer's repository is shown as it is (reading again would take the lines away for a moment); without one it is read
  if (!r) return void readRepository(name);
  repository.value = r;
  const l = await repoConnectionList().catch(() => null);
  if (name === props.name && open.value) repoConnections.value = l;
}
// A session before the repositories, on its way to the new layout (project-repository.md 5): it has no repository yet, so the note
// goes with the folder field. Read apart from the session list (a center without the field shows nothing).
const migrations = useRepoMigrations();
const migration = computed(() => (repository.value ? null : migrationNote(migrations.rows.value[props.name])));
async function readRepository(name: string) {
  repository.value = null;
  repoConnections.value = null;
  published.value = null;
  const r = await sessionRepository(name).catch(() => null);
  if (name !== props.name || !open.value) return;
  repository.value = r;
  // the folder field is not shown with a repository: what was typed into it before this answer is not saved
  if (r) pathInput.value = props.path ?? "";
  // the connection's name, for a remote one
  if (r && r.ref.kind !== "local") repoConnections.value = await repoConnectionList().catch(() => null);
}

watch(
  open,
  async (v) => {
    if (!v) return;
    loaded.value = false;
    actionError.value = null;
    nameInput.value = props.name;
    pathInput.value = props.path ?? "";
    moveDir.value = true;
    void readRepository(props.name);
    void migrations.reload();
    sessionPathHints().then((h) => (canPick.value = h.canPick)).catch(() => (canPick.value = false));
    try {
      saved.value = draftOf(await getSessionSettings(props.name));
      loaded.value = true;
    } catch (e) {
      saved.value = emptyDraft();
      actionError.value = String(e);
    }
    draft.value = { ...saved.value };
  },
  { immediate: true },
);

const settingsDirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(saved.value));
const newName = computed(() => nameInput.value.trim());
const newPath = computed(() => pathInput.value.trim());
const nameChanged = computed(() => newName.value !== props.name);
const pathChanged = computed(() => !!newPath.value && newPath.value !== (props.path ?? ""));
const dirty = computed(() => settingsDirty.value || nameChanged.value || pathChanged.value);
const nameError = computed(() => {
  if (!newName.value) return "名前を入れる";
  if (!NAME_PATTERN.test(newName.value)) return "英数字と _ - のみ";
  // While our own rename runs, the center already lists the new name (it lists, then settles): that is not a clash.
  if (!busy.value && nameChanged.value && props.existing?.includes(newName.value)) return "既に使われている名前";
  return null;
});
const problem = computed(() => draftError(draft.value));

/** Save what changed. Returns the session's name afterwards (a rename changes it), or null when nothing was saved. */
async function saveChanges(): Promise<{ name: string; restarted: boolean }> {
  if (settingsDirty.value) {
    // mcpServers / memory go only when changed (unchanged, they equal the saved text)
    const body = toUpdate(draft.value, { base: saved.value });
    await updateSessionSettings(props.name, body);
  }
  if (nameChanged.value || pathChanged.value) {
    await updateSession(props.name, {
      newName: nameChanged.value ? newName.value : undefined,
      path: pathChanged.value ? newPath.value : undefined,
      move: pathChanged.value ? moveDir.value : undefined,
    });
    if (nameChanged.value) emit("renamed", props.name, newName.value);
    emit("updated");
    // a rename / move restarts the session on the center already
    return { name: nameChanged.value ? newName.value : props.name, restarted: true };
  }
  return { name: props.name, restarted: false };
}

async function save() {
  if (busy.value) return;
  busy.value = true;
  actionError.value = null;
  try {
    await saveChanges();
    open.value = false;
  } catch (e) {
    actionError.value = String(e);
  } finally {
    busy.value = false;
  }
}

/**
 * The settings (instructions, folders, output style) take effect on the next start only: save what changed, then
 * stop and start the session with --continue (the conversation goes on). A rename / move restarted it already.
 */
async function saveAndRestart() {
  if (busy.value) return;
  busy.value = true;
  restarting.value = true;
  actionError.value = null;
  try {
    const r = await saveChanges();
    if (!r.restarted) {
      await sessionRestart(r.name);
      emit("updated");
    }
    open.value = false;
  } catch (e) {
    actionError.value = String(e);
  } finally {
    busy.value = false;
    restarting.value = false;
  }
}
</script>

<template>
  <UModal v-model:open="open" :title="`${name} の設定`" description="このプロジェクト（session）の設定。center に保存される" :ui="{ content: 'max-w-2xl', header: 'shrink-0 pe-12 sm:pe-14' }">
    <template #body>
      <div class="flex flex-col gap-3" data-testid="settings-dialog">
        <UFormField label="名前" :error="nameError ?? undefined" help="英数字と _ - のみ。center の一覧にある他の名前とは重複できない">
          <UInput v-model="nameInput" class="w-full" data-testid="settings-name" />
        </UFormField>
        <div v-if="repository && repoLines" class="border-cork-border flex min-w-0 flex-col gap-1 rounded border p-2 text-sm" data-testid="settings-repository" :data-kind="repository.ref.kind">
          <div class="flex min-w-0 flex-wrap gap-x-2">
            <span class="text-cork-muted shrink-0">プロジェクトのパス</span>
            <span class="min-w-0 font-mono break-all" data-testid="settings-project-path">{{ path || "（center が返していない）" }}</span>
          </div>
          <div class="flex min-w-0 flex-wrap gap-x-2">
            <span class="text-cork-muted shrink-0">リポジトリ</span>
            <span class="min-w-0 break-all" data-testid="settings-repository-line">
              {{ repoLines.kind }}<template v-if="repoLines.connection">（{{ repoLines.connection }}）</template>
              <span v-if="repoLines.repo" class="font-mono">{{ repoLines.repo }}</span>
            </span>
          </div>
          <p class="text-cork-muted text-xs">{{ repository.ref.kind === "local" ? "session はこのパスの下の repo/ で動く" : "ここでは変えられない。session はこのパスの下の repo/ で動く" }}</p>
          <p v-if="published" class="text-xs break-all" data-testid="settings-publish-done">{{ published }}</p>
          <RepoPublishSection v-if="repository.ref.kind === 'local'" :key="`publish-${name}`" :name="name" @published="onPublished" />
        </div>
        <UFormField
          v-else
          label="フォルダ"
          :help="
            canPick
              ? 'クリックでフォルダ選択ダイアログを開く。無ければ作られる。保存すると session をすぐ再起動する'
              : 'center のホスト上の絶対パス（この PC のパスではない）。無ければ作られる。保存すると session をすぐ再起動する'
          "
        >
          <PathField v-model="pathInput" :can-pick="canPick" placeholder="（center が返していない）" testid="settings-path" @error="actionError = $event" />
        </UFormField>
        <div v-if="migration" class="flex min-w-0 flex-col gap-0.5 text-xs" role="status" data-testid="settings-migration" :data-state="migration.warn ? 'blocked' : 'prepared'">
          <p class="break-words whitespace-pre-wrap" :class="migration.warn ? 'text-cork-warning-text' : 'text-cork-muted'">{{ migration.text }}</p>
          <p v-if="migration.sub" class="text-cork-muted">{{ migration.sub }}</p>
        </div>
        <p v-if="pathChanged" class="text-cork-muted text-xs" data-testid="settings-path-note">
          フォルダを変えると以前の会話は引き継がれず新しい会話で始まる（移動チェックの有無に関わらず。claude の --continue が効かない）。名前だけの変更なら会話は続く
        </p>
        <UCheckbox
          v-if="pathChanged"
          v-model="moveDir"
          label="今のフォルダを新しい場所へ移動する"
          description="OFF なら新しいフォルダを作るだけ（中身は移らない）。移動してもしなくても、以前の会話は引き継がれず新しい会話で始まる"
          data-testid="settings-path-move"
        />
        <SessionAgentField v-if="row" :key="`agent-${name}`" :name="name" :row="row" :disabled="!!unusable" @updated="emit('updated')" />
        <SessionModelField v-if="row" :key="name" :name="name" :row="row" :disabled="!!unusable" @updated="emit('updated')" />
        <SessionAgentOptionsField v-if="row" :key="`agent-options-${name}`" :name="name" :row="row" :disabled="!!unusable" @updated="emit('updated')" />
        <SessionRemoteAgentField v-if="row" :key="`remote-agent-${name}`" :name="name" :row="row" :disabled="!!unusable" @updated="emit('updated')" />
        <!-- Not editable until the saved settings are read (like the center-wide form): the answer replaces the form, so what was typed before it would be lost -->
        <fieldset :disabled="!loaded" class="min-w-0">
          <ProjectSettingsFields v-model="draft" id-prefix="settings" :can-pick="canPick" session-scope :agent="agentScope" @error="actionError = $event" />
        </fieldset>
        <p v-if="problem" class="text-cork-danger-text text-xs" data-testid="settings-problem">{{ problem }}</p>
        <div class="flex items-center justify-end gap-2">
          <p class="text-cork-muted mr-auto text-xs">追加指示・参照フォルダ・出力スタイルは次の起動から効く。「再起動」で会話を保ったまま（--continue）すぐ効かせる</p>
          <UButton
            color="neutral"
            variant="subtle"
            icon="i-lucide-rotate-cw"
            :label="dirty ? '保存して再起動' : '再起動'"
            :loading="restarting"
            :disabled="!loaded || busy || !!problem || !!nameError || !!unusable"
            :title="unusable ? `使えない: ${unusable}` : undefined"
            data-testid="settings-restart"
            @click="saveAndRestart"
          />
          <UButton
            label="保存"
            :loading="busy && !restarting"
            :disabled="!loaded || !dirty || !!problem || !!nameError || busy"
            data-testid="settings-save"
            @click="save"
          />
        </div>
        <p v-if="actionError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="settings-error">
          {{ actionError }}
        </p>
      </div>
    </template>
  </UModal>
</template>
