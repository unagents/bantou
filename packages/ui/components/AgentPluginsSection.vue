<script setup lang="ts">
import { agentPluginApi } from "../api/agent-plugins";
import { buildSource, emptySourceForm, FORBIDDEN_TEXT, appliedLabel, lastCheckLabel, matchLabel, notifiedLabel, prepareLabel, modelsLabel, registeredModelsLabel, parseSettingField, settingDraft, settingFields, sourceLabel, stateLabel, versionLabel, type AgentPluginEntry, type AgentPluginSettingField } from "../api/agent-plugin-util";
import { createAgentPlugins } from "../composables/agentPlugins";

/** エージェントプラグイン管理 (external-plugin-catalog §3): list, add, enable / disable, remove, run settings. Apart from the agents section. */
const props = defineProps<{ active: boolean }>();
const m = createAgentPlugins(agentPluginApi);
const { plugins, syncs, registeredAgents, loading, loadError, readOnly, opError, busy } = m;

watch(() => props.active, (a) => a && void m.load(), { immediate: true });

const newId = ref("");
const form = reactive(emptySourceForm());
const formError = ref<string | null>(null);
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
    if ("value" in r) settings[f.key] = r.value;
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
          <UButton v-if="e.execution && (!e.settingsSchema || Object.keys(e.settingsSchema).length)" size="xs" color="neutral" variant="outline" :disabled="busy" data-testid="agent-plugin-edit" @click="edit(e)">実行設定</UButton>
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
            <label v-for="f in (settingFields(e) as { fields: AgentPluginSettingField[] }).fields" :key="f.key" class="flex items-center gap-2">
              <span class="min-w-24">{{ f.key }}</span>
              <USwitch v-if="f.type === 'boolean'" v-model="draft[f.key] as boolean" :data-testid="`agent-plugin-setting-${f.key}`" />
              <USelect v-else-if="f.values" v-model="draft[f.key] as string" :items="f.values.map((v) => ({ label: String(v), value: String(v) }))" value-key="value" size="xs" :data-testid="`agent-plugin-setting-${f.key}`" />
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
    <div v-if="registeredAgents?.length" class="flex flex-col gap-1" data-testid="agent-plugin-registered">
      <span class="text-sm font-medium">登録済みのエージェント</span>
      <p class="text-cork-muted text-xs">Kuroco に登録済みの全体です。どのプラグインの配布物から来たかは分かりません。</p>
      <ul class="flex flex-col gap-1 text-xs">
        <li v-for="a in registeredAgents" :key="a.agentName" class="flex flex-wrap items-center gap-x-2" data-testid="agent-plugin-registered-agent" :data-agent-name="a.agentName">
          <span class="font-medium">{{ a.agentName }}</span>
          <span v-if="registeredModelsLabel(a)" class="text-cork-muted" data-testid="agent-plugin-registered-models">モデル: {{ registeredModelsLabel(a) }}</span>
        </li>
      </ul>
    </div>
    <div v-if="syncs.length" class="flex flex-col gap-2" data-testid="agent-plugin-sync">
      <span class="text-sm font-medium">Server への適用</span>
      <div v-for="s in syncs" :key="s.server" class="border-cork-border flex flex-col gap-1 rounded border p-2 text-xs" data-testid="agent-plugin-sync-server" :data-server="s.server">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span class="font-medium" data-testid="agent-plugin-sync-name">{{ s.server }}</span>
          <span data-testid="agent-plugin-sync-applied">{{ appliedLabel(s) }}</span>
          <span data-testid="agent-plugin-sync-match" :data-match="s.applied ? String(s.matchesMaster) : 'none'" :class="s.applied && s.matchesMaster ? 'text-cork-muted' : 'text-cork-danger-text'">{{ matchLabel(s) }}</span>
          <span v-if="notifiedLabel(s)" class="text-cork-muted" data-testid="agent-plugin-sync-notified">{{ notifiedLabel(s) }}</span>
        </div>
        <ul v-if="s.plugins.length" class="flex flex-col gap-1">
          <li v-for="p in s.plugins" :key="p.pluginId" class="flex flex-wrap items-center gap-x-2" data-testid="agent-plugin-sync-plugin" :data-plugin-id="p.pluginId">
            <span>{{ p.pluginId }}</span>
            <span data-testid="agent-plugin-sync-state" :data-state="p.state" :class="p.state === 'failed' ? 'text-cork-danger-text' : 'text-cork-muted'">{{ prepareLabel(p.state) }}</span>
            <span v-if="p.pluginVersion" class="text-cork-muted">{{ p.pluginVersion }}</span>
            <span v-if="p.reason" class="text-cork-danger-text whitespace-pre-wrap" data-testid="agent-plugin-sync-reason">{{ p.reason }}</span>
          </li>
        </ul>
      </div>
    </div>
    <p v-if="opError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="agent-plugins-op-error">{{ opError }}</p>

    <form v-if="!readOnly" class="border-cork-border flex flex-col gap-2 border-t pt-3 text-xs" data-testid="agent-plugin-add" @submit.prevent="add">
      <span class="font-medium">追加</span>
      <UInput v-model="newId" size="xs" placeholder="pluginId" data-testid="agent-plugin-add-id" />
      <UInput v-model="form.url" size="xs" placeholder="https://…/versions.json（版一覧の URL）" data-testid="agent-plugin-add-url" />
      <p class="text-cork-muted">公開・非公開とも同じ HTTPS の版一覧 URL を入れます。認証はホスト側の読み取り設定で行い、ここには token を入れません。</p>
      <p v-if="formError" class="text-cork-danger-text" data-testid="agent-plugin-add-error">{{ formError }}</p>
      <UButton type="submit" size="xs" :disabled="busy" class="self-start" data-testid="agent-plugin-add-submit">追加</UButton>
    </form>
  </div>
</template>
