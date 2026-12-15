<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
/** 写真を大きく見る重ね表示。見えている範囲（visualViewport）の中に収める。開く時に keyboard を閉じる（入力の文・写真は残る）。 */
const props = defineProps<{ url: string; testid: string }>();
const emit = defineEmits<{ (e: "close"): void }>();
const box = ref({ left: 0, top: 0, width: 0, height: 0 });
function measure() {
  const vv = typeof window !== "undefined" ? window.visualViewport : null;
  box.value = vv
    ? { left: vv.offsetLeft, top: vv.offsetTop, width: vv.width, height: vv.height }
    : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
}
measure();
onMounted(() => {
  const a = document.activeElement;
  if (a instanceof HTMLElement && (a.tagName === "TEXTAREA" || a.tagName === "INPUT")) a.blur();
  window.visualViewport?.addEventListener("resize", measure);
  window.visualViewport?.addEventListener("scroll", measure);
  window.addEventListener("resize", measure);
  measure();
});
onBeforeUnmount(() => {
  window.visualViewport?.removeEventListener("resize", measure);
  window.visualViewport?.removeEventListener("scroll", measure);
  window.removeEventListener("resize", measure);
});
const style = computed(() => ({ left: `${box.value.left}px`, top: `${box.value.top}px`, width: `${box.value.width}px`, height: `${box.value.height}px` }));
</script>

<template>
  <Teleport to="body">
    <div class="fixed z-[100] flex items-center justify-center overflow-hidden bg-black/80 p-14" :style="style" :data-testid="props.testid" @click="emit('close')">
      <img :src="props.url" alt="" class="max-h-full max-w-full object-contain" data-testid="image-big-img" />
      <button type="button" class="absolute right-1 top-1 grid size-11 place-items-center rounded-full bg-slate-900/80 text-white" aria-label="閉じる" :data-testid="`${props.testid}-close`" @click.stop="emit('close')">
        <UIcon name="i-lucide-x" class="size-6" />
      </button>
    </div>
  </Teleport>
</template>
