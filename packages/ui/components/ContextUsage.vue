<script setup lang="ts">
import type { ContextUsage } from "../types";
import { jaiContextView } from "../composables/jaiContext";

const props = defineProps<{ usage: ContextUsage | null; percentOnly?: boolean; bar?: boolean; agent?: string | null }>();

/** At or above this percent the usage is shown in the warning colour. */
const WARN_PERCENT = 80;

/** 84000 -> "84k", 1000000 -> "1M", 1500 -> "1.5k", 800 -> "800". */
function compact(n: number): string {
  if (n >= 1_000_000) return `${Math.round((n / 1_000_000) * 10) / 10}M`;
  if (n >= 1000) return `${Math.round((n / 1000) * 10) / 10}k`;
  return String(n);
}

/** JAI only. Unknown-window Claude / Codex stays on the compact() path below. */
const jai = computed(() => (props.agent === "jai" ? jaiContextView(props.usage) : null));

/** "ctx 42% 84k/200k" (percentOnly: "42%"); only the tokens ("ctx 84k") when the window is unknown. */
const label = computed(() => {
  if (props.agent === "jai") return jai.value?.label ?? null;
  const u = props.usage;
  if (!u) return null;
  // Side row: "42%" only; nothing when the percent is unknown.
  if (props.percentOnly) return u.percent === null ? null : `${Math.round(u.percent)}%`;
  if (u.windowTokens === null || u.percent === null) return `ctx ${compact(u.usedTokens)}`;
  return `ctx ${Math.round(u.percent)}% ${compact(u.usedTokens)}/${compact(u.windowTokens)}`;
});
const title = computed(() => {
  if (props.agent === "jai") return jai.value?.name ?? "";
  const u = props.usage;
  // Header: unchanged from before. Only the side row (percent-only) adds the tokens.
  const tokens = u && props.percentOnly ? `${compact(u.usedTokens)}${u.windowTokens === null ? "" : `/${compact(u.windowTokens)}`} トークン` : "";
  const base = u?.updatedAt ? `コンテキスト使用量（${u.updatedAt} 時点）` : "コンテキスト使用量";
  return tokens ? `${base} ${tokens}` : base;
});
/** Bar mode: the rounded percent clamped to 0..100; null while unknown. JAI has no meter. */
const percent = computed(() => (props.agent === "jai" || props.usage?.percent == null ? null : Math.min(100, Math.max(0, Math.round(props.usage.percent)))));
const level = computed(() => (percent.value !== null && percent.value >= 95 ? "danger" : percent.value !== null && percent.value >= WARN_PERCENT ? "warn" : "normal"));
const warn = computed(() => props.agent !== "jai" && props.usage?.percent != null && Math.round(props.usage.percent) >= WARN_PERCENT);
</script>

<template>
  <!-- JAI: measured input only. No meter, percent, window, or warning colour. -->
  <span
    v-if="jai && label"
    data-testid="context-usage"
    data-variant="jai"
    class="shrink-0 text-xs font-normal tabular-nums text-cork-muted"
    :title="title"
    :aria-label="title"
  >{{ label }}</span>
  <!-- Phone header: a bar (used part filled) + "22%" only; nothing while the percent is unknown. -->
  <span
    v-else-if="bar && percent !== null"
    role="meter"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-valuenow="percent"
    :aria-label="`context の使用量 ${percent}%`"
    data-testid="context-usage"
    data-variant="bar"
    :data-level="level"
    class="flex shrink-0 items-center gap-1.5 text-xs font-normal tabular-nums"
    :class="level === 'danger' ? 'text-error' : level === 'warn' ? 'text-warning' : 'text-cork-muted'"
    :title="title"
  >
    <span class="bg-cork-muted/40 relative block h-1.5 w-12 overflow-hidden rounded-full" data-testid="context-usage-bar" aria-hidden="true">
      <span
        class="absolute inset-y-0 left-0 rounded-full"
        :class="level === 'danger' ? 'bg-error' : level === 'warn' ? 'bg-warning' : 'bg-cork-accent'"
        :style="{ width: `${percent}%` }"
      />
    </span>
    <span class="inline-block min-w-[4ch] text-left" data-testid="context-usage-percent">{{ percent }}%</span>
  </span>
  <span
    v-else-if="label && !bar"
    data-testid="context-usage"
    :data-level="warn ? 'warn' : 'normal'"
    class="shrink-0 text-xs font-normal tabular-nums"
    :class="warn ? 'text-warning font-semibold' : 'text-cork-muted'"
    :title="title"
  >{{ label }}</span>
</template>
