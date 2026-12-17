<script setup lang="ts">
// U1 (A.4): the first run. 0 rows → the add wizard opens by itself (once per screen open); closed with 0 rows → a note with a button.
// 0 rows is told apart from an old center (no `namedAgents`), a read still going and a failed read: only a real 0 shows this.
import { useAgentList } from "../composables/agentList";

const props = withDefaults(defineProps<{ banner?: boolean }>(), { banner: true });
const list = useAgentList();
const open = ref(false);
const empty = computed(() => list.state.value.kind === "empty");
// once per opening of the screen (a page load / app start): module state
const g = globalThis as { __bantouFirstRunShown?: boolean };
onMounted(async () => {
  await list.start();
  if (list.state.value.kind === "empty" && !g.__bantouFirstRunShown) {
    g.__bantouFirstRunShown = true;
    open.value = true;
  }
});
</script>

<template>
  <div v-if="props.banner && empty && !open" class="border-cork-border m-2 flex flex-col items-start gap-2 rounded border p-3 text-sm" data-testid="first-run-note">
    <p>エージェントが無い。先に追加する</p>
    <UButton icon="i-lucide-plus" label="エージェントを追加する" class="min-h-11" data-testid="first-run-add" @click="open = true" />
  </div>
  <AddAgentWizard v-if="open" v-model:open="open" :existing="list.rows.value.map((r) => r.name)" @changed="list.reload()" />
</template>
