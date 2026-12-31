<script setup lang="ts">
// The 「MCPツール」 tab of the center view (Issue #260): the saved MCP connections (the center-wide `mcpServers`) as a list of names.
// 追加 opens the add form; a click on a name opens its settings below the row (McpToolForm). A form saves one connection at once.
import { parseServersText } from "../composables/sessionInstructions";

const props = defineProps<{
  /** The saved connections as the JSON text of the settings draft (`{ "mcpServers": { … } }`; "" = none). */
  text: string;
  disabled?: boolean;
  /** Saves the whole map (the other connections are passed back unchanged); throws on failure. */
  save: (servers: Record<string, unknown>) => Promise<void>;
}>();

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const parsed = computed(() => parseServersText(props.text));
const parseError = computed(() => ("error" in parsed.value ? parsed.value.error : null));
const servers = computed<Record<string, unknown>>(() => ("value" in parsed.value ? (parsed.value.value ?? {}) : {}));
const names = computed(() => Object.keys(servers.value));
/** An entry this form cannot edit: not an object, or the old connection form (it has `transport`). It is listed and left as it is. */
const editable = (name: string): boolean => isRec(servers.value[name]) && !Object.hasOwn(servers.value[name] as object, "transport");
const defOf = (name: string) => servers.value[name] as Record<string, unknown>;

const adding = ref(false);
const opened = ref<string | null>(null);

function startAdd() {
  opened.value = null;
  adding.value = true;
}
function toggle(name: string) {
  adding.value = false;
  opened.value = opened.value === name ? null : name;
}

// Only on success: a failure throws, and the form stays open with the error.
async function submitAdd(name: string, def: Record<string, unknown>) {
  await props.save({ ...servers.value, [name]: def });
  adding.value = false;
}
async function submitEdit(name: string, def: Record<string, unknown>) {
  await props.save({ ...servers.value, [name]: def });
  opened.value = null;
}
</script>

<template>
  <div class="flex flex-col gap-2" data-testid="mcp-tools">
    <div class="flex items-center justify-between gap-2">
      <p class="text-cork-muted text-xs">つないでいる center が起動する全 session に載る MCP の接続。名前をクリックすると設定を開く。center に保存する</p>
      <UButton
        v-if="!adding"
        class="shrink-0"
        icon="i-lucide-plus"
        label="追加"
        size="xs"
        color="neutral"
        variant="outline"
        :disabled="disabled || !!parseError"
        data-testid="mcp-tools-add"
        @click="startAdd"
      />
    </div>
    <p v-if="parseError" class="text-cork-danger-text text-xs" data-testid="mcp-tools-problem">{{ parseError }}</p>
    <McpToolForm v-if="adding" is-new :existing-names="names" :submit="submitAdd" @cancel="adding = false" />
    <p v-if="!names.length && !adding && !parseError" class="text-cork-muted text-xs" data-testid="mcp-tools-empty">登録済みの MCPツールは無い</p>
    <ul v-if="names.length" class="border-cork-border flex flex-col divide-y rounded border" data-testid="mcp-tools-list">
      <li v-for="n in names" :key="n" class="border-cork-border flex flex-col" data-testid="mcp-tools-row" :data-name="n" :data-open="opened === n">
        <div class="flex items-center gap-1 pr-1" data-testid="mcp-tools-row-head">
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm"
          :aria-expanded="opened === n"
          :disabled="disabled"
          data-testid="mcp-tools-row-toggle"
          @click="toggle(n)"
        >
          <UIcon :name="opened === n ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-4 shrink-0" />
          <span class="truncate font-mono">{{ n }}</span>
        </button>
        <!-- the right end of a row, outside the toggle button (Issue #261 puts its button here) -->
        <!-- the connection name goes as `server`: on a <slot>, `name` is the name of the slot itself and cannot carry a value -->
        <slot name="row-actions" :server="n" />
        </div>
        <div v-if="opened === n" class="px-2 pb-2" data-testid="mcp-tools-row-detail">
          <McpToolForm v-if="editable(n)" :is-new="false" :name="n" :def="defOf(n)" :existing-names="names" :submit="submitEdit" @cancel="opened = null" />
          <p v-else class="text-cork-muted text-xs" data-testid="mcp-tools-row-uneditable">この接続は旧形式の設定なので、このフォームでは編集できない（保存済みの値はそのまま保つ）</p>
        </div>
      </li>
    </ul>
  </div>
</template>
