<script lang="ts">
/** The sessions whose 付け替え is going on now. Kept outside the component: closing the dialog and opening it again does not offer a second one. */
const running = ref<string[]>([]);
</script>

<script setup lang="ts">
// 付け替え (docs/design/project-repository.md 7): a project whose repository is a local git gets a new repository at a connection
// (GitHub / Gitea), all its branches and tags are sent, and the project's repository becomes that one. The only direction; the
// project keeps its name, folder and conversation. Asked for in two steps (the choice, then a confirm that says what happens).
import { sessionRepositoryPublish } from "../api/repo";
import { publishBlock, publishConfirmLines, publishTargets, repoErrorText, repoTargets, type ProjectRepository } from "../api/repo-util";
import { useRepoConnections } from "../composables/repoConnections";

const props = defineProps<{ name: string }>();
const emit = defineEmits<{ published: [repository: ProjectRepository | null, text: string] }>();

const open = ref(false);
const conns = useRepoConnections();
const connections = computed(() => (conns.state.value.kind === "ready" ? conns.state.value.rows : []));
/** Every owner is listed (one that needs a new login is off, with why); only the ones that are fine count as usable. */
const targets = computed(() => repoTargets(connections.value));
const usable = computed(() => publishTargets(connections.value));
const targetPick = ref("");
watch(usable, (t) => {
  if (t.some((x) => x.value === targetPick.value)) return;
  targetPick.value = t.length === 1 ? t[0]!.value : "";
});
const target = computed(() => usable.value.find((t) => t.value === targetPick.value) ?? null);
const repoName = ref(props.name);
const isPrivate = ref(true);
const block = computed(() => publishBlock({ target: target.value, repoName: repoName.value }));
const confirming = ref(false);
const confirmText = computed(() => (target.value ? publishConfirmLines({ target: target.value, repoName: repoName.value, private: isPrivate.value }) : null));
const busy = computed(() => running.value.includes(props.name));
const error = ref<string | null>(null);
const connectionsOpen = ref(false);

function start() {
  error.value = null;
  repoName.value = props.name;
  confirming.value = false;
  open.value = true;
  void conns.reload();
}
async function publish() {
  const t = target.value;
  if (busy.value || !t || block.value) return;
  const session = props.name;
  running.value = [...running.value, session];
  error.value = null;
  try {
    const name = repoName.value.trim();
    const r = await sessionRepositoryPublish({ name: props.name, connection: t.connection, owner: t.owner, repoName: name, private: isPrivate.value });
    emit("published", r, `${t.label}/${name} へ付け替えた`);
  } catch (e) {
    // the center's own sentence (it says so when the remote repository was made and remains)
    error.value = repoErrorText(e);
    confirming.value = false;
  } finally {
    running.value = running.value.filter((n) => n !== session);
  }
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2" data-testid="settings-publish" :data-open="open">
    <p v-if="busy && !open" class="text-cork-muted text-xs" data-testid="settings-publish-running">付け替えている…（branch と tag を送るので、時間がかかる事がある）</p>
    <div v-else-if="!open" class="flex min-w-0 flex-wrap items-center gap-2">
      <UButton size="xs" variant="soft" color="neutral" icon="i-lucide-cloud-upload" label="リモートへ付け替える" class="pointer-coarse:min-h-11" data-testid="settings-publish-open" @click="start" />
      <span class="text-cork-muted min-w-0 text-xs">GitHub・Gitea に新規のリポジトリを作って、このローカル git を送る</span>
    </div>
    <template v-else>
      <p v-if="conns.state.value.kind === 'loading'" class="text-cork-muted text-xs">接続を読んでいる…</p>
      <p v-else-if="conns.state.value.kind === 'error'" class="text-cork-danger-text text-xs break-words" data-testid="settings-publish-connections-error">接続の一覧を読めない: {{ conns.state.value.message }}</p>
      <div v-else-if="!usable.length" class="border-cork-border flex flex-col items-start gap-2 rounded border p-3 text-sm" data-testid="settings-publish-none">
        <p>{{ connections.length ? "使える GitHub・Gitea の接続が無い（接続し直しが要る）。接続し直すと、付け替えられる" : "GitHub・Gitea の接続が無い。接続を足すと、付け替えられる" }}</p>
        <UButton size="sm" icon="i-lucide-plug" label="接続の設定を開く" class="pointer-coarse:min-h-11" data-testid="settings-publish-open-connections" @click="connectionsOpen = true" />
      </div>
      <div v-else-if="confirming && confirmText" class="border-cork-border flex flex-col gap-2 rounded border p-2" data-testid="settings-publish-confirm">
        <p class="text-sm break-all">{{ confirmText.head }}</p>
        <ul class="text-cork-muted list-disc pl-5 text-xs">
          <li v-for="l in confirmText.lines" :key="l">{{ l }}</li>
        </ul>
        <p v-if="busy" class="text-cork-muted text-xs" data-testid="settings-publish-running">付け替えている…（branch と tag を送るので、時間がかかる事がある）</p>
        <div class="flex justify-end gap-2">
          <UButton size="sm" variant="ghost" color="neutral" label="やめる" :disabled="busy" data-testid="settings-publish-cancel" @click="confirming = false" />
          <UButton size="sm" label="付け替える" :loading="busy" :disabled="busy" data-testid="settings-publish-ok" @click="publish" />
        </div>
      </div>
      <div v-else class="flex min-w-0 flex-col gap-3" data-testid="settings-publish-form">
        <UFormField label="付け替え先">
          <USelect v-model="targetPick" :items="targets" value-key="value" class="w-full" placeholder="接続と owner を選ぶ" data-testid="settings-publish-target" />
        </UFormField>
        <UFormField label="リポジトリの名前" help="付け替え先に新規に作る（同じ名前が在れば center が断る）">
          <UInput v-model="repoName" class="w-full font-mono" data-testid="settings-publish-name" />
        </UFormField>
        <UCheckbox v-model="isPrivate" label="private にする" data-testid="settings-publish-private" />
        <div class="flex items-center justify-end gap-2">
          <p v-if="block" class="text-cork-muted mr-auto text-xs" data-testid="settings-publish-block">{{ block }}</p>
          <UButton size="sm" variant="ghost" color="neutral" label="やめる" data-testid="settings-publish-close" @click="open = false" />
          <UButton size="sm" label="付け替える…" :disabled="!!block" data-testid="settings-publish-next" @click="((error = null), (confirming = true))" />
        </div>
      </div>
      <p v-if="error" class="text-cork-danger-text text-xs break-words whitespace-pre-wrap" data-testid="settings-publish-error">{{ error }}</p>
    </template>
    <RepoConnectionsDialog v-if="connectionsOpen" v-model:open="connectionsOpen" />
  </div>
</template>
