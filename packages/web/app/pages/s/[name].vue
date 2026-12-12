<script setup lang="ts">
// Phone screen, level 2: one session's terminal (PhoneSessionPage). At PC width app.vue shows the board (WebBoard) with
// this session picked instead of the page.
const route = useRoute();
const name = computed(() => String(route.params.name ?? ""));
</script>

<template>
  <PhoneSessionPage :name="name" />
</template>
