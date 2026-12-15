<script setup lang="ts">
// subagent のまとまり（設計 6、計画 UI3）。親の呼び出し（Task / Agent 等）の下に、parentToolUseId が同じ子をまとめる。
// 閉じている時は「subagent: 説明（n 件）」の 1 行と task の進み。開くと子（応答・道具・入れ子の subagent）を描く。
// 開閉の状態は親（ConversationView の ExpandState）が session ごとに持つ。子の開閉も key で同じ所に出す。
import type { ConversationRow } from "../../composables/conversationView";
import { oneLineOf, subagentLineOf, taskProgressOf, toolRowStateOf, toolStateClassOf, TOOL_STATE_LABEL } from "../../composables/conversationView";
import MessageAssistant from "./MessageAssistant.vue";
import MessageUser from "./MessageUser.vue";
import ToolCall from "./ToolCall.vue";
import SubagentGroup from "./SubagentGroup.vue";

type Group = Extract<ConversationRow, { type: "subagent" }>;
const props = defineProps<{ row: Group; isOpen: (key: string) => boolean }>();
const emit = defineEmits<{ (e: "toggle", key: string): void }>();

const open = computed(() => props.isOpen(props.row.key));
const line = computed(() => subagentLineOf(props.row));
const progress = computed(() => taskProgressOf(props.row.tasks));
const state = computed(() => toolRowStateOf(props.row));
</script>

<template>
  <div class="text-xs" data-testid="subagent-group" :data-state="state">
    <button type="button" class="flex w-full min-w-0 items-center gap-2 text-left max-lg:min-h-10" data-testid="subagent-line" @click="emit('toggle', row.key)">
      <span class="shrink-0 text-(--color-cork-muted)">{{ open ? "▾" : "▸" }}</span>
      <span class="min-w-0 flex-1 truncate">{{ line }}</span>
      <span v-if="progress" class="max-w-[40%] shrink truncate text-(--color-cork-muted)" data-testid="subagent-progress">{{ progress }}</span>
      <span class="shrink-0" :class="toolStateClassOf(state)" data-testid="subagent-state">{{ TOOL_STATE_LABEL[state] }}</span>
    </button>
    <div v-if="open" class="mt-1 space-y-2 border-l border-(--color-cork-elevated) pl-3" data-testid="subagent-children">
      <ToolCall
        :call="row.call"
        :result="row.result"
        :ended="row.ended"
        :outcome="row.outcome"
        :background="row.background"
        :waiting="row.waiting"
        :open="isOpen(`${row.key}:call`)"
        :full="isOpen(`${row.key}:call:full`)"
        @toggle="emit('toggle', `${row.key}:call`)"
        @toggle-full="emit('toggle', `${row.key}:call:full`)"
      />
      <div v-for="child in row.children" :key="child.key">
        <SubagentGroup v-if="child.type === 'subagent'" :row="child" :is-open="isOpen" @toggle="(k: string) => emit('toggle', k)" />
        <ToolCall
          v-else-if="child.type === 'tool'"
          :call="child.call"
          :result="child.result"
          :ended="child.ended"
          :outcome="child.outcome"
          :background="child.background"
          :waiting="child.waiting"
          :open="isOpen(child.key)"
          :full="isOpen(`${child.key}:full`)"
          @toggle="emit('toggle', child.key)"
          @toggle-full="emit('toggle', `${child.key}:full`)"
        />
        <template v-else-if="child.type === 'event'">
          <MessageUser v-if="child.event.kind === 'user_message'" :message="child.event" />
          <MessageAssistant v-else-if="child.event.kind === 'assistant_block'" :text="child.event.text" :block="child.event.block" />
          <div v-else class="truncate text-(--color-cork-muted)">{{ oneLineOf(child.event) }}</div>
        </template>
      </div>
    </div>
  </div>
</template>
