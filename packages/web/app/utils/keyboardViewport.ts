// Pure (no vue) parts of the keyboard follow, so the unit tests load them without vue.

/** The box a phone page is pinned to: the visual viewport's top (in the layout viewport) and height, in CSS px. */
export interface ViewportBox {
  top: number;
  height: number;
  /** The box is short because the on-screen keyboard is in (not a rotation / window resize): the terminal keeps its size. */
  keyboard?: boolean;
  /** How far the visual viewport is below the height the page has without the keyboard (layout viewport / last height with none), px. */
  drop?: number;
  /** A pinch zoom is on: nothing is hidden. */
  zoomed?: boolean;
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

/** A touch device (finger, no mouse as the main pointer): an iPad in landscape is PC width but still has the keyboard and Safari's bars. */
export const COARSE_QUERY = "(pointer: coarse)";

/**
 * The box for the visual viewport `vv`, or null when there is nothing to follow (no visualViewport, or PC width with a
 * mouse). PC width on a touch device is followed too (`coarse`); the phone width always is.
 */
export function viewportBox(vv: Pick<VisualViewport, "offsetTop" | "height"> | null | undefined, wide: boolean, coarse = false): ViewportBox | null {
  if (!vv || (wide && !coarse)) return null;
  return { top: Math.max(0, Math.round(vv.offsetTop)), height: Math.round(vv.height) };
}

/** The header and the band are hidden when the visible height dropped at least this much (a keyboard, not a URL bar's 50-100px)... */
export const KEYBOARD_HIDE_ENTER_PX = 120;
/** ...and shown again when it dropped less than this (a gap between the two so a candidate row's 40-60px never flips it). */
export const KEYBOARD_HIDE_KEEP_PX = 100;

/** The drop of the visual viewport below the page's height without the keyboard. */
export function keyboardDrop(vv: Pick<VisualViewport, "width" | "height">, layoutHeight: number, base: ViewportBase | null): number {
  const ref = base && Math.round(vv.width) === base.width ? Math.max(layoutHeight, base.height) : layoutHeight;
  return Math.max(0, Math.round(ref - vv.height));
}

/**
 * Whether what sits above the conversation is hidden: the on-screen keyboard is in (the visible height dropped a lot, not a bar's
 * few px), the composer's input has the focus (an external keyboard shows no on-screen one), and there is no pinch zoom.
 * `was` gives it a hysteresis.
 */
export function hideAboveConversation(box: ViewportBox | null, focused: boolean, was: boolean): boolean {
  if (!box || !box.keyboard || box.zoomed || !focused) return false;
  return (box.drop ?? 0) >= (was ? KEYBOARD_HIDE_KEEP_PX : KEYBOARD_HIDE_ENTER_PX);
}
