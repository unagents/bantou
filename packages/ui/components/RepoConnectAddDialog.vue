<script setup lang="ts">
// Adding one repository connection (GitHub's flow or Gitea's form), over whatever screen asked for it: the settings' list, the first
// run and the create dialog. Closing it ends a GitHub flow that is still going (the panel cancels it on the center).
import { giteaConnectedText, needsReauth, type GiteaConnectResult, type RepoConnection, type RepoKind } from "../api/repo-util";
import { repoConnectionsChanged } from "../composables/repoConnections";

const open = defineModel<boolean>("open", { required: true });
/** `connection`: GitHub = add an org to it (or authorize again when it needs it); Gitea = connect the same one again. */
const props = defineProps<{ kind: RepoKind; connection?: RepoConnection | null }>();
/** `done`: what was connected, as a line to show. */
const emit = defineEmits<{ done: [text: string] }>();

const title = computed(() => {
  if (props.kind === "gitea") return props.connection ? "Gitea を接続し直す" : "Gitea を接続";
  if (!props.connection) return "GitHub を接続";
  return needsReauth(props.connection) ? "GitHub を接続し直す" : "GitHub の org を足す";
});
function onGitea(r: GiteaConnectResult) {
  repoConnectionsChanged();
  emit("done", giteaConnectedText(r));
  open.value = false;
}
function onGithub(rows: RepoConnection[]) {
  emit("done", `GitHub の ${rows.map((r) => r.label).join("、")} を接続した`);
  open.value = false;
}
</script>

<template>
  <UModal v-model:open="open" :title="title" :description="kind === 'gitea' ? 'URL と ID・パスワードで接続する' : 'GitHub で承認して、使う org を選ぶ'" :ui="{ content: 'max-w-lg' }">
    <template #body>
      <div class="min-w-0" data-testid="repo-connect-dialog" :data-kind="kind">
        <RepoGiteaForm v-if="kind === 'gitea'" :base-url="connection?.baseUrl" @done="onGitea" @cancel="open = false" />
        <RepoGithubConnect v-else :connection="connection ?? null" @done="onGithub" @cancel="open = false" />
      </div>
    </template>
  </UModal>
</template>
