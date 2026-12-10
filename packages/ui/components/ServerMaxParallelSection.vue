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

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function load() {
  loading.value = true;
  try {
    rows.value = await serverMaxParallelList();
    unsupported.value = false;
    loadError.value = null;
    for (const r of rows.value) inputs[r.name] = r.maxParallel?.setting == null ? "" : String(r.maxParallel.setting);
  } catch (e) {
    rows.value = [];
    if (isSchemaRejection(e)) unsupported.value = true;
    else loadError.value = messageOf(e);
  } finally {
    loading.value = false;
  }
}
void load();

/** The center could not ask the broker: the rows' `connected` is unknown, not false (the same text on every row). */
const brokerError = computed(() => rows.value.find((r) => r.brokerError)?.brokerError ?? null);

const editable = (r: ServerMaxParallel) => r.connected && r.supported && !!r.maxParallel;

async function save(r: ServerMaxParallel) {
  const parsed = parseMaxParallel(inputs[r.name] ?? "");
  if ("error" in parsed) return void (rowErrors[r.name] = parsed.error);
  rowErrors[r.name] = null;
  saving[r.name] = true;
  try {
    const res = await serverMaxParallelSet(r.name, parsed.value);
    if (!res.ok) rowErrors[r.name] = res.error ?? "server が断りました";
    else if (res.maxParallel) {
      r.maxParallel = res.maxParallel;
      inputs[r.name] = res.maxParallel.setting == null ? "" : String(res.maxParallel.setting);
    }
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
        <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span class="max-w-full min-w-32 truncate font-medium" :title="r.name">{{ r.name }}</span>
          <span v-if="!r.connected && r.brokerError" class="text-cork-muted" data-testid="server-max-parallel-state">つながっているか分からない</span>
          <span v-else-if="!r.connected" class="text-cork-muted" data-testid="server-max-parallel-state">つながっていない</span>
          <span v-else-if="!r.supported || !r.maxParallel" class="text-cork-muted" data-testid="server-max-parallel-state">この server は版が古く変えられない</span>
          <span v-else data-testid="server-max-parallel-current">
            {{ r.maxParallel.effective }}<template v-if="r.maxParallel.setting == null">（既定）</template>
          </span>
          <UInput
            v-model="inputs[r.name]"
            class="ml-auto w-20"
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
            label="保存"
            :loading="saving[r.name]"
            :disabled="!editable(r) || saving[r.name]"
            data-testid="server-max-parallel-save"
            @click="save(r)"
          />
        </div>
        <p v-if="rowErrors[r.name]" class="text-cork-danger-text whitespace-pre-wrap" data-testid="server-max-parallel-row-error">{{ rowErrors[r.name] }}</p>
      </div>
      <p v-if="!rows.length" class="text-cork-muted text-xs" data-testid="server-max-parallel-none">server なし</p>
      <p v-if="rows.length" class="text-cork-muted text-xs">1〜32 の整数。空にして保存すると既定に戻ります。</p>
    </template>
  </div>
</template>
