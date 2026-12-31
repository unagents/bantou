<script setup lang="ts">
// The form of one MCP connection (Issue #260): the add form and the accordion of a saved connection use the same fields.
// It edits one entry of the standard `mcpServers` map (packages/center/src/mcp-server-def.ts): type / url / headers, or command / args / env.
type Pair = { key: string; value: string };

/** Same as the center (mcp-server-def.ts: SERVER_ENTRY_NAME / CENTER_ENTRY_NAMES). */
const NAME = /^[A-Za-z0-9_-]+$/;
const RESERVED: readonly string[] = ["bantou", "bantou-messenger", "memory"];

const props = defineProps<{
  /** true: the add form (the name is typed and must be new). false: a saved connection (the name is its key and is not changed). */
  isNew: boolean;
  name?: string;
  def?: Record<string, unknown>;
  /** Names already saved (the add form refuses them). */
  existingNames: string[];
  /** Saves the entry; throws on failure (the form stays open and shows the error). */
  submit: (name: string, def: Record<string, unknown>) => Promise<void>;
}>();
const emit = defineEmits<{ cancel: [] }>();

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const pairsOf = (v: unknown): Pair[] => (isRec(v) ? Object.entries(v).map(([key, value]) => ({ key, value: String(value) })) : []);

const savedType = typeof props.def?.type === "string" && props.def.type !== "" ? props.def.type : props.def ? "stdio" : "http";
const typeItems = computed(() => {
  const items = [
    { label: "HTTP", value: "http" },
    { label: "SSE", value: "sse" },
    { label: "STDIO", value: "stdio" },
  ];
  // a saved type this form does not list is kept as it is
  if (!items.some((i) => i.value === savedType)) items.push({ label: savedType, value: savedType });
  return items;
});

const name = ref(props.name ?? "");
const type = ref(savedType);
const url = ref(typeof props.def?.url === "string" ? props.def.url : "");
const headers = ref<Pair[]>(pairsOf(props.def?.headers));
const command = ref(typeof props.def?.command === "string" ? props.def.command : "");
const args = ref<string[]>(Array.isArray(props.def?.args) ? props.def.args.map((a) => String(a)) : []);
const env = ref<Pair[]>(pairsOf(props.def?.env));
const stdio = computed(() => type.value === "stdio");

const saving = ref(false);
const error = ref<string | null>(null);

/** The rows as an object: rows with nothing typed are dropped. A row without a name, or a name written twice, is a problem. */
function pairsValue(rows: Pair[], label: string): { value: Record<string, string> } | { error: string } {
  // no prototype: a name like `__proto__` is kept as a plain key instead of being dropped by the setter of {}
  const out: Record<string, string> = Object.create(null);
  for (const r of rows) {
    const key = r.key.trim();
    if (!key && !r.value) continue;
    if (!key) return { error: `${label}の名前を入力する` };
    if (Object.hasOwn(out, key)) return { error: `${label} ${key} が重複している` };
    out[key] = r.value;
  }
  return { value: out };
}

/** The entry to save, or the problem with what is typed. Items of the saved entry this form does not show are kept. */
function build(): { name: string; def: Record<string, unknown> } | { error: string } {
  const n = props.isNew ? name.value.trim() : (props.name ?? "");
  if (!n) return { error: "接続名を入力する" };
  if (props.isNew) {
    if (!NAME.test(n)) return { error: "接続名は英数字と _ - だけで書く" };
    if (RESERVED.includes(n)) return { error: `接続名 ${n} は使えない（予約名）` };
    if (props.existingNames.includes(n)) return { error: `接続名 ${n} は既に登録されている` };
  }
  const def: Record<string, unknown> = { ...(props.def ?? {}) };
  if (stdio.value) {
    if (!command.value.trim()) return { error: "コマンドを入力する" };
    const e = pairsValue(env.value, "環境変数");
    if ("error" in e) return e;
    // a saved stdio entry without `type` stays without it
    if (props.isNew || props.def?.type !== undefined) def.type = "stdio";
    def.command = command.value.trim();
    // every row is one argument, in order: an empty row is an empty-string argument (only the remove button drops a row)
    const list = [...args.value];
    if (list.length) def.args = list;
    else delete def.args;
    if (Object.keys(e.value).length) def.env = e.value;
    else delete def.env;
    delete def.url;
    delete def.headers;
  } else {
    if (!url.value.trim()) return { error: "URL を入力する" };
    const h = pairsValue(headers.value, "HTTPヘッダー");
    if ("error" in h) return h;
    def.type = type.value;
    def.url = url.value.trim();
    if (Object.keys(h.value).length) def.headers = h.value;
    else delete def.headers;
    delete def.command;
    delete def.args;
    delete def.env;
  }
  return { name: n, def };
}

async function onSave() {
  if (saving.value) return;
  const b = build();
  if ("error" in b) {
    error.value = b.error;
    return;
  }
  error.value = null;
  saving.value = true;
  try {
    await props.submit(b.name, b.def);
  } catch (e) {
    error.value = `保存できない: ${String(e)}`;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="border-cork-border flex flex-col gap-3 rounded border p-3" data-testid="mcp-tool-form" :data-mode="isNew ? 'add' : 'edit'">
    <UFormField label="接続名" required :description="isNew ? '英数字・_・-。例: my-mcp' : undefined">
      <UInput v-model="name" class="w-full font-mono" :disabled="!isNew" autocomplete="off" spellcheck="false" placeholder="my-mcp" data-testid="mcp-tool-name" />
    </UFormField>
    <UFormField label="接続方式" required>
      <USelect v-model="type" :items="typeItems" class="w-40" data-testid="mcp-tool-type" />
    </UFormField>
    <template v-if="!stdio">
      <UFormField label="URL" required description="MCP の接続先 URL（クエリを含む）">
        <UInput v-model="url" class="w-full font-mono" autocomplete="off" spellcheck="false" placeholder="https://mcp.example.com/mcp" data-testid="mcp-tool-url" />
      </UFormField>
      <div class="flex flex-col gap-1" data-testid="mcp-tool-headers">
        <span class="text-sm font-medium">HTTPヘッダー</span>
        <div v-for="(h, i) in headers" :key="i" class="flex gap-2" data-testid="mcp-tool-header-row">
          <UInput v-model="h.key" class="w-1/3 font-mono" size="xs" autocomplete="off" spellcheck="false" placeholder="ヘッダー名" data-testid="mcp-tool-header-name" />
          <UInput v-model="h.value" class="flex-1 font-mono" size="xs" autocomplete="off" spellcheck="false" placeholder="値" data-testid="mcp-tool-header-value" />
          <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" aria-label="この HTTPヘッダーを削除" data-testid="mcp-tool-header-remove" @click="headers.splice(i, 1)" />
        </div>
        <UButton class="self-start" icon="i-lucide-plus" label="HTTPヘッダーを追加" size="xs" color="neutral" variant="outline" data-testid="mcp-tool-header-add" @click="headers.push({ key: '', value: '' })" />
      </div>
    </template>
    <template v-else>
      <UFormField label="コマンド" required description="center 側で起動する実行ファイルの名前かパス">
        <UInput v-model="command" class="w-full font-mono" autocomplete="off" spellcheck="false" data-testid="mcp-tool-command" />
      </UFormField>
      <div class="flex flex-col gap-1" data-testid="mcp-tool-args">
        <span class="text-sm font-medium">引数</span>
        <p class="text-cork-muted text-xs">1 行につき 1 引数（空白では区切らない）。上から順に渡す</p>
        <div v-for="(_a, i) in args" :key="i" class="flex gap-2" data-testid="mcp-tool-arg-row">
          <UInput v-model="args[i]" class="flex-1 font-mono" size="xs" autocomplete="off" spellcheck="false" data-testid="mcp-tool-arg" />
          <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" aria-label="この引数を削除" data-testid="mcp-tool-arg-remove" @click="args.splice(i, 1)" />
        </div>
        <UButton class="self-start" icon="i-lucide-plus" label="引数を追加" size="xs" color="neutral" variant="outline" data-testid="mcp-tool-arg-add" @click="args.push('')" />
      </div>
      <div class="flex flex-col gap-1" data-testid="mcp-tool-env">
        <span class="text-sm font-medium">環境変数</span>
        <div v-for="(e, i) in env" :key="i" class="flex gap-2" data-testid="mcp-tool-env-row">
          <UInput v-model="e.key" class="w-1/3 font-mono" size="xs" autocomplete="off" spellcheck="false" placeholder="変数名" data-testid="mcp-tool-env-name" />
          <UInput v-model="e.value" class="flex-1 font-mono" size="xs" autocomplete="off" spellcheck="false" placeholder="値" data-testid="mcp-tool-env-value" />
          <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" aria-label="この環境変数を削除" data-testid="mcp-tool-env-remove" @click="env.splice(i, 1)" />
        </div>
        <UButton class="self-start" icon="i-lucide-plus" label="環境変数を追加" size="xs" color="neutral" variant="outline" data-testid="mcp-tool-env-add" @click="env.push({ key: '', value: '' })" />
      </div>
    </template>
    <p v-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="mcp-tool-error">{{ error }}</p>
    <div class="flex justify-end gap-2">
      <UButton label="キャンセル" color="neutral" variant="outline" size="xs" :disabled="saving" data-testid="mcp-tool-cancel" @click="emit('cancel')" />
      <UButton icon="i-lucide-save" label="保存" size="xs" :loading="saving" data-testid="mcp-tool-save" @click="onSave" />
    </div>
  </div>
</template>
