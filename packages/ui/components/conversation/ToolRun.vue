<script setup lang="ts">
// 続く道具の呼び出しの 1 行（まとめ）。閉じた形は要約（種類ごとの数）。動作中は今の動きと印、失敗は「失敗 N」。
// 開くと 1 呼び出し 1 行の一覧（各行を押すと今までの詳しい中身）。開閉は親（ConversationView）が session ごとに持つ。
import type { ConversationRow } from "../../composables/conversationView";
import { runBackgroundOf, runDeniedOf, runFailedOf, runInterruptedOf, runIsOpen, runRunningOf, runSummaryOf, runTaskFailedOf, runToggleKeys, toolShortLineOf } from "../../composables/toolRun";
import { noticeGroupOpen, noticeGroupToggleKeys } from "../../composables/toolRun";
import ToolCall from "./ToolCall.vue";
import { resultTextOf } from "../../composables/conversationView";
import { remoteSendReason } from "../../api/remote-agent-text";
import SubagentGroup from "./SubagentGroup.vue";
import NoticeGroup from "./NoticeGroup.vue";

type Run = Extract<ConversationRow, { type: "toolrun" }>;
const props = defineProps<{ row: Run; isOpen: (key: string) => boolean }>();
const emit = defineEmits<{ (e: "toggle", key: string): void }>();

const open = computed(() => runIsOpen(props.row.items, props.isOpen));
const summary = computed(() => runSummaryOf(props.row.items));
const failed = computed(() => runFailedOf(props.row.items));
const taskFailed = computed(() => runTaskFailedOf(props.row.tasks));
const denied = computed(() => runDeniedOf(props.row.items));
const interrupted = computed(() => runInterruptedOf(props.row.items));
const running = computed(() => runRunningOf(props.row.items));
// remote_send が断られた理由は、まとめが閉じていても読める（error の物だけ、1 件 3 行まで）。
const refusals = computed(() =>
  open.value
    ? []
    : props.row.items.flatMap((it) => {
        const text = it.type !== "subagent" && it.result?.isError ? remoteSendReason(it.call, it.result, resultTextOf(it.result.content)) : null;
        return text ? [{ key: it.key, text }] : [];
      }),
);
const background = computed(() => runBackgroundOf(props.row.items));
</script>

<template>
  <div class="text-xs" data-testid="tool-run" :data-running="running ? 'true' : undefined" :data-failed="failed || undefined">
    <button
      type="button"
      class="flex w-full min-w-0 items-center gap-2 text-left text-(--color-cork-muted) max-lg:min-h-10"
      :aria-expanded="open"
      data-testid="tool-run-line"
      @click="runToggleKeys(row.items, isOpen).forEach((k) => emit('toggle', k))"
    >
      <span class="shrink-0 text-(--color-cork-muted)" aria-hidden="true">{{ open ? "▾" : "▸" }}</span>
      <span v-if="running" class="shrink-0 animate-pulse text-(--color-cork-accent-hover)" aria-hidden="true" data-testid="tool-run-spinner">●</span>
      <span class="min-w-0 truncate" :class="{ 'max-lg:hidden': running }" data-testid="tool-run-summary">{{ summary }}</span>
      <span v-if="failed > 0" class="shrink-0 font-semibold text-(--color-cork-danger-text)" data-testid="tool-run-failed">失敗 {{ failed }}</span>
      <span v-if="taskFailed > 0" class="shrink-0 font-semibold text-(--color-cork-danger-text)" data-testid="tool-run-task-failed">裏の失敗 {{ taskFailed }}</span>
      <span v-if="denied > 0" class="shrink-0 text-(--color-cork-muted)" data-testid="tool-run-denied">許可しなかった {{ denied }}</span>
      <span v-if="interrupted > 0" class="shrink-0 text-(--color-cork-muted)" data-testid="tool-run-interrupted">中断</span>
      <span v-if="row.checking" class="shrink-0 text-(--color-cork-muted)" data-testid="tool-run-checking">許可を確認中</span>
      <span v-if="background > 0" class="shrink-0 text-(--color-cork-muted)" data-testid="tool-run-background">裏で {{ background }}</span>
      <span v-if="running" class="min-w-0 flex-1 truncate font-mono" data-testid="tool-run-now">{{ toolShortLineOf(running.call) }}</span>
    </button>
    <div v-for="r in refusals" :key="r.key" class="mt-0.5 line-clamp-3 whitespace-pre-wrap break-words pl-5 text-(--color-cork-danger-text)" data-testid="tool-call-reason">{{ r.text }}</div>
    <div v-if="open" class="mt-1 space-y-1 border-l border-(--color-cork-elevated) pl-3" data-testid="tool-run-list">
      <template v-for="it in row.items" :key="it.key">
        <SubagentGroup v-if="it.type === 'subagent'" :row="it" :is-open="isOpen" @toggle="(k: string) => emit('toggle', k)" />
        <ToolCall
          v-else
          :call="it.call"
          :result="it.result"
          :ended="it.ended"
          :outcome="it.outcome"
          :background="it.background"
          :waiting="it.waiting"
          :open="isOpen(it.key)"
          :full="isOpen(`${it.key}:full`)"
          @toggle="emit('toggle', it.key)"
          @toggle-full="emit('toggle', `${it.key}:full`)"
        />
      </template>
      <NoticeGroup v-if="row.notices?.length" :notices="row.notices" :open="noticeGroupOpen(isOpen, row.notices)" @toggle="noticeGroupToggleKeys(isOpen, row.notices!).forEach((k) => emit('toggle', k))" />
      <div v-for="t in row.tasks ?? []" :key="t.key" class="[overflow-wrap:anywhere]" :class="t.danger ? 'text-(--color-cork-danger-text)' : 'truncate text-(--color-cork-muted)'" data-testid="tool-run-task">{{ t.text }}</div>
    </div>
  </div>
</template>
