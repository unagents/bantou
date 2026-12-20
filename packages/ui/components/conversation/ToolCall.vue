<script setup lang="ts">
// 道具の呼び出しと対の結果（設計 6、計画 UI3）。閉じている時は名前と入力の要約の 1 行と状態（実行中 / 成功 / error）。
// 開くと入力（整形した JSON）と結果（先頭 N 行。「続きを開く」で全部）。省いた出力は「省略（元の大きさ）」の印。
// 開閉の状態は親（ConversationView の ExpandState）が session ごとに持つ。開閉の度に親が行の高さを測り直す。
import type { ToolCallEvent, ToolResultEvent } from "../../composables/conversationView";
import { toolShortLineOf } from "../../composables/toolRun";
import { remoteSendReason } from "../../api/remote-agent-text";
import { formatInput, headLines, resultTextOf, toolRowStateOf, toolStateClassOf, TOOL_STATE_LABEL, truncationMarkOf } from "../../composables/conversationView";

const props = defineProps<{ call: ToolCallEvent; result?: ToolResultEvent; ended?: boolean; outcome?: "denied" | "interrupted"; background?: boolean; waiting?: boolean; open: boolean; full?: boolean }>();
const emit = defineEmits<{ (e: "toggle"): void; (e: "toggleFull"): void }>();

const state = computed(() => toolRowStateOf(props));
const line = computed(() => toolShortLineOf(props.call));
const callMark = computed(() => truncationMarkOf(props.call));
const resultMark = computed(() => (props.result ? truncationMarkOf(props.result) : null));
const input = computed(() => formatInput(props.call.input));
const resultText = computed(() => (props.result ? resultTextOf(props.result.content) : ""));
const head = computed(() => headLines(resultText.value));
// remote_send が断られた理由は、畳んだままでも読める（画面の短い文で、する事を先に。開くと結果の本文そのもの）。
const reason = computed(() => (props.open ? null : remoteSendReason(props.call, props.result, resultText.value)));
const stateClass = computed(() => toolStateClassOf(state.value));
</script>

<template>
  <div class="text-xs" data-testid="tool-call" :data-state="state">
    <button type="button" class="flex w-full min-w-0 items-center gap-2 text-left max-lg:min-h-10" :aria-expanded="open" data-testid="tool-call-line" @click="emit('toggle')">
      <span class="shrink-0 text-(--color-cork-muted)">{{ open ? "▾" : "▸" }}</span>
      <span class="min-w-0 flex-1 truncate font-mono">{{ line }}</span>
      <span v-if="callMark || resultMark" class="shrink-0 text-(--color-cork-muted)" data-testid="tool-call-truncated">{{ resultMark ?? callMark }}</span>
      <span class="shrink-0" :class="stateClass" data-testid="tool-call-state">{{ TOOL_STATE_LABEL[state] }}</span>
    </button>
    <div v-if="reason" class="mt-0.5 line-clamp-3 whitespace-pre-wrap break-words pl-5 text-(--color-cork-danger-text)" data-testid="tool-call-reason">{{ reason }}</div>
    <div v-if="open" class="mt-1 space-y-1 border-l border-(--color-cork-elevated) pl-3">
      <div class="text-(--color-cork-muted)">入力<span v-if="callMark">（{{ callMark }}）</span></div>
      <pre class="max-h-96 overflow-auto whitespace-pre-wrap break-words font-mono" data-testid="tool-call-input">{{ input }}</pre>
      <template v-if="result">
        <div class="text-(--color-cork-muted)">結果<span v-if="resultMark">（{{ resultMark }}）</span></div>
        <pre class="overflow-auto whitespace-pre-wrap break-words font-mono" :class="{ 'text-red-500': result.isError }" data-testid="tool-call-result">{{ full ? resultText : head.head }}</pre>
        <button v-if="head.rest > 0" type="button" class="text-(--color-cork-muted) underline" data-testid="tool-call-more" @click="emit('toggleFull')">
          {{ full ? "畳む" : `続きを開く（あと ${head.rest} 行）` }}
        </button>
      </template>
      <div v-else class="text-(--color-cork-muted)">{{ TOOL_STATE_LABEL[state] }}</div>
    </div>
  </div>
</template>
