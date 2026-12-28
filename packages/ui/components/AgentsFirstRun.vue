<script setup lang="ts">
// U1 (A.4): the first run. 0 agents → the add wizard opens by itself (once per screen open); closed with 0 agents → a note with a button.
// 0 is told apart from an old center (no `namedAgents`), a read still going and a failed read: only a real 0 shows this.
// After that wizard (an agent was made in it), adding a GitHub / Gitea connection is offered once, and can be skipped
// (project-repository.md 4・D1): it comes only as the continuation of the first run, so it does not come back at the next launch.
import { repoConnectionList } from "../api/repo";
import { useAgentList } from "../composables/agentList";

/** `active`: nothing else is open over the board (the settings, which have their own list): the wizard may open, and the list is read again when it turns true. */
const props = withDefaults(defineProps<{ active?: boolean }>(), { active: true });
const list = useAgentList("empty");
const open = ref(false);
const empty = computed(() => list.state.value.kind === "empty");
// once per opening of the screen (a page load / app start). Only the first answer counts: a list emptied later does not open it.
const g = globalThis as { __bantouFirstRunShown?: boolean; __bantouRepoFirstRunShown?: boolean };
/** An agent was made in the wizard that is open. */
let made = false;
const repoOpen = ref(false);
watch(open, async (v) => {
  if (v) return void (made = false);
  if (!made || g.__bantouRepoFirstRunShown) return;
  g.__bantouRepoFirstRunShown = true;
  // only a center that has the connections, and has none yet (an older center, or a failed read: nothing is offered)
  const l = await repoConnectionList().catch(() => null);
  if (l && l.length === 0 && props.active) repoOpen.value = true;
});
function onChanged() {
  made = true;
  void list.reload();
}
watch(
  () => list.state.value.kind,
  (kind) => {
    // still reading, or the center could not be asked yet (it is starting): not an answer
    if (kind === "loading" || kind === "error" || g.__bantouFirstRunShown) return;
    g.__bantouFirstRunShown = true;
    if (kind === "empty" && props.active) open.value = true;
  },
);
onMounted(() => void list.start());
watch(() => props.active, (v) => v && void list.reload());
</script>

<template>
  <div v-if="empty && !open" class="border-cork-border m-2 flex flex-col items-start gap-2 rounded border p-3 text-sm" data-testid="first-run-note">
    <p>エージェントが無い。先に追加する</p>
    <UButton icon="i-lucide-plus" label="エージェントを追加する" class="min-h-11" data-testid="first-run-add" @click="open = true" />
  </div>
  <AddAgentWizard v-if="open" v-model:open="open" :existing="list.rows.value.map((r) => r.name)" :existing-colors="list.noColor.value ? null : list.rows.value.map((r) => r.color ?? 'indigo')" :paste="!list.legacy.value" :models="!list.noModel.value" @changed="onChanged" />
  <RepoConnectionsDialog v-if="repoOpen" v-model:open="repoOpen" first-run />
</template>
