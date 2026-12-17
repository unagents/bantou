<script setup lang="ts">
// The one line that stays above the conversation while the on-screen keyboard hides the rest (see KeyboardCollapse):
// connection lost -> re-login needed (tappable) -> center is old. Nothing is shown when the keyboard is not in
// (provide "keyboardHidden") or when there is nothing to tell. Shared by the phone page and the board.
import { computed, inject, ref, type Ref } from "vue";

const props = defineProps<{ unreachable: boolean; loginNeeded: boolean; centerOld: boolean }>();
const emit = defineEmits<{ relogin: [] }>();
const hidden = inject<Readonly<Ref<boolean>>>("keyboardHidden", ref(false));
const notice = computed(() => {
  if (!hidden.value) return null;
  if (props.unreachable) return { text: "接続が切れている", testid: "kbd-notice-offline" };
  if (props.loginNeeded) return { text: "再ログインが必要", testid: "kbd-notice-login" };
  if (props.centerOld) return { text: "center が古い", testid: "kbd-notice-old" };
  return null;
});
</script>

<template>
  <p v-if="notice" class="border-cork-border text-cork-muted flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1 text-xs" role="status" :data-testid="notice.testid">
    <span>{{ notice.text }}</span>
    <button v-if="notice.testid === 'kbd-notice-login'" type="button" class="text-cork-accent min-h-8 px-2 underline" data-testid="kbd-notice-login-open" @click="emit('relogin')">再ログイン</button>
  </p>
</template>
