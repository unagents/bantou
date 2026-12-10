<script setup lang="ts">
import { canConfirm, checkedText, confirmKey, controlsOf, newlyWorking, outcomeOf, stepLabel, WORKING_LABELS } from "../api/center-update-util";

const props = defineProps<{
  /** Look for a newer version once when the section has read the state (the user opened it to update). An older center
   * (no update), a read that failed or a check already going on: nothing is asked. */
  checkOnOpen?: boolean;
  /** Bumped to look for a newer version again while the section is shown (the menu / header "center を更新" with the dialog open). */
  checkRequest?: number;
}>();

const { info, unsupported, error, busy, waiting, waitedTooLong, active, load, check, start } = useCenterUpdate();

// The dialog keeps this section while the connection is down only when an update is going on.
const emit = defineEmits<{ state: [s: { active: boolean; waiting: boolean }]; opened: [] }>();
watch([active, waiting], () => emit("state", { active: active.value, waiting: waiting.value }), { immediate: true });

const confirming = ref(false);
const ticked = ref(false);
const startError = ref<string | null>(null);
/** The list was read again after the confirm opened (until then 更新する cannot be pressed). */
const fresh = ref(false);
/** The host the confirm was opened for. */
let confirmHost = "";
/** Said outside the confirm (the confirm may be gone). */
const notice = ref<string | null>(null);

// Reading the state is not a check: `checkCenterUpdate` runs only from the button, or once here when asked (`checkOnOpen`).
// A section taken away while it read (the dialog made a new one for another url) neither checks nor says it opened: the
// new section, still asked to check, does it. One press, one check.
let gone = false;
onBeforeUnmount(() => {
  gone = true;
});
onMounted(async () => {
  const ok = await load();
  if (gone) return;
  emit("opened");
  loaded = ok;
  if (props.checkOnOpen && ok && !unsupported.value && controlsOf(info.value, busy.value).canCheck) void check();
});
let loaded = false;
watch(
  () => props.checkRequest,
  async (n, o) => {
    if (!n || n === o || gone) return;
    if (!loaded) loaded = await load();
    if (!gone && loaded && !unsupported.value && controlsOf(info.value, busy.value).canCheck) void check();
  },
);

const controls = computed(() => controlsOf(info.value, busy.value));
const outcome = computed(() => outcomeOf(info.value));
const updating = computed(() => active.value);
const working = computed(() => info.value?.workingSessions ?? []);

async function openConfirm() {
  ticked.value = false;
  startError.value = null;
  notice.value = null;
  fresh.value = false;
  confirmHost = info.value?.host ?? "";
  confirming.value = true;
  const ok = await load(); // the list of sessions is read again when the confirm opens
  if (confirming.value) fresh.value = ok;
}

// What the confirm showed changed (sessions, version, host): the tick no longer holds. Another center: the confirm is closed.
watch(
  () => confirmKey(info.value),
  () => {
    ticked.value = false;
    if (confirming.value && info.value && info.value.host !== confirmHost) {
      confirming.value = false;
      notice.value = "つないでいる center が替わりました。もう一度確かめてください";
    }
  },
);

async function confirm() {
  const u = info.value;
  if (!u?.latestVersion) return;
  const shown = u.workingSessions.map((w) => w.name);
  const reason = await start(u.latestVersion, u.host, shown);
  if (!reason) return void (confirming.value = false);
  startError.value = reason;
  // Refused: the list may have grown (or the center changed). Read it again and ask again with the new list.
  fresh.value = false;
  const ok = await load();
  if (!confirming.value) return void (notice.value = reason);
  if (newlyWorking(info.value?.workingSessions ?? [], shown).length > 0) ticked.value = false;
  fresh.value = ok;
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
        <span v-if="'note' in outcome && outcome.note" class="text-cork-muted whitespace-pre-wrap" data-testid="center-update-note">{{ outcome.note }}</span>
        <span v-if="'reason' in outcome && outcome.reason" class="text-cork-danger-text whitespace-pre-wrap" data-testid="center-update-reason">{{ outcome.reason }}</span>
      </div>

      <p v-if="notice" class="text-cork-danger-text text-xs" data-testid="center-update-notice">{{ notice }}</p>
      <p v-if="!info.canUpdate" class="text-cork-muted text-xs" data-testid="center-update-cannot">{{ info.canUpdateReason }}</p>
      <p v-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="center-update-error">{{ error }}</p>

      <div v-if="!updating" class="flex items-center gap-2">
        <UButton size="xs" variant="outline" color="neutral" label="更新を確認" :loading="busy || info.state === 'checking'" :disabled="!controls.canCheck" data-testid="center-update-check" @click="check" />
        <UButton v-if="controls.showUpdate" size="xs" :label="controls.updateLabel" :disabled="!controls.canUpdate" data-testid="center-update-start" @click="openConfirm" />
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
          <UButton size="xs" label="更新する" :loading="busy" :disabled="!canConfirm(working.length, ticked, busy, fresh)" data-testid="center-update-go" @click="confirm" />
          <UButton size="xs" variant="ghost" color="neutral" label="やめる" data-testid="center-update-cancel" @click="confirming = false" />
        </div>
      </div>
    </template>
    <p v-else-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="center-update-error">{{ error }}</p>
  </div>
</template>
