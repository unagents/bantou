import { onBeforeUnmount, ref, type Ref } from "vue";

/** The box a phone page is pinned to: the visual viewport's top (in the layout viewport) and height, in CSS px. */
export interface ViewportBox {
  top: number;
  height: number;
  /** The box is short because the on-screen keyboard is in (not a rotation / window resize): the terminal keeps its size. */
  keyboard?: boolean;
}

/** The size the page had without the keyboard: a shorter visual viewport at the same width is the keyboard. */
export interface ViewportBase {
  width: number;
  height: number;
}

/** A drop this much below the last height without the keyboard counts as the keyboard even when the layout viewport shrank too (Android). */
export const KEYBOARD_MIN_DROP_PX = 120;

/** A pinch zoom (scale not 1): the page is left as it is (no move, no new height, no refit). */
export function isZoomed(vv: Pick<VisualViewport, "scale"> | null | undefined): boolean {
  return !!vv && typeof vv.scale === "number" && Math.abs(vv.scale - 1) > 0.01;
}

/**
 * Whether the visual viewport `vv` is short because of the on-screen keyboard: the width is the one `base` was taken at
 * and the height is below the layout viewport's (iOS, Chrome's default) or well below `base` (Android shrinking both).
 * A width change (rotation, window resize) alone is not the keyboard.
 */
export function keyboardShown(vv: Pick<VisualViewport, "width" | "height">, layoutHeight: number, base: ViewportBase | null): boolean {
  // Below the layout viewport is the keyboard even with no base yet (opened with the keyboard in) or right after a width
  // change (rotated with the keyboard in): the shrunk height is neither remembered nor sent.
  if (vv.height < layoutHeight - 1) return true;
  if (!base || Math.round(vv.width) !== base.width) return false;
  return vv.height < base.height - KEYBOARD_MIN_DROP_PX;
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
  let base: ViewportBase | null = null;
  const update = () => {
    // Pinch zoom: the page keeps its place and height (no rows lost, no resize sent).
    if (isZoomed(vv)) return;
    const next = viewportBox(vv, mq.matches);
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
  onBeforeUnmount(() => {
    vv?.removeEventListener("resize", update);
    vv?.removeEventListener("scroll", update);
    window.removeEventListener("orientationchange", update);
    mq.removeEventListener("change", update);
  });
  return box;
}
