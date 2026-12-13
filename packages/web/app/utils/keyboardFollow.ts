import { onBeforeUnmount, ref, type Ref } from "vue";

/** The box a phone page is pinned to: the visual viewport's top (in the layout viewport) and height, in CSS px. */
export interface ViewportBox {
  top: number;
  height: number;
}

/** PC width: the keyboard follow never runs there (nor in the desktop, which never mounts the phone pages). */
export const PC_WIDTH_QUERY = "(min-width: 1024px)";

/** The box for the visual viewport `vv`, or null when there is nothing to follow (no visualViewport, PC width). */
export function viewportBox(vv: Pick<VisualViewport, "offsetTop" | "height"> | null | undefined, wide: boolean): ViewportBox | null {
  if (!vv || wide) return null;
  return { top: Math.max(0, Math.round(vv.offsetTop)), height: Math.round(vv.height) };
}

/**
 * Follows the on-screen keyboard on the phone width: the returned box is the part of the screen the keyboard leaves
 * visible (window.visualViewport). iOS Safari keeps the layout viewport and only shrinks / scrolls the visual one, Android
 * Chrome may shrink both; pinning the page (position: fixed) to the visual viewport looks the same on both, so the
 * header stays on screen and the page's bottom sits right above the keyboard. Null at PC width (nothing is changed).
 */
export function useKeyboardFollow(): Readonly<Ref<ViewportBox | null>> {
  const box = ref<ViewportBox | null>(null);
  if (!import.meta.client) return box;
  const vv = window.visualViewport;
  const mq = window.matchMedia(PC_WIDTH_QUERY);
  let frame = 0;
  const update = () => {
    frame = 0;
    const next = viewportBox(vv, mq.matches);
    const cur = box.value;
    // Same box: no new object, so nothing re-renders (no flicker, no refit of the terminal).
    if (next && cur && next.top === cur.top && next.height === cur.height) return;
    box.value = next;
    // The page is pinned, so the document has nothing to scroll; a scroll iOS left behind is put back.
    if (next && window.scrollY !== 0 && next.top === 0) window.scrollTo(0, 0);
  };
  // One update per frame: resize and scroll come in bursts while the keyboard slides.
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };
  update();
  vv?.addEventListener("resize", schedule);
  vv?.addEventListener("scroll", schedule);
  window.addEventListener("orientationchange", schedule);
  mq.addEventListener("change", schedule);
  onBeforeUnmount(() => {
    if (frame) cancelAnimationFrame(frame);
    vv?.removeEventListener("resize", schedule);
    vv?.removeEventListener("scroll", schedule);
    window.removeEventListener("orientationchange", schedule);
    mq.removeEventListener("change", schedule);
  });
  return box;
}
