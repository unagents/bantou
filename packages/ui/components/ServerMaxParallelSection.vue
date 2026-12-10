<script setup lang="ts">
import { serverMaxParallelList, serverMaxParallelSet, type ServerMaxParallel } from "../api/center";
import { parseMaxParallel } from "../api/server-max-parallel-util";
import { isSchemaRejection } from "../api/session-changes-util";

/** Each server's max parallel: read when the section shows (the dialog opened), one row per server the center returns. */
const rows = ref<ServerMaxParallel[]>([]);
const loading = ref(true);
/** The center has no `serverMaxParallel` (an older center). */
const unsupported = ref(false);
const loadError = ref<string | null>(null);
const inputs = reactive<Record<string, string>>({});
const saving = reactive<Record<string, boolean>>({});
const rowErrors = reactive<Record<string, string | null>>({});
/** A save answered ok with no value: the row's value in effect is unknown (shown as 「?」) until the next read. */
const unknownNow = reactive<Record<string, boolean>>({});
/** The center could not ask the broker: the rows' `connected` is unknown, not false (shown above the rows, even with no row). */
const brokerError = ref<string | null>(null);

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function load() {
  loading.value = true;
  try {
    const list = await serverMaxParallelList();
    rows.value = list.servers;
    brokerError.value = list.brokerError;
    unsupported.value = false;
    loadError.value = null;
    for (const r of rows.value) {
      inputs[r.name] = r.maxParallel?.setting == null ? "" : String(r.maxParallel.setting);
      unknownNow[r.name] = false;
    }
  } catch (e) {
    rows.value = [];
    brokerError.value = null;
    if (isSchemaRejection(e)) unsupported.value = true;
    else loadError.value = messageOf(e);
  } finally {
    loading.value = false;
  }
}
void load();

const editable = (r: ServerMaxParallel) => r.connected && r.supported && !!r.maxParallel;

async function save(r: ServerMaxParallel) {
  const parsed = parseMaxParallel(inputs[r.name] ?? "");
  if ("error" in parsed) return void (rowErrors[r.name] = parsed.error);
  rowErrors[r.name] = null;
  saving[r.name] = true;
  try {
    const res = await serverMaxParallelSet(r.name, parsed.value);
    // The answer carries the server's state now (also on a refusal): the row shows it.
    if (res.maxParallel) {
      r.maxParallel = res.maxParallel;
      unknownNow[r.name] = false;
    } else if (res.ok) unknownNow[r.name] = true;
    if (!res.ok) rowErrors[r.name] = res.error ?? "server が断りました";
    else if (!res.maxParallel) rowErrors[r.name] = "server の答えに値が無い（今の値は分からない。「更新」で読み直してください）";
    else inputs[r.name] = res.maxParallel.setting == null ? "" : String(res.maxParallel.setting);
  } catch (e) {
    rowErrors[r.name] = messageOf(e);
  } finally {
    saving[r.name] = false;
  }
}
</script>

<template>
  <div class="flex flex-col gap-2" data-testid="server-max-parallel">
    <span class="text-sm font-medium">server の同時実行数</span>
    <p v-if="loading" class="text-cork-muted flex items-center gap-1 text-xs" data-testid="server-max-parallel-loading">
      <UIcon name="i-lucide-loader-circle" class="animate-spin" />読み込み中…
    </p>
    <p v-else-if="unsupported" class="text-cork-muted text-xs" data-testid="server-max-parallel-unsupported">この版の center は server の同時実行数を扱えません（center の版が古い）</p>
    <p v-else-if="loadError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="server-max-parallel-error">{{ loadError }}</p>
    <template v-else>
      <p v-if="brokerError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="server-max-parallel-broker-error">{{ brokerError }}</p>
      <div
        v-for="r in rows"
        :key="r.name"
        class="flex flex-col gap-0.5 text-xs"
        :data-name="r.name"
        data-testid="server-max-parallel-row"
      >
        <!-- Narrow: line 1 = the name and the value in effect, line 2 = the state, the input and the save button (every row the same). Wide (sm+): one line. -->
        <div class="flex flex-col gap-y-0.5 sm:flex-row sm:items-center sm:gap-x-2">
          <div class="flex min-w-0 items-center gap-x-2" data-testid="server-max-parallel-head">
            <span class="max-w-full min-w-32 truncate font-medium" :title="r.name">{{ r.name }}</span>
            <span v-if="r.connected && r.supported && r.maxParallel" class="shrink-0" data-testid="server-max-parallel-current">
              <template v-if="unknownNow[r.name]">?</template>
              <template v-else>{{ r.maxParallel.effective }}<template v-if="r.maxParallel.setting == null">（既定）</template></template>
            </span>
          </div>
          <div class="flex min-w-0 flex-1 items-center gap-x-2" data-testid="server-max-parallel-controls">
            <span v-if="!r.connected && brokerError" class="text-cork-muted min-w-0" data-testid="server-max-parallel-state">つながっているか分からない</span>
            <span v-else-if="!r.connected" class="text-cork-muted min-w-0" data-testid="server-max-parallel-state">つながっていない</span>
            <span v-else-if="!r.supported || !r.maxParallel" class="text-cork-muted min-w-0" data-testid="server-max-parallel-state">この server は版が古く変えられない</span>
            <UInput
              v-model="inputs[r.name]"
              class="ml-auto w-20 shrink-0"
              size="xs"
              inputmode="numeric"
              :placeholder="r.maxParallel ? String(r.maxParallel.default) : ''"
              :disabled="!editable(r) || saving[r.name]"
              data-testid="server-max-parallel-input"
              @keydown.enter="editable(r) && !saving[r.name] && save(r)"
            />
            <UButton
              size="xs"
              variant="outline"
              color="neutral"
              class="shrink-0"
              label="保存"
              :loading="saving[r.name]"
              :disabled="!editable(r) || saving[r.name]"
              data-testid="server-max-parallel-save"
              @click="save(r)"
            />
          </div>
        </div>
        <p v-if="rowErrors[r.name]" class="text-cork-danger-text whitespace-pre-wrap" data-testid="server-max-parallel-row-error">{{ rowErrors[r.name] }}</p>
      </div>
      <p v-if="!rows.length" class="text-cork-muted text-xs" data-testid="server-max-parallel-none">server なし</p>
      <p v-if="rows.length" class="text-cork-muted text-xs">1〜32 の整数。空にして保存すると既定に戻ります。</p>
    </template>
  </div>
</template>
