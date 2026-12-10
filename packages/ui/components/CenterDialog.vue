<script setup lang="ts">
const open = defineModel<boolean>("open", { required: true });
defineProps<{
  /** Look for a newer center once when the dialog opens (its update section, the first time it shows). */
  checkUpdateOnOpen?: boolean;
}>();
</script>

<template>
  <UModal v-model:open="open" title="center" description="center の状態（MCP 経由）" :ui="{ content: 'max-w-3xl' }">
    <template #body>
      <CenterStatusPanel :active="open" :check-update-on-open="checkUpdateOnOpen" />
    </template>
  </UModal>
</template>
