import { computed, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from "vue";

import { COARSE_QUERY, hideAboveConversation, isZoomed, keyboardDrop, keyboardShown, PC_WIDTH_QUERY, viewportBox, type ViewportBase, type ViewportBox } from "./keyboardViewport";

export { COARSE_QUERY, hideAboveConversation, isZoomed, keyboardDrop, KEYBOARD_HIDE_ENTER_PX, KEYBOARD_HIDE_KEEP_PX, KEYBOARD_MIN_DROP_PX, keyboardShown, PC_WIDTH_QUERY, viewportBox, type ViewportBase, type ViewportBox } from "./keyboardViewport";

/**
 * Follows the on-screen keyboard on the phone width: the returned box is the part of the screen the keyboard leaves
 * visible (window.visualViewport). iOS Safari keeps the layout viewport and only shrinks / scrolls the visual one, Android
 * Chrome may shrink both; pinning the page (position: fixed) to the visual viewport looks the same on both, so the
 * header stays on screen and the page's bottom sits right above the keyboard. Null at PC width with a mouse (nothing is changed); a touch device (iPad landscape) is followed at any width.
 */
export function useKeyboardFollow(): Readonly<Ref<ViewportBox | null>> {
  const box = ref<ViewportBox | null>(null);
  if (!import.meta.client) return box;
  const vv = window.visualViewport;
  const mq = window.matchMedia(PC_WIDTH_QUERY);
  const coarse = window.matchMedia(COARSE_QUERY);
  let base: ViewportBase | null = null;
  const update = () => {
    // Pinch zoom: the page keeps its place and height (no rows lost, no resize sent).
    if (isZoomed(vv)) {
      if (box.value && !box.value.zoomed) box.value = { ...box.value, zoomed: true };
      return;
    }
    const next = viewportBox(vv, mq.matches, coarse.matches);
    if (next && vv) {
      next.keyboard = keyboardShown(vv, window.innerHeight, base);
      next.drop = next.keyboard ? keyboardDrop(vv, window.innerHeight, base) : 0;
      next.zoomed = false;
      if (!next.keyboard) base = { width: Math.round(vv.width), height: Math.round(vv.height) };
    }
    const cur = box.value;
    // Same box: no new object, so nothing re-renders (no flicker, no refit of the terminal).
    if (next && cur && next.top === cur.top && next.height === cur.height && next.keyboard === cur.keyboard && next.drop === cur.drop && !cur.zoomed) return;
    box.value = next;
    // The page is pinned, so the document has nothing to scroll; a scroll iOS left behind is put back.
    if (next && window.scrollY !== 0 && next.top === 0) window.scrollTo(0, 0);
  };
  // Applied in the event itself (not on the next animation frame): the browser sends resize / scroll at most once per
  // frame while the keyboard slides, and waiting a frame left the header a frame behind the visible part (it slid and
  // came back). The same box is not set again (above), so a burst re-renders nothing.
  update();
  vv?.addEventListener("resize", update);
  vv?.addEventListener("scroll", update);
  window.addEventListener("orientationchange", update);
  mq.addEventListener("change", update);
  coarse.addEventListener("change", update);
  onBeforeUnmount(() => {
    vv?.removeEventListener("resize", update);
    vv?.removeEventListener("scroll", update);
    window.removeEventListener("orientationchange", update);
    mq.removeEventListener("change", update);
    coarse.removeEventListener("change", update);
  });
  return box;
}

const COMPOSER_INPUT = '[data-testid="composer-input"]';
/** Leaving the input for another control of the composer (or a send's refocus) is not "the keyboard went away": a short grace. */
const BLUR_GRACE_MS = 150;

/**
 * Whether the header and the band above the conversation are hidden (on-screen keyboard in + the composer's input focused;
 * see hideAboveConversation). Built on the box the keyboard follow already makes, not a second reading of the viewport.
 */
export function useKeyboardHidden(box: Readonly<Ref<ViewportBox | null>>): ComputedRef<boolean> {
  const focused = ref(false);
  const hidden = ref(false);
  if (!import.meta.client) return computed(() => false);
  const isInput = (t: EventTarget | null) => t instanceof Element && t.matches(COMPOSER_INPUT);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onIn = (e: FocusEvent) => {
    if (!isInput(e.target)) return;
    if (timer) clearTimeout(timer);
    timer = null;
    focused.value = true;
  };
  const onOut = (e: FocusEvent) => {
    if (!isInput(e.target)) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      focused.value = false;
    }, BLUR_GRACE_MS);
  };
  focused.value = isInput(document.activeElement);
  document.addEventListener("focusin", onIn);
  document.addEventListener("focusout", onOut);
  // The recorded focus can be stale (the input left the DOM with the keyboard in: no focusout comes). So every decision
  // asks the document what is focused now, and a removed input triggers a new decision.
  const decide = () => {
    if (focused.value && !isInput(document.activeElement)) focused.value = false;
    const next = hideAboveConversation(box.value, focused.value && isInput(document.activeElement), hidden.value);
    if (next !== hidden.value) hidden.value = next;
  };
  watch([box, focused], decide, { immediate: true, deep: true });
  // The input leaving the DOM with the keyboard in sends no focusout, so something must notice it. Not a watch of the whole
  // document (a streaming conversation changes the DOM dozens of times a second; on a phone that is heavy): only while the
  // keyboard is in and the input has the focus, and only the childList (no subtree) of the input's ancestors, since any
  // ancestor (or the input) being removed is a child removal of the next one up. Otherwise (PC, no keyboard) none runs.
  const mo = new MutationObserver(() => {
    if (focused.value && !isInput(document.activeElement)) decide();
  });
  const syncWatch = () => {
    mo.disconnect();
    const el = document.activeElement;
    if (!(focused.value && box.value?.keyboard && isInput(el))) return;
    for (let n: Element | null = el as Element; n?.parentElement; n = n.parentElement) mo.observe(n.parentElement, { childList: true });
  };
  watch([focused, () => box.value?.keyboard], syncWatch, { immediate: true });
  onBeforeUnmount(() => {
    document.removeEventListener("focusin", onIn);
    document.removeEventListener("focusout", onOut);
    mo.disconnect();
    if (timer) clearTimeout(timer);
  });
  return computed(() => hidden.value);
}
