<script setup lang="ts">
// 状態の帯（設計 6、計画 UI5）。作業状態・context・model・permission mode・割り込みの釦（作業中だけ。web 版の入力欄では入力欄の段へ移した）。
// 値の元: 会話の event（status・context）を先に、無ければ Session の field（activity・contextUsage）。芯は composables/conversationInput.ts。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { isTempKey } from "../../composables/tempChat";
import { sessionEventsOf } from "../../composables/conversationEvents";
import { useComposerVariant } from "../../composables/useComposerVariant";
import { useConversationStore } from "../../composables/useConversationStore";
import { barPermissionCheckingOf } from "../../composables/toolRun";
import { backgroundMarksOf, canInterrupt, loginNeededOf, contextLabelOf, queuedCountOf, statusOf, WORK_LABEL } from "../../composables/conversationInput";
import { jaiContextView } from "../../composables/jaiContext";
import type { ContextUsage as ContextUsageT, Session } from "../../types/index";

const props = defineProps<{ session: string; info?: Session | null; auth?: string | null; phone?: boolean }>();
const emit = defineEmits<{ relogin: [] }>();
const loginNeeded = computed(() => loginNeededOf(props.auth));
const { store, version } = useConversationStore();

const events = sessionEventsOf(store, version, () => props.session);
const status = computed(() => statusOf(props.info, events.value, isTempKey(props.session)));
// JAI (not a temp chat): the measured input is shown by ContextUsage only (desktop: session-bar, phone: this band), so no "context N" text here (no duplicate).
const jai = computed(() => props.info?.agent === "jai" && !isTempKey(props.session));
const jaiUsage = computed(() => (jai.value ? (props.info?.contextUsage ?? null) : null));
const contextLabel = computed(() => (jai.value ? null : contextLabelOf(status.value.context)));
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
/** web 版の入力欄（スマホ・iPad）は、割り込みの釦を入力欄の操作の段に持つ。帯には出さない（PC・desktop は帯のまま）。 */
const { isWeb } = useComposerVariant();
const showInterrupt = computed(() => !isWeb.value && canInterrupt(status.value.work, props.info?.background?.subagents ?? 0));

// Phone: when the band is crowded it gives way by LEVEL (each level measured with nothing shrinking, except level 4):
// 0 full -> 1 interrupt text off (icon only; only when the band has the button = not the web composer, which skips this level) -> 2 permission mode hidden -> 3 marks become icon + number (aria-label/title keep the text)
// -> 4 model name shrinks (ellipsis, min 48px) -> 5 model name hidden. Level = the first one that fits (deterministic, no hysteresis).
// The interrupt button lives outside the shrinking group, pinned right, >= 44x44. ctx bar + percent and the state mark never shrink.
// Measured only when width/content changes (and once after fonts/next frame); all levels are tried inside one microtask run (no paint between).
const root = ref<HTMLElement | null>(null);
const group = ref<HTMLElement | null>(null);
const level = ref(0);
const compact = computed(() => level.value >= 1);
const short = computed(() => level.value >= 3);
const bg = computed(() => props.info?.background ?? null);
const pos = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
let running = false;
let again = false;
async function fit() {
  const el = group.value;
  if (!props.phone || !el) {
    level.value = 0;
    return;
  }
  if (running) {
    again = true;
    return;
  }
  running = true;
  do {
    again = false;
    let l = 0;
    for (; l <= 5; l++) {
      if (l === 1 && !showInterrupt.value) continue;
      level.value = l;
      await nextTick();
      if (el.scrollWidth - el.clientWidth <= 0) break;
    }
    level.value = Math.min(l, 5);
    await nextTick();
  } while (again);
  running = false;
}
let ro: ResizeObserver | null = null;
let lastWidth = 0;
onMounted(() => {
  void fit();
  void document.fonts?.ready.then(() => fit());
  requestAnimationFrame(() => void fit());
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
  () => [props.phone, status.value.work, status.value.model, status.value.permissionMode, contextLabel.value, jaiContextView(jaiUsage.value)?.label ?? "", bgMarks.value.join("|"), queued.value, permissionChecking.value, showInterrupt.value],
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
    :class="phone ? 'min-w-0 flex-nowrap gap-1 overflow-hidden px-2 py-1' : 'flex-wrap gap-2 px-4 py-1'"
    data-testid="status-bar"
    :data-phone="phone ? '' : undefined"
    :data-level="phone ? level : undefined"
  >
    <div ref="group" :class="phone ? 'flex min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-hidden' : 'contents'">
      <UBadge v-if="status.work" size="sm" :class="phone ? 'shrink-0' : ''" variant="subtle" :color="status.work === 'working' ? 'primary' : status.work === 'waiting_ask' ? 'warning' : 'neutral'" data-testid="status-work">
        {{ WORK_LABEL[status.work] }}
      </UBadge>
      <span
        v-if="permissionChecking && phone && short"
        class="inline-flex shrink-0 items-center"
        role="img"
        aria-label="許可を確認中"
        title="許可を確認中"
        data-testid="status-permission-checking"
      ><UIcon name="i-lucide-shield-check" class="size-4 animate-pulse" /></span>
      <span v-else-if="permissionChecking" :class="phone ? 'shrink-0 whitespace-nowrap' : ''" data-testid="status-permission-checking">許可を確認中</span>
      <template v-if="phone && short">
        <span v-if="pos(bg?.subagents)" class="inline-flex shrink-0 items-center gap-0.5" role="img" :aria-label="`サブエージェント ${bg!.subagents}`" :title="`サブエージェント ${bg!.subagents}`" data-testid="status-background"><UIcon name="i-lucide-bot" class="size-4" />{{ bg!.subagents }}</span>
        <span v-if="pos(bg?.tasks)" class="inline-flex shrink-0 items-center gap-0.5" role="img" :aria-label="`裏の実行 ${bg!.tasks}`" :title="`裏の実行 ${bg!.tasks}`" data-testid="status-background"><UIcon name="i-lucide-terminal" class="size-4" />{{ bg!.tasks }}</span>
      </template>
      <template v-else>
        <span v-for="m in bgMarks" :key="m" class="whitespace-nowrap" :class="phone ? 'shrink-0' : 'shrink-0'" data-testid="status-background">{{ m }}</span>
      </template>
      <span v-if="queued > 0 && phone && short" class="inline-flex shrink-0 items-center gap-0.5" role="img" :aria-label="`待ち ${queued} 件`" :title="`待ち ${queued} 件`" data-testid="status-queued"><UIcon name="i-lucide-clock" class="size-4" />{{ queued }}</span>
      <span v-else-if="queued > 0" :class="phone ? 'shrink-0 whitespace-nowrap' : ''" data-testid="status-queued">待ち {{ queued }} 件</span>
      <span v-if="contextLabel && !phone" data-testid="status-context">{{ contextLabel }}</span>
      <span v-if="status.model && !(phone && level >= 5)" :class="phone ? (level >= 4 ? 'min-w-12 shrink truncate' : 'shrink-0 whitespace-nowrap') : ''" data-testid="status-model">{{ status.model }}</span>
      <ContextUsage v-if="phone" class="shrink-0" :usage="jai ? jaiUsage : barUsage" :agent="jai ? 'jai' : undefined" :bar="!jai" data-scope="status" />
      <span v-if="status.permissionMode && !isTempKey(session) && !(phone && level >= 2)" :class="phone ? 'shrink-0 whitespace-nowrap' : ''" data-testid="status-permission">{{ status.permissionMode }}</span>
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
    </div>
    <UButton
      v-if="showInterrupt"
      class="ml-auto shrink-0 justify-center max-lg:min-h-11 max-lg:min-w-11"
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
