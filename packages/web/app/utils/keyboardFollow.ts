import { onBeforeUnmount, ref, type Ref } from "vue";

import { COARSE_QUERY, isZoomed, keyboardShown, PC_WIDTH_QUERY, viewportBox, type ViewportBase, type ViewportBox } from "./keyboardViewport";

export { COARSE_QUERY, isZoomed, KEYBOARD_MIN_DROP_PX, keyboardShown, PC_WIDTH_QUERY, viewportBox, type ViewportBase, type ViewportBox } from "./keyboardViewport";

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
    if (isZoomed(vv)) return;
    const next = viewportBox(vv, mq.matches, coarse.matches);
    if (next && vv) {
      next.keyboard = keyboardShown(vv, window.innerHeight, base);
      if (!next.keyboard) base = { width: Math.round(vv.width), height: Math.round(vv.height) };
    }
    const cur = box.value;
    // Same box: no new object, so nothing re-renders (no flicker, no refit of the terminal).
    if (next && cur && next.top === cur.top && next.height === cur.height && next.keyboard === cur.keyboard) return;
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
