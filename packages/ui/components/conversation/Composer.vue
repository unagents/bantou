<script setup lang="ts">
// 入力欄（設計 6、計画 UI5）。複数行、Enter で送る / Shift+Enter で改行（スマホは送る釦）、`/` の command の補完、添付の釦（中身は UI9・C3）。
// 送り先は store.sendMessage。not_running・locked の時は知らせを出し、文は残す。busy の時に送った物は center が queued にして「待ち」で出る。
// 芯は composables/conversationInput.ts。
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { Session } from "../../types/index";
import { attachesFileObjects, attachImageProblem, sessionAttachBytes, sessionAttachFiles, sessionAttachPaths, sessionAttachPick, type AttachOutcome } from "../../api/attachment";
import { addAttached, removeAttached, sendWithAttachments, type PendingAttachment } from "../../composables/conversationAttachments";
import { useConversationStore } from "../../composables/useConversationStore";
import { applyCommand, commandCandidatesOf, escInterrupts, insertNewline, keyActionOf, pastedImagesOf, statusOf, LOCKED_TEXT, NO_COMMANDS, sendBlockOf, sendNoticeOf, type SlashCommand } from "../../composables/conversationInput";

const props = defineProps<{
  session: string;
  /** 起動直後の入力の lock（Session.inputLocked） */
  locked?: boolean;
  /** Esc の割り込みの判定に使う（StatusBar と同じ元） */
  info?: Session | null;
  /** session の commands（口が出来るまでは空） */
  commands?: readonly SlashCommand[];
}>();
const emit = defineEmits<{ (e: "sent"): void; (e: "attach"): void }>();

const { store, version } = useConversationStore();
const text = ref("");
const sending = ref(false);
const notice = ref<string | null>(null);
const picked = ref(0);
const events = computed(() => {
  void version.value;
  return store.get(props.session)?.events ?? [];
});
const work = computed(() => statusOf(props.info, events.value).work);
/** UI9: 保存済みの添付（id = 保存した file 名）。次の sendMessage に載せ、送れたら空にする */
const attachments = ref<PendingAttachment[]>([]);

/** 保存の結果を受ける（attached を貯め、断りを知らせに出す）。 */
async function take(saving: () => Promise<AttachOutcome>) {
  try {
    const r = await saving();
    attachments.value = addAttached(attachments.value, r.attached);
    notice.value = r.errors.length ? r.errors.join("\n") : null;
  } catch (e) {
    notice.value = e instanceof Error ? e.message : String(e);
  }
}

/** UI9: 添付の釦。file を選んで center に保存し、返った id を次の発言の添付にする（pty には打たない） */
async function attach() {
  emit("attach");
  await take(() => sessionAttachPick(props.session, true));
}
/** UI9: 外枠で受けた drop（desktop: path、web: File）。 */
const attachPaths = (paths: string[]) => take(() => sessionAttachPaths(props.session, paths, true));
const attachFiles = (files: File[]) => take(() => sessionAttachFiles(props.session, files, true));
/** 貼った画像を保存して添付に載せる（文字が在る貼り付けは文字をそのまま貼り、画像は足さない）。web は File を upload、desktop は bytes を保存。 */
async function onPaste(e: ClipboardEvent) {
  const files = pastedImagesOf(e.clipboardData);
  if (files.length === 0) return;
  e.preventDefault();
  if (attachesFileObjects()) return void (await attachFiles(files));
  await take(async () => {
    const out: AttachOutcome = { saved: [], errors: [], attached: [] };
    for (const f of files) {
      const bad = attachImageProblem(f);
      if (bad) {
        out.errors.push(bad);
        continue;
      }
      const r = await sessionAttachBytes(props.session, new Uint8Array(await f.arrayBuffer()));
      out.saved.push(...r.saved);
      out.attached!.push(...(r.attached ?? []));
      out.errors.push(...r.errors);
    }
    return out;
  });
}
async function interruptNow() {
  try {
    await store.interrupt(props.session);
  } catch (e) {
    notice.value = e instanceof Error ? e.message : String(e);
  }
}
function detach(id: string) {
  attachments.value = removeAttached(attachments.value, id);
}
defineExpose({ attachments, attachPaths, attachFiles, detach });

const block = computed(() => sendBlockOf({ text: text.value, locked: !!props.locked, sending: sending.value, attachments: attachments.value.length }));
const candidates = computed(() => commandCandidatesOf(text.value, props.commands ?? NO_COMMANDS));

async function send() {
  if (block.value) return;
  cancelPending();
  sending.value = true;
  notice.value = null;
  try {
    const { result, rest } = await sendWithAttachments(store.sendMessage, props.session, text.value, attachments.value);
    notice.value = sendNoticeOf(result);
    if (result === "ok") {
      text.value = "";
      attachments.value = rest;
      emit("sent");
    }
  } catch (e) {
    notice.value = e instanceof Error ? e.message : String(e);
  } finally {
    sending.value = false;
  }
}

/** 改行の釦（スマホ幅だけ）。caret の位置に改行を入れる。送らない。変換中は確定してから入れる（まだ変換中なら compositionend の直後に 1 回だけ）。 */
const root = ref<HTMLElement | null>(null);
const composing = ref(false);
const PC_QUERY = "(min-width: 1024px)";
const wide = ref(true);
let mq: MediaQueryList | null = null;
const onMq = () => { wide.value = !!mq?.matches; };
onMounted(() => {
  mq = window.matchMedia(PC_QUERY);
  onMq();
  mq.addEventListener("change", onMq);
});
const placeholder = computed(() => (wide.value ? "発言（Enter で送る、Shift+Enter で改行、/ で command）" : "メッセージ"));
let pendingNewline = false;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
function cancelPending() {
  pendingNewline = false;
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = null;
}
onBeforeUnmount(() => {
  cancelPending();
  mq?.removeEventListener("change", onMq);
});
function textareaEl() {
  return root.value?.querySelector<HTMLTextAreaElement>("textarea") ?? null;
}
function newline() {
  const el = textareaEl();
  if (!el) return;
  if (pendingNewline) return; // 保留中は二重に入れない
  insertNewline(el, () => composing.value, () => { pendingNewline = true; });
}
function onCompositionEnd() {
  composing.value = false;
  if (!pendingNewline) return;
  pendingNewline = false;
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    const el = textareaEl();
    if (el && !composing.value) insertNewline(el);
  }, 0);
}

function pick(c: SlashCommand) {
  text.value = applyCommand(c);
  picked.value = 0;
}

function onKeydown(e: KeyboardEvent) {
  const list = candidates.value;
  if (escInterrupts(e, work.value, list.length > 0)) {
    e.preventDefault();
    void interruptNow();
    return;
  }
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
  <div ref="root" class="relative border-t border-(--color-cork-border) px-4 pb-3 pt-2 lg:pb-4" data-testid="composer">
    <ul v-if="candidates.length > 0" class="absolute bottom-full left-4 right-4 mb-1 max-h-60 overflow-auto rounded-md bg-(--color-cork-elevated) py-1 text-sm shadow" data-testid="composer-commands">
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
    <ul v-if="attachments.length > 0" class="mb-1 flex flex-wrap gap-1" data-testid="composer-attachments">
      <li v-for="a in attachments" :key="a.id" class="flex items-center gap-1 rounded bg-(--color-cork-elevated) py-0.5 pl-2 text-xs" data-testid="composer-attachment">
        <span class="max-w-48 truncate" :title="a.name">{{ a.name }}</span>
        <UButton icon="i-lucide-x" size="xs" color="neutral" variant="link" :aria-label="`${a.name} を外す`" data-testid="composer-attachment-remove" @click="detach(a.id)" />
      </li>
    </ul>
    <div class="flex items-end gap-2">
      <UButton icon="i-lucide-paperclip" size="sm" color="neutral" variant="ghost" aria-label="添付" data-testid="composer-attach" @click="attach" />
      <UTextarea
        v-model="text"
        class="min-w-0 flex-1"
        :rows="1"
        autoresize
        :maxrows="10"
        :disabled="locked"
        :ui="{ base: 'max-sm:text-base' }"
        :placeholder="placeholder"
        data-testid="composer-input"
        @keydown="onKeydown"
        @paste="onPaste"
        @compositionstart="composing = true"
        @compositionend="onCompositionEnd"
      />
      <!-- スマホ幅（lg 未満 = PC_WIDTH_QUERY の外）だけ。pointerdown / mousedown で focus を奪わない（keyboard を閉じない） -->
      <UButton
        icon="i-lucide-corner-down-left"
        size="sm"
        color="neutral"
        variant="soft"
        class="min-h-11 min-w-11 justify-center lg:hidden"
        :disabled="!!locked"
        aria-label="改行"
        data-testid="composer-newline"
        @pointerdown.prevent
        @mousedown.prevent
        @click="newline"
      />
      <UButton
        icon="i-lucide-send"
        size="sm"
        class="max-lg:ml-2 max-lg:min-h-11 max-lg:min-w-11 max-lg:justify-center"
        :disabled="!!block"
        :loading="sending"
        aria-label="送る"
        data-testid="composer-send"
        @click="send"
      />
    </div>
  </div>
</template>
