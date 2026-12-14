<script setup lang="ts">
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import {
  logWebview,
  onFilesDropped,
  sessionAttachBytes,
  sessionAttachPaths,
  sessionAttachPick,
  sessionAttachFiles,
  pickBrowserFiles,
  attachesFileObjects,
  sessionInput,
  sessionResize,
  type AttachOutcome,
} from "../api";
import { encodeBase64 } from "../composables/terminalBuffer";
import { createTerminalSendQueue } from "../composables/terminalSendQueue";
import { terminalKeyBytes } from "../composables/terminalKeys";
// The terminal's auto-replies are picked out with the protocol package's pure function (the same one the center lets through
// while input is held). Imported by path: it has no imports of its own, and the protocol package's `dist` is not built where the
// desktop / web build runs, nor is the package a dependency of this layer.
import { terminalAutoRepliesOf } from "../../protocol/src/terminal-auto-reply";
import type { CenterAuthState } from "../types";

const props = defineProps<{
  /** The name is already shown above (the web phone page's session bar): leave it out of this header. */
  hideName?: boolean;
  session: string;
  /** The claude's auth state as the center reports it (null / `ok`: nothing to show). */
  auth?: CenterAuthState | null;
  /** The center holds the user's input right after the session was woken (the center's `inputLocked`). Auto-replies still go; nothing else does. */
  inputLocked?: boolean;
  /** Stopped in the middle of starting at a screen that asks the person (state starting + needs-input). Input is not held: answering on this screen goes on. */
  startupWaiting?: boolean;
  /** The agent's name when it is not claude (shown next to the link state). */
  agentText?: string | null;
  agentTip?: string;
  /**
   * Keep the terminal's cols / rows as they are (the web phone page while the on-screen keyboard is in): no fit, no resize
   * to the pty. The pane may then be shorter than the terminal; it is scrolled so the cursor's line stays in sight.
   * Off (the default, the PC width and the desktop): the terminal fits its pane as before.
   */
  holdSize?: boolean;
}>();
const emit = defineEmits<{ relogin: [] }>();

const { attach, detach, status } = useTerminalStore();

const host = ref<HTMLElement | null>(null);
const error = ref<string | null>(null);
const pane = ref<HTMLElement | null>(null);
// Image attachments in flight, by the session they go to (shown as a small progress note).
const sendingBySession = ref<Record<string, number>>({});
const sending = computed(() => Object.values(sendingBySession.value).reduce((a, b) => a + b, 0));
// Sessions other than the one shown that images are still going to (a pick started before the session was switched).
const sendingElsewhere = computed(() => Object.keys(sendingBySession.value).filter((s) => s !== props.session && (sendingBySession.value[s] ?? 0) > 0));

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

let term: Terminal | null = null;
let fit: FitAddon | null = null;
let observer: ResizeObserver | null = null;
let current: string | null = null;
let composing = false; // IME composition in progress (compositionstart..end)

// The center refused an input because it holds it (the lock reached the center before it reached this screen): not an error of
// the terminal, the same meaning as the band. Shown until the lock is lifted or an input goes through.
const LOCK_REFUSAL = "center が指示を送っています";
const refused = ref(false);
const locked = () => props.inputLocked === true;
const loginNeeded = computed(() => props.auth === "login_required" || props.auth === "keychain_locked");
const lockShown = computed(() => (props.inputLocked === true || refused.value) && !loginNeeded.value);
watch(
  () => props.inputLocked,
  () => (refused.value = false),
);

function report(e: unknown) {
  if (String(e).includes(LOCK_REFUSAL)) {
    refused.value = true;
    return;
  }
  error.value = String(e);
}

// Inputs and resizes go to the center one request at a time, in order; inputs made close together go as one (`terminalSendQueue`).
const outbox = createTerminalSendQueue({
  send: (it) => (it.kind === "input" ? sessionInput(it.session, encodeBase64(it.bytes)) : sessionResize(it.session, it.cols, it.rows)),
  onSent: (it) => {
    if (it.kind === "input") {
      error.value = null;
      refused.value = false;
    }
  },
  onError: (it, e) => {
    if (it.kind === "input") logWebview("warn", `terminal input failed [${it.session}] (${it.bytes.length} bytes): ${String(e)}`);
    else logWebview("warn", `terminal resize failed [${it.session}] (${it.cols}x${it.rows}): ${String(e)}`);
    report(e);
  },
});

// While input is held only the terminal's own auto-replies go (xterm's `disableStdin` would stop those too); the rest is dropped, not kept for later.
function sendInput(session: string, bytes: Uint8Array) {
  if (locked()) {
    bytes = terminalAutoRepliesOf(bytes);
    if (bytes.length === 0) return;
  }
  outbox.push({ kind: "input", session, bytes });
}

// Runs one attachment request; the Rust side already typed the saved paths into the pty.
async function sendAttachment(session: string, n: number, job: () => Promise<AttachOutcome>) {
  sendingBySession.value = { ...sendingBySession.value, [session]: (sendingBySession.value[session] ?? 0) + n };
  try {
    const r = await job();
    if (r.errors.length > 0) {
      logWebview("warn", `attachment [${session}]: ${r.errors.join(" / ")}`);
      // Shown on another session's pane (switched while it was sent): say which session it was for.
      error.value = (session === current ? "" : `${session} への添付: `) + r.errors.join(" / ");
    } else if (r.saved.length > 0) {
      error.value = null;
    }
  } catch (e) {
    logWebview("warn", `attachment failed [${session}]: ${String(e)}`);
    if (session === current) report(e);
    else error.value = `${session} への添付: ${String(e)}`;
  } finally {
    const left = (sendingBySession.value[session] ?? 0) - n;
    const next = { ...sendingBySession.value };
    if (left > 0) next[session] = left;
    else delete next[session];
    sendingBySession.value = next;
  }
}

// Cmd/Ctrl+V with an image on the clipboard (and no text): send the image. Text keeps going to xterm.
function onPaste(ev: ClipboardEvent) {
  const session = current;
  const dt = ev.clipboardData;
  if (!session || !dt || dt.getData("text/plain") !== "") return;
  const files = Array.from(dt.files).filter((f) => f.type.startsWith("image/"));
  if (files.length === 0) return;
  ev.preventDefault();
  ev.stopPropagation();
  if (locked()) return;
  for (const f of files) {
    if (!IMAGE_TYPES.includes(f.type)) {
      error.value = `画像の型が違う（${f.type}。png / jpeg / gif / webp のみ）`;
      continue;
    }
    if (f.size > MAX_IMAGE_BYTES) {
      error.value = "20MB を超えている（1 枚 20MB まで）";
      continue;
    }
    void sendAttachment(session, 1, async () => sessionAttachBytes(session, new Uint8Array(await f.arrayBuffer())));
  }
}

// Files dropped on the window count only when released over this pane (position is in physical pixels).
function onDrop(paths: string[], pos: { x: number; y: number }) {
  const session = current;
  const r = pane.value?.getBoundingClientRect();
  if (!session || !r || paths.length === 0 || locked()) return;
  const x = pos.x / window.devicePixelRatio;
  const y = pos.y / window.devicePixelRatio;
  if (x < r.left || x > r.right || y < r.top || y > r.bottom) return;
  void sendAttachment(session, paths.length, () => sessionAttachPaths(session, paths));
}

function pick() {
  const session = current;
  if (!session || locked()) return;
  // Web: the picker being open is not "sending"; the count starts when the files arrive (a late "change" included).
  const browserFiles = pickBrowserFiles();
  if (browserFiles) {
    void browserFiles.then((files) => {
      if (files.length > 0) void sendAttachment(session, files.length, () => sessionAttachFiles(session, files));
    });
    return;
  }
  void sendAttachment(session, 1, () => sessionAttachPick(session));
}

// A browser (web) gets dropped files as File objects on the pane, not as paths from the window.
function onDomDragOver(ev: DragEvent) {
  if (attachesFileObjects() && ev.dataTransfer?.types.includes("Files")) ev.preventDefault();
}
function onDomDrop(ev: DragEvent) {
  if (!attachesFileObjects()) return;
  const files = Array.from(ev.dataTransfer?.files ?? []);
  const session = current;
  if (files.length === 0) return;
  ev.preventDefault();
  if (!session || locked()) return;
  void sendAttachment(session, files.length, () => sessionAttachFiles(session, files));
}

let unlistenDrop: (() => void) | null = null;

// Touch (phones): xterm 6 scrolls its own virtual viewport and does not move it for a finger, and the touch lands on
// `.xterm-screen`, which the page cannot scroll natively. A vertical finger drag scrolls the scrollback here (the content
// follows the finger); it never becomes mouse reports to the TUI. A tap (no move) is left to xterm as before.
// Only touch events: a mouse / wheel on the PC width or the desktop never gets here.
const TOUCH_SLOP_PX = 8;
let touchY: number | null = null;
let touchStartX = 0;
let touchStartY = 0;
let touchCarry = 0;
let touchScrolling = false;
function rowHeight(): number {
  const h = host.value?.querySelector(".xterm-rows > div") as HTMLElement | null;
  return h?.getBoundingClientRect().height || (term ? term.options.fontSize! * 1.2 : 16);
}
function onTouchStart(ev: TouchEvent) {
  if (ev.touches.length !== 1) {
    touchY = null;
    return;
  }
  const t = ev.touches[0]!;
  touchY = touchStartY = t.clientY;
  touchStartX = t.clientX;
  touchCarry = 0;
  touchScrolling = false;
}
function onTouchMove(ev: TouchEvent) {
  if (touchY === null || !term || ev.touches.length !== 1) return;
  const t = ev.touches[0]!;
  if (!touchScrolling) {
    const dy = Math.abs(t.clientY - touchStartY);
    const dx = Math.abs(t.clientX - touchStartX);
    // Once a touch is taken as sideways, it stays sideways (a diagonal drag does not turn into a scroll halfway).
    if (dx >= TOUCH_SLOP_PX && dx > dy) {
      touchY = null;
      return;
    }
    if (dy < TOUCH_SLOP_PX || dy < dx) return;
    touchScrolling = true;
  }
  // the page (pull-to-refresh, the page's own scroll) does not take this drag
  if (ev.cancelable) ev.preventDefault();
  ev.stopPropagation();
  touchCarry += t.clientY - touchY;
  touchY = t.clientY;
  const h = rowHeight();
  const lines = Math.trunc(touchCarry / h);
  if (lines !== 0) {
    touchCarry -= lines * h;
    term.scrollLines(-lines);
  }
}
function onTouchEnd() {
  touchY = null;
  touchScrolling = false;
}

// center accepts cols / rows as integers in 1..1000.
const clampSize = (n: number) => Math.min(1000, Math.max(1, Math.floor(n)));
const RESIZE_DEBOUNCE_MS = 100;
let lastSent: { session: string; cols: number; rows: number } | null = null;
let sizeTimer: ReturnType<typeof setTimeout> | null = null;
let fitFrame = 0;
// Hold released (keyboard out): the pane may still have the short height for a frame or more (the page box and the hold
// are not always applied in the same frame). Until its height reads the same on 2 frames in a row nothing is fitted or sent.
let settleFrame = 0;
const sizeHeld = () => props.holdSize === true || settleFrame !== 0;

// Sends the size only when it differs from the last one sent for this session.
function sendSize(session: string) {
  // Size held (keyboard in): nothing is sent, not even the size of a terminal mounted meanwhile (xterm's unfitted 80x24);
  // the size is sent after the fit that follows the release.
  if (!term || sizeHeld()) return;
  const cols = clampSize(term.cols);
  const rows = clampSize(term.rows);
  if (lastSent && lastSent.session === session && lastSent.cols === cols && lastSent.rows === rows) return;
  lastSent = { session, cols, rows };
  outbox.push({ kind: "resize", session, cols, rows });
}

// Fit bursts (layout, window drag) are collapsed into one send.
function scheduleSize() {
  if (sizeTimer) clearTimeout(sizeTimer);
  sizeTimer = setTimeout(() => {
    sizeTimer = null;
    if (current) sendSize(current);
  }, RESIZE_DEBOUNCE_MS);
}

// Size held (keyboard in): the pane shows the bottom of the terminal's content — the last row with text on it (a TUI draws
// rows below its input line: the box's bottom edge, hints, a status line), at least the cursor's row — whole, with a small
// gap (8px + the safe area) above the keyboard. Empty rows below the content are not scrolled to.
const HOLD_GAP = "calc(8px + env(safe-area-inset-bottom, 0px))";
function lastContentRow(): number {
  if (!term) return 0;
  const buf = term.buffer.active;
  let last = buf.cursorY;
  for (let y = term.rows - 1; y > last; y--) {
    const line = buf.getLine(buf.viewportY + y);
    if (line && line.translateToString(true).trim() !== "") {
      last = y;
      break;
    }
  }
  return last;
}
function revealCursor() {
  const el = host.value;
  if (!el) return;
  if (!props.holdSize || !term) {
    el.style.paddingBottom = "";
    el.scrollTop = 0;
    return;
  }
  el.style.paddingBottom = HOLD_GAP;
  const h = rowHeight();
  const style = getComputedStyle(el);
  const pad = parseFloat(style.paddingTop) || 0;
  const gap = parseFloat(style.paddingBottom) || 0;
  const bottom = pad + (lastContentRow() + 1) * h;
  el.scrollTop = Math.max(0, Math.ceil(bottom + gap - el.clientHeight));
}

function fitOrHold() {
  // Release still settling: the fit after it is the one that counts (no fit to the short pane).
  if (settleFrame) return;
  if (props.holdSize) {
    // Columns follow the pane's width (no line cut off at the side); rows stay (the pane scrolls), and nothing is sent.
    const d = fit?.proposeDimensions();
    if (term && d && Number.isFinite(d.cols) && d.cols > 0 && d.cols !== term.cols) term.resize(d.cols, term.rows);
    revealCursor();
  } else fit?.fit();
}

const SETTLE_MAX_FRAMES = 30;
// Waits until the pane's height reads the same on 2 frames in a row (capped), then fits once and sends that size only.
function settleAfterRelease() {
  if (settleFrame) cancelAnimationFrame(settleFrame);
  if (sizeTimer) clearTimeout(sizeTimer);
  sizeTimer = null;
  let last = -1;
  let frames = 0;
  const step = () => {
    const h = host.value?.clientHeight ?? 0;
    frames += 1;
    if (h !== last && frames < SETTLE_MAX_FRAMES) {
      last = h;
      settleFrame = requestAnimationFrame(step);
      return;
    }
    settleFrame = 0;
    if (props.holdSize) return;
    fit?.fit();
    // The fit may change nothing (no onResize): the size held back meanwhile is sent here (nothing if it is the one sent before the hold).
    if (current) scheduleSize();
  };
  settleFrame = requestAnimationFrame(step);
}

// Held input shows in the cursor: no blink, a thin grey underline (a held terminal is not one to type in). Focus stays where it is.
function showLock(on: boolean) {
  if (!term) return;
  term.options.cursorBlink = !on;
  term.options.cursorStyle = on ? "underline" : "block";
  term.options.theme = { background: "#020617", ...(on ? { cursor: "#64748b" } : {}) };
  host.value?.classList.toggle("cursor-not-allowed", on);
}

async function open(session: string) {
  if (!term) return;
  current = session;
  error.value = null;
  term.reset();
  fitOrHold();
  await attach(session, (ev) => {
    if (!term || current !== session) return;
    if ("reset" in ev) term.reset();
    else term.write(ev.bytes);
  });
  // The last desktop to send a size wins (the pty follows it): announce ours when a session is shown.
  lastSent = null;
  sendSize(session);
}

async function close() {
  const s = current;
  current = null;
  if (s) await detach(s).catch(() => {});
}

onMounted(async () => {
  term = new Terminal({
    convertEol: false,
    cursorBlink: true,
    scrollback: 5000,
    fontSize: 13,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    theme: { background: "#020617" },
  });
  fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host.value!);
  host.value!.addEventListener("paste", onPaste, true);
  host.value!.addEventListener("dragover", onDomDragOver);
  host.value!.addEventListener("drop", onDomDrop);
  host.value!.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
  host.value!.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
  host.value!.addEventListener("touchend", onTouchEnd, { capture: true, passive: true });
  host.value!.addEventListener("touchcancel", onTouchEnd, { capture: true, passive: true });
  onFilesDropped(onDrop).then(
    (u) => (unlistenDrop = u),
    () => {}, // plain browser: no drag-drop events
  );
  term.onData((d) => current && sendInput(current, new TextEncoder().encode(d)));
  // Keys xterm would send differently from what the TUI wants (shift+enter): send our bytes on keydown and stop
  // xterm's own handling for the whole keydown / keypress / keyup sequence (else it also sends a plain "\r").
  host.value!.addEventListener("compositionstart", () => (composing = true), true);
  host.value!.addEventListener("compositionend", () => (composing = false), true);
  term.attachCustomKeyEventHandler((ev) => {
    const bytes = terminalKeyBytes(ev, composing);
    if (bytes === null) return true;
    if (ev.type === "keydown") {
      ev.preventDefault();
      if (current && !locked()) sendInput(current, new TextEncoder().encode(bytes));
    }
    return false;
  });
  // Mouse reports and similar arrive as a Latin-1 string, one byte per char.
  term.onBinary((d) => {
    if (!current) return;
    sendInput(current, Uint8Array.from(d, (c) => c.charCodeAt(0) & 0xff));
  });
  term.onResize(() => current && scheduleSize());
  watch(() => props.inputLocked === true, showLock, { immediate: true });
  // Fit on the next frame: fitting inside the observer callback re-triggers it ("ResizeObserver loop").
  observer = new ResizeObserver(() => {
    if (fitFrame) return;
    fitFrame = requestAnimationFrame(() => {
      fitFrame = 0;
      fitOrHold();
    });
  });
  observer.observe(host.value!);
  // Output moves the cursor: keep its line in sight while the size is held.
  term.onWriteParsed(() => props.holdSize && revealCursor());
  watch(
    () => props.holdSize === true,
    () => {
      revealCursor();
      if (props.holdSize) {
        // Back in hold while settling: the pending release is dropped (no fit, no send).
        if (settleFrame) cancelAnimationFrame(settleFrame);
        settleFrame = 0;
        if (sizeTimer) clearTimeout(sizeTimer);
        sizeTimer = null;
        return;
      }
      settleAfterRelease();
    },
    // After the render: the page box's new height is in the DOM when the pane is first measured.
    { flush: "post" },
  );
  await open(props.session);
});

watch(
  () => props.session,
  async (next) => {
    // From now on keystrokes belong to the session being shown, not to the one being left (detach is async).
    const prev = current;
    current = next;
    term?.reset();
    if (prev) await detach(prev).catch(() => {});
    if (current !== next) return; // switched again while detaching
    await open(next);
  },
);

onBeforeUnmount(async () => {
  observer?.disconnect();
  host.value?.removeEventListener("paste", onPaste, true);
  host.value?.removeEventListener("dragover", onDomDragOver);
  host.value?.removeEventListener("drop", onDomDrop);
  host.value?.removeEventListener("touchstart", onTouchStart, { capture: true });
  host.value?.removeEventListener("touchmove", onTouchMove, { capture: true });
  host.value?.removeEventListener("touchend", onTouchEnd, { capture: true });
  host.value?.removeEventListener("touchcancel", onTouchEnd, { capture: true });
  unlistenDrop?.();
  if (fitFrame) cancelAnimationFrame(fitFrame);
  if (settleFrame) cancelAnimationFrame(settleFrame);
  if (sizeTimer) clearTimeout(sizeTimer);
  await close();
  term?.dispose();
  term = null;
});

const link = computed(() => status[props.session]);
</script>

<template>
  <div ref="pane" class="flex h-full max-h-full min-h-0 flex-col overflow-hidden" role="region" :aria-label="`${session} のターミナル`" data-testid="terminal-pane">
    <div class="bg-cork-elevated border-cork-border flex items-center gap-2 border-b px-3 py-1.5 text-xs">
      <UIcon name="i-lucide-square-terminal" class="text-cork-accent size-4" />
      <span v-if="!hideName" class="font-display truncate font-semibold">{{ session }}</span>
      <UBadge
        v-if="link === 'retrying'"
        color="warning"
        variant="subtle"
        label="再接続中"
        data-testid="terminal-retrying"
      />
      <UBadge
        v-else-if="link === 'rejected'"
        color="error"
        variant="subtle"
        label="接続できない"
        data-testid="terminal-rejected"
      />
      <AgentMark v-if="agentText" :text="agentText" :tip="agentTip ?? agentText" />
      <!-- The center read `Please run /login` (or a failed save) from the pty: the user re-logs in from here. -->
      <UTooltip
        v-if="auth === 'login_required' || auth === 'keychain_locked'"
        :text="auth === 'keychain_locked' ? 'ログインを保存できなかった。ホストの keychain を解錠してから再ログイン' : 'claude の認証が切れた。再ログインが要る'"
      >
        <UButton
          size="xs"
          :color="auth === 'keychain_locked' ? 'error' : 'warning'"
          variant="subtle"
          icon="i-lucide-key-round"
          :label="auth === 'keychain_locked' ? 'keychain ロック中' : '要再ログイン'"
          data-testid="terminal-auth"
          :data-auth="auth"
          @click="emit('relogin')"
        />
      </UTooltip>
      <span v-if="sending > 0" class="text-cork-muted ml-auto truncate" data-testid="terminal-sending">{{ sendingElsewhere.length > 0 ? `${sendingElsewhere.join("・")} へ` : "" }}画像を送信中… {{ sending }} 枚</span>
      <span v-if="error" class="text-cork-danger-text truncate" :class="{ 'ml-auto': sending === 0 }" data-testid="terminal-error">{{ error }}</span>
      <UButton
        icon="i-lucide-paperclip"
        size="xs"
        color="neutral"
        variant="ghost"
        aria-label="画像を添付"
        title="画像を添付（png / jpeg / gif / webp、1 枚 20MB まで）"
        class="shrink-0"
        :class="{ 'ml-auto': sending === 0 && !error }"
        :disabled="inputLocked === true"
        data-testid="terminal-attach"
        @click="pick"
      />
    </div>
    <!-- The center is handing the session its instructions: input is held (auto-replies still go). Not shown while a login is needed (that comes first). -->
    <div
      v-if="lockShown"
      class="bg-cork-elevated border-cork-border text-cork-muted flex items-center gap-2 border-b px-3 py-1 text-xs"
      role="status"
      data-testid="terminal-lock"
    >
      <UIcon name="i-lucide-lock" class="size-4 shrink-0" />
      <span class="min-w-0 break-words">center が指示を送っています。エージェントが動き始めると入力できます</span>
    </div>
    <!-- Stopped at a confirmation screen while starting: the terminal is not covered; answering on it goes on. Not shown while input is held or a login is needed. -->
    <div
      v-if="startupWaiting === true && !lockShown && !loginNeeded"
      class="bg-cork-elevated border-cork-border text-warning flex items-center gap-2 border-b px-3 py-1 text-xs"
      role="status"
      data-testid="terminal-startup-waiting"
    >
      <UIcon name="i-lucide-message-circle-question" class="size-4 shrink-0" />
      <span class="min-w-0 break-words">起動の途中で止まっています。下の画面を確認</span>
    </div>
    <div ref="host" class="min-h-0 flex-1 overflow-hidden bg-[#020617] p-2" data-testid="terminal" />
  </div>
</template>
