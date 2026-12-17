<script setup lang="ts">
// 入力欄（設計 6、計画 UI5、0.1.105 で作り直し）。複数行、`/` の command の補完、添付（クリップ）。版は composables/composerVariant.ts の 1 か所で決める。
// desktop 版: Enter で送る / Shift+Enter で改行、送信ボタン無し、クリップは枠の中に浮かせる。
// web 版: keyboard からは送らない（Enter は改行）、送信は右の釦。フォーカス・中身が無い間は 1 段（左にクリップ、右に送信）、在る間は 2 段以上（文字の下の段に両端）。
// 送り先は store.sendMessage。not_running・locked の時は知らせを出し、文は残す。busy の時に送った物は center が queued にして「待ち」で出る。
// 芯は composables/conversationInput.ts。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import ImageBig from "./ImageBig.vue";
import ComposerEnterToggle from "./ComposerEnterToggle.vue";
import { COMPOSE_END_GUARD_MS, enterActionOf, useEnterMode, useLandscape } from "../../composables/composerEnterMode";
import { isTempKey, realNameOf } from "../../composables/tempChat";
import { checkTempClosed } from "../../composables/useTempChat";
import type { Session } from "../../types/index";
import { attachesFileObjects, pickBrowserFiles, sessionAttachBytes, sessionAttachFiles, sessionAttachPaths, sessionAttachPick, type AttachOutcome } from "../../api/attachment";
import { addAttached, sendWithAttachments } from "../../composables/conversationAttachments";
import { sessionEventsOf } from "../../composables/conversationEvents";
import { composerAfterSent, composerDraftOf, peekComposerDraft } from "../../composables/composerDrafts";
import { addLocalFiles, isFailed, isUploading, removeLocal, retryUpload, settleUploads, type UploadOne } from "../../composables/composerUploads";
import { useComposerVariant } from "../../composables/useComposerVariant";
import { useConversationStore } from "../../composables/useConversationStore";
import { applyCommand, canInterrupt, commandCandidatesOf, escInterrupts, createCommitGate, keyActionOf, pastedImagesOf, statusOf, LOCKED_TEXT, NO_COMMANDS, sendBlockOf, sendNoticeOf, RESESSION_TEXT, resessionBlockOf, type SlashCommand } from "../../composables/conversationInput";

const props = defineProps<{
  session: string;
  /** 起動直後の入力の lock（Session.inputLocked） */
  locked?: boolean;
  /** Esc の割り込みの判定に使う（StatusBar と同じ元） */
  info?: Session | null;
  /** center とつながっていない（リセッションの釦を押せなくする） */
  unreachable?: boolean;
  /** session の commands（口が出来るまでは空） */
  commands?: readonly SlashCommand[];
  /** 一時チャットを開く釦を出す（claude の session で center が temp-chat-v1 を持つ時。一時チャットの中では出さない） */
  canTemp?: boolean;
  /** 一時チャットの中: starting = 開く間（打てる。送るのは開いてから）、closed = 閉じられた（文は残し、送れない） */
  tempState?: "starting" | "closed" | "failed" | null;
}>();
const emit = defineEmits<{ (e: "sent"): void; (e: "attach"): void; (e: "openTemp"): void }>();

const { store, version } = useConversationStore();
const picked = ref(0);
const events = sessionEventsOf(store, version, () => props.session);
const work = computed(() => statusOf(props.info, events.value).work);
/** 下書き（文・添付・送信中・知らせ）は session ごと（composables/composerDrafts.ts）。送信・upload は始めた session の下書きにだけ書く。 */
const text = computed({
  get: () => peekComposerDraft(props.session)?.text ?? "",
  set: (v: string) => void (composerDraftOf(props.session).text = v),
});
const sending = computed(() => peekComposerDraft(props.session)?.sending ?? false);
const notice = computed(() => peekComposerDraft(props.session)?.notice ?? null);
/** UI9: 保存済みの添付（id = 保存した file 名）。次の sendMessage に載せ、送れた分だけ外す */
const attachments = computed(() => peekComposerDraft(props.session)?.attachments ?? []);

/** 保存の結果を受ける（attached を貯め、断りを知らせに出す）。始めた session の下書きに書く。 */
async function take(session: string, saving: () => Promise<AttachOutcome>) {
  try {
    const r = await saving();
    const d = composerDraftOf(session);
    d.attachments = addAttached(d.attachments, r.attached);
    d.notice = r.errors.length ? r.errors.join("\n") : null;
  } catch (e) {
    composerDraftOf(session).notice = e instanceof Error ? e.message : String(e);
  }
}

/** 手元の file を写真として足す（版に依らず同じ動き。web は File を upload、desktop の app は bytes を保存）。 */
function uploaderOf(key: string): UploadOne {
  const s = realNameOf(key); // 添付は実名の置き場に共有（一時チャットでも同じ）
  if (attachesFileObjects()) return (f) => sessionAttachFiles(s, [f], true);
  return async (f) => (f.size === 0 ? { saved: [], errors: ["空のファイル（0 byte）は付けられない"] } : sessionAttachBytes(s, new Uint8Array(await f.arrayBuffer())));
}
function addFiles(files: File[]) {
  const s = props.session;
  const errs = addLocalFiles(s, files, uploaderOf(s));
  composerDraftOf(s).notice = errs.length ? errs.join("\n") : null;
}
/** UI9: 添付の釦。file を選んで center に保存し、返った id を次の発言の添付にする（pty には打たない） */
async function attach() {
  emit("attach");
  const s = props.session;
  const picking = pickBrowserFiles();
  if (picking) {
    const files = await picking;
    composerDraftOf(s).notice = null;
    if (files.length > 0) addFiles(files);
    return;
  }
  await take(s, () => sessionAttachPick(realNameOf(s), true));
}
/** UI9: 外枠で受けた drop（desktop: path、web: File）。 */
const attachPaths = (paths: string[]) => {
  const s = props.session;
  return take(s, () => sessionAttachPaths(realNameOf(s), paths, true));
};
const attachFiles = async (files: File[]) => addFiles(files);
/** 貼った画像を写真として足す。文字が在る時は文字だけを貼り、画像は付けない。 */
function onPaste(e: ClipboardEvent) {
  const files = pastedImagesOf(e.clipboardData);
  if (files.length === 0) return;
  e.preventDefault();
  addFiles(files);
}
const interrupting = ref(false);
const interruptible = computed(() => canInterrupt(work.value, props.info?.background?.subagents ?? 0));
async function interruptNow() {
  if (interrupting.value) return;
  interrupting.value = true;
  try {
    await store.interrupt(props.session);
  } catch (e) {
    composerDraftOf(props.session).notice = e instanceof Error ? e.message : String(e);
  } finally {
    interrupting.value = false;
  }
}
function detach(id: string) {
  const d = composerDraftOf(props.session);
  removeLocal(props.session, id);
  if (d.attachments.length === 0) d.waiting = false;
}
const retryAll = () => attachments.value.filter(isFailed).forEach((a) => retryUpload(props.session, a.id, uploaderOf(props.session)));
const failedReasons = computed(() => [...new Set(attachments.value.filter(isFailed).map((a) => (a.error ?? "送れなかった").replace(`${a.name}: `, "")))]);
const big = ref<string | null>(null);
// 大きく見ている写真が外された（送れた・外した・session が替わった）時は閉じる（revoke した URL を表示し続けない）
watch([() => attachments.value.map((a) => a.url), () => props.session], () => {
  if (big.value && !attachments.value.some((a) => a.url === big.value)) big.value = null;
});
const waiting = computed(() => peekComposerDraft(props.session)?.waiting ?? false);
const thumb = ref(64);
defineExpose({ attachments, attachPaths, attachFiles, detach });

/** 変換中は v-model がまだ文を持たない事が在るので、送れる物として数える（確定してから送る）。 */
const composing = ref(false);
const block = computed(() => sendBlockOf({ text: text.value, locked: !!props.locked || props.tempState === "closed" || props.tempState === "failed", sending: sending.value, attachments: attachments.value.length + (composing.value ? 1 : 0) }));
const candidates = computed(() => commandCandidatesOf(text.value, props.commands ?? NO_COMMANDS));

const peekLocked = (s: string) => (s === props.session ? props.locked : false);
const FAILED_NOTICE = "送れなかった画像があります";
const WAITING_NOTICE = "画像を送っています";
/** 一時チャットが開く前に押された送信: 開いたら送る（開けなかった・閉じられたら送らず、文は残す）。 */
const sendWhenOpen = ref(false);
watch(
  () => props.tempState,
  (st, before) => {
    if (!sendWhenOpen.value || before !== "starting") return;
    sendWhenOpen.value = false;
    const d = composerDraftOf(props.session);
    if (st === null) void send();
    else d.notice = null; // 開けなかった・閉じられた: 送らず、文は欄に残す
  },
);
async function send() {
  const s = props.session;
  const d = composerDraftOf(s);
  if (props.tempState === "starting") {
    if (d.text.trim() === "" && !d.attachments.length) return;
    sendWhenOpen.value = !sendWhenOpen.value;
    d.notice = sendWhenOpen.value ? "開いたら送ります" : null;
    return;
  }
  if (d.waiting) {
    // もう一度押すと待ちを戻す
    d.waiting = false;
    d.notice = null;
    return;
  }
  if (block.value) return;
  if (d.attachments.some(isFailed)) {
    d.notice = FAILED_NOTICE;
    return;
  }
  // 押した時の文と写真を送る（待っている間の打ち足し・足した写真は欄に残す）
  const pressedText = d.text;
  const pressedIds = new Set(d.attachments.map((a) => a.id));
  if (d.attachments.some(isUploading)) {
    gate.cancel();
    d.waiting = true;
    d.notice = WAITING_NOTICE;
    await settleUploads(s, () => !!d.waiting, pressedIds);
    if (!d.waiting) return;
    d.waiting = false;
    if (d.attachments.some((a) => pressedIds.has(a.id) && isFailed(a))) {
      d.notice = FAILED_NOTICE;
      return;
    }
    d.notice = null;
    if (sendBlockOf({ text: pressedText, locked: !!peekLocked(s), sending: d.sending, attachments: d.attachments.filter((a) => pressedIds.has(a.id)).length })) return;
  }
  if (d.sending) return;
  gate.cancel();
  const sentRaw = pressedText;
  const sentText = sentRaw.trim() === "" ? "" : sentRaw;
  const sentList = d.attachments.filter((a) => pressedIds.has(a.id));
  d.sending = true;
  d.notice = null;
  try {
    const { result } = await sendWithAttachments(store.sendMessage, s, sentText, sentList);
    d.notice = sendNoticeOf(result);
    if (result !== "ok" && isTempKey(s)) void checkTempClosed(s);
    if (result === "ok") {
      // 送った分だけ消す（送信中に打ち足した文・足した添付は残す）
      composerAfterSent(d, sentRaw, sentList.map((a) => a.id));
      if (props.session === s) emit("sent");
    }
  } catch (e) {
    d.notice = e instanceof Error ? e.message : String(e);
    if (isTempKey(s)) void checkTempClosed(s);
  } finally {
    d.sending = false;
  }
}

const root = ref<HTMLElement | null>(null);
const top = ref<HTMLElement | null>(null);
/** 版（1 か所の判定 composerVariantOf。StatusBar と共有）。環境に追従する。textarea は作り直さない。 */
const { variant, isWeb } = useComposerVariant();
/** Enter の動きの切り替え: 横長の browser だけ（desktop の app・縦長には出さず、動きも今のまま）。 */
const { mode: enterMode, toggle: toggleEnter } = useEnterMode(() => isWeb.value);
const { landscape, onResize: onLandscapeResize } = useLandscape();
const showMode = computed(() => attachesFileObjects() && landscape.value);
/** PC の browser（送信の釦が無い形）は、Enter が改行の間だけ送信の釦を出す。 */
const showSend = computed(() => !isWeb.value && showMode.value && enterMode.value === "newline");
let composeEndAt = 0;
onMounted(() => window.addEventListener("resize", onLandscapeResize));
onBeforeUnmount(() => window.removeEventListener("resize", onLandscapeResize));
const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const placeholderLong = computed(() => {
  if (isWeb.value) return expanded.value ? "メッセージ（/ で command）" : "メッセージ";
  if (!showMode.value) return "発言（Enter で送る、Shift+Enter で改行、/ で command）";
  const mod = IS_MAC ? "Cmd" : "Ctrl";
  return enterMode.value === "send" ? "発言（Enter で送信、Shift+Enter で改行、/ で command）" : `発言（Enter で改行、${mod}+Enter で送信、/ で command）`;
});
// 案内が 1 行に入らない幅では短い文にする（枠が 2 行に伸びて 56px から変わるのを防ぐ）
const placeholderFits = ref(true);
function measurePlaceholder() {
  const ta = textareaEl();
  if (!ta || isWeb.value || !showMode.value) return;
  const cs = getComputedStyle(ta);
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return;
  ctx.font = cs.font || `${cs.fontSize} ${cs.fontFamily}`;
  const avail = ta.clientWidth - (Number.parseFloat(cs.paddingLeft) || 0) - (Number.parseFloat(cs.paddingRight) || 0);
  placeholderFits.value = avail <= 0 || ctx.measureText(placeholderLong.value).width <= avail - 4;
}
const placeholder = computed(() => (isWeb.value || !showMode.value || placeholderFits.value ? placeholderLong.value : "メッセージ"));
function textareaEl() {
  return root.value?.querySelector<HTMLTextAreaElement>("textarea") ?? null;
}
/** 送信の釦: 変換中なら確定してから 1 回だけ送る。送れる時は、成功を待たずにすぐ blur する（画面の keyboard が閉じる）。送った後に focus は戻さない。 */
const gate = createCommitGate({
  el: textareaEl,
  run: (el) => {
    text.value = el.value;
    const s = props.session;
    const goes = !block.value && !composerDraftOf(s).waiting;
    void send();
    // PC の送信の釦（改行モード）は focus を保つ。touch の形だけ blur して画面の keyboard を閉じる。
    if (goes && isWeb.value) {
      composerDraftOf(s).focused = false;
      el.blur();
    }
  },
  onTimeout: () => (composing.value = false),
});
onBeforeUnmount(() => gate.cancel());

/** web 版の形: フォーカスが在る・文や添付が在る間は 2 段以上。ウィンドウごと外れた時（添付の選択の画面など）はフォーカス有りのままにする。 */
const focused = ref(false);
function onCompStart() {
  composing.value = true;
  gate.start();
}
function onCompEnd() {
  composeEndAt = performance.now();
  composing.value = false;
  gate.end();
}
/** 入力欄が外される途中（blur が来ても、フォーカスは外れていない物として残す） */
let leaving = false;
onBeforeUnmount(() => {
  leaving = true;
  const d = peekComposerDraft(props.session);
  if (d) d.focused = textareaEl() === document.activeElement;
});
function onFocus() {
  focused.value = true;
  composerDraftOf(props.session).focused = true;
}
/** pointer が下りている間の blur は、その pointer の click が届くまで枠の大きさを変えない（押した瞬間に縮んで click が外れるのを防ぐ）。上限 400ms。 */
let ptrDown = false;
/** pointerup の後、click が届く（または 400ms）までも操作の途中。指では pointerup → blur → click の順で来る。 */
let ptrAwaitClick = false;
let clickTimer: ReturnType<typeof setTimeout> | null = null;
let deferTimer: ReturnType<typeof setTimeout> | null = null;
let deferred: (() => void) | null = null;
function flushBlur() {
  if (deferTimer) clearTimeout(deferTimer);
  deferTimer = null;
  const f = deferred;
  deferred = null;
  f?.();
}
function endAwait() {
  ptrAwaitClick = false;
  if (clickTimer) clearTimeout(clickTimer);
  clickTimer = null;
}
function flushSoon() {
  if (deferred) requestAnimationFrame(() => requestAnimationFrame(flushBlur));
}
function onPtrDown(e: Event) {
  endAwait();
  // 入力欄の中で始まった操作は、縮みを待たせない
  ptrDown = !(e.target instanceof Node && root.value?.contains(e.target));
}
function onPtrUp() {
  if (!ptrDown) return;
  ptrDown = false;
  ptrAwaitClick = true;
  if (clickTimer) clearTimeout(clickTimer);
  clickTimer = setTimeout(() => {
    endAwait();
    flushSoon();
  }, 400);
}
function onPtrCancel() {
  // scroll・長押しなどで click は来ない
  ptrDown = false;
  endAwait();
  flushSoon();
}
function onClickAfter() {
  if (!ptrAwaitClick) return;
  endAwait();
  flushSoon();
}
function onBlur(e: FocusEvent) {
  gate.blur();
  composing.value = false;
  const apply = () => {
    if (typeof document === "undefined" || document.hasFocus()) {
      focused.value = false;
      // 要素が外される時の blur は数えない（作り直しの後でフォーカスを戻す）
      const d = peekComposerDraft(props.session);
      if (d && !leaving && (e.target as HTMLElement).isConnected) d.focused = false;
    }
  };
  if ((ptrDown || ptrAwaitClick) && !leaving && text.value === "" && attachments.value.length === 0) {
    flushBlur();
    deferred = apply;
    deferTimer = setTimeout(flushBlur, 400);
    return;
  }
  apply();
}
onMounted(() => {
  document.addEventListener("pointerdown", onPtrDown, true);
  document.addEventListener("pointerup", onPtrUp, true);
  document.addEventListener("pointercancel", onPtrCancel, true);
  document.addEventListener("click", onClickAfter, true);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onPtrDown, true);
  document.removeEventListener("pointerup", onPtrUp, true);
  document.removeEventListener("pointercancel", onPtrCancel, true);
  document.removeEventListener("click", onClickAfter, true);
  endAwait();
  if (deferTimer) clearTimeout(deferTimer);
  deferred = null;
});
/** 「リセッション」の確かめ。rows = 押した時に 2 段だったか（確かめに focus が移っても、開いている間は段を変えない）。 */
const resessionOpen = ref(false);
const resessionRows = ref(false);
const expanded = computed(() => isWeb.value && (focused.value || text.value !== "" || attachments.value.length > 0 || composing.value || (resessionOpen.value && resessionRows.value)));
/** 会話の枠そのものがとても低い（横置きの phone + keyboard など）時は、2 段にせず 1 段の形で、外の余白も詰める（釦を見える範囲に残す）。 */
const tight = ref(false);
/** 幅 360px 未満（320px で 4 つ並ぶと入力が約 88px になる）: 1 段の間は「一時チャットを開く」を隠す（2 段 = focus した時は出す）。 */
const narrowQuery = typeof matchMedia === "function" ? matchMedia("(max-width: 359.98px)") : null;
const narrow = ref(!!narrowQuery?.matches);
const onNarrow = () => (narrow.value = !!narrowQuery?.matches);
narrowQuery?.addEventListener("change", onNarrow);
onBeforeUnmount(() => narrowQuery?.removeEventListener("change", onNarrow));
/** 「リセッション」釦: main の会話だけ。web の 1 段で入力が 120px を切る幅（410px 未満）では隠し、2 段（focus・文が在る時）で出す。 */
const resessionNarrowQuery = typeof matchMedia === "function" ? matchMedia("(max-width: 409.98px)") : null;
const resessionNarrow = ref(!!resessionNarrowQuery?.matches);
const onResessionNarrow = () => (resessionNarrow.value = !!resessionNarrowQuery?.matches);
resessionNarrowQuery?.addEventListener("change", onResessionNarrow);
onBeforeUnmount(() => resessionNarrowQuery?.removeEventListener("change", onResessionNarrow));
/** 確かめが開いている間は、幅による隠れを効かせない（隠すと、下の watch が確かめを閉じる）。 */
const showResession = computed(() => !isTempKey(props.session) && !props.tempState && (resessionOpen.value || !(resessionNarrow.value && isWeb.value && (!expanded.value || tight.value))));
const resessionBusy = ref(false);
/** 確かめは、画面の keyboard で縮んだ「見える範囲」の中央に置く（出ている間だけ visualViewport を追う）。 */
function followVisual() {
  const vv = typeof window !== "undefined" ? window.visualViewport : null;
  const st = document.documentElement.style;
  if (!vv) return;
  st.setProperty("--rs-vv-h", `${vv.height}px`);
  st.setProperty("--rs-vv-top", `${vv.offsetTop}px`);
}
watch(resessionOpen, (open) => {
  const vv = typeof window !== "undefined" ? window.visualViewport : null;
  if (open) {
    followVisual();
    vv?.addEventListener("resize", followVisual);
    vv?.addEventListener("scroll", followVisual);
  } else {
    vv?.removeEventListener("resize", followVisual);
    vv?.removeEventListener("scroll", followVisual);
    document.documentElement.style.removeProperty("--rs-vv-h");
    document.documentElement.style.removeProperty("--rs-vv-top");
  }
});
/** 押せない理由（null: 押せる）。眠っている・止まっている・起動中・center とつながらない session では押せない。 */
const resessionReason = computed<string | null>(() => resessionBlockOf(props.info, !!props.unreachable) ?? (sendBlockOf({ text: "x", locked: !!props.locked, sending: sending.value || resessionBusy.value }) ? (props.locked ? LOCKED_TEXT : "送信中") : null));
const resessionBlocked = computed(() => resessionReason.value !== null);
/** 釦を押した時の session。確かめを開いている間に session が替わっても、送り先は変えない（替わったら閉じて送らない）。 */
const resessionTarget = ref<string | null>(null);
function askResession() {
  if (resessionBlocked.value) return;
  resessionTarget.value = props.session;
  resessionRows.value = expanded.value;
  resessionOpen.value = true;
}
/** 確かめを閉じた後: touch の形で入力欄が空なら、focus を入力欄へ戻さない（keyboard を出し直さず、1 段に戻る）。 */
function onResessionCloseFocus(e: Event) {
  if (isWeb.value && text.value === "" && attachments.value.length === 0) e.preventDefault();
}
watch([() => props.session, resessionReason, showResession], () => {
  if (resessionOpen.value && (props.session !== resessionTarget.value || resessionBlocked.value || !showResession.value)) resessionOpen.value = false;
});
async function doResession() {
  const s = resessionTarget.value;
  const valid = resessionOpen.value && s !== null && s === props.session && !resessionBlocked.value && showResession.value;
  resessionOpen.value = false;
  resessionTarget.value = null;
  if (!valid || s === null) return;
  const d = composerDraftOf(s);
  resessionBusy.value = true;
  try {
    const result = await store.sendMessage(s, RESESSION_TEXT);
    d.notice = sendNoticeOf(result);
  } catch (e) {
    d.notice = e instanceof Error ? e.message : String(e);
  } finally {
    resessionBusy.value = false;
  }
}
const showTemp = computed(() => !!props.canTemp && !(narrow.value && (!isWeb.value || !(expanded.value && !tight.value))));
/** 左の釦の列（clip・temp・mode）と右の送信を、在るものだけ並べる。 */
const fieldStyle = computed(() => {
  const left = ["clip", ...(showTemp.value ? ["temp"] : []), ...(showResession.value ? ["resession"] : []), ...(showMode.value ? ["mode"] : [])];
  const cols: string[] = left.map((n) => (n === "mode" ? "auto" : "2.75rem"));
  const sendInRow = isWeb.value || showSend.value;
  const oneRow = !isWeb.value || !(expanded.value && !tight.value);
  // 割り込みと送信の間は 12px（列の間 4px + 間の列 4px + 列の間 4px）。押し間違えない為の、何も起きない場所（下の gap の要素）。
  const intr = isWeb.value ? ["intr", "gap"] : [];
  const intrCols = isWeb.value ? ["2.75rem", "0.25rem"] : [];
  const n = left.length + 1 + intr.length + (sendInRow ? 1 : 0);
  const top = Array(n).fill("top").join(" ");
  let rows: string[];
  if (oneRow) {
    rows = [top, [...left, "input", ...intr, ...(sendInRow ? ["send"] : [])].join(" ")];
    cols.push("minmax(0,1fr)");
    cols.push(...intrCols);
    if (sendInRow) cols.push("2.75rem");
  } else {
    rows = [top, Array(n).fill("input").join(" "), [...left, ".", ...intr, "send"].join(" ")];
    cols.push("minmax(0,1fr)");
    cols.push(...intrCols, "2.75rem");
  }
  return { gridTemplateColumns: cols.join(" "), gridTemplateAreas: rows.map((r) => `"${r}"`).join(" ") };
});
/** 1 段の web 版は釦を上下の中央に置く（枠の中の上下が同じ）。それ以外は下に寄せる。 */
const btnSelf = computed(() => (isWeb.value && (!expanded.value || tight.value) ? "self-center" : isWeb.value ? "self-end" : "mb-0.5 self-end"));

/** 文字の範囲の高さ（autoResize は使わない）。上限 = 「10 行」と「残りの高さ（会話の窓に最低 1 行を残す）」の小さい方。越えた文は中で scroll する。 */
const MIN_VIEW = 48;
/** 1 段に詰めた時（高さが足りない）は、釦を見える範囲に残すのを優先し、会話の窓の最低は 16px まで譲る。 */
const viewMin = () => (ladder() ? 0 : tight.value && wide() ? 16 : MIN_VIEW);
/** 横置きの低い画面（幅 600px 以上で、幅 >= 高さ）だけ、1 段に詰める新しい条件と窓の譲りを効かせる。縦置きは従来のまま。 */
const wide = () => typeof window !== "undefined" && window.innerWidth >= 600 && window.innerWidth >= window.innerHeight;
/** 1 段で写真がある時（と、さらに詰めた時）は、会話の窓 0px・写真の列 24px・0px まで譲る。 */
const ladder = () => wide() && (squeeze.value || (tight.value && attachments.value.length > 0));
/** 1 段に詰めても入らない時は、写真の列（top）を 0px にして、クリップの上に枚数の印を出す。 */
const topHidden = ref(false);
/** 1 段の形で、写真の列を譲れる下限（scroll の範囲）。 */
const TIGHT_TOP_MIN = 24;
/** 外の物を引いた残りの高さが SQUEEZE_BELOW 未満の 1 段（釦 44px だけで残りの余白が入らない）は、外の余白・枠の線・文字の上下の余白を 0 にして釦の段を 44px にする。 */
const squeeze = ref(false);
const SQUEEZE_BELOW = 67 + 8;
/** WebKit の行の高さの違いへの余裕。 */
const SLACK = 8;
/**
 * 2 段の形（文字の段 + 釦・クリップの段）に、釦の段 44px・文字 1 行（最低 72px の枠）・写真の列の最低 48px（+ 上の余白）が、
 * 会話の窓に最低 MIN_VIEW を残した残りの高さへ入るか。入らなければ 1 段に詰める。WebKit の行の高さの違いに 8px の余裕を持つ。
 * 枠の外の物（siblings）の高さだけで決め、形（tight）には依らない。
 */
function twoRowFits(r: HTMLElement): boolean {
  const frame = r.parentElement;
  if (!frame || frame.clientHeight <= 0) return true;
  const view = frame.querySelector<HTMLElement>('[data-testid="conversation-view"]');
  const others = Array.from(frame.children).filter((c) => c !== r && c !== view && !(view && c.contains(view)));
  const used = others.reduce((n, c) => n + (c as HTMLElement).offsetHeight, 0) + (view ? Number.parseFloat(getComputedStyle(view).marginBottom) || 0 : 0);
  const room = frame.clientHeight - used - MIN_VIEW;
  const hasTop = attachments.value.length > 0 || failedReasons.value.length > 0;
  const need = 32 + 10 + 44 + 48 + (hasTop ? 48 + 24 : 0) + (notice.value ? 20 : 0) + 8;
  return room >= need;
}
function fit() {
  const ta = textareaEl();
  const r = root.value;
  if (!ta || !r) return;
  const cs = getComputedStyle(ta);
  const lh = Number.parseFloat(cs.lineHeight) || 24;
  const pad = (Number.parseFloat(cs.paddingTop) || 0) + (Number.parseFloat(cs.paddingBottom) || 0);
  const fh = r.parentElement?.clientHeight ?? 0;
  const nowTight = fh > 0 && (fh < 120 || (wide() && expanded.value && !twoRowFits(r)));
  r.style.marginTop = "";
  let nowSqueeze = false;
  if (nowTight && wide()) {
    const fr = r.parentElement!;
    const vw = fr.querySelector<HTMLElement>('[data-testid="conversation-view"]');
    const outs = Array.from(fr.children).filter((c) => c !== r && c !== vw && !(vw && c.contains(vw)));
    const avail = fh - outs.reduce((n, c) => n + (c as HTMLElement).offsetHeight, 0) - (vw ? Number.parseFloat(getComputedStyle(vw).marginBottom) || 0 : 0);
    nowSqueeze = avail < SQUEEZE_BELOW;
  }
  if (nowSqueeze !== squeeze.value) {
    squeeze.value = nowSqueeze;
    tight.value = nowTight;
    return;
  }
  if (nowTight !== tight.value) {
    tight.value = nowTight;
    return; // 形が変わるので、描き直してからもう一度測る（watch で fit が呼ばれる）
  }
  if (top.value) {
    top.value.style.maxHeight = "";
    top.value.style.overflowY = "";
  }
  ta.style.height = "auto";
  ta.style.overflowY = "hidden";
  const want = ta.scrollHeight;
  const one = lh + pad;
  const min = expanded.value ? Math.max(one, 48) : one;
  let cap = 10 * lh + pad;
  const frame = r.parentElement;
  if (frame && frame.clientHeight > 0) {
    const view = frame.querySelector<HTMLElement>('[data-testid="conversation-view"]');
    const others = Array.from(frame.children).filter((c) => c !== r && c !== view && !(view && c.contains(view)));
    const used = others.reduce((n, c) => n + (c as HTMLElement).offsetHeight, 0) + (view ? Number.parseFloat(getComputedStyle(view).marginBottom) || 0 : 0);
    const chrome = r.offsetHeight - ta.offsetHeight;
    cap = Math.min(cap, frame.clientHeight - used - viewMin() - chrome - (ladder() ? SLACK : 0));
  }
  cap = Math.max(cap, one);
  if (frame && frame.clientHeight > 0 && attachments.value.length > 0) {
    // 詰める順: 失敗の理由は 2 行（残りは中で scroll）→ 文字の範囲は 1 行 → 写真 56px を 48px へ。会話の窓は最低 viewMin()。
    const base = Math.max(56, thumb.value);
    const withBase = (t: number) => r.offsetHeight - ta.offsetHeight + one - (thumb.value - t);
    const view = frame.querySelector<HTMLElement>('[data-testid="conversation-view"]');
    const others = Array.from(frame.children).filter((c) => c !== r && c !== view && !(view && c.contains(view)));
    const used2 = others.reduce((n, c) => n + (c as HTMLElement).offsetHeight, 0) + (view ? Number.parseFloat(getComputedStyle(view).marginBottom) || 0 : 0);
    const room = frame.clientHeight - used2 - viewMin();
    const next = fh < 460 ? (withBase(base) > room ? (ladder() ? 24 : 48) : 56) : 64;
    if (next !== thumb.value) thumb.value = next;
  } else {
    thumb.value = fh > 0 && fh < 460 ? 56 : 64;
  }
  const h = Math.min(Math.max(want, min), cap);
  ta.style.height = `${h}px`;
  ta.style.overflowY = want > h + 1 ? "auto" : "hidden";
  fitTop(frame);
  if (squeeze.value && frame && frame.clientHeight > 0) {
    // 外の物（状態の行・窓の下の余白）が高さを食い、釦の段 44px が枠の下へはみ出す時は、空の物の上へ重ねて釦を見える範囲に引き上げる（会話の窓は 0px）。
    const view = frame.querySelector<HTMLElement>('[data-testid="conversation-view"]');
    const outs = Array.from(frame.children).filter((c) => c !== r && c !== view && !(view && c.contains(view)));
    const u = outs.reduce((n, c) => n + (c as HTMLElement).offsetHeight, 0) + (view ? Number.parseFloat(getComputedStyle(view).marginBottom) || 0 : 0);
    const spill = Math.ceil(r.offsetHeight - (frame.clientHeight - u));
    if (spill > 0 && (view?.offsetHeight ?? 0) < 1) r.style.marginTop = `${-Math.min(spill, u)}px`;
  }
}
/** 写真の列と失敗の行（top）は 1 つの縦 scroll の範囲。高さが足りない時だけ、残りの高さ（会話の窓 viewMin() を残す）に詰める。最低 48px。 */
function fitTop(frame: HTMLElement | null | undefined) {
  const t = top.value;
  const r = root.value;
  if (!t || !r || !frame || frame.clientHeight <= 0) return;
  t.style.maxHeight = "";
  t.style.overflowY = "";
  t.style.visibility = "";
  if (topHidden.value) topHidden.value = false;
  const view = frame.querySelector<HTMLElement>('[data-testid="conversation-view"]');
  const others = Array.from(frame.children).filter((c) => c !== r && c !== view && !(view && c.contains(view)));
  const used = others.reduce((n, c) => n + (c as HTMLElement).offsetHeight, 0) + (view ? Number.parseFloat(getComputedStyle(view).marginBottom) || 0 : 0);
  const over = r.offsetHeight + (ladder() ? SLACK : 0) - (frame.clientHeight - used - viewMin());
  if (over <= 0) return;
  if (ladder()) {
    const h = t.offsetHeight - over;
    if (h < TIGHT_TOP_MIN) {
      // それでも入らない: 写真の列を 0px にし、クリップの上の印で付いている事を示す。
      t.style.maxHeight = "0px";
      t.style.overflowY = "hidden";
      t.style.visibility = "hidden";
      if (attachments.value.length > 0) topHidden.value = true;
      return;
    }
    t.style.maxHeight = `${h}px`;
    t.style.overflowY = "auto";
    return;
  }
  t.style.maxHeight = `${Math.max(48, t.offsetHeight - over)}px`;
  t.style.overflowY = "auto";
}
let ro: ResizeObserver | null = null;
onMounted(() => {
  if (peekComposerDraft(props.session)?.focused) {
    focused.value = true;
    textareaEl()?.focus({ preventScroll: true });
  }
  void nextTick(fit);
  const frame = root.value?.parentElement;
  if (frame && typeof ResizeObserver === "function") {
    ro = new ResizeObserver(() => {
      fit();
      measurePlaceholder();
    });
    ro.observe(frame);
  }
});
onBeforeUnmount(() => ro?.disconnect());
watch([placeholderLong, showMode, variant], () => void nextTick(measurePlaceholder), { flush: "post" });
onMounted(() => void nextTick(measurePlaceholder));
watch([text, expanded, tight, squeeze, variant, showMode, () => attachments.value.length, thumb, notice, () => props.session], () => void nextTick(fit), { flush: "post" });

function pick(c: SlashCommand) {
  text.value = applyCommand(c);
  picked.value = 0;
}

function onKeydown(e: KeyboardEvent) {
  const list = candidates.value;
  if (escInterrupts(e, work.value, list.length > 0, props.info?.background?.subagents ?? 0)) {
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
  if (showMode.value) {
    if (enterActionOf(e, enterMode.value, composing.value || performance.now() - composeEndAt < COMPOSE_END_GUARD_MS) === "send") {
      e.preventDefault();
      void send();
    }
    return;
  }
  const action = keyActionOf(e, variant.value);
  if (action === "send") {
    e.preventDefault();
    void send();
  }
}
</script>

<template>
  <div ref="root" class="relative border-t border-(--color-cork-border) px-4 pb-3 pt-3 lg:pb-4 lg:pt-4"
    :class="squeeze ? '!border-t-0 !p-0' : tight ? '!pb-1 !pt-1' : ''" data-testid="composer">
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
    <p v-if="tempState === 'failed'" class="mb-1 text-xs text-(--color-cork-muted)" data-testid="composer-temp-failed">一時チャットが開いていないので送れません</p>
    <p v-if="tempState === 'closed'" class="mb-1 text-xs text-(--color-cork-muted)" data-testid="composer-temp-closed">一時チャットが閉じられているので送れません。「開き直す」で開けます（書いた文は残ります）</p>
    <p v-else-if="locked" class="mb-1 text-xs text-(--color-cork-muted)" data-testid="composer-locked">{{ LOCKED_TEXT }}</p>
    <p v-else-if="notice" role="status" class="mb-1 max-h-8 overflow-y-auto text-xs text-(--ui-error)" data-testid="composer-notice">{{ notice }}</p>
    <div
      class="grid items-end gap-x-1 rounded-2xl border border-slate-700 bg-slate-900 p-1 focus-within:border-slate-500"
      :class="[isWeb && expanded ? 'gap-y-0' : '', squeeze ? '!border-0 !p-0' : '']"
      :style="fieldStyle"
      :data-variant="variant"
      :data-expanded="expanded ? '' : undefined"
      data-testid="composer-field"
    >
      <div v-if="attachments.length > 0 || failedReasons.length > 0" ref="top" class="min-w-0 overflow-x-hidden [grid-area:top]" data-testid="composer-top">
        <ul v-if="attachments.length > 0" class="flex min-w-0 items-start gap-9 overflow-x-auto overflow-y-hidden pb-1 pl-2 pr-10 pt-5 " data-testid="composer-attachments">
          <li
            v-for="a in attachments"
            :key="a.id"
            :class="a.url ? 'relative shrink-0' : 'flex max-w-full shrink-0 items-center gap-1 rounded bg-(--color-cork-elevated) py-0.5 pl-2 text-xs'"
            :data-status="a.status ?? 'ready'"
            data-testid="composer-attachment"
          >
            <template v-if="a.url">
              <button
                type="button"
                class="relative block overflow-hidden rounded-xl"
                :class="a.status === 'failed' ? 'ring-2 ring-(--ui-error)' : ''"
                :style="{ width: `${thumb}px`, height: `${thumb}px` }"
                :aria-label="`${a.name} を大きく見る`"
                data-testid="composer-attachment-image"
                @mousedown.prevent
                @click="big = a.url!"
              >
                <img :src="a.url" :alt="a.name" class="size-full object-cover" :class="a.status ? 'opacity-60' : ''" />
                <span v-if="a.status === 'uploading'" class="absolute inset-0 grid place-items-center" data-testid="composer-attachment-progress" role="status" aria-label="画像を送っています">
                  <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-white" />
                </span>
                <span v-else-if="a.status === 'failed'" class="absolute inset-0 grid place-items-center" data-testid="composer-attachment-failed" aria-hidden="true">
                  <UIcon name="i-lucide-circle-alert" class="size-6 text-(--ui-error)" />
                </span>
              </button>
              <button
                type="button"
                class="absolute -top-4 flex size-11 items-start justify-start"
                :style="{ right: thumb < 56 ? '-34px' : '-30px' }"
                aria-label="画像を外す"
                data-testid="composer-attachment-remove"
                @mousedown.prevent
                @click="detach(a.id)"
              >
                <span class="grid size-6 place-items-center rounded-full bg-slate-950/90 text-white ring-1 ring-white/40"><UIcon name="i-lucide-x" class="size-4" /></span>
              </button>
            </template>
            <template v-else>
              <span class="max-w-48 truncate" :title="a.name">{{ a.name }}</span>
              <UButton icon="i-lucide-x" size="xs" color="neutral" variant="link" :aria-label="`${a.name} を外す`" data-testid="composer-attachment-remove" @click="detach(a.id)" />
            </template>
          </li>
        </ul>
        <div v-if="failedReasons.length > 0" role="alert" class="flex min-w-0 items-center gap-2 px-2 pb-1 text-xs text-(--ui-error)" data-testid="composer-attachment-error">
          <span class="max-h-8 min-w-0 flex-1 overflow-y-auto [overflow-wrap:anywhere]">{{ failedReasons.join(" / ") }}</span>
          <button type="button" class="min-h-11 shrink-0 px-3 underline" data-testid="composer-attachment-retry" aria-label="失敗した画像をやり直す" @mousedown.prevent @click="retryAll">やり直す</button>
        </div>
      </div>
      <UTextarea
        v-model="text"
        class="min-w-0 [grid-area:input]"
        variant="none"
        :rows="1"
        :disabled="locked"
        :ui="{ base: (squeeze ? 'py-2.5 ' : 'py-3 ') + 'resize-none px-3 text-base pointer-coarse:text-base placeholder:text-(--color-cork-muted)' }"
        :placeholder="placeholder"
        :enterkeyhint="isWeb ? 'enter' : undefined"
        data-testid="composer-input"
        @keydown="onKeydown"
        @paste="onPaste"
        @focus="onFocus"
        @compositionstart="onCompStart"
        @compositionend="onCompEnd"
        @blur="onBlur"
      />
      <!-- fab。mousedown で focus を奪わない（keyboard を閉じない・押す前に形が変わらない） -->
      <button
        type="button"
        class="relative grid size-11 place-items-center rounded-full bg-slate-800 text-slate-100 shadow-md [grid-area:clip] hover:bg-slate-700 disabled:text-slate-600"
        :class="btnSelf"
        aria-label="画像を添付"
        data-testid="composer-attach"
        @mousedown.prevent
        @click="attach"
      >
        <UIcon name="i-lucide-paperclip" class="size-5" />
        <span v-if="topHidden && attachments.length > 0" class="absolute -right-0.5 -top-0.5 grid min-w-4 place-items-center rounded-full bg-sky-600 px-1 text-[10px] font-semibold leading-4 text-white" data-testid="composer-attach-count">{{ attachments.length }}</span>
      </button>
      <button
        v-if="showResession"
        type="button"
        class="relative grid size-11 place-items-center rounded-full bg-slate-800 text-slate-100 shadow-md [grid-area:resession] hover:bg-slate-700"
        :class="[btnSelf, resessionBlocked ? '!text-slate-600' : '']"
        :aria-disabled="resessionBlocked ? 'true' : undefined"
        aria-label="リセッション"
        :title="resessionReason ?? 'リセッション'"
        data-testid="composer-resession"
        @mousedown.prevent
        @click="askResession"
      >
        <UIcon name="i-lucide-refresh-cw" class="size-5" />
      </button>
      <ComposerEnterToggle v-if="showMode" :mode="enterMode" class="[grid-area:mode]" :class="btnSelf" @toggle="toggleEnter" />
      <button
        v-if="showTemp"
        type="button"
        class="relative grid size-11 place-items-center rounded-full bg-slate-800 text-amber-300 shadow-md [grid-area:temp] hover:bg-slate-700"
        :class="btnSelf"
        aria-label="一時チャットを開く"
        data-testid="composer-temp"
        @mousedown.prevent
        @click="emit('openTemp')"
      >
        <UIcon name="i-lucide-message-circle" class="size-5" />
      </button>
      <!-- 割り込み。押せない時も disabled は付けない（押すと入力欄の focus が外れて keyboard が閉じる）。aria-disabled と click の中の判定で止める -->
      <button
        v-if="isWeb"
        type="button"
        class="grid size-11 place-items-center rounded-full shadow-md [grid-area:intr]"
        :class="[btnSelf, interruptible ? 'bg-rose-950 text-rose-300 hover:bg-rose-900' : 'bg-slate-800 text-slate-600']"
        :aria-disabled="interruptible ? undefined : 'true'"
        :aria-busy="interrupting ? 'true' : undefined"
        aria-label="割り込み"
        data-testid="composer-interrupt"
        @mousedown.prevent
        @click="interruptible && interruptNow()"
      >
        <UIcon :name="interrupting ? 'i-lucide-loader-circle' : 'i-lucide-square'" class="size-5" :class="interrupting ? 'animate-spin' : ''" />
      </button>
      <!-- 割り込みと送信の間: 自分で tap を受けて何もしない（指の近くの釦が代わりに押されない・focus も動かない） -->
      <span v-if="isWeb" aria-hidden="true" class="-mx-1 h-11 [grid-area:gap]" :class="btnSelf" data-testid="composer-interrupt-gap" @mousedown.prevent @click.stop />
      <button
        v-if="isWeb || showSend"
        type="button"
        class="grid size-11 place-items-center rounded-full shadow-md [grid-area:send]"
        :class="[btnSelf, block ? 'bg-slate-800 text-slate-600' : 'bg-sky-600 text-white hover:bg-sky-500']"
        :aria-disabled="block ? 'true' : undefined"
        aria-label="送信"
        :aria-busy="sending || waiting ? 'true' : undefined"
        data-testid="composer-send"
        @mousedown.prevent
        @click="!block && gate.press()"
      >
        <UIcon :name="sending || waiting ? 'i-lucide-loader-circle' : 'i-lucide-send'" class="size-5" :class="sending || waiting ? 'animate-spin' : ''" />
      </button>
    </div>
    <UModal v-model:open="resessionOpen" :content="{ onCloseAutoFocus: onResessionCloseFocus }" :ui="{ content: '!top-[calc(var(--rs-vv-top,0px)+var(--rs-vv-h,100dvh)/2)] !max-h-[calc(var(--rs-vv-h,100dvh)-2rem)]' }" title="リセッション" description="リセッションする。途中の作業は引き継ぎ、終わりしだい再起動する。">
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton variant="ghost" color="neutral" data-testid="resession-cancel" @click="resessionOpen = false">やめる</UButton>
          <UButton color="primary" data-testid="resession-confirm" @click="doResession">リセッション</UButton>
        </div>
      </template>
    </UModal>
    <ImageBig v-if="big" :url="big" testid="composer-image-big" @close="big = null" />
  </div>
</template>
