<script setup lang="ts">
import { useMediaQuery } from "@vueuse/core";

// The shared right-edge drawer of the sessions' last messages; it lives here so the messages survive page changes.
const { messages } = useMessageDrawer();
// PC width (1024px and up): one board for every URL (`/`, `/s/<name>`), so a row picked there only moves the URL
// (replace) and the board (filter, open dialogs, subscriptions) is not mounted again. Below it, the phone's pages.
const wide = useMediaQuery("(min-width: 1024px)");
// The router's own current route (a ref), not useRoute(): at PC width no <NuxtPage> is mounted, and then useRoute() is never updated after the first load
// (a row click moved the URL but `select` stayed the old session, and the next list refresh put the selection back).
const route = useRouter().currentRoute;
const select = computed(() => (route.value.name === "s-name" ? String(route.value.params.name ?? "") : null));
// Only the board (PC width) replaces the URL; on the phone a session page is a step of its own, so the browser's back
// returns to the list (as from a list row).
const goSession = (name: string) => void navigateTo(`/s/${encodeURIComponent(name)}`, { replace: wide.value });
// The board stands for `/` and `/s/<name>` only; any other URL is left to Nuxt's pages (a 404 when none matches).
// A touch device at PC width (iPad landscape) is pinned to the visual viewport like the phone page: its keyboard and
// Safari's bars make 100vh taller than what is seen. The board's height is then the pinned box's (--app-h), and the
// home bar's safe area is left empty below it (not while the keyboard is in).
const follow = useKeyboardFollow();
// The on-screen keyboard is in and the composer has the focus: the header and the band above the conversation are hidden (the
// phone page and the board both read this; KeyboardCollapse takes it).
const keyboardHidden = useKeyboardHidden(follow);
provide("keyboardHidden", keyboardHidden);
// The same for the agents' dialogs (the login's fields are in them): a dialog sits in the middle of the whole page, half of it under the
// keyboard. The visible part is told to main.css, which puts them inside it; the field being typed in, with its form's button, is brought into view.
watch(
  follow,
  async (b) => {
    if (!import.meta.client) return;
    const root = document.documentElement;
    root.toggleAttribute("data-keyboard-in", !!b?.keyboard);
    if (!b?.keyboard) return;
    root.style.setProperty("--visible-top", `${b.top}px`);
    root.style.setProperty("--visible-height", `${b.height}px`);
    await nextTick();
    const field = document.activeElement;
    if (field?.matches("input, textarea") && field.closest('[role="dialog"]')) (field.closest("form") ?? field).scrollIntoView({ block: "nearest" });
  },
  { immediate: true, flush: "post" },
);
const frameStyle = computed(() => {
  const b = follow.value;
  if (!b || !wide.value) return undefined;
  return {
    position: "fixed" as const,
    left: "0",
    right: "0",
    top: `${b.top}px`,
    height: `${b.height}px`,
    paddingTop: keyboardHidden.value ? "env(safe-area-inset-top)" : undefined,
    paddingBottom: b.keyboard ? "0" : "env(safe-area-inset-bottom)",
    paddingLeft: "env(safe-area-inset-left)",
    paddingRight: "env(safe-area-inset-right)",
    "--app-h": "100%",
  };
});
const boardRoute = computed(() => route.value.path === "/" || route.value.name === "s-name");
</script>

<template>
  <UApp>
    <!-- the drawer is a column beside the page: opened, the page narrows (below WebHeader, h-12). PC width only: on the
         phone the page takes the whole width. -->
    <div class="flex" :style="frameStyle" :data-keyboard-follow="frameStyle ? '' : undefined" data-testid="app-frame">
      <div class="min-w-0 flex-1">
        <WebBoard v-if="wide && boardRoute" :select="select" />
        <NuxtPage v-else />
      </div>
      <MessageDrawer v-if="wide" class="sticky top-12 h-[calc(var(--app-h,100vh)-3rem)] self-start" :messages="messages" @select="goSession" />
    </div>
  </UApp>
</template>
