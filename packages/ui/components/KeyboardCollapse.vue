<script setup lang="ts">
// Wraps what sits above the conversation (header, notices, band). While the web page says the on-screen keyboard is in
// (provide "keyboardHidden", see web app.vue), it slides up and shrinks to nothing, `inert` (not clickable, out of the
// tab order and the reading order). Without that provider (the desktop) it is only a plain wrapper.
import { inject, ref, type Ref } from "vue";

const hidden = inject<Readonly<Ref<boolean>>>("keyboardHidden", ref(false));
</script>

<template>
  <div class="kbd-collapse" :data-hidden="hidden ? '' : undefined" :inert="hidden" data-testid="kbd-collapse">
    <div class="kbd-collapse-inner"><slot /></div>
  </div>
</template>
