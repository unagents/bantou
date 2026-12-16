<script setup lang="ts">
// 状態の帯（設計 6、計画 UI5）。作業状態・context・model・permission mode・割り込みの釦（作業中だけ）。
// 値の元: 会話の event（status・context）を先に、無ければ Session の field（activity・contextUsage）。芯は composables/conversationInput.ts。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { sessionEventsOf } from "../../composables/conversationEvents";
import { useConversationStore } from "../../composables/useConversationStore";
import { barPermissionCheckingOf } from "../../composables/toolRun";
import { backgroundMarksOf, canInterrupt, loginNeededOf, contextLabelOf, queuedCountOf, statusOf, WORK_LABEL } from "../../composables/conversationInput";
import type { ContextUsage as ContextUsageT, Session } from "../../types/index";

const props = defineProps<{ session: string; info?: Session | null; auth?: string | null; phone?: boolean }>();
const emit = defineEmits<{ relogin: [] }>();
const loginNeeded = computed(() => loginNeededOf(props.auth));
const { store, version } = useConversationStore();

const events = sessionEventsOf(store, version, () => props.session);
const status = computed(() => statusOf(props.info, events.value));
const contextLabel = computed(() => contextLabelOf(status.value.context));
// Phone: ctx is a bar + percent (ContextUsage bar). Value: the band's own (conversation event) first, else the session list's.
const barUsage = computed<ContextUsageT | null>(() => {
  const c = status.value.context;
  if (!c || c.percentage === null) return null;
  const u = props.info?.contextUsage;
  return { usedTokens: c.totalTokens, windowTokens: u?.windowTokens ?? null, percent: c.percentage, updatedAt: u?.updatedAt ?? null } as ContextUsageT;
});
const bgMarks = computed(() => backgroundMarksOf(props.info?.background));
const queued = computed(() => queuedCountOf(events.value));
const permissionChecking = computed(() => barPermissionCheckingOf(events.value));
const interrupting = ref(false);

// Phone: 割り込み shows icon + text when it fits; icon only when the band overflows (measured, before paint).
const root = ref<HTMLElement | null>(null);
const compact = ref(false);
let measuring = false;
async function fit() {
  const el = root.value;
  if (!props.phone || !el || measuring) {
    if (!props.phone) compact.value = false;
    return;
  }
  measuring = true;
  compact.value = false;
  await nextTick();
  compact.value = el.scrollWidth > el.clientWidth + 1;
  measuring = false;
}
let ro: ResizeObserver | null = null;
let lastWidth = 0;
onMounted(() => {
  void fit();
  if (typeof ResizeObserver === "undefined" || !root.value) return;
  ro = new ResizeObserver(() => {
    const w = root.value?.clientWidth ?? 0;
    if (w !== lastWidth) {
      lastWidth = w;
      void fit();
    }
  });
  ro.observe(root.value);
});
onBeforeUnmount(() => ro?.disconnect());
watch(
  () => [props.phone, status.value.work, status.value.model, status.value.permissionMode, contextLabel.value, bgMarks.value.join("|"), queued.value, permissionChecking.value, canInterrupt(status.value.work, props.info?.background?.subagents ?? 0)],
  () => void fit(),
  { flush: "post" },
);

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
  <div
    ref="root"
    class="flex items-center text-xs text-(--color-cork-muted)"
    :class="phone ? 'min-w-0 flex-nowrap gap-1.5 overflow-hidden px-3 py-1' : 'flex-wrap gap-2 px-4 py-1'"
    data-testid="status-bar"
    :data-phone="phone ? '' : undefined"
  >
    <UBadge v-if="status.work" size="sm" :class="phone ? 'shrink-0' : ''" variant="subtle" :color="status.work === 'working' ? 'primary' : status.work === 'waiting_ask' ? 'warning' : 'neutral'" data-testid="status-work">
      {{ WORK_LABEL[status.work] }}
    </UBadge>
    <span v-if="permissionChecking" :class="phone ? 'min-w-0 shrink-[100] truncate' : ''" data-testid="status-permission-checking">許可を確認中</span>
    <span v-for="m in bgMarks" :key="m" class="whitespace-nowrap" :class="phone ? 'min-w-0 shrink-[200] truncate' : 'shrink-0'" data-testid="status-background">{{ m }}</span>
    <span v-if="queued > 0" :class="phone ? 'shrink-0 whitespace-nowrap' : ''" data-testid="status-queued">待ち {{ queued }} 件</span>
    <span v-if="contextLabel && !phone" data-testid="status-context">{{ contextLabel }}</span>
    <span v-if="status.model" :class="phone ? 'min-w-0 shrink-[1000] truncate' : ''" data-testid="status-model">{{ status.model }}</span>
    <ContextUsage v-if="phone" :usage="barUsage" bar data-scope="status" />
    <span v-if="status.permissionMode" :class="phone ? 'min-w-0 shrink-[500] truncate' : ''" data-testid="status-permission">{{ status.permissionMode }}</span>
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
      class="ml-auto shrink-0 max-lg:min-h-11"
      :aria-label="phone && compact ? '割り込み' : undefined"
      :title="phone && compact ? '割り込み' : undefined"
      size="xs"
      color="error"
      variant="soft"
      icon="i-lucide-square"
      :loading="interrupting"
      data-testid="status-interrupt"
      @click="interrupt"
    >
      <template v-if="!(phone && compact)">割り込み</template>
    </UButton>
  </div>
</template>
