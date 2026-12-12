<script setup lang="ts">
// Phone screen, level 2: one session's terminal (PhoneSessionPage). At PC width the URL opens the main screen with this
// session picked. Only one of them is mounted, so the session board runs once.
import { useMediaQuery } from "@vueuse/core";
const wide = useMediaQuery("(min-width: 1024px)");
const route = useRoute();
const name = computed(() => String(route.params.name ?? ""));
</script>

<template>
  <WebBoard v-if="wide" :select="name" />
  <PhoneSessionPage v-else :name="name" />
</template>
