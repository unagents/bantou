<script setup lang="ts">
// 道具の許可の問い（設計 6・7.1）。許可 / 拒否（理由の文を任意で）/ 今後も許可（この dir の設定に書く）。入力の書き換えは出さない。
// center の関門（信頼 / 持ち主）は文を替え、今後も許可を出さない。
import type { AskEvent } from "../../composables/conversationView";
import type { AskReply } from "../../types/conversation";
import { askInputSummaryOf, gateOf, permissionReply, REMEMBER_LABEL } from "../../composables/conversationAsk";

const props = defineProps<{ ask: AskEvent; done: boolean; sending: boolean; temp?: boolean }>();
const emit = defineEmits<{ (e: "answer", reply: AskReply): void }>();
const gate = computed(() => gateOf(props.ask));
const summary = computed(() => askInputSummaryOf(props.ask.input));
const denying = ref(false);
const reason = ref("");
// 欄（max-h 168px）から溢れる時だけ「続きは scroll」を出す。
const box = ref<HTMLElement | null>(null);
const overflowing = ref(false);
function measure() {
  const el = box.value;
  overflowing.value = !!el && el.scrollHeight > el.clientHeight + 1;
}
onMounted(measure);
watch(summary, () => nextTick(measure));
</script>

<template>
  <div data-testid="ask-permission">
    <div v-if="gate" class="font-medium [overflow-wrap:anywhere]" data-testid="ask-gate">{{ gate.title }}</div>
    <template v-else>
      <div class="font-mono font-medium" data-testid="ask-tool">{{ ask.toolName }}</div>
      <div ref="box" class="max-h-[168px] overflow-auto whitespace-pre-wrap break-all font-mono text-xs" data-testid="ask-input">{{ summary }}</div>
      <div v-if="overflowing" class="text-xs text-(--color-cork-muted)" data-testid="ask-input-more">全 {{ summary.length }} 文字。続きは scroll</div>
      <div v-if="temp && typeof ask.reason === 'string' && ask.reason" class="line-clamp-2 text-xs text-amber-200 [overflow-wrap:anywhere]" data-testid="ask-reason">{{ ask.reason }}</div>
      <div v-if="ask.description" class="text-xs text-(--color-cork-muted) [overflow-wrap:anywhere]" data-testid="ask-description">{{ ask.description }}</div>
    </template>
    <div v-if="!done" class="mt-2 flex flex-wrap items-center gap-2">
      <UButton size="xs" class="max-lg:min-h-11 max-lg:min-w-11" :disabled="sending" data-testid="ask-allow" @click="emit('answer', permissionReply('allow'))">{{ gate ? gate.allowLabel : "許可" }}</UButton>
      <template v-if="gate">
        <UButton size="xs" class="max-lg:min-h-11 max-lg:min-w-11" color="neutral" variant="outline" :disabled="sending" data-testid="ask-deny" @click="emit('answer', permissionReply('deny'))">{{ gate.denyLabel }}</UButton>
      </template>
      <template v-else>
        <UButton v-if="!temp" size="xs" class="max-lg:min-h-11 max-lg:min-w-11" color="neutral" variant="outline" :disabled="sending" data-testid="ask-always" @click="emit('answer', permissionReply('always'))">{{ REMEMBER_LABEL }}</UButton>
        <UButton v-if="!denying" size="xs" class="max-lg:min-h-11 max-lg:min-w-11" color="error" variant="outline" :disabled="sending" data-testid="ask-deny" @click="denying = true">拒否</UButton>
        <template v-else>
          <UInput v-model="reason" size="xs" placeholder="理由（任意）" data-testid="ask-deny-reason" />
          <UButton size="xs" class="max-lg:min-h-11 max-lg:min-w-11" color="error" :disabled="sending" data-testid="ask-deny-send" @click="emit('answer', permissionReply('deny', reason))">拒否する</UButton>
        </template>
      </template>
    </div>
  </div>
</template>
