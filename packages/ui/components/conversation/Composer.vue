<script setup lang="ts">
// 入力欄（設計 6、計画 UI5）。複数行、Enter で送る / Shift+Enter で改行（スマホは送る釦）、`/` の command の補完、添付の釦（中身は UI9・C3）。
// 送り先は store.sendMessage。not_running・locked の時は知らせを出し、文は残す。busy の時に送った物は center が queued にして「待ち」で出る。
// 芯は composables/conversationInput.ts。
import { computed, ref } from "vue";
import { sessionAttachPick } from "../../api/attachment";
import { useConversationStore } from "../../composables/useConversationStore";
import { applyCommand, commandCandidatesOf, keyActionOf, LOCKED_TEXT, NO_COMMANDS, sendBlockOf, sendNoticeOf, type SlashCommand } from "../../composables/conversationInput";

const props = defineProps<{
  session: string;
  /** 起動直後の入力の lock（Session.inputLocked） */
  locked?: boolean;
  /** session の commands（口が出来るまでは空） */
  commands?: readonly SlashCommand[];
}>();
const emit = defineEmits<{ (e: "sent"): void; (e: "attach"): void }>();

const { store } = useConversationStore();
const text = ref("");
const sending = ref(false);
const notice = ref<string | null>(null);
const picked = ref(0);
/** UI9: 保存済みの添付（id = 保存した file 名）。次の sendMessage に載せ、送れたら空にする */
const attachments = ref<{ id: string; name: string }[]>([]);

/** UI9: 添付の釦。desktop は file を選んで center に保存し、返った id を次の発言の添付にする（pty には打たない） */
async function attach() {
  emit("attach");
  try {
    const r = await sessionAttachPick(props.session, true);
    attachments.value.push(...(r.attached ?? []).map((a) => ({ id: a.id, name: a.name })));
    if (r.errors.length) notice.value = r.errors.join("\n");
  } catch (e) {
    notice.value = e instanceof Error ? e.message : String(e);
  }
}
defineExpose({ attachments });

const block = computed(() => sendBlockOf({ text: text.value, locked: !!props.locked, sending: sending.value }));
const candidates = computed(() => commandCandidatesOf(text.value, props.commands ?? NO_COMMANDS));

async function send() {
  if (block.value) return;
  sending.value = true;
  notice.value = null;
  try {
    const ids = attachments.value.map((a) => a.id);
    const result = await store.sendMessage(props.session, text.value, ids.length ? ids : undefined);
    notice.value = sendNoticeOf(result);
    if (result === "ok") {
      text.value = "";
      attachments.value = [];
      emit("sent");
    }
  } catch (e) {
    notice.value = e instanceof Error ? e.message : String(e);
  } finally {
    sending.value = false;
  }
}

function pick(c: SlashCommand) {
  text.value = applyCommand(c);
  picked.value = 0;
}

function onKeydown(e: KeyboardEvent) {
  const list = candidates.value;
  if (list.length > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    e.preventDefault();
    picked.value = (picked.value + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length;
    return;
  }
  if (list.length > 0 && e.key === "Tab") {
    e.preventDefault();
    pick(list[Math.min(picked.value, list.length - 1)]!);
    return;
  }
  const action = keyActionOf(e);
  if (action === "send") {
    e.preventDefault();
    void send();
  }
}
</script>

<template>
  <div class="relative border-t border-(--color-cork-border) px-3 py-2" data-testid="composer">
    <ul v-if="candidates.length > 0" class="absolute bottom-full left-3 right-3 mb-1 max-h-60 overflow-auto rounded-md bg-(--color-cork-elevated) py-1 text-sm shadow" data-testid="composer-commands">
      <li
        v-for="(c, i) in candidates"
        :key="c.name"
        class="cursor-pointer px-3 py-1"
        :class="i === picked ? 'bg-(--color-cork-accented)' : ''"
        @mousedown.prevent="pick(c)"
      >
        <span class="font-mono">/{{ c.name.replace(/^\//, "") }}</span>
        <span v-if="c.description" class="ml-2 text-xs text-(--color-cork-muted)">{{ c.description }}</span>
      </li>
    </ul>
    <p v-if="locked" class="mb-1 text-xs text-(--color-cork-muted)" data-testid="composer-locked">{{ LOCKED_TEXT }}</p>
    <p v-else-if="notice" class="mb-1 text-xs text-(--ui-error)" data-testid="composer-notice">{{ notice }}</p>
    <div class="flex items-end gap-2">
      <UButton icon="i-lucide-paperclip" size="sm" color="neutral" variant="ghost" aria-label="添付" data-testid="composer-attach" @click="attach" />
      <UTextarea
        v-model="text"
        class="flex-1"
        :rows="1"
        autoresize
        :maxrows="10"
        :disabled="locked"
        placeholder="発言（Enter で送る、Shift+Enter で改行、/ で command）"
        data-testid="composer-input"
        @keydown="onKeydown"
      />
      <UButton icon="i-lucide-send" size="sm" :disabled="!!block" :loading="sending" aria-label="送る" data-testid="composer-send" @click="send" />
    </div>
  </div>
</template>
