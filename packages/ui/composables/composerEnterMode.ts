// web 版の入力欄: 横長の画面で、Enter の動きを切り替える（iPad で画面の keyboard と接続した keyboard の両方を使うため）。
// - "send": Enter で送信、Shift+Enter で改行。 - "newline": Enter で改行、Cmd/Ctrl+Enter で送信（と、送信の釦）。
// Vue を import しない部分（純関数）は test で単独に動かす。
import { computed, ref, type Ref } from "vue";

export type EnterMode = "send" | "newline";
export const ENTER_MODE_KEY = "bantou.composer.enterMode";

/** 始めの値: touch の端末 = 改行、PC = 送信（今の動きと同じ）。 */
export function defaultEnterMode(touch: boolean): EnterMode {
  return touch ? "newline" : "send";
}

export function parseEnterMode(v: unknown): EnterMode | null {
  return v === "send" || v === "newline" ? v : null;
}

/** 横長か。幅が変わった時（回転・窓の大きさ）だけ測り直す。高さだけの変化（画面の keyboard）では前の値を保つ。 */
export function nextLandscape(prev: { landscape: boolean; width: number } | null, w: number, h: number): { landscape: boolean; width: number } {
  if (prev && Math.abs(prev.width - w) < 1) return prev;
  return { landscape: w > h, width: w };
}

/** key の扱い（横長の時の mode）。変換中・変換の確定直後の Enter は null。 */
export function enterActionOf(
  e: { key: string; shiftKey: boolean; metaKey?: boolean; ctrlKey?: boolean; isComposing?: boolean; keyCode?: number },
  mode: EnterMode,
  justComposed = false,
): "send" | null {
  if (e.key !== "Enter") return null;
  if (e.isComposing || e.keyCode === 229 || justComposed) return null;
  if (e.metaKey || e.ctrlKey) return "send";
  if (mode === "send" && !e.shiftKey) return "send";
  return null;
}

function isTouch(): boolean {
  return typeof matchMedia === "function" && (matchMedia("(pointer: coarse)").matches || matchMedia("(hover: none)").matches);
}
function readStored(): EnterMode | null {
  try {
    return parseEnterMode(localStorage.getItem(ENTER_MODE_KEY));
  } catch {
    return null;
  }
}
function writeStored(m: EnterMode) {
  try {
    localStorage.setItem(ENTER_MODE_KEY, m);
  } catch {
    // 使えない時は、この画面の間だけ効く
  }
}

let storedRef: Ref<EnterMode | null> | null = null;
/** 端末ごとの値（全部の入力欄・session で共通）。選ぶまでは null（既定: desktop 版 = 送信、web 版 = touch なら改行）。 */
export function useEnterMode(webVariant: () => boolean) {
  if (!storedRef) storedRef = ref<EnterMode | null>(readStored());
  const stored = storedRef;
  const mode = computed<EnterMode>(() => stored.value ?? (webVariant() ? defaultEnterMode(isTouch()) : "send"));
  function toggle() {
    stored.value = mode.value === "send" ? "newline" : "send";
    writeStored(stored.value);
  }
  return { mode, toggle };
}

/** 横長かどうか（resize で追う。keyboard で高さだけ縮んでも変えない）。 */
export function useLandscape() {
  let st = typeof window === "undefined" ? { landscape: false, width: 0 } : nextLandscape(null, window.innerWidth, window.innerHeight);
  const landscape = ref(st.landscape);
  const onResize = () => {
    st = nextLandscape(st, window.innerWidth, window.innerHeight);
    landscape.value = st.landscape;
  };
  return { landscape, onResize };
}

/** 変換を確定した直後の Enter か（Safari は compositionend の後に Enter の keydown が来る）。 */
export const COMPOSE_END_GUARD_MS = 120;
