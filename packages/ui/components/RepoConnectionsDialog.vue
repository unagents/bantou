<script setup lang="ts">
// The repository connections in a dialog of their own: the first run's step after the agents (it can be skipped: a project can be
// made without a connection), and the way from the create dialog to the connections (the same list as center の設定 → リポジトリ).
import { useRepoConnections } from "../composables/repoConnections";

const open = defineModel<boolean>("open", { required: true });
const props = withDefaults(defineProps<{ firstRun?: boolean }>(), { firstRun: false });
// the first run's button says 「あとで」 only while nothing is connected
const list = useRepoConnections();
onMounted(() => void list.reload());
const skip = computed(() => props.firstRun && !(list.state.value.kind === "ready" && list.state.value.rows.length));
const description = computed(() =>
  props.firstRun
    ? "GitHub・Gitea を接続すると、プロジェクトを作る時にリポジトリを選べる。あとで center の設定 → リポジトリ からも足せる"
    : "center の設定 → リポジトリ と同じ一覧",
);
</script>

<template>
  <UModal v-model:open="open" :title="firstRun ? 'リポジトリを接続する（任意）' : 'リポジトリの接続'" :description="description" :ui="{ content: 'max-w-2xl' }">
    <template #body>
      <div class="flex min-w-0 flex-col gap-3" data-testid="repo-connections-dialog" :data-first-run="firstRun">
        <RepoConnectionsSection />
        <div class="flex justify-end">
          <UButton variant="ghost" color="neutral" :label="skip ? 'あとで（接続せずに進む）' : '閉じる'" data-testid="repo-connections-close" @click="open = false" />
        </div>
      </div>
    </template>
  </UModal>
</template>
