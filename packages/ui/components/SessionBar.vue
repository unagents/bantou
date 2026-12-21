<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AGENT_COLOR_DEFAULT, sessionIconColor, sessionIconLabel, sessionModelTip } from "../composables/agentView";
import { jaiContextView } from "../composables/jaiContext";
import { unreachableLabel } from "../api/session-list-notice";
import type { ContextUsage as Usage, Session } from "../types";

// The bar above a session's terminal: name, context usage, marks, and the "remote" button that opens the session's remote work.
const props = defineProps<{
  name: string;
  contextUsage: Usage | null;
  unreachable?: boolean;
  reason?: string | null;
  instructions?: boolean;
  /** Phone page: the remote button lives in the tool row, and the context usage is in the status bar under the tabs. */
  phone?: boolean;
  /** W33: the session's agent and model (shown as a small mark; absent: not shown). */
  modelMark?: (Pick<Session, "agent" | "capabilities" | "model" | "effectiveModel"> & { agentName?: string; agentId?: string | null }) | null;
}>();

// Phone: the mark hides whole when it does not fit (wrapped out of its clipped box). A hidden mark must not be tappable nor read aloud: measure, then inert + invisible.
const markBox = ref<HTMLElement | null>(null);
const markHidden = ref(false);
function measure() {
  const box = markBox.value;
  const mark = box?.querySelector<HTMLElement>("[data-testid='session-model-mark']");
  if (!box || !mark) return;
  const b = box.getBoundingClientRect();
  const m = mark.getBoundingClientRect();
  markHidden.value = m.top - b.top > 4 || m.right > b.right + 0.5;
}
let ro: ResizeObserver | null = null;
onMounted(() => {
  measure();
  if (typeof ResizeObserver !== "undefined" && markBox.value) {
    ro = new ResizeObserver(measure);
    ro.observe(markBox.value);
    if (markBox.value.parentElement) ro.observe(markBox.value.parentElement);
  }
  window.addEventListener("resize", measure);
});
onBeforeUnmount(() => {
  ro?.disconnect();
  window.removeEventListener("resize", measure);
});
watch(() => props.modelMark, () => nextTick(measure), { deep: true });
// 0.1.112: the icon's colour is the session's agent's colour (no agent name in the header); the model stays
const iconColor = computed(() => (props.modelMark ? sessionIconColor(props.modelMark) : AGENT_COLOR_DEFAULT));
// JAI shows its own value only when it is valid; otherwise nothing is drawn, so the remote button must take the right edge itself.
const jaiBar = computed(() => props.modelMark?.agent === "jai");
const hasUsage = computed(() => (jaiBar.value ? jaiContextView(props.contextUsage) !== null : !!props.contextUsage));
const showModel = computed(() => !!props.modelMark && props.modelMark.model !== undefined);
</script>

<template>
  <div
    class="border-cork-border flex shrink-0 items-center py-1.5"
    :class="phone ? 'min-w-0 gap-2 overflow-hidden bg-transparent px-3 !border-b-0' : 'bg-cork-elevated gap-1.5 border-b px-2 lg:gap-2 lg:px-3'"
    data-testid="session-bar"
    :data-session="name"
  >
    <UIcon name="i-lucide-terminal-square" class="size-4 shrink-0" :style="{ color: iconColor }" :title="modelMark ? sessionModelTip(modelMark) : undefined" role="img" :aria-label="modelMark ? sessionIconLabel(modelMark, sessionModelTip(modelMark)) : undefined" data-testid="session-bar-icon" :data-agent-color="iconColor" />
    <span class="font-display min-w-0 truncate text-sm font-semibold" :class="phone ? 'shrink' : ''" data-testid="session-bar-name">{{ name }}</span>
    <UTooltip v-if="unreachable" :text="reason ?? 'center に問い合わせられなかった'">
      <UBadge color="warning" variant="subtle" :label="unreachableLabel(reason)" class="shrink-0 whitespace-nowrap" data-testid="session-unreachable" />
    </UTooltip>
    <UTooltip v-if="instructions" text="追加指示つきで起動した">
      <UIcon name="i-lucide-scroll-text" class="text-cork-muted size-3.5 shrink-0" data-testid="session-instructions-mark" data-scope="header" />
    </UTooltip>
    <!-- W39: 幅が足りない時は印の側を先に縮める（shrink を重くする）。最小は icon の幅（全文は title） -->
    <!-- Phone: the short mark only; it hides whole (wraps out of the clipped box) before the name loses a pixel. -->
    <div v-if="modelMark && showModel && phone" ref="markBox" class="flex h-5 min-w-0 shrink-[1000000] flex-wrap overflow-hidden" :class="markHidden ? 'invisible' : ''" :inert="markHidden" :aria-hidden="markHidden ? 'true' : undefined" data-testid="session-model-mark-box">
      <span class="w-0" aria-hidden="true" />
      <SessionModelMark class="shrink-0" :session="modelMark" short />
    </div>
    <SessionModelMark v-else-if="modelMark && showModel" class="min-w-7 shrink-[1000]" :session="modelMark" />
    <!-- Phone: the ctx bar lives in the conversation's status bar (StatusBar phone); here only back / name / model mark. -->
    <ContextUsage v-if="!phone" :usage="contextUsage" :agent="jaiBar ? 'jai' : undefined" class="ml-auto" data-scope="header" />
    <SessionRemoteButton v-if="!phone" :class="hasUsage ? '' : 'ml-auto'" :name="name" />
    <!-- PC: the session's stop / wake buttons (the page passes them; the phone has its own in its header) -->
    <slot v-if="!phone" name="actions" />
  </div>
</template>
