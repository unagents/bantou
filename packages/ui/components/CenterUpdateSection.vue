<script setup lang="ts">
import { canConfirm, checkedText, controlsOf, outcomeOf, stepLabel, WORKING_LABELS } from "../api/center-update-util";

const { info, unsupported, error, busy, waiting, waitedTooLong, load, check, start } = useCenterUpdate();

const confirming = ref(false);
const ticked = ref(false);
const startError = ref<string | null>(null);

// Reading the state is not a check: `checkCenterUpdate` runs only from the button.
onMounted(() => void load());

const controls = computed(() => controlsOf(info.value, busy.value));
const outcome = computed(() => outcomeOf(info.value));
const updating = computed(() => info.value?.state === "updating" || waiting.value);
const working = computed(() => info.value?.workingSessions ?? []);

async function openConfirm() {
  ticked.value = false;
  startError.value = null;
  confirming.value = true;
  await load(); // the list of sessions is read again when the confirm opens
}

async function confirm() {
  const v = info.value?.latestVersion;
  if (!v) return;
  const reason = await start(v);
  if (reason) startError.value = reason;
  else confirming.value = false;
}
</script>

<template>
  <div class="flex flex-col gap-2" data-testid="center-update">
    <span class="text-sm font-medium">center の版</span>
    <p v-if="unsupported" class="text-cork-muted text-xs" data-testid="center-update-unsupported">この版の center は画面から更新できません</p>
    <template v-else-if="info">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span data-testid="center-update-host">{{ info.host }}</span>
        <span data-testid="center-update-current">今の版 {{ info.currentVersion }}</span>
        <span data-testid="center-update-latest">
          最新の版 {{ info.latestVersion ?? "未確認" }}
          <span class="text-cork-muted">（{{ checkedText(info) }}）</span>
        </span>
      </div>

      <div v-if="updating" class="flex flex-col gap-1 text-xs" data-testid="center-update-progress">
        <span v-if="waiting" data-testid="center-update-waiting">center の再起動を待っています</span>
        <span v-else data-testid="center-update-step">{{ stepLabel(info.step) }}</span>
        <span v-if="waitedTooLong" class="text-cork-danger-text" data-testid="center-update-waited-long">
          center に戻れていません。center の host の menu bar で結果を確かめてください
        </span>
      </div>

      <div v-else-if="outcome" class="flex flex-col gap-1 text-xs" :data-outcome="outcome.kind" data-testid="center-update-outcome">
        <span :class="outcome.kind === 'succeeded' ? 'text-cork-muted' : 'text-cork-danger-text'">{{ outcome.text }}</span>
        <span v-if="'reason' in outcome && outcome.reason" class="text-cork-danger-text whitespace-pre-wrap" data-testid="center-update-reason">{{ outcome.reason }}</span>
      </div>

      <p v-if="!info.canUpdate" class="text-cork-muted text-xs" data-testid="center-update-cannot">{{ info.canUpdateReason }}</p>
      <p v-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="center-update-error">{{ error }}</p>

      <div v-if="!updating" class="flex items-center gap-2">
        <UButton size="xs" variant="outline" color="neutral" label="更新を確認" :loading="busy || info.state === 'checking'" :disabled="!controls.canCheck" data-testid="center-update-check" @click="check" />
        <UButton v-if="info.state === 'available' && info.latestVersion" size="xs" :label="controls.updateLabel" :disabled="!controls.canUpdate" data-testid="center-update-start" @click="openConfirm" />
      </div>

      <div v-if="confirming && !updating" class="border-cork-border flex flex-col gap-2 rounded border p-3 text-xs" data-testid="center-update-confirm">
        <span data-testid="center-update-confirm-host">{{ info.host }}</span>
        <span data-testid="center-update-confirm-versions">{{ info.currentVersion }} → {{ info.latestVersion }}</span>
        <span>全 session が止まって戻ります（約 40 秒）</span>
        <ul v-if="working.length" class="flex flex-col gap-0.5" data-testid="center-update-working">
          <li v-for="w in working" :key="w.name" data-testid="center-update-working-row">{{ w.name }}: {{ WORKING_LABELS[w.state] }}</li>
        </ul>
        <UCheckbox v-if="working.length" v-model="ticked" label="作業中の session が止まってよい" data-testid="center-update-ack" />
        <p v-if="startError" class="text-cork-danger-text whitespace-pre-wrap" data-testid="center-update-refused">{{ startError }}</p>
        <div class="flex items-center gap-2">
          <UButton size="xs" label="更新する" :loading="busy" :disabled="!canConfirm(working.length, ticked, busy)" data-testid="center-update-go" @click="confirm" />
          <UButton size="xs" variant="ghost" color="neutral" label="やめる" data-testid="center-update-cancel" @click="confirming = false" />
        </div>
      </div>
    </template>
    <p v-else-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="center-update-error">{{ error }}</p>
  </div>
</template>
