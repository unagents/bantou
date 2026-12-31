<script setup lang="ts">
import { pickDirectory, serverList } from "../api";
import { FROZEN, FROZEN_NOTE, supportsOutputStyle } from "../composables/agentView";
import { INSTRUCTIONS_NOTE, type SettingsDraft } from "../composables/sessionInstructions";

// One section per project-settings item. A future item (skills, output style) is another section here.
const draft = defineModel<SettingsDraft>({ required: true });
const props = defineProps<{
  idPrefix: string;
  rows?: number;
  /** This PC's folder dialog applies to the folder rows (the center runs here): rows are read-only, picked by dialog. Otherwise typed. */
  canPick?: boolean;
  /** Hide the 使う server section: the center-wide settings have none (it is set per session only). */
  noServers?: boolean;
  /** Hide the extra MCP servers section: the center-wide ones are edited in the MCPツール tab of the center view. */
  noMcpServers?: boolean;
  /** The form is a session's (an entry may be null: drops the center-wide server of that name for this session). */
  sessionScope?: boolean;
  /** Show the MCP Apps of the saved connections under the extra MCP servers: `session` = that session's, absent = the Center-wide ones. Not given = not shown (a session not created yet). */
  mcpApps?: { session?: string | null } | null;
  /** The agent the form is for (a session's, or the one picked in the add dialog). Absent: claude / the center-wide form. */
  agent?: { id: string; label: string; instructions?: string; outputStyle?: boolean } | null;
  /** The center-wide form: a short note on what does not reach the other agents' sessions. */
  commonNotes?: { outputStyle: string | null; instructions: string | null } | null;
}>();
const noOutputStyle = computed(() => !!props.agent && !supportsOutputStyle(props.agent.outputStyle));
const frozen = computed(() => props.agent?.instructions === FROZEN);
const emit = defineEmits<{ error: [message: string] }>();

function addDir(path = "") {
  draft.value = { ...draft.value, addDirs: [...draft.value.addDirs, path] };
}
function setDir(i: number, v: string) {
  const addDirs = [...draft.value.addDirs];
  addDirs[i] = v;
  draft.value = { ...draft.value, addDirs };
}
function removeDir(i: number) {
  draft.value = { ...draft.value, addDirs: draft.value.addDirs.filter((_, k) => k !== i) };
}
// canPick: "追加" opens the folder dialog and adds the chosen folder as one row (a cancel adds nothing, no blank row).
// When the dialog itself fails (no dialog on this OS) the add button falls back to typed rows (a blank row).
// servers: the choices are the servers registered on the broker (`server_list`), picked as checkboxes.
// An entry is the server's name (the value `remote_send` takes as `server`); a typed name works too.
interface ServerChoice {
  value: string;
  label: string;
}
const choices = ref<ServerChoice[]>([]);
const choicesError = ref<string | null>(null);
const serverInput = ref("");
async function loadChoices() {
  try {
    const r = await serverList();
    choices.value = r.map((s) => ({ value: s.name, label: [s.name, s.host].filter(Boolean).join("  ") }));
    choicesError.value = null;
  } catch (e) {
    choices.value = [];
    choicesError.value = String(e);
  }
}
onMounted(() => {
  if (!props.noServers) void loadChoices();
});
const limited = computed(() => draft.value.servers !== null);
function setLimited(on: boolean) {
  draft.value = { ...draft.value, servers: on ? [] : null };
}
const matches = (entry: string, c: ServerChoice) => entry === c.value;
const isChosen = (c: ServerChoice) => (draft.value.servers ?? []).some((e) => matches(e, c));
function toggleChoice(c: ServerChoice, on: boolean) {
  const rest = (draft.value.servers ?? []).filter((e) => !matches(e, c));
  draft.value = { ...draft.value, servers: on ? [...rest, c.value] : rest };
}
/** Entries that match no listed server (typed names, servers that are not registered now). */
const otherServers = computed(() => (draft.value.servers ?? []).filter((e) => !choices.value.some((c) => matches(e, c))));
function addServer() {
  const v = serverInput.value.trim();
  if (!v) return;
  const cur = draft.value.servers ?? [];
  if (!cur.includes(v)) draft.value = { ...draft.value, servers: [...cur, v] };
  serverInput.value = "";
}
function removeServer(e: string) {
  draft.value = { ...draft.value, servers: (draft.value.servers ?? []).filter((x) => x !== e) };
}

const failed = ref(false);
const dialog = computed(() => !!props.canPick && !failed.value);
async function pickAdd() {
  try {
    const p = await pickDirectory();
    if (p) addDir(p);
  } catch (e) {
    failed.value = true;
    emit("error", String(e));
  }
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <section class="flex flex-col gap-1" :data-testid="`${idPrefix}-section-instructions`">
      <h3 class="text-sm font-semibold">追加指示</h3>
      <p v-if="frozen" class="text-cork-muted text-xs" :data-testid="`${idPrefix}-instructions-help`">この session への追加の指示。空なら付けない</p>
      <p v-else class="text-cork-muted text-xs" :data-testid="`${idPrefix}-instructions-help`">master-cap の system prompt に追記する文（--append-system-prompt）。空なら付けない</p>
      <UTextarea
        v-model="draft.instructions"
        :rows="rows ?? 8"
        autoresize
        :maxrows="18"
        class="w-full"
        :data-testid="`${idPrefix}-instructions`"
      />
      <p v-if="!frozen" class="text-cork-muted text-xs" :data-testid="`${idPrefix}-instructions-note`">{{ INSTRUCTIONS_NOTE }}</p>
      <p v-if="frozen" class="text-warning text-xs" data-testid="settings-frozen-note">{{ FROZEN_NOTE }}</p>
      <p v-if="commonNotes?.instructions" class="text-cork-muted text-xs" data-testid="common-instructions-agent-note">{{ commonNotes.instructions }}</p>
    </section>
    <section class="flex flex-col gap-1" :data-testid="`${idPrefix}-section-add-dirs`">
      <h3 class="text-sm font-semibold">参照フォルダ</h3>
      <p class="text-cork-muted text-xs" :data-testid="`${idPrefix}-add-dirs-help`">
        master-cap が自分のフォルダ以外に読み書きしてよいフォルダ（1 行 1 つ{{ props.canPick ? '。行をクリックでフォルダ選択ダイアログを開いて変更' : '、center のホスト上の絶対パス' }}）。<template v-if="!frozen">中の .claude の skill・command・agent も使えるようになる（skill は shell の command を実行できるので、信頼できるフォルダだけを足す）。</template>空なら付けない
      </p>
      <div v-for="(d, i) in draft.addDirs" :key="i" class="flex gap-2" :data-testid="`${idPrefix}-add-dir-row`">
        <PathField
          :model-value="d"
          mono
          :can-pick="dialog"
          placeholder="/path/to/folder"
          :testid="`${idPrefix}-add-dir`"
          :pick-testid="`${idPrefix}-add-dir-row-pick`"
          @update:model-value="setDir(i, $event)"
          @error="emit('error', $event)"
        />
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          :aria-label="`参照フォルダ ${i + 1} を外す`"
          :data-testid="`${idPrefix}-add-dir-remove`"
          @click="removeDir(i)"
        />
      </div>
      <div class="flex gap-2">
        <UButton
          v-if="dialog"
          size="xs"
          label="フォルダを追加…"
          color="neutral"
          variant="outline"
          :data-testid="`${idPrefix}-add-dir-add`"
          @click="pickAdd"
        />
        <UButton v-else size="xs" label="パスを入力して追加" color="neutral" variant="outline" :data-testid="`${idPrefix}-add-dir-add`" @click="addDir()" />
      </div>
      <p class="text-cork-muted text-xs" :data-testid="`${idPrefix}-add-dirs-note`">{{ INSTRUCTIONS_NOTE }}</p>
    </section>
    <section class="flex flex-col gap-1" :data-testid="`${idPrefix}-section-output-style`">
      <h3 class="flex items-center gap-2 text-sm font-semibold">
        出力スタイル
        <UBadge v-if="noOutputStyle" color="neutral" variant="subtle" size="sm" :label="`${agent?.label} では使えません`" data-testid="output-style-unavailable" />
      </h3>
      <p class="text-cork-muted text-xs">
        claude の output style の本文（markdown。`~/.claude/output-styles/*.md` の中身を貼る。frontmatter の name は center が差し替え、他の key は残る）。session の値があれば共通の値は使わない。空なら claude の既定
      </p>
      <UTextarea
        v-model="draft.outputStyle"
        :rows="rows ?? 8"
        autoresize
        :maxrows="18"
        class="w-full font-mono text-xs"
        :disabled="noOutputStyle"
        :data-testid="`${idPrefix}-output-style`"
      />
      <p v-if="commonNotes?.outputStyle" class="text-cork-muted text-xs" data-testid="common-output-style-agent-note">{{ commonNotes.outputStyle }}</p>
      <p class="text-cork-muted text-xs" :data-testid="`${idPrefix}-output-style-note`">{{ INSTRUCTIONS_NOTE }}</p>
    </section>
    <section v-if="!noMcpServers" class="flex flex-col gap-1" :data-testid="`${idPrefix}-section-mcp-servers`">
      <h3 class="text-sm font-semibold">追加の MCP の server</h3>
      <p class="text-cork-muted text-xs">
        {{ sessionScope ? 'この session の起動に載せる' : '全 session の起動に載せる' }} MCP の server。Claude Code の mcp.json と同じ形（{ "mcpServers": { 名前: 設定 } }）で書く。stdio は command・args・env、http / sse は type・url・headers（Authorization: Bearer … もそのまま書ける）。統括の組み込みの接続は "bantou-coordinator": { "transport": "builtin", "builtin": "coordinator" }{{ sessionScope ? '。共通と同じ名前はこちらで置き換え、null でこの session では外す' : '' }}。空なら無し
      </p>
      <UTextarea
        v-model="draft.mcpServers"
        :rows="6"
        autoresize
        :maxrows="24"
        class="w-full font-mono text-xs"
        placeholder='{ "mcpServers": { "tools": { "type": "http", "url": "https://tools.example/mcp", "headers": { "Authorization": "Bearer …" } } } }'
        :data-testid="`${idPrefix}-mcp-servers`"
      />
      <p class="text-cork-muted text-xs" :data-testid="`${idPrefix}-mcp-servers-note`">{{ INSTRUCTIONS_NOTE }}</p>
      <McpAppPanel v-if="mcpApps" :id-prefix="idPrefix" :session="mcpApps.session ?? null" :servers-text="draft.mcpServers" />
    </section>
    <section class="flex flex-col gap-1" :data-testid="`${idPrefix}-section-memory`">
      <h3 class="text-sm font-semibold">外部記憶</h3>
      <p class="text-cork-muted text-xs">
        外部記憶（memory）の MCP の server 1 件。追加の MCP の server と同じ形（例 { "type": "http", "url": "https://memory.example/mcp", "headers": { "Authorization": "Bearer …" } }）。session の起動に memory として載り、center が記録を書く{{ sessionScope ? '。書けば共通の外部記憶の代わりにこれを使う' : '' }}。空なら無し
      </p>
      <UTextarea
        v-model="draft.memory"
        :rows="5"
        autoresize
        :maxrows="18"
        class="w-full font-mono text-xs"
        :data-testid="`${idPrefix}-memory`"
      />
      <p class="text-cork-muted text-xs" :data-testid="`${idPrefix}-memory-note`">{{ INSTRUCTIONS_NOTE }}</p>
    </section>
    <section v-if="!noServers" class="flex flex-col gap-1" :data-testid="`${idPrefix}-section-servers`">
      <h3 class="text-sm font-semibold">使う server</h3>
      <p class="text-cork-muted text-xs">
        master-cap が worker を送る server の範囲。オフなら全部の server。この設定は session ごとにここだけで持つ（全 session 共通の設定には無い）。オンで 1 つも選ばないと、どの server も使わない
      </p>
      <UCheckbox
        :model-value="limited"
        label="使う server を選ぶ"
        :data-testid="`${idPrefix}-servers-limit`"
        @update:model-value="setLimited(!!$event)"
      />
      <template v-if="limited">
        <div v-for="c in choices" :key="c.value" class="pl-6" :data-testid="`${idPrefix}-server-option`" :data-server="c.value">
          <UCheckbox :model-value="isChosen(c)" :label="c.label" @update:model-value="toggleChoice(c, !!$event)" />
        </div>
        <div v-for="e in otherServers" :key="e" class="flex items-center gap-2 pl-6 text-xs" :data-testid="`${idPrefix}-server-other`" :data-server="e">
          <span class="font-mono">{{ e }}</span>
          <span class="text-cork-muted">（今は見つかっていない）</span>
          <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" :aria-label="`${e} を外す`" :data-testid="`${idPrefix}-server-remove`" @click="removeServer(e)" />
        </div>
        <p v-if="choicesError" class="text-cork-muted pl-6 text-xs" :data-testid="`${idPrefix}-servers-error`">server の一覧を取れない（server の名前を入力して追加できる）: {{ choicesError }}</p>
        <div class="flex gap-2 pl-6">
          <UInput v-model="serverInput" class="flex-1" size="xs" placeholder="server の名前" :data-testid="`${idPrefix}-server-input`" @keydown.enter.prevent="addServer" />
          <UButton size="xs" label="追加" color="neutral" variant="outline" :data-testid="`${idPrefix}-server-add`" @click="addServer" />
        </div>
        <p v-if="(draft.servers ?? []).length === 0" class="text-cork-danger-text pl-6 text-xs" :data-testid="`${idPrefix}-servers-none`">1 つも選んでいない: この範囲ではどの server も使わない</p>
      </template>
      <p class="text-cork-muted text-xs" :data-testid="`${idPrefix}-servers-note`">保存すると次の呼び出しからすぐ効く（起動し直し不要）</p>
    </section>
  </div>
</template>
