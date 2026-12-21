<script setup lang="ts">
// 会話の表示の外枠（設計 3.4.3・6、計画 UI2）。store の event を古い → 新しいの順に、仮想 scroll で描く。
// - 下寄せ: 中身が短い時は上に余白を置いて下に付ける。
// - 一番下に居る時だけ新しい event に付いて行く。上を読んでいる時は見ている行の位置を保ち、「新しい発言 n 件」を出す。
// 芯（行の並び・高さ・付いて行き）は composables/conversationView.ts。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useConversationStore } from "../../composables/useConversationStore";
import type { ConversationLink, HistoryLoad } from "../../composables/conversationStore";
import { waitingSeqsOf } from "../../composables/conversationInput";
import { createRowResize } from "../../composables/conversationRowResize";
import { ScreenHold } from "../../composables/conversationScreenHold";
import { groupToolRuns, noticeGroupOpen, noticeGroupToggleKeys, rowSeqOf } from "../../composables/toolRun";
import { rowsOf, ScrollFollow, VirtualRows, OlderLoader, edgeMarkOf, oneLineOf, oneLineDanger, conversationExpand, type ConversationRow, type VirtualRange } from "../../composables/conversationView";
import MessageUser from "./MessageUser.vue";
import MessageAssistant from "./MessageAssistant.vue";
import ToolCall from "./ToolCall.vue";
import SubagentGroup from "./SubagentGroup.vue";
import ToolRun from "./ToolRun.vue";
import NoticeGroup from "./NoticeGroup.vue";
import AskCard from "./AskCard.vue";

// paused: 画面は残したまま購読だけを止める（一時チャットの間。http/1.1 の 1 origin 6 本の上限を空ける）。戻ると差分だけ取り直す。
const props = defineProps<{ session: string; paused?: boolean }>();
// 道具・subagent の開閉は session ごとに覚える（部品が作り直されても残すため、module に 1 つ）。
const expand = conversationExpand;
const emit = defineEmits<{ (e: "loadedOlder", count: number): void }>();

const { store, version } = useConversationStore();
const scroller = ref<HTMLElement | null>(null);
const virtual = new VirtualRows();
/** 行の key → seq（基準の行が消えた時に一番近い行を探す） */
let seqOfKey = new Map<string, number>();
const follow = new ScrollFollow(virtual, (key) => seqOfKey.get(key));
const rows = shallowRef<ConversationRow[]>([]);
/** まだ待っている発言の seq（turn_end より後の queued だけ。後は「待ち」の印を消す） */
const waiting = shallowRef<Set<number>>(new Set());
const range = shallowRef<VirtualRange>({ start: 0, end: 0, padTop: 0, padBottom: 0, total: 0 });
const unseen = ref(0);
// #92: 履歴が手元に無い間の表示（読み込み中・失敗・0 件）と、購読が切れている間の印。値は store から pull で読む。
const load = shallowRef<HistoryLoad | null>(null);
const link = ref<ConversationLink | null>(null);
/** latest の頁を取り終えて手元が在る */
const loaded = ref(false);
/** 本文の所に出す物。empty は、取得が成功して描く発言が 0 件の時だけ。 */
const placeholder = computed<"loading" | "error" | "empty" | null>(() => {
  if (load.value) return load.value.phase;
  return loaded.value && rows.value.every((r) => r.type === "edge") ? "empty" : null;
});
/** 窓の高さから、一番下の余白（最後の発言と窓の下の端の間）を引いた物。付いて行く・下寄せの計算はこの高さで行う。 */
const viewport = ref(0);
/** 一番下の余白: PC 幅（lg 1024px 以上）24px、スマホ幅 16px */
const endPad = ref(16);
function endPadNow(): number {
  return typeof window !== "undefined" && window.innerWidth >= 1024 ? 24 : 16;
}
function viewportOf(el: HTMLElement): number {
  endPad.value = endPadNow();
  return Math.max(0, el.clientHeight - endPad.value);
}
const older = new OlderLoader();
const expandVersion = ref(0);

function isOpen(key: string): boolean {
  void expandVersion.value; // 開閉で描き直す
  return expand.isOpen(props.session, key);
}

/** 開閉: 前の位置を取ってから変える。変わった高さは描き直しの後の measure が直し、anchor の行の位置を保つ。 */
function toggle(key: string) {
  hold.clear();
  void relayout(() => {
    expand.toggle(props.session, key);
    expandVersion.value = expand.version;
  });
}

const visible = computed(() => rows.value.slice(range.value.start, range.value.end));
/** 下寄せの余白（中身が窓より短い時） */
const bottomAlign = computed(() => Math.max(0, viewport.value - range.value.total));

function recalc() {
  const el = scroller.value;
  const top = el?.scrollTop ?? 0;
  range.value = virtual.range(Math.max(0, top - bottomAlign.value), viewport.value);
}

/** 行や高さが変わる時: 前の位置を取り、変えて、位置を戻す。 */
async function relayout(change: () => void) {
  const el = scroller.value;
  if (el) hold.check();
  follow.capture(Math.max(0, (el?.scrollTop ?? 0) - bottomAlign.value));
  change();
  const target = follow.resolve(viewport.value);
  unseen.value = follow.unseen;
  recalc();
  await nextTick();
  if (el) {
    el.scrollTop = target + bottomAlign.value;
    hold.sync();
  }
  recalc();
  await nextTick();
  if (follow.atBottom) pinBottom();
  else if (el) hold.place();
}

/** 画面の上での縦の位置。iOS の keyboard は見える範囲を下へずらす事が在る（offsetTop）ので、その分を引く。拡大中は引かない。 */
function screenY(el: Element): number {
  const vv = typeof window !== "undefined" ? window.visualViewport : null;
  return el.getBoundingClientRect().top - (vv && Math.abs(vv.scale - 1) < 0.01 ? vv.offsetTop : 0);
}
/** 上端が動く間（keyboard の出入り）、読んでいる行を画面の同じ所に保つ。一番下に付いている時は pinBottom が置く。 */
const hold = new ScreenHold({
  yOf: (key) => {
    const row = rowResize.elementOf(key);
    return row ? screenY(row) : null;
  },
  pick: (shift) => {
    const box = scroller.value!.getBoundingClientRect();
    const top = Math.max(box.top, box.top - shift);
    let crossing: string | null = null;
    let any: string | null = null;
    for (const row of visible.value) {
      const r = rowResize.elementOf(row.key)?.getBoundingClientRect();
      if (!r || r.bottom <= box.top || r.top >= box.bottom) continue;
      any ??= row.key;
      if (r.bottom <= top) continue;
      if (r.top >= top) return row.key;
      crossing ??= row.key;
    }
    return crossing ?? any;
  },
  scrollTop: () => scroller.value!.scrollTop,
  scrollTo: (top) => {
    scroller.value!.scrollTop = top;
  },
});

/**
 * 付いて行く状態なら、描いた中身の本当の一番下へ置き直す。仮想行の入れ替え（上の行を外して padding を足す）の途中で
 * ブラウザが scrollTop を短い中身に合わせて切り詰める事があるので、描き直しの後と、利用者でない scroll の後に呼ぶ。
 */
function pinBottom() {
  const el = scroller.value;
  if (!el || !follow.atBottom) return;
  const bottom = Math.max(0, el.scrollHeight - el.clientHeight);
  if (el.scrollTop < bottom - 1) el.scrollTop = bottom;
}

function pull() {
  const s = store.get(props.session);
  const next = s ? groupToolRuns(rowsOf(s.events, s.partials, edgeMarkOf(s), s.pendingAsks)) : [];
  waiting.value = s ? waitingSeqsOf(s.events) : new Set();
  load.value = store.loadOf(props.session);
  link.value = store.linkOf(props.session);
  loaded.value = !!s;
  void relayout(() => {
    seqOfKey = new Map(next.flatMap((r) => {
      const seq = rowSeqOf(r);
      return seq ? [[r.key, seq] as [string, number]] : [];
    }));
    rows.value = next;
    virtual.setKeys(next.map((r) => r.key));
    virtual.prune();
  });
}

let savedTop = 0;
watch(version, pull);
watch(
  () => props.paused,
  (now) => {
    if (now) {
      savedTop = scroller.value?.scrollTop ?? 0;
      store.close(props.session);
    } else {
      void openAndFill(props.session);
      // 畳まれていた間に失われた scroll の位置を戻す（付いて行く状態なら、描き直しが一番下へ置く）
      void nextTick(() => {
        const el = scroller.value;
        if (el && !follow.atBottom && el.scrollTop === 0) el.scrollTop = savedTop;
      });
    }
  },
);
watch(
  () => props.session,
  (now, before) => {
    if (before) store.close(before);
    hold.clear();
    follow.jumpToBottom(viewport.value);
    if (!props.paused) void openAndFill(now);
    pull();
  },
);

// 子の部品の中だけで変わった高さ（理由の欄・thinking の details・error）も、描いている行ごとに見て測り直す
const rowResize = createRowResize(
  (cb) => new ResizeObserver(cb),
  (key, h) => virtual.measure(key, h),
  () => void relayout(() => {}),
);

function measure(key: string, el: Element | null) {
  rowResize.track(key, el);
  if (!el) return;
  const h = (el as HTMLElement).offsetHeight;
  if (h > 0 && virtual.measure(key, h)) {
    // 測った高さで位置を直す（付いて行き / anchor の保持）
    void relayout(() => {});
  }
}

// 利用者の操作の印。付いて行く状態は、この印が在る scroll でだけ外れる（プログラム・anchoring・窓の大きさの変化では外れない）。
let touching = false;
let lastInput = 0;
const USER_WINDOW = 500;
function noteInput() {
  lastInput = Date.now();
  hold.clear();
}
function onKey(e: KeyboardEvent) {
  if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) noteInput();
}
function onTouchStart() {
  touching = true;
  noteInput();
}
function onTouchEnd() {
  touching = false;
  noteInput(); // 指を離した後の慣性の scroll も利用者の物
}
function byUser(): boolean {
  return touching || Date.now() - lastInput < USER_WINDOW;
}

async function onScroll() {
  const el = scroller.value;
  if (!el) return;
  const user = byUser();
  hold.check(); // 触った直後の 500ms でも、自分で置いた scroll では捨てない。触った・回した時は noteInput が捨てる
  follow.onScroll(Math.max(0, el.scrollTop - bottomAlign.value), viewport.value, user);
  unseen.value = follow.unseen;
  recalc();
  if (!user && follow.atBottom) {
    await nextTick();
    pinBottom();
  } else if (!follow.atBottom && hold.active) {
    await nextTick();
    hold.place(); // 描く行が入れ替わって、行の本当の高さとの差の分だけずれた時
  }
  // 上の端から 1 画面の所で before の頁を取る（重ねて取らない）。足した後の位置は pull → relayout が anchor で保つ。
  // 基準の行が消えて置き直した後は、利用者が scroll するまで古い頁を取らない
  if (follow.holdOlder) return;
  const s = store.get(props.session);
  const n = await older.maybeLoad(el.scrollTop, viewport.value, !!s?.hasOlder, () => store.loadOlder(props.session));
  if (n !== null) emit("loadedOlder", n);
}

/** 最初の表示: 描いた高さが窓 × 1.5 に足りなければ、最大 5 頁まで取り足す。 */
async function openAndFill(session: string, retry = false) {
  await (retry ? store.retry(session) : store.open(session));
  pull();
  await older.fillInitial(
    viewport.value,
    () => virtual.total,
    () => !!store.get(session)?.hasOlder,
    async () => {
      const n = await store.loadOlder(session);
      pull();
      await nextTick();
      return n;
    },
  );
}

/** 「再試行」: 今見ている session の latest の頁だけを取り直す。 */
function retryLoad() {
  void openAndFill(props.session, true);
}

async function toBottom() {
  hold.clear();
  const target = follow.jumpToBottom(viewport.value);
  unseen.value = 0;
  if (scroller.value) scroller.value.scrollTop = target + bottomAlign.value;
  recalc();
}

let ro: ResizeObserver | null = null;
onMounted(() => {
  const el = scroller.value;
  if (el) {
    viewport.value = viewportOf(el);
    let lastTop = screenY(el);
    ro = new ResizeObserver(() => {
      if (el.clientHeight === 0) return; // 畳まれている間の 0 では測り直さない
      // 上のヘッダーが keyboard で消える/戻る時、会話の上端が画面の上で動く。途中を読んでいる時は、行が画面の同じ所に
      // 見えるように置く（relayout の終わりの hold.place）。一番下に付いている時は pinBottom が置く。
      const top = screenY(el);
      const shift = top - lastTop;
      lastTop = top;
      if (follow.atBottom) hold.clear();
      else if (shift !== 0) hold.moved(shift);
      viewport.value = viewportOf(el);
      void relayout(() => {});
    });
    ro.observe(el);
  }
  if (!props.paused) void openAndFill(props.session);
  pull();
});
onBeforeUnmount(() => {
  ro?.disconnect();
  rowResize.disconnect();
  store.close(props.session);
});
</script>

<template>
  <div class="relative h-full min-h-0" data-testid="conversation-view">
    <div
      ref="scroller"
      class="h-full overflow-y-auto overflow-x-hidden overscroll-none px-4"
      style="overflow-anchor: none"
      data-testid="conversation-scroller"
      @scroll.passive="onScroll"
      @wheel.passive="noteInput"
      @touchstart.passive="onTouchStart"
      @touchmove.passive="noteInput"
      @touchend.passive="onTouchEnd"
      @touchcancel.passive="onTouchEnd"
      @pointerdown.passive="noteInput"
      @keydown="onKey"
    >
      <div :style="{ paddingTop: `${bottomAlign + range.padTop}px`, paddingBottom: `${range.padBottom + endPad}px` }">
        <div
          v-for="row in visible"
          :key="row.key"
          :ref="(el) => measure(row.key, el as Element | null)"
          class="py-1.5"
          data-testid="conversation-row"
        >
          <div
            v-if="row.type === 'edge'"
            class="text-center text-xs text-(--color-cork-muted)"
            :data-testid="row.mark.kind === 'start' ? 'conversation-start' : 'conversation-lost'"
          >
            {{ row.mark.label }}
          </div>
          <template v-else-if="row.type === 'partial'">
            <MessageAssistant :text="row.partial.text" :thinking="row.partial.thinking" streaming />
          </template>
          <NoticeGroup v-else-if="row.type === 'notices'" :notices="row.notices" :open="noticeGroupOpen(isOpen, row.notices)" @toggle="noticeGroupToggleKeys(isOpen, row.notices).forEach(toggle)" />
          <ToolRun v-else-if="row.type === 'toolrun'" :row="row" :is-open="isOpen" @toggle="toggle" />
          <ToolCall
            v-else-if="row.type === 'tool'"
            :call="row.call"
            :result="row.result"
            :ended="row.ended"
            :outcome="row.outcome"
            :background="row.background"
            :waiting="row.waiting"
            :open="isOpen(row.key)"
            :full="isOpen(`${row.key}:full`)"
            @toggle="toggle(row.key)"
            @toggle-full="toggle(`${row.key}:full`)"
          />
          <SubagentGroup v-else-if="row.type === 'subagent'" :row="row" :is-open="isOpen" @toggle="toggle" />
          <AskCard v-else-if="row.type === 'ask'" :session="session" :ask="row.ask" :resolved="row.resolved" />
          <MessageUser v-else-if="row.event.kind === 'user_message'" :message="row.event.queued && !waiting.has(row.event.seq) ? { ...row.event, queued: false } : row.event" :session="session" />
          <MessageAssistant v-else-if="row.event.kind === 'assistant_block'" :text="row.event.text" :block="row.event.block" />
          <div v-else class="text-xs" :class="oneLineDanger(row.event) ? 'text-(--color-cork-danger-text) [overflow-wrap:anywhere]' : 'truncate text-(--color-cork-muted)'" data-testid="conversation-oneline">{{ oneLineOf(row.event) }}</div>
        </div>
      </div>
    </div>
    <div
      v-if="placeholder"
      class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-sm text-(--color-cork-muted)"
      data-testid="conversation-placeholder"
      :data-state="placeholder"
    >
      <span v-if="placeholder === 'loading'" role="status" data-testid="conversation-loading">履歴を読み込み中…</span>
      <template v-else-if="placeholder === 'error'">
        <span role="alert" class="[overflow-wrap:anywhere]" data-testid="conversation-load-error">履歴を読み込めませんでした: {{ load?.phase === "error" ? load.message : "" }}</span>
        <UButton class="pointer-events-auto" size="sm" color="primary" data-testid="conversation-retry" @click="retryLoad">再試行</UButton>
      </template>
      <span v-else data-testid="conversation-empty">まだメッセージはありません</span>
    </div>
    <div v-if="link && !load" class="pointer-events-none absolute inset-x-0 top-2 flex justify-center">
      <span role="status" class="rounded-full bg-black/60 px-3 py-1 text-xs text-white" data-testid="conversation-connection" :data-state="link">{{ link === "retrying" ? "接続を再試行中…" : "接続できません" }}</span>
    </div>
    <UButton
      v-if="unseen > 0"
      class="absolute bottom-3 left-1/2 -translate-x-1/2"
      size="sm"
      color="primary"
      data-testid="conversation-unseen"
      @click="toBottom"
    >
      新しい発言 {{ unseen }} 件
    </UButton>
  </div>
</template>
