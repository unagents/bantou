<script setup lang="ts">
import { useMediaQuery } from "@vueuse/core";

// PC width shows the desktop's 2 columns (WebBoard); below it, the phone's drill-down list. Only one of them is mounted,
// so the session board and the approvals subscription run once (and move over when the width changes).
const wide = useMediaQuery("(min-width: 1024px)");
</script>

<template>
  <WebBoard v-if="wide" />
  <PhoneSessionList v-else />
</template>
