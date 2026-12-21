<script setup lang="ts">
import { agentPluginApi } from "../api/agent-plugins";
import { buildSource, emptySourceForm, FORBIDDEN_TEXT, lastCheckLabel, modelsLabel, parseSettingField, settingDraft, settingFields, SOURCE_KINDS, sourceFields, sourceLabel, stateLabel, versionLabel, type AgentPluginEntry } from "../api/agent-plugin-util";
import { createAgentPlugins } from "../composables/agentPlugins";

/** エージェントプラグイン管理 (external-plugin-catalog §3): list, add, enable / disable, remove, run settings. Apart from the agents section. */
const props = defineProps<{ active: boolean }>();
const m = createAgentPlugins(agentPluginApi);
const { plugins, loading, loadError, readOnly, opError, busy } = m;

watch(() => props.active, (a) => a && void m.load(), { immediate: true });

const newId = ref("");
const form = reactive(emptySourceForm());
const formError = ref<string | null>(null);
const shown = computed(() => sourceFields(form.kind));
async function add() {
  const r = buildSource(form);
  if ("error" in r) return void (formError.value = r.error);
  if (!newId.value.trim()) return void (formError.value = "pluginId を入れてください");
  formError.value = null;
  if (await m.add(newId.value.trim(), r.source)) {
    newId.value = "";
    Object.assign(form, emptySourceForm());
  }
}

const confirmRemove = ref<string | null>(null);
async function remove(id: string) {
  confirmRemove.value = null;
  await m.remove(id);
}

const editing = ref<string | null>(null);
const draft = reactive<Record<string, string | boolean>>({});
const draftError = ref<string | null>(null);
function edit(e: AgentPluginEntry) {
  editing.value = e.pluginId;
  draftError.value = null;
  for (const k of Object.keys(draft)) delete draft[k];
  const sf = settingFields(e);
  if ("fields" in sf) for (const f of sf.fields) draft[f.key] = settingDraft(f, e.execution?.settings);
}
async function saveSettings(e: AgentPluginEntry) {
  const sf = settingFields(e);
  if (!e.execution || !("fields" in sf)) return;
  const settings: Record<string, string | number | boolean> = {};
  for (const f of sf.fields) {
    const r = parseSettingField(f, draft[f.key] ?? "");
    if ("error" in r) return void (draftError.value = `${f.key}: ${r.error}`);
    settings[f.key] = r.value;
  }
  draftError.value = null;
  if (await m.setExecution(e.pluginId, { ...e.execution, settings })) editing.value = null;
}
</script>

<template>
  <div class="flex flex-col gap-3" data-testid="agent-plugins">
    <span class="text-sm font-medium">エージェントプラグイン管理</span>
    <p v-if="readOnly" class="text-cork-muted text-xs" data-testid="agent-plugins-readonly">{{ FORBIDDEN_TEXT }}</p>
    <p v-if="loading" class="text-cork-muted flex items-center gap-1 text-xs"><UIcon name="i-lucide-loader-circle" class="animate-spin" />読み込み中…</p>
    <p v-else-if="loadError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="agent-plugins-load-error">{{ loadError }}</p>
    <p v-else-if="!plugins.length" class="text-cork-muted text-xs" data-testid="agent-plugins-empty">登録されたプラグインはありません</p>
    <ul v-else class="flex flex-col gap-2" data-testid="agent-plugin-list">
      <li v-for="e in plugins" :key="e.pluginId" class="border-cork-border flex flex-col gap-1 rounded border p-2 text-xs" data-testid="agent-plugin-row" :data-plugin-id="e.pluginId">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span class="font-medium" data-testid="agent-plugin-id">{{ e.pluginId }}</span>
          <span data-testid="agent-plugin-enabled">{{ e.enabled ? "有効" : "無効" }}</span>
          <span data-testid="agent-plugin-state" :data-state="e.state" :class="e.state === 'failed' ? 'text-cork-danger-text' : 'text-cork-muted'">{{ stateLabel(e.state) }}</span>
          <span class="text-cork-muted" data-testid="agent-plugin-version">採用版: {{ versionLabel(e) }}</span>
        </div>
        <span class="text-cork-muted break-all" data-testid="agent-plugin-source">{{ sourceLabel(e.source) }}</span>
        <span v-if="modelsLabel(e.models)" class="text-cork-muted" data-testid="agent-plugin-models">モデル: {{ modelsLabel(e.models) }}</span>
        <span v-if="lastCheckLabel(e.lastCheckAt)" class="text-cork-muted" data-testid="agent-plugin-lastcheck">新版の確認: {{ lastCheckLabel(e.lastCheckAt) }}</span>
        <p v-if="e.updateError" class="text-cork-danger-text whitespace-pre-wrap" data-testid="agent-plugin-update-error">新版は採用せず現行を維持: {{ e.updateError }}</p>
        <p v-if="e.lastError" class="text-cork-danger-text whitespace-pre-wrap" data-testid="agent-plugin-error">{{ e.lastError }}</p>
        <div v-if="!readOnly" class="flex flex-wrap items-center gap-2" data-testid="agent-plugin-actions">
          <UButton size="xs" color="neutral" variant="outline" :disabled="busy" data-testid="agent-plugin-toggle" @click="m.setEnabled(e.pluginId, !e.enabled)">{{ e.enabled ? "無効にする" : "有効にする" }}</UButton>
          <UButton v-if="e.execution && (!e.settingsSchema || e.settingsSchema.fields.length)" size="xs" color="neutral" variant="outline" :disabled="busy" data-testid="agent-plugin-edit" @click="edit(e)">実行設定</UButton>
          <template v-if="confirmRemove === e.pluginId">
            <span>「{{ e.pluginId }}」を削除しますか？</span>
            <UButton size="xs" color="error" :disabled="busy" data-testid="agent-plugin-remove-yes" @click="remove(e.pluginId)">削除する</UButton>
            <UButton size="xs" color="neutral" variant="ghost" data-testid="agent-plugin-remove-no" @click="confirmRemove = null">やめる</UButton>
          </template>
          <UButton v-else size="xs" color="error" variant="outline" :disabled="busy" data-testid="agent-plugin-remove" @click="confirmRemove = e.pluginId">削除</UButton>
        </div>
        <div v-if="editing === e.pluginId && e.execution && !readOnly" class="flex flex-col gap-1" data-testid="agent-plugin-settings">
          <p v-if="'reason' in settingFields(e)" class="text-cork-muted" data-testid="agent-plugin-settings-reason">{{ (settingFields(e) as { reason: string }).reason }}</p>
          <template v-else>
            <label v-for="f in e.settingsSchema!.fields" :key="f.key" class="flex items-center gap-2">
              <span class="min-w-24">{{ f.key }}</span>
              <USwitch v-if="f.type === 'boolean'" v-model="draft[f.key] as boolean" :data-testid="`agent-plugin-setting-${f.key}`" />
              <select v-else-if="f.type === 'enum'" v-model="draft[f.key] as string" class="border-cork-border rounded border px-2 py-1" :data-testid="`agent-plugin-setting-${f.key}`">
                <option v-for="v in f.values ?? []" :key="v" :value="v">{{ v }}</option>
              </select>
              <UInput v-else v-model="draft[f.key] as string" :type="f.type === 'number' ? 'number' : 'text'" size="xs" :data-testid="`agent-plugin-setting-${f.key}`" />
            </label>
          </template>
          <p v-if="draftError" class="text-cork-danger-text">{{ draftError }}</p>
          <div class="flex gap-2">
            <UButton v-if="'fields' in settingFields(e)" size="xs" :disabled="busy" data-testid="agent-plugin-settings-save" @click="saveSettings(e)">保存</UButton>
            <UButton size="xs" color="neutral" variant="ghost" @click="editing = null">やめる</UButton>
          </div>
        </div>
      </li>
    </ul>
    <p v-if="opError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="agent-plugins-op-error">{{ opError }}</p>

    <form v-if="!readOnly" class="border-cork-border flex flex-col gap-2 border-t pt-3 text-xs" data-testid="agent-plugin-add" @submit.prevent="add">
      <span class="font-medium">追加</span>
      <UInput v-model="newId" size="xs" placeholder="pluginId" data-testid="agent-plugin-add-id" />
      <select v-model="form.kind" class="border-cork-border rounded border px-2 py-1" data-testid="agent-plugin-add-kind">
        <option v-for="k in SOURCE_KINDS" :key="k.value" :value="k.value">{{ k.label }}</option>
      </select>
      <UInput v-if="shown.host" v-model="form.host" size="xs" placeholder="host（例: gitea.example.com）" data-testid="agent-plugin-add-host" />
      <UInput v-if="shown.package" v-model="form.package" size="xs" placeholder="@scope/package" data-testid="agent-plugin-add-package" />
      <UInput v-if="shown.repo" v-model="form.repo" size="xs" placeholder="owner/repo" data-testid="agent-plugin-add-repo" />
      <select v-if="shown.tagPrefix" v-model="form.tagPrefix" class="border-cork-border rounded border px-2 py-1" data-testid="agent-plugin-add-tagprefix">
        <option value="v">tag は v 付き（v1.2.3）</option>
        <option value="">tag は版のまま（1.2.3）</option>
      </select>
      <p class="text-cork-muted">認証は各 host の読み取り設定で行います（ここには token を入れません）。</p>
      <p v-if="formError" class="text-cork-danger-text" data-testid="agent-plugin-add-error">{{ formError }}</p>
      <UButton type="submit" size="xs" :disabled="busy" class="self-start" data-testid="agent-plugin-add-submit">追加</UButton>
    </form>
  </div>
</template>
