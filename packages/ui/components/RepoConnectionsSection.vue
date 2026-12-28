<script setup lang="ts">
// The center's repository connections (docs/design/project-repository.md 4): the list, adding GitHub / Gitea, adding an org to a
// GitHub connection, connecting again, and removing. The connections belong to the center: every desktop and web on it sees the same.
import { repoConnectionDisconnect } from "../api/repo";
import { connectionStateText, disconnectResultText, needsReauth, repoErrorText, repoKindLabel, type RepoConnection, type RepoKind } from "../api/repo-util";
import { repoConnectionsChanged, useRepoConnections } from "../composables/repoConnections";

/** `active`: the section is looked at (read again when it turns true). */
const props = withDefaults(defineProps<{ active?: boolean }>(), { active: true });
const list = useRepoConnections();
const rows = computed(() => (list.state.value.kind === "ready" ? list.state.value.rows : []));
onMounted(() => void list.reload());
watch(() => props.active, (v) => v && void list.reload());

const adding = ref<{ kind: RepoKind; connection: RepoConnection | null } | null>(null);
const addOpen = computed({ get: () => adding.value !== null, set: (v) => void (v || (adding.value = null)) });
/** What the last add or removal did. */
const result = ref<string | null>(null);
function add(kind: RepoKind, connection: RepoConnection | null = null) {
  result.value = null;
  adding.value = { kind, connection };
}

const removeTarget = ref<RepoConnection | null>(null);
const removing = ref(false);
const removeError = ref<string | null>(null);
function askRemove(c: RepoConnection) {
  result.value = null;
  removeError.value = null;
  removeTarget.value = c;
}
async function remove() {
  const c = removeTarget.value;
  if (!c || removing.value) return;
  removing.value = true;
  removeError.value = null;
  try {
    result.value = disconnectResultText(c, await repoConnectionDisconnect(c.id));
    removeTarget.value = null;
    repoConnectionsChanged();
  } catch (e) {
    removeError.value = repoErrorText(e);
  } finally {
    removing.value = false;
  }
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-3" data-testid="repo-connections" :data-state="list.state.value.kind">
    <p class="text-cork-muted text-xs">プロジェクトのリポジトリを置く GitHub・Gitea の接続。center が持つので、別の PC の desktop や web から同じ center に繋いでも付け直しは要らない</p>
    <p v-if="list.state.value.kind === 'loading'" class="text-cork-muted text-xs">読んでいる…</p>
    <p v-else-if="list.state.value.kind === 'old'" class="text-cork-muted text-xs" data-testid="repo-connections-old">center を更新すると使えます</p>
    <template v-else>
      <p v-if="list.state.value.kind === 'error'" class="text-cork-danger-text text-xs break-words whitespace-pre-wrap" data-testid="repo-connections-error">center から読めない: {{ list.state.value.message }}</p>
      <div class="flex flex-wrap gap-2">
        <UButton size="sm" icon="i-lucide-plus" label="GitHub を追加" class="pointer-coarse:min-h-11" data-testid="repo-add-github" @click="add('github')" />
        <UButton size="sm" icon="i-lucide-plus" label="Gitea を追加" class="pointer-coarse:min-h-11" data-testid="repo-add-gitea" @click="add('gitea')" />
      </div>
      <p v-if="list.state.value.kind === 'ready' && !rows.length" class="text-cork-muted text-xs" data-testid="repo-connections-empty">接続は無い。接続しなくても、プロジェクトは作れる（ローカル git を自動で作る）</p>
      <ul v-if="rows.length" class="flex flex-col gap-2" data-testid="repo-connection-list">
        <li v-for="c in rows" :key="c.id" class="border-cork-border flex min-w-0 flex-wrap items-center gap-2 rounded border p-2" :data-testid="`repo-connection-${c.id}`" :data-state="c.state">
          <div class="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
            <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <UBadge :label="repoKindLabel(c.kind)" variant="subtle" color="neutral" size="sm" data-testid="repo-connection-kind" />
              <span class="min-w-0 text-sm font-medium break-all" data-testid="repo-connection-label">{{ c.label }}</span>
            </div>
            <span class="text-cork-muted font-mono text-xs break-all">{{ c.baseUrl }}</span>
            <span class="text-xs break-words" :class="needsReauth(c) ? 'text-cork-warning-text' : 'text-cork-muted'" data-testid="repo-connection-state">{{ connectionStateText(c) }}</span>
          </div>
          <div class="flex max-w-full flex-wrap items-center justify-end gap-1 self-end sm:self-center">
            <UButton v-if="needsReauth(c)" size="xs" class="min-h-11 min-w-11" icon="i-lucide-log-in" label="接続し直す" data-testid="repo-connection-reauth" @click="add(c.kind === 'gitea' ? 'gitea' : 'github', c)" />
            <UButton v-else-if="c.kind === 'github'" size="xs" variant="soft" color="neutral" class="min-h-11 min-w-11" icon="i-lucide-plus" label="org を足す" data-testid="repo-connection-add-org" @click="add('github', c)" />
            <UButton size="xs" variant="ghost" color="error" class="min-h-11 min-w-11" icon="i-lucide-trash-2" label="外す" data-testid="repo-connection-remove" @click="askRemove(c)" />
          </div>
        </li>
      </ul>
      <p v-if="result && !removeTarget" class="text-cork-muted text-xs break-words whitespace-pre-wrap" data-testid="repo-connections-result">{{ result }}</p>
      <div v-if="removeTarget" class="border-cork-border flex flex-col gap-2 rounded border p-2" data-testid="repo-connection-remove-confirm">
        <p class="text-sm break-words">「{{ removeTarget.label }}」を外しますか</p>
        <p class="text-cork-muted text-xs">この接続を使うプロジェクトの記録は変わらない（リポジトリの取得・送信は、接続し直すまで出来なくなる）</p>
        <p v-if="removeError" class="text-cork-danger-text text-xs break-words whitespace-pre-wrap" data-testid="repo-connection-remove-error">{{ removeError }}</p>
        <div class="flex justify-end gap-2">
          <UButton size="sm" variant="ghost" color="neutral" label="やめる" :disabled="removing" data-testid="repo-connection-remove-cancel" @click="removeTarget = null" />
          <UButton size="sm" color="error" label="外す" :loading="removing" :disabled="removing" data-testid="repo-connection-remove-ok" @click="remove" />
        </div>
      </div>
    </template>
    <RepoConnectAddDialog v-if="adding" v-model:open="addOpen" :kind="adding.kind" :connection="adding.connection" @done="result = $event" />
  </div>
</template>
