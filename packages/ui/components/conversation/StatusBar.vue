<script setup lang="ts">
// 状態の帯（設計 6、計画 UI5）。作業状態・context・model・permission mode・割り込みの釦（作業中だけ）。
// 値の元: 会話の event（status・context）を先に、無ければ Session の field（activity・contextUsage）。芯は composables/conversationInput.ts。
import { computed, ref } from "vue";
import { sessionEventsOf } from "../../composables/conversationEvents";
import { useConversationStore } from "../../composables/useConversationStore";
import { barPermissionCheckingOf } from "../../composables/toolRun";
import { backgroundMarksOf, canInterrupt, loginNeededOf, contextLabelOf, queuedCountOf, statusOf, WORK_LABEL } from "../../composables/conversationInput";
import type { Session } from "../../types/index";

const props = defineProps<{ session: string; info?: Session | null; auth?: string | null }>();
const emit = defineEmits<{ relogin: [] }>();
const loginNeeded = computed(() => loginNeededOf(props.auth));
const { store, version } = useConversationStore();

const events = sessionEventsOf(store, version, () => props.session);
const status = computed(() => statusOf(props.info, events.value));
const contextLabel = computed(() => contextLabelOf(status.value.context));
const bgMarks = computed(() => backgroundMarksOf(props.info?.background));
const queued = computed(() => queuedCountOf(events.value));
const permissionChecking = computed(() => barPermissionCheckingOf(events.value));
const interrupting = ref(false);

async function interrupt() {
  if (interrupting.value) return;
  interrupting.value = true;
  try {
    await store.interrupt(props.session);
  } finally {
    interrupting.value = false;
  }
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-2 px-4 py-1 text-xs text-(--color-cork-muted)" data-testid="status-bar">
    <UBadge v-if="status.work" size="sm" variant="subtle" :color="status.work === 'working' ? 'primary' : status.work === 'waiting_ask' ? 'warning' : 'neutral'" data-testid="status-work">
      {{ WORK_LABEL[status.work] }}
    </UBadge>
    <span v-if="permissionChecking" data-testid="status-permission-checking">許可を確認中</span>
    <span v-for="m in bgMarks" :key="m" class="whitespace-nowrap" data-testid="status-background">{{ m }}</span>
    <span v-if="queued > 0" data-testid="status-queued">待ち {{ queued }} 件</span>
    <span v-if="contextLabel" data-testid="status-context">{{ contextLabel }}</span>
    <span v-if="status.model" data-testid="status-model">{{ status.model }}</span>
    <span v-if="status.permissionMode" data-testid="status-permission">{{ status.permissionMode }}</span>
    <UTooltip
      v-if="loginNeeded"
      :text="auth === 'keychain_locked' ? 'ログインを保存できなかった。ホストの keychain を解錠してから再ログイン' : 'claude の認証が切れた。再ログインが要る'"
    >
      <UButton
        size="xs"
        :color="auth === 'keychain_locked' ? 'error' : 'warning'"
        variant="subtle"
        icon="i-lucide-key-round"
        :label="auth === 'keychain_locked' ? 'keychain ロック中' : '要再ログイン'"
        data-testid="conversation-auth"
        :data-auth="auth"
        @click="emit('relogin')"
      />
    </UTooltip>
    <UButton
      v-if="canInterrupt(status.work, info?.background?.subagents ?? 0)"
      class="ml-auto max-lg:min-h-11"
      size="xs"
      color="error"
      variant="soft"
      icon="i-lucide-square"
      :loading="interrupting"
      data-testid="status-interrupt"
      @click="interrupt"
    >
      割り込み
    </UButton>
  </div>
</template>
