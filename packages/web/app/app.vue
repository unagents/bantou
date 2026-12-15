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
const boardRoute = computed(() => route.value.path === "/" || route.value.name === "s-name");
</script>

<template>
  <UApp>
    <!-- the drawer is a column beside the page: opened, the page narrows (below WebHeader, h-12). PC width only: on the
         phone the page takes the whole width. -->
    <div class="flex">
      <div class="min-w-0 flex-1">
        <WebBoard v-if="wide && boardRoute" :select="select" />
        <NuxtPage v-else />
      </div>
      <MessageDrawer v-if="wide" class="sticky top-12 h-[calc(100vh-3rem)] self-start" :messages="messages" @select="goSession" />
    </div>
  </UApp>
</template>
