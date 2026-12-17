// 入力欄の版（composerVariantOf）を、Composer と StatusBar が同じ判定で使う。環境（窓の幅・pointer の種類）に追従する。
import { computed, onBeforeUnmount, ref } from "vue";
import { attachesFileObjects } from "../api/attachment";
import { composerOverrideOf, composerVariantOf, PC_BROWSER_QUERY, type ComposerVariant } from "./composerVariant";

export function useComposerVariant() {
  /** ?composer= の上書きは、開発と e2e 用の build（VITE_BANTOU_E2E=1）でだけ効く。 */
  const overrideAllowed = import.meta.env.DEV || import.meta.env.VITE_BANTOU_E2E === "1";
  const override = overrideAllowed && typeof location !== "undefined" ? composerOverrideOf(location.search) : null;
  const pcBrowser = ref(typeof matchMedia === "function" && matchMedia(PC_BROWSER_QUERY).matches);
  let mql: MediaQueryList | null = null;
  const onMedia = () => (pcBrowser.value = !!mql?.matches);
  if (typeof matchMedia === "function") {
    mql = matchMedia(PC_BROWSER_QUERY);
    mql.addEventListener("change", onMedia);
  }
  onBeforeUnmount(() => mql?.removeEventListener("change", onMedia));
  const variant = computed<ComposerVariant>(() => composerVariantOf({ desktopApp: !attachesFileObjects(), pcBrowser: pcBrowser.value, override }));
  return { variant, isWeb: computed(() => variant.value === "web") };
}
