<script setup lang="ts">
// The 「MCPツール」 tab of the center view (Issue #260): the saved MCP connections (the center-wide `mcpServers`) as a table with a
// header, one connection per row (Issue #265): the name on the left, the caller's button at the right end. Only the names are shown:
// URLs, headers and environment values stay inside the form.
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
    <!-- the frame is on the wrapper: a collapsed table cannot have rounded corners -->
    <div v-if="names.length" class="border-cork-border overflow-hidden rounded border">
      <!-- one <tbody> per connection: its row and, when opened, the row of its form -->
      <table class="w-full table-fixed divide-y text-sm" data-testid="mcp-tools-list">
        <thead class="border-cork-border">
          <tr class="h-8" data-testid="mcp-tools-header">
            <th scope="col" class="text-cork-muted px-2 text-left text-xs font-medium">接続名</th>
            <th scope="col" class="text-cork-muted w-24 px-2 text-right text-xs font-medium">設定App</th>
          </tr>
        </thead>
        <tbody v-for="n in names" :key="n" class="border-cork-border" data-testid="mcp-tools-row" :data-name="n" :data-open="opened === n">
          <tr class="h-10" data-testid="mcp-tools-row-head">
            <td class="p-0">
              <button
                type="button"
                class="flex h-10 w-full min-w-0 items-center gap-2 px-2 text-left text-sm"
                :aria-expanded="opened === n"
                :disabled="disabled"
                data-testid="mcp-tools-row-toggle"
                @click="toggle(n)"
              >
                <UIcon :name="opened === n ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-4 shrink-0" />
                <span class="truncate font-mono">{{ n }}</span>
              </button>
            </td>
            <!-- the right end of a row, outside the toggle button (Issue #261 puts its button here) -->
            <!-- the connection name goes as `server`: on a <slot>, `name` is the name of the slot itself and cannot carry a value -->
            <td class="w-24 px-2 text-right" data-testid="mcp-tools-row-actions">
              <slot name="row-actions" :server="n" />
            </td>
          </tr>
          <tr v-if="opened === n">
            <td colspan="2" class="px-2 pb-2" data-testid="mcp-tools-row-detail">
              <McpToolForm v-if="editable(n)" :is-new="false" :name="n" :def="defOf(n)" :existing-names="names" :submit="submitEdit" @cancel="opened = null" />
              <p v-else class="text-cork-muted text-xs" data-testid="mcp-tools-row-uneditable">この接続は旧形式の設定なので、このフォームでは編集できない（保存済みの値はそのまま保つ）</p>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
