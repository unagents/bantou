<script setup lang="ts">
// The mark of a session that could not be prepared for the new layout (`repositoryMigration.state = blocked`): the session list's
// row shows it like its other marks (the reason is the title; the project settings say it in full). Nothing for any other session.
import { migrationBlockedTip } from "../api/repo-util";
import { useRepoMigrations } from "../composables/repoMigrations";

/** `large`: the phone's row (its marks are bigger). */
const props = defineProps<{ name: string; large?: boolean }>();
const { rows } = useRepoMigrations();
const tip = computed(() => migrationBlockedTip(rows.value[props.name]));
</script>

<template>
  <UIcon v-if="tip" name="i-lucide-triangle-alert" class="text-warning shrink-0" :class="large ? 'size-6' : 'size-4'" :title="tip" role="img" :aria-label="tip" data-testid="side-migration-blocked" />
</template>
